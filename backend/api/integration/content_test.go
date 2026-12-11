//go:build integration

package integration_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func contentGet(t *testing.T, api loginTestAPI, cookie *http.Cookie, path string) loginResponse {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), "GET", api.baseURL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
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
		t.Fatal("personal response can be cached")
	}
	return loginResponse{http: res, body: data}
}
func contentDB(t *testing.T) *pgx.Conn {
	t.Helper()
	address := os.Getenv("SESSION_TEST_DATABASE_URL")
	if address == "" {
		address = "postgresql://readlater:readlater@127.0.0.1:5432/readlater?sslmode=disable"
	}
	db, err := pgx.Connect(t.Context(), address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close(t.Context()) })
	return db
}
func saveContent(t *testing.T, api loginTestAPI, cookie *http.Cookie, url string) materialCard {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"url": url})
	res, err := materialRequest(api, cookie, "POST", body, api.baseURL)
	if err != nil {
		t.Fatal(err)
	}
	res.expectStatus(t, 201)
	var result struct {
		Material materialCard `json:"material"`
	}
	res.decode(t, &result)
	return result.Material
}
func TestMaterialContent(t *testing.T) {
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	_, other := materialSession(t, api)
	card := saveContent(t, api, owner, "https://example.com/content/"+loginTestEmail())
	path := "/v1/materials/" + card.ID
	for _, suffix := range []string{"", "/content"} {
		contentGet(t, api, nil, path+suffix).expectError(t, 401, "unauthorized")
		contentGet(t, api, other, path+suffix).expectError(t, 404, "not_found")
		contentGet(t, api, owner, "/v1/materials/not-a-uuid"+suffix).expectError(t, 404, "not_found")
	}
	contentGet(t, api, owner, path).expectStatus(t, 200)
	contentGet(t, api, owner, path+"/content").expectError(t, 409, "not_ready")
	db := contentDB(t)
	if _, err := db.Exec(t.Context(), "UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1", card.ID); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "/content"} {
		contentGet(t, api, owner, path+suffix).expectError(t, 404, "not_found")
	}
}

