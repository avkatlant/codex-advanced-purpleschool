//go:build integration

package integration_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

func retryRequest(api loginTestAPI, cookie *http.Cookie, id, body, origin, contentType string) (loginResponse, error) {
	req, err := http.NewRequest("POST", api.baseURL+"/v1/materials/"+id+"/retry", strings.NewReader(body))
	if err != nil {
		return loginResponse{}, err
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", contentType)
	res, err := api.client.Do(req)
	if err != nil {
		return loginResponse{}, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	return loginResponse{http: res, body: data}, err
}

func TestMaterialRetry(t *testing.T) {
	api := newLoginTestAPI()
	account, owner := materialSession(t, api)
	_, other := materialSession(t, api)
	card := saveContent(t, api, owner, "https://example.com/retry/"+account.ID)
	db := contentDB(t)
	request := func(cookie *http.Cookie, id, body, origin, contentType string) loginResponse {
		t.Helper()
		res, err := retryRequest(api, cookie, id, body, origin, contentType)
		if err != nil {
			t.Fatal(err)
		}
		if res.http.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("retry response can be cached")
		}
		return res
	}
	valid := `{"expected_attempt_no":1}`
	request(nil, card.ID, valid, api.baseURL, "application/json").expectError(t, 401, "unauthorized")
	for _, origin := range []string{"", "null", "https://attacker.example", api.baseURL + "/path"} {
		request(owner, card.ID, valid, origin, "application/json").expectError(t, 403, "invalid_origin")
	}
	request(owner, card.ID, valid, api.baseURL, "text/plain").expectError(t, 400, "invalid_json")
	for _, body := range []string{"null", "{}", `{"expected_attempt_no":null}`, `{"expected_attempt_no":0}`, `{"expected_attempt_no":-1}`, `{"expected_attempt_no":1.5}`, `{"expected_attempt_no":"1"}`, `{"expected_attempt_no":2147483648}`, valid + " {}", strings.Repeat(" ", 65537)} {
		request(owner, card.ID, body, api.baseURL, "application/json").expectStatus(t, 400)
	}
	request(other, card.ID, valid, api.baseURL, "application/json").expectError(t, 404, "not_found")
	request(owner, "not-a-uuid", valid, api.baseURL, "application/json").expectStatus(t, 400)
	request(owner, "00000000-0000-0000-0000-000000000000", valid, api.baseURL, "application/json").expectError(t, 404, "not_found")
	request(owner, card.ID, valid, api.baseURL, "application/json").expectError(t, 409, "retry_conflict")
	if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET status='failed',error_code='fetch_failed',finished_at=clock_timestamp() WHERE material_id=$1", card.ID); err != nil {
		t.Fatal(err)
	}
	request(owner, card.ID, `{"expected_attempt_no":2}`, api.baseURL, "application/json").expectError(t, 409, "retry_conflict")

	checkConcurrentRetry(t, api, owner, card, 8)
	// Discard the successful response as a client with a lost response would.
	request(owner, card.ID, valid, api.baseURL, "application/json").expectError(t, 409, "retry_conflict")
	if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET status='failed' WHERE material_id=$1 AND attempt_no=2", card.ID); err != nil {
		t.Fatal(err)
	}
	request(owner, card.ID, valid, api.baseURL, "application/json").expectError(t, 409, "retry_conflict")
	request(owner, card.ID, `{"expected_attempt_no":2}`, api.baseURL, "application/json").expectStatus(t, 202)
	if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET status='succeeded' WHERE material_id=$1 AND attempt_no=3", card.ID); err != nil {
		t.Fatal(err)
	}
	request(owner, card.ID, `{"expected_attempt_no":3}`, api.baseURL, "application/json").expectError(t, 409, "retry_conflict")
	if _, err := db.Exec(t.Context(), "UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1", card.ID); err != nil {
		t.Fatal(err)
	}
	request(owner, card.ID, `{"expected_attempt_no":3}`, api.baseURL, "application/json").expectError(t, 404, "not_found")
}

