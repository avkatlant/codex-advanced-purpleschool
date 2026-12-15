//go:build integration

package processing

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestReplacementRunOneAndCleanup(t *testing.T) {
	for _, mode := range []string{"complete", "partial", "source failure", "storage failure", "unknown PUT", "expired", "deleted", "stale", "publication failure"} {
		t.Run(mode, func(t *testing.T) {
			db, owner := testStore(t)
			id := enqueue(t, db, owner)
			t.Cleanup(func() {
				if _, err := db.Exec(context.Background(), `DELETE FROM material_resources WHERE material_id=$1`, id); err != nil {
					t.Error(err)
				}
			})
			objects := &memoryObjects{objects: map[string][]byte{}}
			worker := Worker{DB: db, ID: "replacement-test", Objects: objects}
			first, err := worker.claim(t.Context())
			if err != nil || first == nil || first.MaterialID != id {
				t.Fatal("first claim", err)
			}
			old := imageResult(*first)
			old.Quality, old.Diagnostics = "partial", []string{"structure_loss"}
			if err := worker.stageResources(t.Context(), *first, old); err != nil {
				t.Fatal(err)
			}
			if ok, err := worker.publish(t.Context(), *first, old); err != nil || !ok {
				t.Fatal("first publication", ok, err)
			}
			var oldCopy, oldKey string
			if err := db.QueryRow(t.Context(), `SELECT copy_id::text,object_key FROM material_resources WHERE material_id=$1`, id).Scan(&oldCopy, &oldKey); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(t.Context(), `WITH next AS (UPDATE materials SET current_attempt_no=2 WHERE id=$1 RETURNING id)
			 INSERT INTO material_attempts(material_id,attempt_no) SELECT id,2 FROM next`, id); err != nil {
				t.Fatal(err)
			}
			age := func() {
				t.Helper()
				if _, err := db.Exec(t.Context(), `UPDATE material_resources SET created_at=clock_timestamp()-interval '20 minutes' WHERE material_id=$1`, id); err != nil {
					t.Fatal(err)
				}
				if _, err := db.Exec(t.Context(), `UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '20 minutes' WHERE material_id=$1 AND status NOT IN ('queued','running')`, id); err != nil {
					t.Fatal(err)
				}
			}
			// The previous copy must survive cleanup while the latest attempt is queued.
			age()
			if err := worker.cleanupResources(t.Context()); err != nil || len(objects.objects) != 1 || objects.deleted != 0 {
				t.Fatal("cleanup removed the copy during retry", err)
			}
			second := Job{MaterialID: id, UserID: owner, AttemptNo: 2}
			result := imageResult(second)
			if mode == "partial" {
				result.Quality, result.Diagnostics = "partial", []string{"structure_loss"}
			}
			objects.fail, objects.unknown = mode == "storage failure", mode == "unknown PUT"
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if mode == "source failure" {
					w.WriteHeader(503)
					json.NewEncoder(w).Encode(map[string]string{"code": "fetch_failed"})
					return
				}
				var err error
				switch mode {
				case "expired":
					_, err = db.Exec(r.Context(), `UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1 AND attempt_no=2`, id)
				case "deleted":
					err = pgx.BeginFunc(r.Context(), db, func(tx pgx.Tx) error {
						if _, err := tx.Exec(r.Context(), `UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1`, id); err != nil {
							return err
						}
						_, err := tx.Exec(r.Context(), `UPDATE material_attempts SET status='cancelled',finished_at=clock_timestamp() WHERE material_id=$1 AND attempt_no=2`, id)
						return err
					})
				case "stale":
					_, err = db.Exec(r.Context(), `WITH next AS (UPDATE materials SET current_attempt_no=3 WHERE id=$1 RETURNING id)
					 INSERT INTO material_attempts(material_id,attempt_no) SELECT id,3 FROM next`, id)
				}
				if err != nil {
					t.Error(err)
					w.WriteHeader(500)
					return
				}
				json.NewEncoder(w).Encode(result)
			}))
			defer server.Close()
			worker.ExtractorURL = server.URL
			if mode == "publication failure" {
				// Fail after changing the pointer/resources, verifying the entire transaction rolls back.
				if _, err := db.Exec(t.Context(), `CREATE FUNCTION reject_replacement_test() RETURNS trigger LANGUAGE plpgsql AS $$
				 BEGIN IF NEW.material_id='`+id+`'::uuid AND NEW.attempt_no=2 AND NEW.status='succeeded' THEN RAISE EXCEPTION 'publication failure'; END IF; RETURN NEW; END $$;
				 CREATE TRIGGER reject_replacement_test BEFORE UPDATE ON material_attempts FOR EACH ROW EXECUTE FUNCTION reject_replacement_test()`); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					if _, err := db.Exec(context.Background(), `DROP TRIGGER reject_replacement_test ON material_attempts; DROP FUNCTION reject_replacement_test()`); err != nil {
						t.Error(err)
					}
				})
			}
			if worked, err := worker.RunOne(t.Context()); err != nil || !worked {
				t.Fatal("retry did not finish", worked, err)
			}
			var copyID, quality, html, status, code, stage string
			var copies int
			if err := db.QueryRow(t.Context(), `SELECT m.published_copy_id::text,c.quality,c.html,a.status,COALESCE(a.error_code,''),COALESCE(a.error_stage,''),
			 (SELECT count(*) FROM material_copies WHERE material_id=m.id)
			 FROM materials m JOIN material_copies c ON c.id=m.published_copy_id JOIN material_attempts a ON a.material_id=m.id AND a.attempt_no=2 WHERE m.id=$1`, id).Scan(&copyID, &quality, &html, &status, &code, &stage, &copies); err != nil {
				t.Fatal(err)
			}
			success := mode == "complete" || mode == "partial"
			if success {
				if copyID == oldCopy || quality != mode || html != result.HTML || status != "succeeded" || code != "" || copies != 2 {
					t.Fatal("replacement not atomic", copyID, quality, status, code, copies)
				}
			} else {
				if copyID != oldCopy || html != old.HTML || quality != "partial" || copies != 1 {
					t.Fatal("failed replacement changed the old copy")
				}
				expectedCode, expectedStage := "processing_failed", "publish"
				switch mode {
				case "source failure":
					expectedCode, expectedStage = "fetch_failed", "extract"
				case "storage failure", "unknown PUT":
					expectedStage = "storage"
				case "expired":
					expectedCode = "timeout"
				case "deleted":
					expectedCode, expectedStage = "", ""
				}
				expectedStatus := "failed"
				if mode == "deleted" {
					expectedStatus = "cancelled"
				}
				if status != expectedStatus || code != expectedCode || stage != expectedStage {
					t.Fatal("incorrect last-attempt failure", status, code, stage)
				}
				if ok, err := worker.publish(t.Context(), second, result); err != nil || ok {
					t.Fatal("late result published", ok, err)
				}
				if err := worker.fail(t.Context(), second, "fetch_failed", "extract"); err != nil {
					t.Fatal(err)
				}
				var finalStatus, finalCode string
				if err := db.QueryRow(t.Context(), `SELECT status,COALESCE(error_code,'') FROM material_attempts WHERE material_id=$1 AND attempt_no=2`, id).Scan(&finalStatus, &finalCode); err != nil || finalStatus != status || finalCode != code {
					t.Fatal("late failure changed terminal state", err)
				}
			}
			objects.fail, objects.unknown = false, false
			age()
			objects.failDelete = true
			cleanupErr := worker.cleanupResources(t.Context())
			if mode != "source failure" && cleanupErr == nil {
				t.Fatal("cleanup failure was hidden")
			}
			objects.failDelete = false
			if err := worker.cleanupResources(t.Context()); err != nil {
				t.Fatal(err)
			}
			if mode == "deleted" {
				if len(objects.objects) != 0 {
					t.Fatal("deleted versions retained objects")
				}
			} else {
				if len(objects.objects) != 1 {
					t.Fatal("cleanup removed current objects or retained stale ones", len(objects.objects))
				}
				var publishedKey string
				if err := db.QueryRow(t.Context(), `SELECT object_key FROM material_resources WHERE copy_id=$1`, copyID).Scan(&publishedKey); err != nil || objects.objects[publishedKey] == nil {
					t.Fatal("published object lost", err)
				}
				if (publishedKey == oldKey) == success {
					t.Fatal("wrong version retained")
				}
				expected := old.Resources[0].Data
				if success {
					expected = result.Resources[0].Data
				}
				if !bytes.Equal(objects.objects[publishedKey], expected) {
					t.Fatal("cleanup changed the published bytes")
				}
			}
			if err := worker.cleanupResources(t.Context()); err != nil {
				t.Fatal("cleanup retry is not idempotent", err)
			}
		})
	}
}

