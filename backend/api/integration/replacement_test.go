//go:build integration

package integration_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
)

// Called by TestProcessing before it stops the isolated source listeners.
func checkCopyReplacement(t *testing.T, api loginTestAPI, account loginAccount, owner, other *http.Cookie, cachedHTML map[string]string, cachedImages map[string][]byte) {
	t.Helper()
	db := contentDB(t)
	type version struct {
		ID        string       `json:"id"`
		HTML      string       `json:"html"`
		Quality   string       `json:"quality"`
		AttemptNo int          `json:"attempt_no"`
		Material  materialCard `json:"material"`
	}
	for _, mode := range []string{"complete", "partial", "fetch_failed", "challenge", "access_restricted", "timeout", "deleted", "js-complete", "js-partial", "js-fetch_failed"} {
		t.Run("replacement/"+mode, func(t *testing.T) {
			kind := "images-retry"
			dynamic := strings.HasPrefix(mode, "js-")
			mode := strings.TrimPrefix(mode, "js-")
			if dynamic {
				kind = "js-images-retry"
			}
			wait := func(id string, attempt int, status string) {
				t.Helper()
				until := time.Now().Add(20 * time.Second)
				for {
					var state string
					if err := db.QueryRow(t.Context(), `SELECT status FROM material_attempts WHERE material_id=$1 AND attempt_no=$2`, id, attempt).Scan(&state); err != nil {
						t.Fatal(err)
					}
					if state == status {
						return
					}
					if time.Now().After(until) {
						t.Fatalf("attempt %s/%d: got %s, want %s", id, attempt, state, status)
					}
					time.Sleep(25 * time.Millisecond)
				}
			}
			read := func(id string) (version, loginResponse) {
				t.Helper()
				res := contentGet(t, api, owner, "/v1/materials/"+id+"/content")
				res.expectStatus(t, 200)
				var v version
				res.decode(t, &v)
				return v, res
			}
			resource := func(v version) string {
				t.Helper()
				matches := regexp.MustCompile(`<img[^>]*src="([^"]+)"`).FindAllStringSubmatch(v.HTML, -1)
				if len(matches) != 1 {
					t.Fatalf("expected one saved image: %s", v.HTML)
				}
				return strings.Replace(matches[0][1], "/api/", "/v1/", 1)
			}
			control := func(path, article string, drop bool) {
				t.Helper()
				if dynamic && strings.HasPrefix(article, "/images-") {
					article = "/js-" + strings.TrimPrefix(article, "/")
				}
				query := url.Values{"path": {path}, "article": {article}}
				if drop {
					query.Set("drop", "1")
				}
				res, err := http.Post(os.Getenv("PROCESSING_SOURCE_ADMIN")+"/release?"+query.Encode(), "text/plain", nil)
				if err != nil {
					t.Fatal(err)
				}
				defer res.Body.Close()
				if res.StatusCode != 200 {
					t.Fatal("could not release retry fixture", res.StatusCode)
				}
			}
			path := "/processing/" + kind + "/replace-" + mode + "-" + account.ID
			t.Cleanup(func() {
				// Release a held response even when an assertion fails before the normal release.
				res, err := http.Post(os.Getenv("PROCESSING_SOURCE_ADMIN")+"/release?path="+url.QueryEscape(path), "text/plain", nil)
				if err == nil {
					res.Body.Close()
				}
			})
			item := saveContent(t, api, owner, "http://source.test"+path)
			wait(item.ID, 1, "succeeded")
			before, _ := read(item.ID)
			oldURL := resource(before)
			oldImage := contentGet(t, api, owner, oldURL)
			oldImage.expectStatus(t, 200)
			if before.Quality != "partial" || before.AttemptNo != 1 {
				t.Fatal("fixture did not publish partial")
			}
			start := func(attempt int) {
				t.Helper()
				res, err := retryRequest(api, owner, item.ID, fmt.Sprintf(`{"expected_attempt_no":%d}`, attempt), api.baseURL, "application/json")
				if err != nil {
					t.Fatal(err)
				}
				res.expectStatus(t, 202)
				until := time.Now().Add(5 * time.Second)
				for sourceCount(t, path) != attempt+1 {
					if time.Now().After(until) {
						t.Fatal("retry did not reach held source")
					}
					time.Sleep(25 * time.Millisecond)
				}
			}
			start(1)
			during, _ := read(item.ID)
			if during.ID != before.ID || during.HTML != before.HTML || during.Quality != "partial" || during.Material.AttemptNo != 2 || during.Material.Status != "processing" {
				t.Fatal("retry replaced the copy before publication")
			}
			contentGet(t, api, other, oldURL).expectError(t, 404, "not_found")
			contentGet(t, api, other, "/v1/materials/"+item.ID+"/content").expectError(t, 404, "not_found")
			contentGet(t, api, owner, "/v1/materials/"+item.ID+"/resources/2-1").expectError(t, 404, "not_found")
			switch mode {
			case "deleted":
				res, err := deleteRequest(api, owner, item.ID, api.baseURL)
				if err != nil {
					t.Fatal(err)
				}
				res.expectStatus(t, 204)
				for _, suffix := range []string{"", "/content", "/resources/1-1", "/resources/2-1"} {
					contentGet(t, api, owner, "/v1/materials/"+item.ID+suffix).expectError(t, 404, "not_found")
				}
			case "timeout":
				if _, err := db.Exec(t.Context(), `UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1 AND attempt_no=2`, item.ID); err != nil {
					t.Fatal(err)
				}
				v, _ := read(item.ID)
				if v.Material.Status != "error" || v.Material.ErrorCode != "timeout" || v.ID != before.ID {
					t.Fatal("timeout did not retain the old copy")
				}
			}
			article := "/images-normal"
			if mode == "partial" {
				article = "/images-retry"
			}
			if mode == "challenge" {
				article = "/challenge"
			} else if mode == "access_restricted" {
				article = "/subscription"
			}
			control(path, article, mode == "fetch_failed")
			state := "succeeded"
			if mode == "fetch_failed" || mode == "timeout" || mode == "challenge" || mode == "access_restricted" {
				state = "failed"
			} else if mode == "deleted" {
				state = "cancelled"
			}
			wait(item.ID, 2, state)
			// The single real worker finishing a sentinel proves any late result was handled.
			sentinel := saveContent(t, api, owner, "http://source.test/processing/ok/sentinel-"+item.ID)
			wait(sentinel.ID, 1, "succeeded")
			if mode == "deleted" {
				var copies int
				if err := db.QueryRow(t.Context(), `SELECT count(*) FROM material_copies WHERE material_id=$1`, item.ID).Scan(&copies); err != nil || copies != 1 {
					t.Fatal("late result published after deletion", copies, err)
				}
				contentGet(t, api, owner, oldURL).expectError(t, 404, "not_found")
				contentGet(t, api, owner, "/v1/materials/"+item.ID+"/resources/2-1").expectError(t, 404, "not_found")
				return
			}
			after, response := read(item.ID)
			if state == "failed" {
				if after.ID != before.ID || after.HTML != before.HTML || after.Quality != "partial" || after.AttemptNo != 1 || after.Material.AttemptNo != 2 || after.Material.Status != "error" || after.Material.ErrorCode != mode {
					t.Fatalf("failed retry changed published version: %+v", after)
				}
				image := contentGet(t, api, owner, oldURL)
				image.expectStatus(t, 200)
				if !bytes.Equal(image.body, oldImage.body) {
					t.Fatal("failed retry changed the old image")
				}
				contentGet(t, api, owner, "/v1/materials/"+item.ID+"/resources/2-1").expectError(t, 404, "not_found")
			} else {
				if after.ID == before.ID || after.AttemptNo != 2 || after.Quality != mode || after.Material.Status != "ready" || after.Material.PublishedCopyID != after.ID || after.Material.PublishedAttemptNo != 2 || after.Material.Quality != mode || after.Material.ErrorCode != "" {
					t.Fatalf("copy/quality/attempt not replaced together: %+v", after)
				}
				contentGet(t, api, owner, oldURL).expectError(t, 404, "not_found")
				if mode == "partial" {
					secondURL := resource(after)
					contentGet(t, api, owner, secondURL).expectStatus(t, 200)
					start(2)
					control(path, "/images-normal", false)
					wait(item.ID, 3, "succeeded")
					after, response = read(item.ID)
					if after.AttemptNo != 3 || after.Quality != "complete" || after.Material.Status != "ready" {
						t.Fatal("second partial could not be retried")
					}
					contentGet(t, api, owner, secondURL).expectError(t, 404, "not_found")
				}
			}
			newURL := resource(after)
			contentGet(t, api, nil, newURL).expectError(t, 401, "unauthorized")
			contentGet(t, api, other, newURL).expectError(t, 404, "not_found")
			image := contentGet(t, api, owner, newURL)
			image.expectStatus(t, 200)
			cachedHTML[item.ID], cachedImages[newURL] = string(response.body), append([]byte{}, image.body...)
			var detail struct {
				Material materialCard `json:"material"`
				Copy     version      `json:"copy"`
			}
			contentGet(t, api, owner, "/v1/materials/"+item.ID).decode(t, &detail)
			var statuses struct {
				Items []materialCard `json:"items"`
			}
			statusRequest(t, api, owner, `{"ids":["`+item.ID+`"]}`, api.baseURL, "application/json").decode(t, &statuses)
			if detail.Copy.ID != after.ID || detail.Copy.Quality != after.Quality || detail.Material != after.Material || len(statuses.Items) != 1 || statuses.Items[0] != after.Material {
				t.Fatal("detail/statuses disagree with the published content")
			}
			if strings.Contains(string(response.body), "staging/") || strings.Contains(string(response.body), "diagnostics") || !json.Valid(response.body) {
				t.Fatal("internal storage/diagnostics leaked")
			}
			expectedHits := 2
			if mode == "partial" {
				expectedHits = 3
			}
			if sourceCount(t, path) != expectedHits {
				t.Fatal("retry fetched the source again")
			}
		})
	}
}
