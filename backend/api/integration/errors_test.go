//go:build integration

package integration_test

import (
	"encoding/json"
	"net/http"
	"os"
	"testing"
	"time"
)

func sourceCount(t *testing.T, path string) int {
	t.Helper()
	res, err := http.Get(os.Getenv("PROCESSING_SOURCE_ADMIN") + "/stats")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var stats map[string]int
	if json.NewDecoder(res.Body).Decode(&stats) != nil {
		t.Fatal("invalid source stats")
	}
	return stats[path]
}

func deadlineBudget(t *testing.T) time.Duration {
	t.Helper()
	budget, err := time.ParseDuration(os.Getenv("TEST_DEADLINE"))
	if err != nil {
		t.Fatal(err)
	}
	return budget
}

func TestQueueDeadline(t *testing.T) {
	if os.Getenv("QUEUE_DEADLINE_TESTS") != "1" {
		t.Skip("full isolated suite with worker stopped required")
	}
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	path := "/processing/ok/queued-" + loginTestEmail()
	card := saveContent(t, api, owner, "http://source.test"+path)
	if card.DeadlineAt.Sub(card.CreatedAt) != deadlineBudget(t) {
		t.Fatal("deadline must include queue time")
	}
	db := contentDB(t)
	for time.Now().Before(card.DeadlineAt.Add(500 * time.Millisecond)) {
		time.Sleep(100 * time.Millisecond)
	}
	res := contentGet(t, api, owner, "/v1/materials/"+card.ID)
	res.expectStatus(t, 200)
	var result struct {
		Material struct {
			Status string `json:"status"`
			Code   string `json:"error_code"`
		}
	}
	res.decode(t, &result)
	if result.Material.Status != "error" || result.Material.Code != "timeout" {
		t.Fatalf("deadline result: %s", res.body)
	}
	var status string
	var finished time.Time
	if err := db.QueryRow(t.Context(), `SELECT status,finished_at FROM material_attempts WHERE material_id=$1`, card.ID).Scan(&status, &finished); err != nil {
		t.Fatal(err)
	}
	if status != "failed" || finished.Before(card.DeadlineAt) || finished.After(card.DeadlineAt.Add(time.Second)) {
		t.Fatalf("late expiry: %s %s deadline %s", status, finished, card.DeadlineAt)
	}
	if sourceCount(t, path) != 0 {
		t.Fatal("worker-off queue reached source")
	}
	// The orchestrator starts worker next and checks the same URL is still untouched.
}

func TestProcessingErrors(t *testing.T) {
	if os.Getenv("PROCESSING_ERROR_TESTS") != "1" {
		t.Skip("real isolated worker required")
	}
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	for _, fixture := range []struct{ path, code string }{
		{"fail", "upstream_error"}, {"drop", "fetch_failed"}, {"empty", "article_not_found"}, {"type", "unsupported_type"},
		{"js-login", "access_restricted"}, {"js-subscription", "access_restricted"}, {"js-challenge", "challenge"},
		{"big", "html_too_large"}, {"gzip-big", "html_too_large"}, {"lying-length", "fetch_failed"},
	} {
		t.Run(fixture.path, func(t *testing.T) {
			path := "/processing/" + fixture.path + "/" + loginTestEmail()
			card := saveContent(t, api, owner, "http://source.test"+path)
			until := time.Now().Add(20 * time.Second)
			for {
				res := contentGet(t, api, owner, "/v1/materials/"+card.ID)
				res.expectStatus(t, 200)
				var result struct {
					Material struct {
						Status string `json:"status"`
						Code   string `json:"error_code"`
					}
				}
				res.decode(t, &result)
				if result.Material.Status == "error" {
					if result.Material.Code != fixture.code {
						t.Fatalf("wrong reason: %s", res.body)
					}
					break
				}
				if time.Now().After(until) {
					t.Fatalf("not terminal: %s", res.body)
				}
				time.Sleep(50 * time.Millisecond)
			}
			if sourceCount(t, path) != 1 {
				t.Fatal("source fetched more than once")
			}
		})
	}
	path := "/processing/slow/deadline-" + loginTestEmail()
	card := saveContent(t, api, owner, "http://source.test"+path)
	if card.DeadlineAt.Sub(card.CreatedAt) != deadlineBudget(t) {
		t.Fatal("unexpected stalled source deadline")
	}
	for time.Now().Before(card.DeadlineAt.Add(time.Second)) {
		time.Sleep(100 * time.Millisecond)
	}
	res := contentGet(t, api, owner, "/v1/materials/"+card.ID)
	res.expectStatus(t, 200)
	var result struct {
		Material struct {
			Status string `json:"status"`
			Code   string `json:"error_code"`
		}
	}
	res.decode(t, &result)
	if result.Material.Status != "error" || result.Material.Code != "timeout" || sourceCount(t, path) != 1 {
		t.Fatalf("stalled extraction did not end once: %s", res.body)
	}
	time.Sleep(500 * time.Millisecond)
	if sourceCount(t, path) != 1 {
		t.Fatal("timeout automatically retried")
	}
}

func TestExpiredQueueNotFetched(t *testing.T) {
	if os.Getenv("PROCESSING_ERROR_TESTS") != "1" {
		t.Skip("full isolated suite required")
	}
	db := contentDB(t)
	rows, err := db.Query(t.Context(), `SELECT m.original_url,a.status FROM materials m JOIN material_attempts a ON a.material_id=m.id WHERE m.original_url LIKE '%/processing/ok/queued-%'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		var address, status string
		if err := rows.Scan(&address, &status); err != nil {
			t.Fatal(err)
		}
		found = true
		if status != "failed" {
			t.Fatal("expired queue restarted")
		}
		path := address[len("http://source.test"):]
		if sourceCount(t, path) != 0 {
			t.Fatal("worker fetched expired queue after startup")
		}
	}
	if rows.Err() != nil || !found {
		t.Fatal("real queue deadline evidence missing", rows.Err())
	}
}
