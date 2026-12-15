//go:build integration

package integration_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"codex-advanced-purpleschool/backend/api/internal/materials"
	"github.com/jackc/pgx/v5/pgxpool"
)

type resourceReadFunc func(context.Context, string) ([]byte, error)

func (f resourceReadFunc) Read(ctx context.Context, key string) ([]byte, error) { return f(ctx, key) }

func TestResourceReadRevokedDuringStorageRead(t *testing.T) {
	for _, mode := range []string{"replacement", "deletion"} {
		t.Run(mode, func(t *testing.T) {
			api := newLoginTestAPI()
			account, owner := materialSession(t, api)
			_, other := materialSession(t, api)
			item := saveContent(t, api, owner, "https://example.com/resource-read/"+account.ID)
			db := contentDB(t)
			pool, err := pgxpool.New(t.Context(), os.Getenv("SESSION_TEST_DATABASE_URL"))
			if err != nil {
				t.Fatal(err)
			}
			defer pool.Close()
			data := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 504)...)
			checksum := sha256.Sum256(data)
			html := "<p>Article</p>"
			htmlChecksum := sha256.Sum256([]byte(html))
			publish := func(ctx context.Context, attempt int) error {
				_, err := db.Exec(ctx, `WITH a AS (
				 INSERT INTO material_attempts(material_id,attempt_no,status) VALUES($1,$3,'succeeded')
				 ON CONFLICT(material_id,attempt_no) DO UPDATE SET status='succeeded' RETURNING material_id
				), c AS (
				 INSERT INTO material_copies(material_id,user_id,attempt_no,title,final_url,extractor_version,html,html_sha256)
				 SELECT material_id,$2,$3,'Article','https://example.com','test',$4,$5 FROM a RETURNING id
				), r AS (
				 INSERT INTO material_resources(material_id,attempt_no,resource_id,object_key,content_type,byte_size,sha256,written_at,copy_id)
				 SELECT $1,$3,$6,'staging/'||gen_random_uuid()::text,'image/png',$7,$8,clock_timestamp(),id FROM c
				) UPDATE materials SET published_copy_id=(SELECT id FROM c),current_attempt_no=$3 WHERE id=$1`,
					item.ID, account.ID, attempt, html, hex.EncodeToString(htmlChecksum[:]), fmt.Sprintf("%d-1", attempt), len(data), hex.EncodeToString(checksum[:]))
				return err
			}
			if err := publish(t.Context(), 1); err != nil {
				t.Fatal(err)
			}
			reads := 0
			reader := resourceReadFunc(func(ctx context.Context, _ string) ([]byte, error) {
				reads++
				if reads == 1 {
					var err error
					if mode == "replacement" {
						err = publish(ctx, 2)
					} else {
						_, err = db.Exec(ctx, `UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1`, item.ID)
					}
					if err != nil {
						t.Error(err)
						return nil, err
					}
				}
				return data, nil
			})
			mux := http.NewServeMux()
			mux.HandleFunc("GET /v1/materials/{id}/resources/{resource}", materials.Resources(pool, reader))
			read := func(cookie *http.Cookie, resource string) loginResponse {
				t.Helper()
				req := httptest.NewRequest("GET", "/v1/materials/"+item.ID+"/resources/"+resource, nil)
				if cookie != nil {
					req.AddCookie(cookie)
				}
				rec := httptest.NewRecorder()
				mux.ServeHTTP(rec, req)
				response := rec.Result()
				defer response.Body.Close()
				if response.Header.Get("Cache-Control") != "no-store" {
					t.Fatal("resource response can be cached")
				}
				return loginResponse{http: response, body: rec.Body.Bytes()}
			}
			read(nil, "1-1").expectError(t, 401, "unauthorized")
			read(other, "1-1").expectError(t, 404, "not_found")
			denied := read(owner, "1-1")
			denied.expectError(t, 404, "not_found")
			if bytes.Contains(denied.body, data) || reads != 1 {
				t.Fatal("revoked bytes leaked or authorization reached storage")
			}
			read(owner, "1-1").expectError(t, 404, "not_found")
			read(other, "2-1").expectError(t, 404, "not_found")
			if reads != 1 {
				t.Fatal("revoked or foreign request reached storage")
			}
			if mode == "replacement" {
				image := read(owner, "2-1")
				image.expectStatus(t, 200)
				if !bytes.Equal(image.body, data) || reads != 2 {
					t.Fatal("new published image unavailable")
				}
			} else {
				read(owner, "2-1").expectError(t, 404, "not_found")
			}
		})
	}
}
