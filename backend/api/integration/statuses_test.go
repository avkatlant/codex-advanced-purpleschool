//go:build integration

package integration_test

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestMaterialStatuses(t *testing.T) {
	api := newLoginTestAPI()
	account, owner := materialSession(t, api)
	_, other := materialSession(t, api)
	first := saveContent(t, api, owner, "https://example.com/status/"+account.ID)
	second := saveContent(t, api, owner, "https://example.com/status/second/"+account.ID)
	foreign := saveContent(t, api, other, "https://example.com/status/foreign/"+account.ID)
	db := contentDB(t)
	if _, err := db.Exec(t.Context(), "UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1", second.ID); err != nil {
		t.Fatal(err)
	}
	// Publish a known sanitized copy without starting a worker in the API-only suite.
	_, err := db.Exec(t.Context(), `WITH c AS (
	 INSERT INTO material_copies(material_id,user_id,attempt_no,title,final_url,extractor_version,html,html_sha256)
	 VALUES($1,$2,1,'Готовая статья','https://example.com/','test','<p>Text</p>','0000000000000000000000000000000000000000000000000000000000000000') RETURNING id
	) UPDATE materials SET published_copy_id=(SELECT id FROM c) WHERE id=$1`, first.ID, account.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET status='succeeded' WHERE material_id=$1", first.ID); err != nil {
		t.Fatal(err)
	}
	request := func(cookie *http.Cookie, body, origin, contentType string) loginResponse {
		t.Helper()
		return statusRequest(t, api, cookie, body, origin, contentType)
	}
	body, _ := json.Marshal(map[string]any{"ids": []string{first.ID, second.ID, foreign.ID, "00000000-0000-0000-0000-000000000000"}})
	request(nil, string(body), api.baseURL, "application/json").expectError(t, 401, "unauthorized")
	for _, origin := range []string{"", "null", "https://attacker.example"} {
		request(owner, string(body), origin, "application/json").expectError(t, 403, "invalid_origin")
	}
	request(owner, string(body), api.baseURL, "text/plain").expectError(t, 400, "invalid_json")
	for _, invalid := range []string{"null", "{}", `{"ids":null}`, `{"ids":[]}`, `{"ids":["bad"]}`, `{"ids":[null]}`, `{"ids":["` + first.ID + `","` + strings.ToUpper(first.ID) + `"]}`, `{"ids":["` + first.ID + `"]} {}`, `{"ids":["` + first.ID + `"],"padding":"` + strings.Repeat("x", 65536) + `"}`} {
		request(owner, invalid, api.baseURL, "application/json").expectStatus(t, 400)
	}
	ids := make([]string, 100)
	// Distinct IDs exercise the limit independently of duplicate validation.
	for i := range ids {
		ids[i] = "00000000-0000-0000-0000-" + strings.Repeat("0", 10) + string("0123456789abcdef"[i/16]) + string("0123456789abcdef"[i%16])
	}
	limit, _ := json.Marshal(map[string]any{"ids": ids})
	request(owner, string(limit), api.baseURL, "application/json").expectStatus(t, 200)
	ids = append(ids, first.ID)
	limit, _ = json.Marshal(map[string]any{"ids": ids})
	request(owner, string(limit), api.baseURL, "application/json").expectStatus(t, 400)
	res := request(owner, string(body), api.baseURL, "application/json")
	res.expectStatus(t, 200)
	var result struct {
		Items []struct {
			ID      string `json:"id"`
			Status  string `json:"status"`
			Attempt int    `json:"attempt_no"`
			Title   string `json:"title"`
		} `json:"items"`
		Missing []string `json:"missing_ids"`
	}
	res.decode(t, &result)
	if len(result.Items) != 1 || result.Items[0].ID != first.ID || result.Items[0].Status != "ready" || result.Items[0].Attempt != 1 || result.Items[0].Title != "Готовая статья" {
		t.Fatalf("wrong statuses: %+v", result)
	}
	if len(result.Missing) != 3 || result.Missing[0] != second.ID || result.Missing[1] != foreign.ID || result.Missing[2] != "00000000-0000-0000-0000-000000000000" {
		t.Fatalf("wrong missing IDs: %+v", result.Missing)
	}
	for _, path := range []string{"", "/" + first.ID} {
		res := contentGet(t, api, owner, "/v1/materials"+path)
		res.expectStatus(t, 200)
		if !strings.Contains(string(res.body), `"title":"Готовая статья"`) {
			t.Fatalf("title absent: %s", res.body)
		}
	}
	duplicate, err := materialRequest(api, owner, "POST", []byte(`{"url":"https://example.com/status/`+account.ID+`"}`), api.baseURL)
	if err != nil {
		t.Fatal(err)
	}
	duplicate.expectStatus(t, 200)
	if !strings.Contains(string(duplicate.body), `"title":"Готовая статья"`) {
		t.Fatal("duplicate lost title")
	}
	retry, err := retryRequest(api, owner, first.ID, `{"expected_attempt_no":1}`, api.baseURL, "application/json")
	if err != nil {
		t.Fatal(err)
	}
	retry.expectError(t, 409, "retry_conflict")
	if _, err := db.Exec(t.Context(), `UPDATE material_copies SET quality='partial', diagnostics='["teaser"]' WHERE material_id=$1`, first.ID); err != nil {
		t.Fatal(err)
	}
	started := checkConcurrentRetry(t, api, owner, first, 2)
	if _, err := db.Exec(t.Context(), `UPDATE material_attempts SET status='failed', error_code='fetch_failed', finished_at=clock_timestamp() WHERE material_id=$1 AND attempt_no=2`, first.ID); err != nil {
		t.Fatal(err)
	}
	var failed struct {
		Items []materialCard `json:"items"`
	}
	request(owner, string(body), api.baseURL, "application/json").decode(t, &failed)
	if started.PublishedCopyID == "" || started.PublishedAttemptNo != 1 || started.Quality != "partial" || len(failed.Items) != 1 {
		t.Fatal("missing published version on retry")
	}
	want := started
	want.Status, want.ErrorCode = "error", "fetch_failed"
	if failed.Items[0] != want {
		t.Fatalf("failure lost published version: %+v", failed.Items)
	}
	retry, err = retryRequest(api, owner, first.ID, `{"expected_attempt_no":1}`, api.baseURL, "application/json")
	if err != nil {
		t.Fatal(err)
	}
	retry.expectError(t, 409, "retry_conflict")

}

func statusRequest(t *testing.T, api loginTestAPI, cookie *http.Cookie, body, origin, contentType string) loginResponse {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), "POST", api.baseURL+"/v1/materials/statuses", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", contentType)
	res, err := api.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Fatal("statuses can be cached")
	}
	return loginResponse{http: res, body: data}
}
