//go:build s3integration

package s3check

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/middleware"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

// This suite owns a fresh bucket in compose.test.yaml, never a development bucket.
func TestS3(t *testing.T) {
	endpoint := os.Getenv("S3_TEST_ENDPOINT")
	accessKey, secretKey := os.Getenv("MINIO_ROOT_USER"), os.Getenv("MINIO_ROOT_PASSWORD")
	if endpoint != "http://minio:9000" || accessKey == "" || secretKey == "" {
		t.Fatal("isolated compose.test.yaml endpoint and credentials required")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	transport := &http.Transport{Proxy: nil}
	defer transport.CloseIdleConnections()
	httpClient := &http.Client{Transport: transport, Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	client := func(endpoint, accessKey, secretKey string) *s3.Client {
		return s3.New(s3.Options{
			BaseEndpoint: aws.String(endpoint), Region: "us-east-1", UsePathStyle: true,
			Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
				return aws.Credentials{AccessKeyID: accessKey, SecretAccessKey: secretKey}, nil
			}),
			HTTPClient: httpClient, RetryMaxAttempts: 1,
			RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
			ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
		})
	}
	store := client(endpoint, accessKey, secretKey)
	id := make([]byte, 12)
	if _, err := rand.Read(id); err != nil {
		t.Fatal(err)
	}
	bucket := "s3-check-" + hex.EncodeToString(id)
	key := "private/article image.bin"
	if _, err := store.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: &bucket}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		for _, key := range []string{key, "bad-checksum"} {
			if _, err := store.DeleteObject(cleanup, &s3.DeleteObjectInput{Bucket: &bucket, Key: &key}); err != nil {
				t.Error(err)
			}
		}
		if _, err := store.DeleteBucket(cleanup, &s3.DeleteBucketInput{Bucket: &bucket}); err != nil {
			t.Error(err)
		}
	})
	data := []byte("0123456789abcdef")
	digest := sha256.Sum256(data)
	checksum := base64.StdEncoding.EncodeToString(digest[:])
	put, err := store.PutObject(ctx, &s3.PutObjectInput{
		Bucket: &bucket, Key: &key, Body: bytes.NewReader(data),
		ChecksumAlgorithm: types.ChecksumAlgorithmSha256, ChecksumSHA256: &checksum,
	})
	if err != nil {
		t.Fatal(err)
	}
	if aws.ToString(put.ChecksumSHA256) != checksum {
		t.Fatal("PUT did not confirm SHA-256")
	}

	t.Run("get and checksum", func(t *testing.T) {
		out, err := store.GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key, ChecksumMode: types.ChecksumModeEnabled})
		if err != nil {
			t.Fatal(err)
		}
		defer out.Body.Close()
		body, err := io.ReadAll(out.Body)
		if err != nil || !bytes.Equal(body, data) || aws.ToInt64(out.ContentLength) != int64(len(data)) || aws.ToString(out.ChecksumSHA256) != checksum {
			t.Fatalf("GET bytes/length/checksum mismatch: %v", err)
		}
	})
	t.Run("reject incorrect checksum without storing object", func(t *testing.T) {
		wrong := sha256.Sum256([]byte("wrong"))
		_, err := store.PutObject(ctx, &s3.PutObjectInput{
			Bucket: &bucket, Key: aws.String("bad-checksum"), Body: bytes.NewReader(data),
			ChecksumAlgorithm: types.ChecksumAlgorithmSha256, ChecksumSHA256: aws.String(base64.StdEncoding.EncodeToString(wrong[:])),
		})
		assertS3Error(t, err, 400, "")
		_, err = store.GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: aws.String("bad-checksum")})
		assertS3Error(t, err, 404, "NoSuchKey")
	})
	t.Run("ranges", func(t *testing.T) {
		for _, tc := range []struct{ header, body, contentRange string }{
			{"bytes=0-3", "0123", "bytes 0-3/16"},
			{"bytes=12-", "cdef", "bytes 12-15/16"},
			{"bytes=-4", "cdef", "bytes 12-15/16"},
			{"bytes=14-99", "ef", "bytes 14-15/16"},
		} {
			t.Run(tc.header, func(t *testing.T) {
				out, err := store.GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key, Range: &tc.header})
				if err != nil {
					t.Fatal(err)
				}
				defer out.Body.Close()
				response, ok := middleware.GetRawResponse(out.ResultMetadata).(*smithyhttp.Response)
				if !ok || response.StatusCode != http.StatusPartialContent {
					t.Fatal("Range did not return HTTP 206")
				}
				body, err := io.ReadAll(out.Body)
				if err != nil || string(body) != tc.body || aws.ToString(out.ContentRange) != tc.contentRange || aws.ToInt64(out.ContentLength) != int64(len(tc.body)) {
					t.Fatalf("Range body/headers mismatch: %v", err)
				}
				if aws.ToString(out.AcceptRanges) != "bytes" {
					t.Fatal("missing Accept-Ranges: bytes")
				}
			})
		}
		for _, header := range []string{"bytes=16-", "bytes=4-1", "bytes=-0"} {
			_, err := store.GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key, Range: &header})
			assertS3Error(t, err, 416, "InvalidRange")
		}
	})
	t.Run("anonymous access denied", func(t *testing.T) {
		// Presigning gives the exact escaped path; strip every signature parameter.
		presigned, err := s3.NewPresignClient(store).PresignGetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key})
		if err != nil {
			t.Fatal(err)
		}
		objectURL := strings.SplitN(presigned.URL, "?", 2)[0]
		if !strings.HasPrefix(objectURL, endpoint+"/"+bucket+"/") {
			t.Fatal("endpoint/path-style was not used")
		}
		for _, tc := range []struct{ method, url string }{
			{http.MethodGet, objectURL}, {http.MethodHead, objectURL},
			{http.MethodPut, objectURL}, {http.MethodDelete, objectURL},
			{http.MethodGet, endpoint + "/" + bucket + "?list-type=2"},
		} {
			req, err := http.NewRequestWithContext(ctx, tc.method, tc.url, nil)
			if err != nil {
				t.Fatal(err)
			}
			res, err := httpClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			if res.StatusCode != http.StatusForbidden {
				t.Fatalf("anonymous %s returned %d", tc.method, res.StatusCode)
			}
		}
	})
	t.Run("credentials and signature", func(t *testing.T) {
		_, err := client(endpoint, "unknown-access-key", secretKey).GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key})
		assertS3Error(t, err, 403, "InvalidAccessKeyId")
		_, err = client(endpoint, accessKey, "incorrect-secret-key").GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key})
		assertS3Error(t, err, 403, "SignatureDoesNotMatch")
	})
	t.Run("unavailable storage", func(t *testing.T) {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		address := listener.Addr().String()
		listener.Close()
		_, err = client("http://"+address, accessKey, secretKey).GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key})
		var networkError *net.OpError
		if !errors.As(err, &networkError) {
			t.Fatalf("expected connection failure, got %v", err)
		}
	})
	t.Run("missing object and delete", func(t *testing.T) {
		_, err := store.GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: aws.String("missing")})
		assertS3Error(t, err, 404, "NoSuchKey")
		for range 2 {
			if _, err := store.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &bucket, Key: &key}); err != nil {
				t.Fatal(err)
			}
		}
		_, err = store.GetObject(ctx, &s3.GetObjectInput{Bucket: &bucket, Key: &key})
		assertS3Error(t, err, 404, "NoSuchKey")
	})
}

func assertS3Error(t *testing.T, err error, status int, code string) {
	t.Helper()
	var response *smithyhttp.ResponseError
	var api smithy.APIError
	if !errors.As(err, &response) || response.HTTPStatusCode() != status || !errors.As(err, &api) || (code != "" && api.ErrorCode() != code) {
		t.Fatalf("expected S3 %d %s, got %v", status, code, err)
	}
}
