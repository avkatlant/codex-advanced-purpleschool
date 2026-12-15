//go:build integration

package integration_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

type materialCard struct {
	PublishedCopyID    string    `json:"published_copy_id"`
	PublishedAttemptNo int       `json:"published_attempt_no"`
	Quality            string    `json:"quality"`
	ErrorCode          string    `json:"error_code"`
	ID                 string    `json:"id"`
	OriginalURL        string    `json:"original_url"`
	CreatedAt          time.Time `json:"created_at"`
	AttemptNo          int       `json:"attempt_no"`
	Status             string    `json:"status"`
	DeadlineAt         time.Time `json:"deadline_at"`
}

func materialSession(t *testing.T, api loginTestAPI) (loginAccount, *http.Cookie) {
	t.Helper()
	account := api.register(t, "Materials-Test-Pass")
	response := api.post(t, loginPath, loginBody(t, account.Email, "Materials-Test-Pass"))
	response.expectStatus(t, 200)
	for _, cookie := range response.http.Cookies() {
		if cookie.Name == "session" {
			return account, cookie
		}
	}
	t.Fatal("missing session")
	return account, nil
}

func materialRequest(api loginTestAPI, cookie *http.Cookie, method string, body []byte, origin string) (loginResponse, error) {
	req, err := http.NewRequest(method, api.baseURL+"/v1/materials", bytes.NewReader(body))
	if err != nil {
		return loginResponse{}, err
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", "application/json")
	resp, err := api.client.Do(req)
	if err != nil {
		return loginResponse{}, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	return loginResponse{http: resp, body: data}, err
}

func TestMaterials(t *testing.T) {
	api := newLoginTestAPI()
	account, cookie := materialSession(t, api)
	_, otherCookie := materialSession(t, api)
	request := func(cookie *http.Cookie, method, body, origin string) loginResponse {
		t.Helper()
		response, err := materialRequest(api, cookie, method, []byte(body), origin)
		if err != nil {
			t.Fatal(err)
		}
		if response.http.Header.Get("Cache-Control") != "no-store" {
			t.Error("material responses must not be cached")
		}
		return response
	}
	for _, method := range []string{"GET", "POST"} {
		request(nil, method, `{}`, api.baseURL).expectError(t, 401, "unauthorized")
		request(&http.Cookie{Name: "session", Value: "forged"}, method, `{}`, api.baseURL).expectError(t, 401, "unauthorized")
	}
	for _, origin := range []string{"", "null", "https://attacker.example", api.baseURL + "/path"} {
		request(cookie, "POST", `{"url":"https://example.com"}`, origin).expectError(t, 403, "invalid_origin")
	}
	for _, body := range []string{`null`, `{}`, `{"url":12}`, `{"url":"relative"}`, `{"url":"ftp://example.com/a"}`, `{"url":"https://user:pass@example.com/a"}`, `{"url":"https://example.com:8080/a"}`, `{"url":"https://example.com:65536/a"}`, `{"url":"https://example.com/a?bad=%xx"}`} {
		response := request(cookie, "POST", body, api.baseURL)
		response.expectStatus(t, 400)
		response.expectJSON(t, 400)
	}
	request(cookie, "POST", strings.Repeat(" ", 65537), api.baseURL).expectError(t, 400, "invalid_json")
	initial := request(cookie, "GET", "", api.baseURL)
	initial.expectStatus(t, 200)
	var listing struct {
		Items []materialCard `json:"items"`
	}
	initial.decode(t, &listing)
	if listing.Items == nil || len(listing.Items) != 0 {
		t.Fatal("new owner must have an empty JSON array")
	}

	url := "http://EXAMPLE.com/" + account.ID + "?utm_source=x&keep=1#part"
	body, _ := json.Marshal(map[string]string{"url": "  " + url + "  ", "user_id": "ignored"})
	response := request(cookie, "POST", string(body), api.baseURL)
	response.expectStatus(t, 201)
	var saved struct {
		Material materialCard `json:"material"`
		Code     string       `json:"code"`
	}
	response.decode(t, &saved)
	card := saved.Material
	if card.ID == "" || card.OriginalURL != url || card.Status != "processing" || card.AttemptNo != 1 || card.CreatedAt.IsZero() || card.DeadlineAt.Sub(card.CreatedAt) != 180*time.Second {
		t.Fatalf("unexpected saved card: %+v", card)
	}
	response = request(cookie, "POST", `{"url":"https://example.com/`+account.ID+`?keep=1"}`, api.baseURL)
	response.expectStatus(t, 200)
	response.decode(t, &saved)
	if saved.Code != "already_saved" || saved.Material != card {
		t.Error("duplicate must return unchanged existing card")
	}
	request(otherCookie, "GET", "", api.baseURL).decode(t, &listing)
	if len(listing.Items) != 0 {
		t.Error("another owner must not see the saved card")
	}
	request(otherCookie, "POST", string(body), api.baseURL).expectStatus(t, 201)

	databaseURL := os.Getenv("SESSION_TEST_DATABASE_URL")
	if databaseURL == "" {
		databaseURL = "postgresql://readlater:readlater@127.0.0.1:5432/readlater?sslmode=disable"
	}
	db, err := pgx.Connect(t.Context(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(t.Context())
	var normalized, status string
	var attemptNo int
	var requested, deadline time.Time
	err = db.QueryRow(t.Context(), `SELECT m.normalized_url, a.attempt_no, a.status, a.requested_at, a.deadline_at FROM materials m JOIN material_attempts a ON a.material_id=m.id WHERE m.id=$1 AND m.user_id=$2`, card.ID, account.ID).Scan(&normalized, &attemptNo, &status, &requested, &deadline)
	if err != nil {
		t.Fatal(err)
	}
	if normalized != "https://example.com/"+account.ID+"?keep=1" || status != "queued" || attemptNo != 1 || deadline.Sub(requested) != 180*time.Second {
		t.Error("saved material must have its normalized key and one queued attempt with a DB deadline")
	}

	t.Run("concurrent saves and lost successful response", func(t *testing.T) {
		concurrentURL := "https://example.com/concurrent/" + account.ID
		payload, _ := json.Marshal(map[string]string{"url": concurrentURL})
		type result struct {
			response loginResponse
			err      error
		}
		results := make(chan result, 8)
		for range 8 {
			go func() {
				response, err := materialRequest(api, cookie, "POST", payload, api.baseURL)
				results <- result{response, err}
			}()
		}
		created := 0
		id := ""
		for range 8 {
			r := <-results
			if r.err != nil {
				t.Fatal(r.err)
			}
			if r.response.http.StatusCode == 201 {
				created++
			} else {
				r.response.expectStatus(t, 200)
			}
			var value struct {
				Material materialCard `json:"material"`
			}
			r.response.decode(t, &value)
			if id == "" {
				id = value.Material.ID
			}
			if id == "" || id != value.Material.ID {
				t.Error("concurrent responses must refer to one card")
			}
		}
		if created != 1 {
			t.Errorf("created %d cards, want 1", created)
		}
		var count int
		if err := db.QueryRow(t.Context(), "SELECT count(*) FROM material_attempts WHERE material_id=$1", id).Scan(&count); err != nil || count != 1 {
			t.Fatal("concurrent saves must queue exactly one attempt", err)
		}
		request(cookie, "POST", string(payload), api.baseURL).expectStatus(t, 200)
	})

	t.Run("failed attempt insertion rolls back material", func(t *testing.T) {
		name := "reject_attempt_" + strings.ReplaceAll(account.ID, "-", "")
		if _, err := db.Exec(t.Context(), fmt.Sprintf(`CREATE FUNCTION %s() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF (SELECT normalized_url FROM materials WHERE id=NEW.material_id) = 'https://example.com/atomic/%s' THEN RAISE EXCEPTION 'test insert failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER %s BEFORE INSERT ON material_attempts FOR EACH ROW EXECUTE FUNCTION %s()`, name, account.ID, name, name)); err != nil {
			t.Fatal(err)
		}
		defer db.Exec(t.Context(), fmt.Sprintf("DROP TRIGGER %s ON material_attempts; DROP FUNCTION %s()", name, name))
		request(cookie, "POST", `{"url":"https://example.com/atomic/`+account.ID+`"}`, api.baseURL).expectError(t, 500, "internal_error")
		var count int
		if err := db.QueryRow(t.Context(), "SELECT count(*) FROM materials WHERE normalized_url=$1", "https://example.com/atomic/"+account.ID).Scan(&count); err != nil || count != 0 {
			t.Fatal("failed transaction left a card", err)
		}
	})

	for i := 0; i < 22; i++ {
		request(cookie, "POST", fmt.Sprintf(`{"url":"https://example.com/%s/%d"}`, account.ID, i), api.baseURL).expectStatus(t, 201)
	}
	request(cookie, "GET", "", api.baseURL).decode(t, &listing)
	if len(listing.Items) != 20 {
		t.Fatalf("got %d items, want 20", len(listing.Items))
	}
	for i := 1; i < len(listing.Items); i++ {
		a, b := listing.Items[i-1], listing.Items[i]
		if a.CreatedAt.Before(b.CreatedAt) || (a.CreatedAt.Equal(b.CreatedAt) && a.ID < b.ID) {
			t.Error("list order must be created_at DESC, id DESC")
		}
	}
}