func TestReplacementPublicationAfterLockWait(t *testing.T) {
	for _, mode := range []string{"deleted", "expired", "stale"} {
		t.Run(mode, func(t *testing.T) {
			db, owner := testStore(t)
			id := enqueue(t, db, owner)
			t.Cleanup(func() {
				if _, err := db.Exec(context.Background(), `DELETE FROM material_resources WHERE material_id=$1`, id); err != nil {
					t.Error(err)
				}
			})
			worker := Worker{DB: db, ID: "locked-replacement", Objects: &memoryObjects{objects: map[string][]byte{}}}
			first, err := worker.claim(t.Context())
			if err != nil || first == nil || first.MaterialID != id {
				t.Fatal(err)
			}
			old := imageResult(*first)
			old.Quality, old.Diagnostics = "partial", []string{"structure_loss"}
			if err := worker.stageResources(t.Context(), *first, old); err != nil {
				t.Fatal(err)
			}
			if ok, err := worker.publish(t.Context(), *first, old); err != nil || !ok {
				t.Fatal(ok, err)
			}
			var oldCopy string
			if err := db.QueryRow(t.Context(), `SELECT published_copy_id::text FROM materials WHERE id=$1`, id).Scan(&oldCopy); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(t.Context(), `WITH next AS (UPDATE materials SET current_attempt_no=2 WHERE id=$1 RETURNING id)
			 INSERT INTO material_attempts(material_id,attempt_no) SELECT id,2 FROM next`, id); err != nil {
				t.Fatal(err)
			}
			second, err := worker.claim(t.Context())
			if err != nil || second == nil || second.MaterialID != id {
				t.Fatal(err)
			}
			result := imageResult(*second)
			if err := worker.stageResources(t.Context(), *second, result); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			control, err := pgx.Connect(ctx, os.Getenv("WORKER_TEST_DATABASE_URL"))
			if err != nil {
				t.Fatal(err)
			}
			defer control.Close(context.Background())
			tx, err := control.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(context.Background())
			if _, err := tx.Exec(ctx, `SELECT id FROM materials WHERE id=$1 FOR UPDATE`, id); err != nil {
				t.Fatal(err)
			}
			var publisherPID int
			if err := db.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&publisherPID); err != nil {
				t.Fatal(err)
			}
			type outcome struct {
				published bool
				err       error
			}
			done := make(chan outcome, 1)
			go func() {
				ok, err := worker.publish(ctx, *second, result)
				done <- outcome{ok, err}
			}()
			for {
				var waiting bool
				if err := tx.QueryRow(ctx, `SELECT cardinality(pg_blocking_pids($1))>0`, publisherPID).Scan(&waiting); err != nil {
					t.Fatal("publisher did not wait for the material lock", err)
				}
				if waiting {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			switch mode {
			case "deleted":
				_, err = tx.Exec(ctx, `UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1`, id)
				if err == nil {
					_, err = tx.Exec(ctx, `UPDATE material_attempts SET status='cancelled',finished_at=clock_timestamp() WHERE material_id=$1 AND attempt_no=2`, id)
				}
			case "expired":
				_, err = tx.Exec(ctx, `UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1 AND attempt_no=2`, id)
			case "stale":
				_, err = tx.Exec(ctx, `UPDATE materials SET current_attempt_no=3 WHERE id=$1`, id)
			}
			if err != nil {
				t.Fatal(err)
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			got := <-done
			if got.err != nil || got.published {
				t.Fatal("publication guard bypassed after a lock wait", got.published, got.err)
			}
			var copyID string
			var copies, linked int
			if err := db.QueryRow(t.Context(), `SELECT published_copy_id::text,(SELECT count(*) FROM material_copies WHERE material_id=$1),
			 (SELECT count(*) FROM material_resources WHERE material_id=$1 AND copy_id IS NOT NULL) FROM materials WHERE id=$1`, id).Scan(&copyID, &copies, &linked); err != nil || copyID != oldCopy || copies != 1 || linked != 1 {
				t.Fatal("obsolete publication committed copy/resource changes", err)
			}
		})
	}
}
