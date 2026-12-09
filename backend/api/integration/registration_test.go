//go:build integration

package integration_test

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func TestRegistration(t *testing.T) {
	baseURL := os.Getenv("REGISTRATION_TEST_API_URL")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:8080"
	}
	registerURL := strings.TrimRight(baseURL, "/") + "/v1/auth/register"
	client := &http.Client{Timeout: 5 * time.Second}
	const validPassword = "correct horse battery staple"

	newEmail := func() string {
		return strings.ToLower(rand.Text()) + "@example.com"
	}

	type requestBody struct {
		Email    string `json:"email,omitempty"`
		Password string `json:"password,omitempty"`
	}

	encode := func(body requestBody) []byte {
		// This fixture contains only strings and can always be encoded.
		data, _ := json.Marshal(body)
		return data
	}

	send := func(t *testing.T, body []byte) (int, string, []byte) {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, registerURL, bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		res, err := client.Do(req)
		if err != nil {
			t.Fatalf("POST %s: %v", registerURL, err)
		}
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, res.Header.Get("Content-Type"), data
	}

	expect := func(t *testing.T, body []byte, wantStatus int) map[string]json.RawMessage {
		t.Helper()
		status, contentType, data := send(t, body)
		if status != wantStatus {
			t.Fatalf("HTTP status = %d, want %d; body: %s", status, wantStatus, data)
		}
		if mediaType, _, _ := mime.ParseMediaType(contentType); mediaType != "application/json" {
			t.Fatalf("Content-Type = %q, want application/json", contentType)
		}
		var result map[string]json.RawMessage
		if err := json.Unmarshal(data, &result); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		for _, field := range []string{"password", "password_hash"} {
			if _, found := result[field]; found {
				t.Errorf("response includes sensitive field %q", field)
			}
		}
		return result
	}

	create := func(t *testing.T, inputEmail, wantEmail, password string) string {
		t.Helper()
		result := expect(t, encode(requestBody{Email: inputEmail, Password: password}), http.StatusCreated)
		var id, email string
		if err := json.Unmarshal(result["id"], &id); err != nil || strings.TrimSpace(id) == "" {
			t.Fatalf("response must contain a non-empty string id, got %s", result["id"])
		}
		if err := json.Unmarshal(result["email"], &email); err != nil || email != wantEmail {
			t.Fatalf("email = %s, want %q", result["email"], wantEmail)
		}
		return id
	}

	expectError := func(t *testing.T, body []byte, wantStatus int, wantCode string) {
		t.Helper()
		result := expect(t, body, wantStatus)
		var code string
		if err := json.Unmarshal(result["code"], &code); err != nil || code != wantCode {
			t.Errorf("error code = %s, want %q", result["code"], wantCode)
		}
	}

	t.Run("creates different users with different IDs", func(t *testing.T) {
		first, second := newEmail(), newEmail()
		firstID := create(t, first, first, validPassword)
		if secondID := create(t, second, second, validPassword); secondID == firstID {
			t.Errorf("different users share id %q", firstID)
		}
	})

	t.Run("trims and lowercases email", func(t *testing.T) {
		email := newEmail()
		create(t, " "+strings.ToUpper(email)+" ", email, validPassword)
	})

	for _, tt := range []struct {
		name     string
		password string
	}{
		{"accepts eight lowercase letters", "password"},
		{"accepts eight Unicode characters", "пароль🙂🙂"},
		{"accepts eight spaces", strings.Repeat(" ", 8)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			email := newEmail()
			create(t, email, email, tt.password)
		})
	}

	for _, tt := range []struct {
		name string
		body []byte
		code string
	}{
		{"missing email", encode(requestBody{Password: validPassword}), "invalid_email"},
		{"empty email", []byte(`{"email":"","password":"a long password"}`), "invalid_email"},
		{"blank email", encode(requestBody{Email: "   ", Password: validPassword}), "invalid_email"},
		{"malformed email", encode(requestBody{Email: "not-an-email", Password: validPassword}), "invalid_email"},
		{"email with display name", encode(requestBody{Email: "Reader <" + newEmail() + ">", Password: validPassword}), "invalid_email"},
		{"missing password", encode(requestBody{Email: newEmail()}), "invalid_password"},
		{"empty password", []byte(`{"email":"empty-password@example.com","password":""}`), "invalid_password"},
		{"seven ASCII characters", encode(requestBody{Email: newEmail(), Password: "passwor"}), "invalid_password"},
		{"seven Unicode characters", encode(requestBody{Email: newEmail(), Password: "пароль🙂"}), "invalid_password"},
		{"empty body", nil, "invalid_json"},
		{"malformed JSON", []byte(`{"email":`), "invalid_json"},
		{"wrong field type", []byte(`{"email":42,"password":"a long password"}`), "invalid_json"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			expectError(t, tt.body, http.StatusBadRequest, tt.code)
		})
	}

	for _, tt := range []struct {
		name       string
		emailInput func(string) string
	}{
		{"duplicate email", func(email string) string { return email }},
		{"duplicate email after normalization", func(email string) string { return " " + strings.ToUpper(email) + " " }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			email := newEmail()
			create(t, email, email, validPassword)
			body := encode(requestBody{Email: tt.emailInput(email), Password: "a different password"})
			expectError(t, body, http.StatusConflict, "email_already_registered")
		})
	}

	t.Run("concurrent requests create exactly one user", func(t *testing.T) {
		body := encode(requestBody{Email: newEmail(), Password: validPassword})
		var statuses [2]int
		t.Run("requests", func(t *testing.T) {
			for i, name := range []string{"first", "second"} {
				t.Run(name, func(t *testing.T) {
					t.Parallel()
					statuses[i], _, _ = send(t, body)
				})
			}
		})
		if statuses != [2]int{http.StatusCreated, http.StatusConflict} &&
			statuses != [2]int{http.StatusConflict, http.StatusCreated} {
			t.Errorf("HTTP statuses = %v, want one 201 and one 409", statuses)
		}
	})
}
