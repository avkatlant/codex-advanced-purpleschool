//go:build integration

package integration_test

import (
	"encoding/json"
	"net/http"
	"os"
	"testing"
	"time"
)

func TestPrivateResources(t *testing.T) {
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	_, other := materialSession(t, api)
	card := saveContent(t, api, owner, "https://example.com/resources/"+loginTestEmail())
	path := "/v1/materials/" + card.ID + "/resources/1-1"
	contentGet(t, api, nil, path).expectError(t, 401, "unauthorized")
	contentGet(t, api, other, path).expectError(t, 404, "not_found")
	contentGet(t, api, owner, path).expectError(t, 404, "not_found")
	db := contentDB(t)
	// An accounted object without a published copy is private staging, even to its owner.
	_, err := db.Exec(t.Context(), `INSERT INTO material_resources(material_id,attempt_no,resource_id,object_key,content_type,byte_size,sha256,written_at) VALUES($1,1,'1-1','staging/'||gen_random_uuid()::text,'image/png',512,repeat('0',64),clock_timestamp())`, card.ID)
	if err != nil {
		t.Fatal(err)
	}
	contentGet(t, api, owner, path).expectError(t, 404, "not_found")
	if _, err = db.Exec(t.Context(), `UPDATE materials SET deleted_at=clock_timestamp() WHERE id=$1`, card.ID); err != nil {
		t.Fatal(err)
	}
	contentGet(t, api, owner, path).expectError(t, 404, "not_found")
	contentGet(t, api, owner, "/v1/materials/"+card.ID+"/resources/https:%2F%2Fexample.com").expectStatus(t, 404)
}

func TestProcessingStorageUnavailable(t *testing.T) {
	if os.Getenv("STORAGE_UNAVAILABLE_TESTS") != "1" {
		t.Skip("isolated compose with MinIO stopped required")
	}
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	sourcePath := "/processing/images-normal/" + loginTestEmail()
	count := func(path string) int {
		t.Helper()
		res, err := http.Get(os.Getenv("PROCESSING_SOURCE_ADMIN") + "/stats")
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var stats map[string]int
		if json.NewDecoder(res.Body).Decode(&stats) != nil {
			t.Fatal("invalid stats")
		}
		return stats[path]
	}
	before := count("/images/ok.png")
	item := saveContent(t, api, owner, "http://source.test"+sourcePath)
	db := contentDB(t)
	until := time.Now().Add(20 * time.Second)
	for {
		var status string
		if err := db.QueryRow(t.Context(), `SELECT status FROM material_attempts WHERE material_id=$1`, item.ID).Scan(&status); err != nil {
			t.Fatal(err)
		}
		if status == "failed" {
			break
		}
		if time.Now().After(until) {
			t.Fatal("storage failure did not finish attempt")
		}
		time.Sleep(50 * time.Millisecond)
	}
	var copies, written, accounted int
	if err := db.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM material_copies WHERE material_id=$1),(SELECT count(*) FROM material_resources WHERE material_id=$1 AND written_at IS NOT NULL),(SELECT count(*) FROM material_resources WHERE material_id=$1)`, item.ID).Scan(&copies, &written, &accounted); err != nil {
		t.Fatal(err)
	}
	if copies != 0 || written != 0 || accounted != 1 {
		t.Fatal("storage failure published a copy or lost accounting", copies, written, accounted)
	}
	contentGet(t, api, owner, "/v1/materials/"+item.ID+"/content").expectError(t, 409, "not_ready")
	time.Sleep(200 * time.Millisecond)
	if count(sourcePath) != 1 || count("/images/ok.png") != before+1 {
		t.Fatal("source repeated after storage failure")
	}
}