func TestMaterialRetryRollback(t *testing.T) {
	api := newLoginTestAPI()
	account, owner := materialSession(t, api)
	card := saveContent(t, api, owner, "https://example.com/retry-rollback/"+account.ID)
	db := contentDB(t)
	if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET status='failed' WHERE material_id=$1", card.ID); err != nil {
		t.Fatal(err)
	}
	// Force enqueue to fail for this material only; the transaction must undo the number increment.
	if _, err := db.Exec(t.Context(), `CREATE FUNCTION reject_retry_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.material_id='`+card.ID+`'::uuid AND NEW.attempt_no>1 THEN RAISE EXCEPTION 'test enqueue failure'; END IF; RETURN NEW; END $$;
	 CREATE TRIGGER reject_retry_test BEFORE INSERT ON material_attempts FOR EACH ROW EXECUTE FUNCTION reject_retry_test()`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := db.Exec(context.Background(), "DROP TRIGGER reject_retry_test ON material_attempts; DROP FUNCTION reject_retry_test()"); err != nil {
			t.Error(err)
		}
	})
	res, err := retryRequest(api, owner, card.ID, `{"expected_attempt_no":1}`, api.baseURL, "application/json")
	if err != nil {
		t.Fatal(err)
	}
	res.expectError(t, 500, "internal_error")
	detail := contentGet(t, api, owner, "/v1/materials/"+card.ID)
	var body struct {
		Material materialCard `json:"material"`
	}
	if err := json.Unmarshal(detail.body, &body); err != nil {
		t.Fatal(err)
	}
	if body.Material.AttemptNo != 1 || body.Material.Status != "error" {
		t.Fatalf("partial retry committed: %+v", body.Material)
	}
	var count int
	if err := db.QueryRow(t.Context(), "SELECT count(*) FROM material_attempts WHERE material_id=$1", card.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("unexpected jobs %d: %v", count, err)
	}
}

func checkConcurrentRetry(t *testing.T, api loginTestAPI, owner *http.Cookie, card materialCard, clicks int) materialCard {
	t.Helper()
	db := contentDB(t)
	valid := `{"expected_attempt_no":1}`
	// Concurrent clicks share the same expected attempt; exactly one may commit.
	responses := make(chan loginResponse, clicks)
	errors := make(chan error, clicks)
	var wg sync.WaitGroup
	for range clicks {
		wg.Go(func() {
			res, err := retryRequest(api, owner, card.ID, valid, api.baseURL, "application/json")
			responses <- res
			errors <- err
		})
	}
	wg.Wait()
	close(responses)
	close(errors)
	for err := range errors {
		if err != nil {
			t.Fatal(err)
		}
	}
	accepted := 0
	var retried materialCard
	for res := range responses {
		if res.http.StatusCode == 202 {
			accepted++
			var body struct {
				Material materialCard `json:"material"`
			}
			res.decode(t, &body)
			retried = body.Material
		} else {
			res.expectError(t, 409, "retry_conflict")
		}
	}
	if accepted != 1 {
		t.Fatalf("accepted %d concurrent retries", accepted)
	}
	if retried.ID != card.ID || retried.CreatedAt != card.CreatedAt || retried.AttemptNo != 2 || retried.Status != "processing" || retried.OriginalURL != card.OriginalURL {
		t.Fatalf("retry changed identity or failed to start: %+v", retried)
	}
	var count int
	var requested, deadline time.Time
	if err := db.QueryRow(t.Context(), "SELECT count(*) FROM material_attempts WHERE material_id=$1", card.ID).Scan(&count); err != nil || count != 2 {
		t.Fatalf("attempt count %d: %v", count, err)
	}
	if err := db.QueryRow(t.Context(), "SELECT requested_at,deadline_at FROM material_attempts WHERE material_id=$1 AND attempt_no=2", card.ID).Scan(&requested, &deadline); err != nil {
		t.Fatal(err)
	}
	if deadline.Sub(requested) != 180*time.Second || !deadline.Equal(retried.DeadlineAt) || !requested.After(card.CreatedAt) {
		t.Fatal("retry did not get a fresh DB deadline")
	}
	return retried
}
