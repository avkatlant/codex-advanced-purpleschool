//go:build integration

package integration_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"io"
	"net/http"
	"os"
	"regexp"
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
	// Real extractor -> worker -> SQL -> authenticated API, with offline reads below.
	cachedHTML := map[string]string{}
	cachedImages := map[string][]byte{}
	for _, fixture := range []struct{ path, quality string }{
		{"table-24", "complete"}, {"table-25", "complete"}, {"table-200", "complete"},
		{"bare-table-24", "complete"}, {"bare-table-25", "complete"},
		{"images-normal", "complete"}, {"images-lazy", "complete"}, {"images-srcset", "complete"}, {"images-picture", "complete"}, {"images-combined", "complete"}, {"images-all", "complete"}, {"images-missing", "partial"},
		{"images-div-normal", "complete"}, {"images-div-lazy", "complete"}, {"images-div-srcset", "complete"}, {"images-div-picture", "complete"}, {"images-div-combined", "complete"}, {"images-div-missing", "partial"}, {"images-div-loss", "partial"},
		{"js-images-normal", "complete"}, {"js-images-lazy", "complete"}, {"js-images-srcset", "complete"}, {"js-images-picture", "complete"}, {"js-images-combined", "complete"}, {"js-images-formatted", "complete"}, {"js-images-loss", "partial"}, {"js-images-large", "partial"},
		{"js-delayed", "complete"}, {"short", "complete"}, {"teaser", "partial"}, {"partial", "partial"}, {"loss", "partial"},
	} {
		t.Run(fixture.path, func(t *testing.T) {
			item := saveContent(t, api, owner, "http://source.test/processing/"+fixture.path+"/"+account.ID)
			wait(item.ID, "succeeded")
			var content struct {
				HTML    string `json:"html"`
				Quality string `json:"quality"`
				SHA     string `json:"html_sha256"`
			}
			response := contentGet(t, api, owner, "/v1/materials/"+item.ID+"/content")
			response.expectStatus(t, 200)
			response.decode(t, &content)
			hash := sha256.Sum256([]byte(content.HTML))
			if content.Quality != fixture.quality || content.SHA != hex.EncodeToString(hash[:]) || strings.Contains(string(response.body), "diagnostics") {
				t.Fatal("invalid quality/checksum or leaked diagnostics")
			}
			if fixture.path == "js-delayed" && (!strings.Contains(content.HTML, "СТАБИЛЬНЫЙ_ФИНАЛ") || strings.Contains(content.HTML, "<script") || sourceCount(t, "/processing/js-delayed/"+account.ID) != 1) {
				t.Fatal("dynamic text lost or document fetched again")
			}
			if strings.Contains(fixture.path, "table-") && (!strings.Contains(content.HTML, "<thead>") || !strings.Contains(content.HTML, "<td>9000</td><td>8000</td>") || strings.Contains(content.HTML, "ПОСТОРОННЯЯ_ТАБЛИЦА")) {
				t.Fatal("table structure lost")
			}
			var detail struct {
				Material struct {
					Quality string `json:"quality"`
					Status  string `json:"status"`
				} `json:"material"`
			}
			contentGet(t, api, owner, "/v1/materials/"+item.ID).decode(t, &detail)
			if detail.Material.Quality != fixture.quality || detail.Material.Status != "ready" {
				t.Fatal("card quality missing")
			}
			contentGet(t, api, other, "/v1/materials/"+item.ID+"/content").expectError(t, 404, "not_found")
			var list struct {
				Items []struct {
					ID      string `json:"id"`
					Quality string `json:"quality"`
				} `json:"items"`
			}
			contentGet(t, api, owner, "/v1/materials").decode(t, &list)
			found := false
			for _, card := range list.Items {
				if card.ID == item.ID {
					found = card.Quality == fixture.quality
				}
			}
			if !found {
				t.Fatal("list quality missing")
			}
			req, err := http.NewRequestWithContext(t.Context(), "POST", api.baseURL+"/v1/materials/statuses", strings.NewReader(`{"ids":["`+item.ID+`"]}`))
			if err != nil {
				t.Fatal(err)
			}
			req.AddCookie(owner)
			req.Header.Set("Origin", api.baseURL)
			req.Header.Set("Content-Type", "application/json")
			statusResponse, err := api.client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			if statusResponse.StatusCode != 200 {
				t.Fatal("statuses failed")
			}
			var statuses struct {
				Items []struct {
					Quality string `json:"quality"`
				} `json:"items"`
			}
			err = json.NewDecoder(statusResponse.Body).Decode(&statuses)
			statusResponse.Body.Close()
			if err != nil || len(statuses.Items) != 1 || statuses.Items[0].Quality != fixture.quality {
				t.Fatal("status quality missing")
			}
			for _, mutation := range []string{`quality='unknown'`, `quality='partial',diagnostics='[]'`, `quality='complete',diagnostics='["teaser"]'`, `quality='partial',diagnostics='["secret"]'`, `quality='partial',diagnostics='["teaser","teaser"]'`} {
				if _, err := db.Exec(t.Context(), "UPDATE material_copies SET "+mutation+" WHERE material_id=$1", item.ID); err == nil {
					t.Fatal("invalid quality accepted", mutation)
				}
			}
			if strings.HasPrefix(fixture.path, "images-") || strings.HasPrefix(fixture.path, "js-images-") {
				if strings.Contains(content.HTML, "srcset") || strings.Contains(content.HTML, "data-src") || strings.Contains(content.HTML, `src="http`) || !strings.Contains(content.HTML, "Подпись иллюстрации") {
					t.Fatal("unsafe or lost illustration")
				}
				sources := regexp.MustCompile(`<img[^>]*src="([^"]+)"`).FindAllStringSubmatch(content.HTML, -1)
				expected := 1
				if fixture.path == "images-all" {
					expected = 4
				}
				if fixture.path == "js-images-large" || fixture.path == "images-missing" || fixture.path == "images-div-missing" {
					expected = 0
				}
				if len(sources) != expected {
					t.Fatal("illustration count", len(sources), fixture.path)
				}
				if expected > 0 && !strings.Contains(content.HTML, `alt="Описание"`) {
					t.Fatal("image alt lost", fixture.path)
				}
				for _, source := range sources {
					path := strings.Replace(source[1], "/api/", "/v1/", 1)
					contentGet(t, api, nil, path).expectError(t, 401, "unauthorized")
					contentGet(t, api, other, path).expectError(t, 404, "not_found")
					image := contentGet(t, api, owner, path)
					image.expectStatus(t, 200)
					if len(image.body) != 512 || image.http.Header.Get("Content-Type") != "image/png" || image.http.Header.Get("X-Content-Type-Options") != "nosniff" {
						t.Fatal("invalid image response")
					}
					if (fixture.path == "js-images-formatted" || fixture.path == "js-images-lazy" || fixture.path == "js-images-srcset" || fixture.path == "js-images-picture" || fixture.path == "js-images-combined") && image.body[511] != 3 {
						t.Fatal("wrong image candidate saved", fixture.path)
					}
					if strings.Contains(string(image.body), "staging/") {
						t.Fatal("internal key leaked")
					}
					cachedImages[path] = append([]byte{}, image.body...)
				}
			}
			cachedHTML[item.ID] = string(response.body)
		})
	}
	for fixture, code := range map[string]string{
		"login": "access_restricted", "subscription": "access_restricted", "challenge": "challenge",
		"home": "article_not_found", "catalog": "article_not_found", "publications": "article_not_found",
	} {
		item := saveContent(t, api, owner, "http://source.test/processing/"+fixture+"/"+account.ID)
		wait(item.ID, "failed")
		contentGet(t, api, owner, "/v1/materials/"+item.ID+"/content").expectError(t, 409, "not_ready")
		var detail struct{ Material materialCard }
		contentGet(t, api, owner, "/v1/materials/"+item.ID).decode(t, &detail)
		if detail.Material.ErrorCode != code || detail.Material.Status != "error" || detail.Material.PublishedCopyID != "" {
			t.Fatal("wrong non-article failure", fixture, detail.Material)
		}
		for _, response := range []loginResponse{
			contentGet(t, api, owner, "/v1/materials"),
			statusRequest(t, api, owner, `{"ids":["`+item.ID+`"]}`, api.baseURL, "application/json"),
		} {
			var cards struct{ Items []materialCard }
			response.decode(t, &cards)
			if len(cards.Items) == 0 || cards.Items[0] != detail.Material || strings.Contains(string(response.body), "diagnostics") {
				t.Fatal("wrong public failure card", fixture)
			}
		}
	}
	// The second fetch stays open until the owner has read the first version.
	retryPath := "/processing/images-retry/" + account.ID
	partial := saveContent(t, api, owner, "http://source.test"+retryPath)
	wait(partial.ID, "succeeded")
	newer := saveContent(t, api, owner, "http://source.test/processing/ok/newer-"+account.ID)
	wait(newer.ID, "succeeded")
	type version struct {
		ID        string       `json:"id"`
		HTML      string       `json:"html"`
		Quality   string       `json:"quality"`
		AttemptNo int          `json:"attempt_no"`
		Material  materialCard `json:"material"`
	}
	readVersion := func() version {
		res := contentGet(t, api, owner, "/v1/materials/"+partial.ID+"/content")
		res.expectStatus(t, 200)
		var v version
		res.decode(t, &v)
		return v
	}
	before := readVersion()
	src := regexp.MustCompile(`<img[^>]*src="([^"]+)"`).FindStringSubmatch(before.HTML)
	if len(src) != 2 || before.ID == "" || before.Quality != "partial" || before.AttemptNo != 1 {
		t.Fatal("expected partial copy with a saved image")
	}
	resource := strings.Replace(src[1], "/api/", "/v1/", 1)
	image := contentGet(t, api, owner, resource)
	image.expectStatus(t, 200)
	retry := func(cookie *http.Cookie, origin, body string) loginResponse {
		res, err := retryRequest(api, cookie, partial.ID, body, origin, "application/json")
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	first := `{"expected_attempt_no":1}`
	retry(nil, api.baseURL, first).expectError(t, 401, "unauthorized")
	retry(other, api.baseURL, first).expectError(t, 404, "not_found")
	retry(owner, "https://attacker.example", first).expectError(t, 403, "invalid_origin")
	started := checkConcurrentRetry(t, api, owner, partial, 2)
	until := time.Now().Add(5 * time.Second)
	for count(retryPath) < 2 && time.Now().Before(until) {
		time.Sleep(25 * time.Millisecond)
	}
	if count(retryPath) != 2 {
		t.Fatal("second fetch not held")
	}
	retry(owner, api.baseURL, first).expectError(t, 409, "retry_conflict")
	retry(owner, api.baseURL, `{"expected_attempt_no":2}`).expectError(t, 409, "retry_conflict")
	hits := count("/images/ok.png")
	var list, statuses struct {
		Items []materialCard `json:"items"`
	}
	contentGet(t, api, owner, "/v1/materials").decode(t, &list)
	statusRequest(t, api, owner, `{"ids":["`+partial.ID+`"]}`, api.baseURL, "application/json").decode(t, &statuses)
	during := readVersion()
	if started.PublishedCopyID != before.ID || started.PublishedAttemptNo != 1 || started.Quality != "partial" || started.ErrorCode != "" ||
		len(list.Items) < 2 || list.Items[0].ID != newer.ID || list.Items[1] != started ||
		len(statuses.Items) != 1 || statuses.Items[0] != started || during.Material != started ||
		during.ID != before.ID || during.HTML != before.HTML || during.AttemptNo != 1 || during.Quality != "partial" {
		t.Fatal("retry lost position, copy or attempt metadata")
	}
	contentGet(t, api, other, resource).expectError(t, 404, "not_found")
	contentGet(t, api, other, "/v1/materials/"+partial.ID+"/content").expectError(t, 404, "not_found")
	again := contentGet(t, api, owner, resource)
	again.expectStatus(t, 200)
	if !bytes.Equal(again.body, image.body) || count(retryPath) != 2 || count("/images/ok.png") != hits {
		t.Fatal("reading during retry changed the image or contacted the source")
	}
	control("/release?path=" + retryPath)
	checkCopyReplacement(t, api, account, owner, other, cachedHTML, cachedImages)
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
	for imagePath := range cachedImages {
		parts := strings.Split(imagePath, "/")
		itemID := parts[3]
		if _, err := db.Exec(t.Context(), `UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1`, itemID); err != nil {
			t.Fatal(err)
		}
		contentGet(t, api, owner, imagePath).expectError(t, 404, "not_found")
		// Keep the remaining fixtures for offline verification.
		delete(cachedHTML, itemID)
		for path := range cachedImages {
			if strings.Contains(path, "/"+itemID+"/") {
				delete(cachedImages, path)
			}
		}
		break
	}
	control("/stop")
	for path, expected := range cachedImages {
		image := contentGet(t, api, owner, path)
		image.expectStatus(t, 200)
		if !bytes.Equal(image.body, expected) {
			t.Fatal("image depends on stopped source")
		}
	}
	for id, expected := range cachedHTML {
		response := contentGet(t, api, owner, "/v1/materials/"+id+"/content")
		response.expectStatus(t, 200)
		if string(response.body) != expected {
			t.Fatal("formatted copy depends on original")
		}
	}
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
