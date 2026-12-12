//go:build integration

package integration_test

import (
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
)

func deleteRequest(api loginTestAPI, cookie *http.Cookie, id, origin string) (loginResponse, error) {
	req, err := http.NewRequest("DELETE", api.baseURL+"/v1/materials/"+id, nil)
	if err != nil {
		return loginResponse{}, err
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	req.Header.Set("Origin", origin)
	res, err := api.client.Do(req)
	if err != nil {
		return loginResponse{}, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	return loginResponse{http: res, body: data}, err
}

func TestMaterialDelete(t *testing.T) {
	api := newLoginTestAPI()
	account, owner := materialSession(t, api)
	_, other := materialSession(t, api)
	db := contentDB(t)
	request := func(t *testing.T, cookie *http.Cookie, id, origin string) loginResponse {
		t.Helper()
		res, err := deleteRequest(api, cookie, id, origin)
		if err != nil {
			t.Fatal(err)
		}
		if res.http.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("delete can be cached")
		}
		return res
	}
	for _, state := range []string{"queued", "running", "succeeded", "failed"} {
		t.Run(state, func(t *testing.T) {
			card := saveContent(t, api, owner, "https://example.com/delete/"+account.ID+"/"+state)
			if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET status=$2 WHERE material_id=$1", card.ID, state); err != nil {
				t.Fatal(err)
			}
			if state == "succeeded" {
				_, err := db.Exec(t.Context(), `WITH c AS (INSERT INTO material_copies(material_id,user_id,attempt_no,title,final_url,extractor_version,html,html_sha256) VALUES($1,$2,1,'Article','https://example.com','test','<p>Text</p>','0000000000000000000000000000000000000000000000000000000000000000') RETURNING id) UPDATE materials SET published_copy_id=(SELECT id FROM c) WHERE id=$1`, card.ID, account.ID)
				if err != nil {
					t.Fatal(err)
				}
			}
			request(t, nil, card.ID, api.baseURL).expectError(t, 401, "unauthorized")
			for _, origin := range []string{"", "null", "https://attacker.example", api.baseURL + "/path"} {
				request(t, owner, card.ID, origin).expectError(t, 403, "invalid_origin")
			}
			request(t, other, card.ID, api.baseURL).expectError(t, 404, "not_found")
			contentGet(t, api, owner, "/v1/materials/"+card.ID).expectStatus(t, 200)
			request(t, owner, card.ID, api.baseURL).expectStatus(t, 204)
			request(t, owner, card.ID, api.baseURL).expectStatus(t, 204)
			request(t, other, card.ID, api.baseURL).expectError(t, 404, "not_found")
			for _, suffix := range []string{"", "/content"} {
				contentGet(t, api, owner, "/v1/materials/"+card.ID+suffix).expectError(t, 404, "not_found")
			}
			retry, err := retryRequest(api, owner, card.ID, `{"expected_attempt_no":1}`, api.baseURL, "application/json")
			if err != nil {
				t.Fatal(err)
			}
			retry.expectError(t, 404, "not_found")
			var status string
			var deleted, finished bool
			if err := db.QueryRow(t.Context(), `SELECT a.status,m.deleted_at IS NOT NULL,a.finished_at IS NOT NULL FROM materials m JOIN material_attempts a ON a.material_id=m.id WHERE m.id=$1`, card.ID).Scan(&status, &deleted, &finished); err != nil {
				t.Fatal(err)
			}
			if !deleted || ((state == "queued" || state == "running") && (status != "cancelled" || !finished)) || ((state == "succeeded" || state == "failed") && status != state) {
				t.Fatalf("invalid deletion state: %s %v %v", status, deleted, finished)
			}
			list := contentGet(t, api, owner, "/v1/materials")
			var items struct {
				Items []materialCard `json:"items"`
			}
			list.decode(t, &items)
			for _, item := range items.Items {
				if item.ID == card.ID {
					t.Fatal("deleted item listed")
				}
			}
			req, _ := http.NewRequest("POST", api.baseURL+"/v1/materials/statuses", strings.NewReader(`{"ids":["`+card.ID+`"]}`))
			req.AddCookie(owner)
			req.Header.Set("Origin", api.baseURL)
			req.Header.Set("Content-Type", "application/json")
			res, err := api.client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			var statuses struct {
				Items   []materialCard `json:"items"`
				Missing []string       `json:"missing_ids"`
			}
			data, err := io.ReadAll(res.Body)
			res.Body.Close()
			if err != nil {
				t.Fatal(err)
			}
			response := loginResponse{http: res, body: data}
			response.expectStatus(t, 200)
			response.decode(t, &statuses)
			if len(statuses.Items) != 0 || len(statuses.Missing) != 1 || statuses.Missing[0] != card.ID {
				t.Fatal("deleted status exposed")
			}
			fresh := saveContent(t, api, owner, card.OriginalURL)
			if fresh.ID == card.ID || fresh.AttemptNo != 1 {
				t.Fatal("resave reused deleted material")
			}
		})
	}
	request(t, owner, "bad", api.baseURL).expectError(t, 400, "invalid_id")
	request(t, owner, "00000000-0000-0000-0000-000000000000", api.baseURL).expectError(t, 404, "not_found")
}

func TestMaterialDeleteRetryRace(t *testing.T) {
	api := newLoginTestAPI()
	account, owner := materialSession(t, api)
	db := contentDB(t)
	for range 5 {
		card := saveContent(t, api, owner, "https://example.com/delete-race/"+account.ID+"/"+loginTestEmail())
		if _, err := db.Exec(t.Context(), "UPDATE material_attempts SET status='failed' WHERE material_id=$1", card.ID); err != nil {
			t.Fatal(err)
		}
		var deletion, retry loginResponse
		var deleteErr, retryErr error
		var wg sync.WaitGroup
		wg.Go(func() { deletion, deleteErr = deleteRequest(api, owner, card.ID, api.baseURL) })
		wg.Go(func() {
			retry, retryErr = retryRequest(api, owner, card.ID, `{"expected_attempt_no":1}`, api.baseURL, "application/json")
		})
		wg.Wait()
		if deleteErr != nil || retryErr != nil {
			t.Fatal(deleteErr, retryErr)
		}
		deletion.expectStatus(t, 204)
		if retry.http.StatusCode != 202 {
			retry.expectError(t, 404, "not_found")
		}
		var active int
		if err := db.QueryRow(t.Context(), "SELECT count(*) FROM material_attempts WHERE material_id=$1 AND status IN ('queued','running')", card.ID).Scan(&active); err != nil || active != 0 {
			t.Fatal("active attempt after delete", active, err)
		}
		contentGet(t, api, owner, "/v1/materials/"+card.ID).expectError(t, 404, "not_found")
	}
}
