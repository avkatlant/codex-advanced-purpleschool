//go:build integration

package integration_test

import (
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestCurrentSession(t *testing.T) {
	api := newLoginTestAPI()
	const password = "Session-Test-Pass"
	first := api.register(t, password)
	second := api.register(t, password)
	login := api.post(t, loginPath, loginBody(t, first.Email, password))
	login.expectStatus(t, http.StatusOK)
	var token string
	for _, cookie := range login.http.Cookies() {
		if cookie.Name == "session" {
			token = cookie.Value
		}
	}
	if token == "" {
		t.Fatal("login did not issue a session")
	}

	get := func(cookie string) loginResponse {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet,
			api.baseURL+"/v1/me?user_id="+second.ID, strings.NewReader(`{"user_id":"`+second.ID+`"}`))
		if err != nil {
			t.Fatal(err)
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: "session", Value: cookie})
		}
		resp, err := api.client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if resp.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("session responses must use Cache-Control: no-store")
		}
		return loginResponse{http: resp, body: data}
	}

	t.Run("returns only the authenticated user", func(t *testing.T) {
		response := get(token)
		body := response.expectJSON(t, http.StatusOK)
		var user loginAccount
		response.decode(t, &user)
		if user != first || len(body) != 2 {
			t.Error("session must return its owner, ignoring a submitted user_id")
		}
		response.expectNoSession(t)
	})
	for _, cookie := range []string{"", "malformed!", base64.RawURLEncoding.EncodeToString(make([]byte, 32)), token[:len(token)-1]} {
		t.Run("rejects missing invalid or unknown token", func(t *testing.T) {
			get(cookie).expectError(t, http.StatusUnauthorized, "unauthorized")
		})
	}

	databaseURL := os.Getenv("SESSION_TEST_DATABASE_URL")
	if databaseURL == "" {
		databaseURL = "postgresql://readlater:readlater@127.0.0.1:5432/readlater?sslmode=disable"
	}
	db, err := pgx.Connect(t.Context(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(t.Context())
	rawToken, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.Sum256(rawToken)
	var storedOwner string
	if err := db.QueryRow(t.Context(), "SELECT user_id::text FROM user_sessions WHERE token_hash = $1", hash[:]).Scan(&storedOwner); err != nil || storedOwner != first.ID {
		t.Fatal("session must be stored as SHA-256 of the opaque token bytes")
	}
	if _, err := db.Exec(t.Context(), "UPDATE user_sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", hash[:]); err != nil {
		t.Fatal(err)
	}
	t.Run("rejects expired session despite present cookie", func(t *testing.T) {
		get(token).expectError(t, http.StatusUnauthorized, "unauthorized")
	})
}
