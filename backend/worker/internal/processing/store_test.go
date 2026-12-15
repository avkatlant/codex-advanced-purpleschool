//go:build integration

package processing

import (
	"context"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
	"testing"
	"time"
)

func testStore(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	address := os.Getenv("WORKER_TEST_DATABASE_URL")
	if address == "" {
		t.Fatal("isolated WORKER_TEST_DATABASE_URL required")
	}
	config, err := pgxpool.ParseConfig(address)
	if err != nil {
		t.Fatal(err)
	}
	config.MaxConns = 1
	db, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	var owner string
	if err := db.QueryRow(t.Context(), "INSERT INTO users(email,password_hash) VALUES(gen_random_uuid()::text||'@worker.test','test') RETURNING id::text").Scan(&owner); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(context.Background(), "DELETE FROM users WHERE id=$1", owner); db.Close() })
	return db, owner
}
func enqueue(t *testing.T, db *pgxpool.Pool, owner string) string {
	t.Helper()
	var id string
	err := db.QueryRow(t.Context(), `WITH m AS (INSERT INTO materials(user_id,original_url,normalized_url) VALUES($1,'http://example.com','http://example.com/'||gen_random_uuid()) RETURNING id) INSERT INTO material_attempts(material_id,attempt_no) SELECT id,1 FROM m RETURNING material_id::text`, owner).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}
func TestClaimAndPublicationGuards(t *testing.T) {
	for _, mutation := range []string{"none", "attempt", "owner", "status", "deleted", "expired", "missing"} {
		t.Run(mutation, func(t *testing.T) {
			db, owner := testStore(t)
			id := enqueue(t, db, owner)
			worker := Worker{DB: db, ID: "worker-test"}
			job, err := worker.claim(t.Context())
			if err != nil || job == nil || job.MaterialID != id {
				t.Fatal("claim failed", err)
			}
			if db.Stat().AcquiredConns() != 0 {
				t.Fatal("claim holds DB connection")
			}
			again, err := worker.claim(t.Context())
			if err != nil || again != nil {
				t.Fatal("running attempt reclaimed", err)
			}
			var query string
			switch mutation {
			case "attempt":
				query = "UPDATE materials SET current_attempt_no=2 WHERE id=$1"
			case "owner":
				query = "UPDATE materials SET user_id=(SELECT id FROM users WHERE id<>user_id LIMIT 1) WHERE id=$1"
			case "status":
				query = "UPDATE material_attempts SET status='failed' WHERE material_id=$1"
			case "deleted":
				query = "UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1"
			case "expired":
				query = "UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1"
			case "missing":
				query = "DELETE FROM materials WHERE id=$1"
			}
			if mutation == "owner" {
				var other string
				if err := db.QueryRow(t.Context(), "INSERT INTO users(email,password_hash) VALUES(gen_random_uuid()::text||'@worker.test','test') RETURNING id::text").Scan(&other); err != nil {
					t.Fatal(err)
				}
				defer db.Exec(context.Background(), "DELETE FROM users WHERE id=$1", other)
				if _, err := db.Exec(t.Context(), "UPDATE materials SET user_id=$2 WHERE id=$1", id, other); err != nil {
					t.Fatal(err)
				}
			} else if query != "" {
				if _, err := db.Exec(t.Context(), query, id); err != nil {
					t.Fatal(err)
				}
			}
			var result Result
			data := validResult(*job)
			result = Result{ProtocolVersion: 1, MaterialID: job.MaterialID, AttemptNo: 1, FinalURL: data["final_url"].(string), Title: "Статья", ExtractorVersion: version, HTML: data["html"].(string), HTMLSHA256: data["html_sha256"].(string), Quality: "complete", Diagnostics: []string{}}
			published, err := worker.publish(t.Context(), *job, result)
			if err != nil {
				t.Fatal(err)
			}
			if published != (mutation == "none") {
				t.Fatal("publication guard bypassed")
			}
			var count int
			if err := db.QueryRow(t.Context(), "SELECT count(*) FROM material_copies WHERE material_id=$1", id).Scan(&count); err != nil {
				t.Fatal(err)
			}
			if (count == 1) != (mutation == "none") {
				t.Fatal("orphan copy committed")
			}
			if mutation == "none" {
				if twice, err := worker.publish(t.Context(), *job, result); err != nil || twice {
					t.Fatal("copy published twice", err)
				}
			}
		})
	}
}
func TestClaimSkipsLockedAndExpired(t *testing.T) {
	db, owner := testStore(t)
	first := enqueue(t, db, owner)
	second := enqueue(t, db, owner)
	extra, err := pgxpool.New(t.Context(), os.Getenv("WORKER_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer extra.Close()
	tx, err := extra.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	if _, err := tx.Exec(t.Context(), "SELECT 1 FROM material_attempts WHERE material_id=$1 FOR UPDATE", first); err != nil {
		t.Fatal(err)
	}
	worker := Worker{DB: db, ID: "skip-lock-test"}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	job, err := worker.claim(ctx)
	if err != nil || job == nil || job.MaterialID != second {
		t.Fatal("SKIP LOCKED failed", err)
	}
	tx.Rollback(t.Context())
	if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1", first); err != nil {
		t.Fatal(err)
	}
	job, err = worker.claim(t.Context())
	if err != nil || job != nil {
		t.Fatal("expired attempt started", err)
	}
}

func TestExpiredAttemptsNeverRestart(t *testing.T) {
	db, owner := testStore(t)
	for _, state := range []string{"queued", "running", "failed", "succeeded"} {
		id := enqueue(t, db, owner)
		if _, err := db.Exec(t.Context(), `UPDATE material_attempts SET status=$2,deadline_at=clock_timestamp()-interval '1 second',error_code='original' WHERE material_id=$1`, id, state); err != nil {
			t.Fatal(err)
		}
		worker := Worker{DB: db, ID: "after-restart", ExtractorURL: "http://unreachable.invalid"}
		worked, err := worker.RunOne(t.Context())
		if err != nil || worked {
			t.Fatal("expired attempt started", err)
		}
		var status, code string
		if err := db.QueryRow(t.Context(), `SELECT status,error_code FROM material_attempts WHERE material_id=$1`, id).Scan(&status, &code); err != nil {
			t.Fatal(err)
		}
		if state == "queued" || state == "running" {
			if status != "failed" || code != "timeout" {
				t.Fatal("attempt not expired")
			}
		} else if status != state || code != "original" {
			t.Fatal("terminal state overwritten")
		}
	}
}
