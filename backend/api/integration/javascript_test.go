//go:build integration

package integration_test

import (
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

// A real 180-second attempt spends most of its budget behind another source request.
func TestJavascriptDeadline(t *testing.T) {
	if os.Getenv("JAVASCRIPT_DEADLINE_TESTS") != "1" {
		t.Skip("phase 3 real worker stack required")
	}
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	control := func(path string) {
		t.Helper()
		res, err := http.Post(os.Getenv("PROCESSING_SOURCE_ADMIN")+path, "text/plain", nil)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("source control failed: %s", path)
		}
	}
	db := contentDB(t)
	held := "/processing/hold/js-deadline-" + loginTestEmail()
	saveContent(t, api, owner, "http://source.test"+held)
	until := time.Now().Add(10 * time.Second)
	for sourceCount(t, held) != 1 {
		if time.Now().After(until) {
			t.Fatal("holder never started")
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Cleanup(func() {
		res, err := http.Post(os.Getenv("PROCESSING_SOURCE_ADMIN")+"/release?path="+url.QueryEscape(held)+"&drop=1", "text/plain", nil)
		if err == nil {
			res.Body.Close()
		}
	})
	path := "/processing/js-forever/deadline-" + loginTestEmail()
	card := saveContent(t, api, owner, "http://source.test"+path)
	if card.DeadlineAt.Sub(card.CreatedAt) != 180*time.Second {
		t.Fatal("attempt deadline must include queue time")
	}
	for time.Now().Before(card.DeadlineAt.Add(-15 * time.Second)) {
		time.Sleep(100 * time.Millisecond)
	}
	if sourceCount(t, path) != 0 {
		t.Fatal("queued source was fetched early")
	}
	beforeScript := sourceCount(t, "/javascript.js")
	control("/release?path=" + url.QueryEscape(held))
	// The browser has fifteen seconds left, not a fresh 30- or 180-second budget.
	for time.Now().Before(card.DeadlineAt.Add(time.Second)) {
		time.Sleep(50 * time.Millisecond)
	}
	var status, code string
	var finished time.Time
	if err := db.QueryRow(t.Context(), `SELECT status,error_code,finished_at FROM material_attempts WHERE material_id=$1 AND attempt_no=1`, card.ID).Scan(&status, &code, &finished); err != nil {
		t.Fatal(err)
	}
	if status != "failed" || code != "timeout" || finished.After(card.DeadlineAt.Add(time.Second)) || finished.Before(card.DeadlineAt.Add(-time.Second)) {
		t.Fatalf("deadline lost: %s %s %s", status, code, finished)
	}
	contentGet(t, api, owner, "/v1/materials/"+card.ID+"/content").expectError(t, 409, "not_ready")
	if sourceCount(t, path) != 1 {
		t.Fatal("shell was retried or never loaded")
	}
	if sourceCount(t, "/javascript.js") != beforeScript+1 {
		t.Fatal("queued shell never entered Chromium exactly once")
	}
	var copies int
	if err := db.QueryRow(t.Context(), `SELECT count(*) FROM material_copies WHERE material_id=$1`, card.ID).Scan(&copies); err != nil {
		t.Fatal(err)
	}
	if copies != 0 {
		t.Fatal("late copy published")
	}
	control("/recover?path=" + url.QueryEscape(path))
	retry, err := retryRequest(api, owner, card.ID, `{"expected_attempt_no":1}`, api.baseURL, "application/json")
	if err != nil {
		t.Fatal(err)
	}
	retry.expectStatus(t, 202)
	until = time.Now().Add(15 * time.Second)
	for {
		read := contentGet(t, api, owner, "/v1/materials/"+card.ID+"/content")
		if read.http.StatusCode == 200 {
			if !strings.Contains(string(read.body), "ПУНКТ_СТАТЬИ") {
				t.Fatal("recovery lost text")
			}
			break
		}
		if time.Now().After(until) {
			t.Fatal("retry did not publish")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if sourceCount(t, path) != 2 {
		t.Fatal("manual retry did not fetch exactly once")
	}
}
