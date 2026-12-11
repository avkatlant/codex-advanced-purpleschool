//go:build integration

package integration_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"
	"time"
)

func TestExpiredMaterials(t *testing.T) {
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	db := contentDB(t)
	for _, state := range []string{"queued", "running"} {
		for _, endpoint := range []string{"list", "statuses", "detail", "duplicate", "content"} {
			t.Run(state+"/"+endpoint, func(t *testing.T) {
				url := "https://example.com/expiry/" + loginTestEmail()
				card := saveContent(t, api, owner, url)
				_, err := db.Exec(t.Context(), `UPDATE material_attempts SET status=$2,deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1`, card.ID, state)
				if err != nil {
					t.Fatal(err)
				}
				var response loginResponse
				switch endpoint {
				case "list":
					response = contentGet(t, api, owner, "/v1/materials")
				case "statuses":
					response, err = materialRequestPath(api, owner, "/v1/materials/statuses", []byte(fmt.Sprintf(`{"ids":["%s"]}`, card.ID)))
				case "detail":
					response = contentGet(t, api, owner, "/v1/materials/"+card.ID)
				case "content":
					response = contentGet(t, api, owner, "/v1/materials/"+card.ID+"/content")
				case "duplicate":
					body, _ := json.Marshal(map[string]string{"url": url})
					response, err = materialRequest(api, owner, "POST", body, api.baseURL)
				}
				if err != nil {
					t.Fatal(err)
				}
				if endpoint == "content" {
					response.expectError(t, 409, "not_ready")
				} else {
					response.expectStatus(t, 200)
				}
				var status, code string
				var finished bool
				err = db.QueryRow(t.Context(), `SELECT status,COALESCE(error_code,''),finished_at IS NOT NULL FROM material_attempts WHERE material_id=$1`, card.ID).Scan(&status, &code, &finished)
				if err != nil || status != "failed" || code != "timeout" || !finished {
					t.Fatalf("deadline not finalized: %s %s %v %v", status, code, finished, err)
				}
			})
		}
	}
}

func TestExpiredMaterialsPeriodic(t *testing.T) {
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	card := saveContent(t, api, owner, "https://example.com/periodic/"+loginTestEmail())
	db := contentDB(t)
	if _, err := db.Exec(t.Context(), `UPDATE material_attempts SET deadline_at=clock_timestamp()-interval '1 second' WHERE material_id=$1`, card.ID); err != nil {
		t.Fatal(err)
	}
	until := time.Now().Add(4 * time.Second)
	for time.Now().Before(until) {
		var status string
		if err := db.QueryRow(t.Context(), `SELECT status FROM material_attempts WHERE material_id=$1`, card.ID).Scan(&status); err != nil {
			t.Fatal(err)
		}
		if status == "failed" {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("API did not expire an attempt without a client request or worker")
}

func materialRequestPath(api loginTestAPI, cookie *http.Cookie, path string, body []byte) (loginResponse, error) {
	req, err := http.NewRequest("POST", api.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return loginResponse{}, err
	}
	req.AddCookie(cookie)
	req.Header.Set("Origin", api.baseURL)
	req.Header.Set("Content-Type", "application/json")
	res, err := api.client.Do(req)
	if err != nil {
		return loginResponse{}, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	return loginResponse{http: res, body: data}, err
}

func TestExpiryDatabaseFailure(t *testing.T) {
	api := newLoginTestAPI()
	_, owner := materialSession(t, api)
	card := saveContent(t, api, owner, "https://example.com/db-failure/"+loginTestEmail())
	db := contentDB(t)
	// The trigger fails only this fixture's transition, leaving session lookup available.
	_, err := db.Exec(t.Context(), fmt.Sprintf(`CREATE FUNCTION test_expiry_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'PRIVATE DATABASE FAILURE'; END $$;
 CREATE TRIGGER test_expiry_failure BEFORE UPDATE ON material_attempts FOR EACH ROW WHEN (OLD.material_id='%s'::uuid) EXECUTE FUNCTION test_expiry_failure();`, card.ID))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(context.Background(), `DROP TRIGGER test_expiry_failure ON material_attempts; DROP FUNCTION test_expiry_failure()`)
	})
	// Inserting an expired fixture avoids invoking its UPDATE trigger during setup.
	if _, err := db.Exec(t.Context(), `DELETE FROM material_attempts WHERE material_id=$1`, card.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(t.Context(), `INSERT INTO material_attempts(material_id,attempt_no,deadline_at) VALUES($1,1,clock_timestamp()-interval '1 second')`, card.ID); err != nil {
		t.Fatal(err)
	}
	res := contentGet(t, api, owner, "/v1/materials")
	res.expectError(t, 500, "internal_error")
	if bytes.Contains(res.body, []byte("PRIVATE")) {
		t.Fatal("database details leaked")
	}
}
