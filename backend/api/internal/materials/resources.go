package materials

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"time"

	"codex-advanced-purpleschool/backend/api/internal/auth"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type ResourceReader interface {
	Read(context.Context, string) ([]byte, error)
}
type S3Reader struct {
	client *s3.Client
	bucket string
}

func NewS3Reader() *S3Reader {
	return &S3Reader{bucket: os.Getenv("S3_BUCKET"), client: s3.New(s3.Options{
		BaseEndpoint: aws.String(os.Getenv("S3_ENDPOINT")), Region: "us-east-1", UsePathStyle: true,
		Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
			return aws.Credentials{AccessKeyID: os.Getenv("S3_ACCESS_KEY"), SecretAccessKey: os.Getenv("S3_SECRET_KEY")}, nil
		}),
		HTTPClient:       &http.Client{Transport: &http.Transport{Proxy: nil}, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		RetryMaxAttempts: 1, RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired, ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	})}
}

func (s *S3Reader) Read(ctx context.Context, key string) ([]byte, error) {
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{Bucket: &s.bucket, Key: &key, ChecksumMode: types.ChecksumModeEnabled})
	if err != nil {
		return nil, err
	}
	defer out.Body.Close()
	data, err := io.ReadAll(io.LimitReader(out.Body, 5242881))
	if err != nil {
		return nil, err
	}
	if len(data) > 5242880 {
		return nil, errors.New("object too large")
	}
	return data, nil
}

const availableResource = ` FROM material_resources r
 JOIN material_copies c ON c.id=r.copy_id AND c.material_id=r.material_id AND c.attempt_no=r.attempt_no
 JOIN materials m ON m.id=c.material_id AND m.published_copy_id=c.id AND m.user_id=c.user_id
 WHERE m.id=$1 AND m.user_id=$2 AND m.deleted_at IS NULL AND r.resource_id=$3
 AND r.written_at IS NOT NULL AND r.cleanup_started_at IS NULL`

func Resources(db *pgxpool.Pool, store ResourceReader) http.HandlerFunc {
	return auth.WithSession(db, func(w http.ResponseWriter, r *http.Request, user auth.User) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		var id pgtype.UUID
		if id.Scan(r.PathValue("id")) != nil || r.URL.RawQuery != "" {
			auth.WriteError(w, 404, "not_found")
			return
		}
		var key, media, checksum string
		var size int
		err := db.QueryRow(r.Context(), `SELECT r.object_key,r.content_type,r.byte_size,r.sha256`+availableResource, id, user.ID, r.PathValue("resource")).Scan(&key, &media, &size, &checksum)
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, 404, "not_found")
			return
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		data, err := store.Read(r.Context(), key)
		if err != nil {
			auth.WriteError(w, 502, "storage_unavailable")
			return
		}
		hash := sha256.Sum256(data)
		if len(data) != size || hex.EncodeToString(hash[:]) != checksum || http.DetectContentType(data) != media {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		// A deletion/publication change while S3 was reading must close access too.
		var stillAvailable bool
		err = db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1`+availableResource+`)`, id, user.ID, r.PathValue("resource")).Scan(&stillAvailable)
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		if !stillAvailable {
			auth.WriteError(w, 404, "not_found")
			return
		}
		w.Header().Set("Content-Type", media)
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		w.WriteHeader(200)
		_, _ = w.Write(data)
	})
}
