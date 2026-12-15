package processing

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

type ObjectStore interface {
	Put(context.Context, string, Resource) error
	Delete(context.Context, string) error
}

type S3Store struct {
	client *s3.Client
	bucket string
}

func NewS3Store() *S3Store {
	client := s3.New(s3.Options{
		BaseEndpoint: aws.String(os.Getenv("S3_ENDPOINT")), Region: "us-east-1", UsePathStyle: true,
		Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
			return aws.Credentials{AccessKeyID: os.Getenv("S3_ACCESS_KEY"), SecretAccessKey: os.Getenv("S3_SECRET_KEY")}, nil
		}),
		HTTPClient:       &http.Client{Transport: &http.Transport{Proxy: nil}, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		RetryMaxAttempts: 1, RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired, ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	})
	return &S3Store{client: client, bucket: os.Getenv("S3_BUCKET")}
}

func (s *S3Store) Put(ctx context.Context, key string, resource Resource) error {
	checksum, _ := hex.DecodeString(resource.SHA256)
	encoded := base64.StdEncoding.EncodeToString(checksum)
	out, err := s.client.PutObject(ctx, &s3.PutObjectInput{Bucket: &s.bucket, Key: &key, Body: bytes.NewReader(resource.Data), ContentType: &resource.ContentType, ChecksumAlgorithm: types.ChecksumAlgorithmSha256, ChecksumSHA256: &encoded})
	if err != nil {
		return err
	}
	if aws.ToString(out.ChecksumSHA256) != encoded {
		return errors.New("storage checksum mismatch")
	}
	return nil
}

func (s *S3Store) Delete(ctx context.Context, key string) error {
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &s.bucket, Key: &key})
	return err
}

// Used only by the bootstrap command; application credentials cannot create buckets.
func (s *S3Store) CreateBucket(ctx context.Context) error {
	_, err := s.client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: &s.bucket})
	var api smithy.APIError
	if errors.As(err, &api) && api.ErrorCode() == "BucketAlreadyOwnedByYou" {
		return nil
	}
	return err
}

func (w *Worker) stageResources(ctx context.Context, job Job, result Result) error {
	if !validResources(job, result) {
		return errors.New("invalid resources")
	}
	for _, resource := range result.Resources {
		if w.Objects == nil {
			return errors.New("storage unavailable")
		}
		var key string
		// Account before the network call, so an unknown PUT outcome is reclaimable.
		err := w.DB.QueryRow(ctx, `INSERT INTO material_resources(material_id,attempt_no,resource_id,object_key,content_type,byte_size,sha256)
   VALUES($1::uuid,$2::integer,$3,'staging/'||$1::uuid::text||'/'||$2::integer::text||'/'||gen_random_uuid()::text,$4,$5,$6) RETURNING object_key`, job.MaterialID, job.AttemptNo, resource.ID, resource.ContentType, len(resource.Data), resource.SHA256).Scan(&key)
		if err != nil {
			return err
		}
		if err = w.Objects.Put(ctx, key, resource); err != nil {
			return err
		}
		if _, err = w.DB.Exec(ctx, `UPDATE material_resources SET written_at=clock_timestamp() WHERE material_id=$1 AND resource_id=$2 AND cleanup_started_at IS NULL`, job.MaterialID, resource.ID); err != nil {
			return err
		}
	}
	return nil
}

func (w *Worker) cleanupResources(ctx context.Context) error {
	if w.Objects == nil {
		return nil
	}
	// The ten-minute grace exceeds the attempt's 180s and the S3 request budget.
	// Claiming cleanup permanently excludes publication; current references are retained.
	rows, err := w.DB.Query(ctx, `UPDATE material_resources r SET cleanup_started_at=COALESCE(cleanup_started_at,clock_timestamp()),copy_id=NULL
  WHERE r.id IN (SELECT r.id FROM material_resources r
   LEFT JOIN material_attempts a ON a.material_id=r.material_id AND a.attempt_no=r.attempt_no
   WHERE r.created_at<clock_timestamp()-interval '10 minutes'
    AND (a.material_id IS NULL OR a.deadline_at<clock_timestamp()-interval '10 minutes')
    AND NOT EXISTS(SELECT 1 FROM materials m WHERE m.id=r.material_id AND m.deleted_at IS NULL AND m.published_copy_id=r.copy_id)
   ORDER BY r.created_at LIMIT 100 FOR UPDATE OF r SKIP LOCKED)
  RETURNING r.id::text,r.object_key`)
	if err != nil {
		return err
	}
	type object struct{ id, key string }
	var objects []object
	for rows.Next() {
		var obj object
		if err = rows.Scan(&obj.id, &obj.key); err != nil {
			rows.Close()
			return err
		}
		objects = append(objects, obj)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, obj := range objects {
		if err = w.Objects.Delete(ctx, obj.key); err != nil {
			return err
		}
		if _, err = w.DB.Exec(ctx, `DELETE FROM material_resources WHERE id=$1 AND cleanup_started_at IS NOT NULL AND copy_id IS NULL`, obj.id); err != nil {
			return err
		}
	}
	return nil
}