func TestProcessing(t *testing.T) {
	if os.Getenv("PROCESSING_TESTS") != "1" {
		t.Skip("run through make test-link-processing PHASE=1 with the isolated real worker")
	}
	api := newLoginTestAPI()
	account, owner := materialSession(t, api)
	_, other := materialSession(t, api)
	db := contentDB(t)
	admin := os.Getenv("PROCESSING_SOURCE_ADMIN")
	if admin == "" {
		t.Fatal("source admin is required")
	}
	control := func(path string) {
		t.Helper()
		res, err := http.Post(admin+path, "text/plain", nil)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatal("fixture control failed")
		}
	}
	wait := func(id, status string) {
		t.Helper()
		until := time.Now().Add(20 * time.Second)
		for time.Now().Before(until) {
			var current string
			if err := db.QueryRow(t.Context(), "SELECT status FROM material_attempts WHERE material_id=$1 AND attempt_no=1", id).Scan(&current); err != nil {
				t.Fatal(err)
			}
			if current == status {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatalf("attempt %s did not become %s", id, status)
	}
	count := func(path string) int {
		t.Helper()
		res, err := http.Get(admin + "/stats")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var stats map[string]int
		if json.NewDecoder(res.Body).Decode(&stats) != nil {
			t.Fatal("invalid fixture stats")
		}
		return stats[path]
	}
	path := "/processing/ok/" + account.ID
	card := saveContent(t, api, owner, "http://source.test"+path)
	wait(card.ID, "succeeded")
	detail := contentGet(t, api, owner, "/v1/materials/"+card.ID)
	detail.expectStatus(t, 200)
	var metadata struct {
		Material struct {
			Status string `json:"status"`
		} `json:"material"`
		Copy struct {
			ID string `json:"id"`
		} `json:"copy"`
	}
	detail.decode(t, &metadata)
	if metadata.Material.Status != "ready" || metadata.Copy.ID == "" {
		t.Fatal("published metadata missing")
	}
	read := func() loginResponse {
		t.Helper()
		return contentGet(t, api, owner, "/v1/materials/"+card.ID+"/content")
	}
	original := read()
	original.expectStatus(t, 200)
	var copy struct {
		HTML string `json:"html"`
		SHA  string `json:"html_sha256"`
		ID   string `json:"id"`
	}
	original.decode(t, &copy)
	hash := sha256.Sum256([]byte(copy.HTML))
	if copy.ID != metadata.Copy.ID || copy.SHA != hex.EncodeToString(hash[:]) || !strings.Contains(copy.HTML, "Проверочная статья") || strings.Contains(copy.HTML, "<script") {
		t.Fatal("invalid published HTML")
	}
	contentGet(t, api, other, "/v1/materials/"+card.ID+"/content").expectError(t, 404, "not_found")
	if count(path) != 1 {
		t.Fatal("source must be fetched exactly once")
	}
	failedPath := "/processing/drop/" + account.ID
	failed := saveContent(t, api, owner, "http://source.test"+failedPath)
	wait(failed.ID, "failed")
	var failure struct {
		Material struct {
			Status string `json:"status"`
			Code   string `json:"error_code"`
		} `json:"material"`
	}
	contentGet(t, api, owner, "/v1/materials/"+failed.ID).decode(t, &failure)
	if failure.Material.Status != "error" || failure.Material.Code != "fetch_failed" {
		t.Fatal("source error not visible through API")
	}
	contentGet(t, api, owner, "/v1/materials/"+failed.ID+"/content").expectError(t, 409, "not_ready")
	if count(failedPath) != 1 {
		t.Fatal("failed source retried")
	}
	// A SQL fixture makes a short budget deterministic before any claim.
	var timeoutID string
	err := db.QueryRow(t.Context(), `WITH m AS (INSERT INTO materials(user_id,original_url,normalized_url) VALUES($1,$2,$2) RETURNING id) INSERT INTO material_attempts(material_id,attempt_no,deadline_at) SELECT id,1,clock_timestamp()+interval '2 seconds' FROM m RETURNING material_id::text`, account.ID, "http://source.test/processing/slow/"+account.ID).Scan(&timeoutID)
	if err != nil {
		t.Fatal(err)
	}
	wait(timeoutID, "failed")
	contentGet(t, api, owner, "/v1/materials/"+timeoutID).decode(t, &failure)
	if failure.Material.Code != "timeout" {
		t.Fatal("timeout not exposed")
	}
	for _, mutation := range []string{"stale", "deleted", "expired"} {
		heldPath := "/processing/hold/" + mutation + "-" + account.ID
		held := saveContent(t, api, owner, "http://source.test"+heldPath)
		wait(held.ID, "running")
		until := time.Now().Add(5 * time.Second)
		for count(heldPath) == 0 && time.Now().Before(until) {
			time.Sleep(25 * time.Millisecond)
		}
		if count(heldPath) != 1 {
			t.Fatal("held source not reached")
		}
		switch mutation {
		case "stale":
			_, err = db.Exec(t.Context(), "UPDATE materials SET current_attempt_no=2 WHERE id=$1", held.ID)
		case "deleted":
			var res loginResponse
			res, err = deleteRequest(api, owner, held.ID, api.baseURL)
			if err == nil {
				res.expectStatus(t, 204)
			}
		case "expired":
			_, err = db.Exec(t.Context(), "UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1", held.ID)
		}
		if err != nil {
			t.Fatal(err)
		}
		control("/release?path=" + heldPath)
		if mutation == "deleted" {
			fresh := saveContent(t, api, owner, held.OriginalURL)
			if fresh.ID == held.ID {
				t.Fatal("resave reused deleted ID")
			}
			// A second request to this held URL proves the old run finished before the copy check.
			wait(fresh.ID, "running")
			until := time.Now().Add(5 * time.Second)
			for count(heldPath) < 2 && time.Now().Before(until) {
				time.Sleep(25 * time.Millisecond)
			}
			if count(heldPath) != 2 {
				t.Fatal("resaved source not reached")
			}
			control("/release?path=" + heldPath)
			wait(fresh.ID, "succeeded")
		}
		if mutation == "deleted" {
			wait(held.ID, "cancelled")
		} else {
			wait(held.ID, "failed")
		}
		var copies int
		if err := db.QueryRow(t.Context(), "SELECT count(*) FROM material_copies WHERE material_id=$1", held.ID).Scan(&copies); err != nil || copies != 0 {
			t.Fatal("obsolete copy published", err)
		}
		if mutation == "deleted" {
			contentGet(t, api, owner, "/v1/materials/"+held.ID+"/content").expectError(t, 404, "not_found")
		}
	}
	time.Sleep(200 * time.Millisecond)
	if count(failedPath) != 1 {
		t.Fatal("automatic retry occurred")
	}
	control("/stop")
	cached := read()
	cached.expectStatus(t, 200)
	if string(cached.body) != string(original.body) {
		t.Fatal("copy changed after the actual source stopped")
	}
	if _, err := db.Exec(t.Context(), "UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1", card.ID); err != nil {
		t.Fatal(err)
	}
	contentGet(t, api, owner, "/v1/materials/"+card.ID+"/content").expectError(t, 404, "not_found")
}
