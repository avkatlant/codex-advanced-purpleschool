//go:build integration

package processing

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"testing"
)

type memoryObjects struct {
	objects    map[string][]byte
	fail       bool
	unknown    bool
	deleted    int
	failDelete bool
}

func (s *memoryObjects) Put(_ context.Context, key string, r Resource) error {
	if s.fail {
		return errors.New("storage unavailable")
	}
	s.objects[key] = r.Data
	if s.unknown {
		return errors.New("unknown PUT outcome")
	}
	return nil
}
func (s *memoryObjects) Delete(_ context.Context, key string) error {
	if s.failDelete {
		return errors.New("delete unavailable")
	}
	delete(s.objects, key)
	s.deleted++
	return nil
}

func imageResult(job Job) Result {
	data := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 504)...)
	data[len(data)-1] = byte(job.AttemptNo)
	hash := sha256.Sum256(data)
	id := strconv.Itoa(job.AttemptNo) + "-1"
	html := `<p>Article</p><img src="` + resourceURL(job, id) + `" alt="alt">`
	htmlHash := sha256.Sum256([]byte(html))
	return Result{ProtocolVersion: 1, MaterialID: job.MaterialID, AttemptNo: job.AttemptNo, ContentType: "text/html; charset=utf-8", HTML: html, HTMLSHA256: hex.EncodeToString(htmlHash[:]), Title: "Article", FinalURL: "http://example.com", ExtractorVersion: extractorVersion, Quality: "complete", Diagnostics: []string{}, Resources: []Resource{{ID: id, ContentType: "image/png", Data: data, SHA256: hex.EncodeToString(hash[:])}}}
}

func TestResourcePublicationAndCleanup(t *testing.T) {
	for _, mode := range []string{"published", "unwritten", "storage failure", "unknown PUT", "cleanup claimed", "checksum", "deleted", "stale", "expired"} {
		t.Run(mode, func(t *testing.T) {
			db, owner := testStore(t)
			enqueue(t, db, owner)
			objects := &memoryObjects{objects: map[string][]byte{}, fail: mode == "storage failure", unknown: mode == "unknown PUT"}
			worker := Worker{DB: db, ID: "resources-test", Objects: objects}
			job, err := worker.claim(t.Context())
			if err != nil || job == nil {
				t.Fatal(err)
			}
			result := imageResult(*job)
			if mode != "unwritten" {
				err = worker.stageResources(t.Context(), *job, result)
				if (err != nil) != (mode == "storage failure" || mode == "unknown PUT") {
					t.Fatal("wrong storage result", err)
				}
			}
			switch mode {
			case "cleanup claimed":
				_, err = db.Exec(t.Context(), `UPDATE material_resources SET cleanup_started_at=clock_timestamp() WHERE material_id=$1`, job.MaterialID)
			case "checksum":
				_, err = db.Exec(t.Context(), `UPDATE material_resources SET sha256=repeat('0',64) WHERE material_id=$1`, job.MaterialID)
			case "deleted":
				_, err = db.Exec(t.Context(), `UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1`, job.MaterialID)
			case "stale":
				_, err = db.Exec(t.Context(), `UPDATE materials SET current_attempt_no=2 WHERE id=$1`, job.MaterialID)
			case "expired":
				_, err = db.Exec(t.Context(), `UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1`, job.MaterialID)
			}
			if err != nil && mode != "storage failure" && mode != "unknown PUT" {
				t.Fatal(err)
			}
			published, err := worker.publish(t.Context(), *job, result)
			if err != nil || published != (mode == "published") {
				t.Fatal("publication guard", published, err)
			}
			// Fast-forward only synthetic ledger/attempt times, never the source or production clock.
			if _, err = db.Exec(t.Context(), `UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '20 minutes' WHERE material_id=$1`, job.MaterialID); err != nil {
				t.Fatal(err)
			}
			if _, err = db.Exec(t.Context(), `UPDATE material_resources SET created_at=clock_timestamp()-interval '20 minutes' WHERE material_id=$1`, job.MaterialID); err != nil {
				t.Fatal(err)
			}
			if err = worker.cleanupResources(t.Context()); err != nil {
				t.Fatal(err)
			}
			if mode == "published" {
				if len(objects.objects) != 1 || objects.deleted != 0 {
					t.Fatal("current reference deleted")
				}
				if _, err = db.Exec(t.Context(), `UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1`, job.MaterialID); err != nil {
					t.Fatal(err)
				}
				if err = worker.cleanupResources(t.Context()); err != nil {
					t.Fatal(err)
				}
			}
			if len(objects.objects) != 0 {
				t.Fatal("unreferenced object retained")
			}
			if err = worker.cleanupResources(t.Context()); err != nil {
				t.Fatal("cleanup is not idempotent", err)
			}
		})
	}
}
