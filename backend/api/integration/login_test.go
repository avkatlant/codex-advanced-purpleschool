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
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	loginPath    = "/v1/auth/login"
	loginMaxBody = 64 << 10
)

type loginAccount struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

func TestLoginCredentials(t *testing.T) {
	api := newLoginTestAPI()
	const password = "ReadLater-Pass"
	const unicodePassword = " пароль🙂 "
	const spacesPassword = "        "

	account := api.register(t, password)
	unicodeAccount := api.register(t, unicodePassword)
	spacesAccount := api.register(t, spacesPassword)
	unknownEmail := loginTestEmail()

	for _, tt := range []struct {
		name     string
		account  loginAccount
		email    string
		password string
	}{
		{"valid credentials", account, account.Email, password},
		{"normalizes email casing and whitespace", account, " " + strings.ToUpper(account.Email) + " ", password},
		{"matches Unicode and surrounding spaces exactly", unicodeAccount, unicodeAccount.Email, unicodePassword},
		{"accepts a spaces-only password supported by registration", spacesAccount, spacesAccount.Email, spacesPassword},
	} {
		t.Run(tt.name, func(t *testing.T) {
			response := api.post(t, loginPath, loginBody(t, tt.email, tt.password))
			body := response.expectJSON(t, http.StatusOK)
			var got loginAccount
			response.decode(t, &got)
			if got != tt.account || len(body) != 2 {
				t.Error("login must return only the registered user's id and email")
			}
			response.expectSession(t)
		})
	}

	for _, tt := range []struct {
		name     string
		email    string
		password string
	}{
		{"unknown email", unknownEmail, password},
		{"wrong password", account.Email, "wrong-password"},
		{"short nonempty password is an authentication failure", account.Email, "wrong"},
		{"password is case sensitive", account.Email, strings.ToLower(password)},
		{"does not trim the submitted password", account.Email, " " + password + " "},
		{"does not trim the registered password", unicodeAccount.Email, strings.TrimSpace(unicodePassword)},
		{"another user's password is rejected", account.Email, unicodePassword},
	} {
		t.Run(tt.name, func(t *testing.T) {
			response := api.post(t, loginPath, loginBody(t, tt.email, tt.password))
			response.expectError(t, http.StatusUnauthorized, "invalid_credentials")
		})
	}
}

func TestLoginValidation(t *testing.T) {
	api := newLoginTestAPI()
	email := loginTestEmail()
	const password = "ReadLater-Pass"
	validBody := loginBody(t, email, password)
	tooLarge := append(bytes.Clone(validBody), bytes.Repeat([]byte(" "), loginMaxBody-len(validBody)+1)...)

	for _, tt := range []struct {
		name string
		body []byte
		code string
	}{
		{"empty body", nil, "invalid_json"},
		{"malformed JSON", []byte(`{"email":`), "invalid_json"},
		{"null JSON", []byte(`null`), "invalid_json"},
		{"array instead of object", []byte(`[]`), "invalid_json"},
		{"trailing JSON object", append(bytes.Clone(validBody), []byte(` {}`)...), "invalid_json"},
		{"email is a number", []byte(`{"email":12,"password":"ReadLater-Pass"}`), "invalid_json"},
		{"password is a boolean", []byte(`{"email":"reader@example.com","password":true}`), "invalid_json"},
		{"body exceeds 64 KiB", tooLarge, "invalid_json"},
		{"missing email", []byte(`{"password":"ReadLater-Pass"}`), "invalid_email"},
		{"empty email", loginBody(t, "", password), "invalid_email"},
		{"whitespace-only email", loginBody(t, " \t ", password), "invalid_email"},
		{"malformed email", loginBody(t, "reader-at-example.com", password), "invalid_email"},
		{"email with display name", loginBody(t, "Reader <"+email+">", password), "invalid_email"},
		{"missing password", []byte(`{"email":"reader@example.com"}`), "invalid_password"},
		{"empty password", loginBody(t, email, ""), "invalid_password"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			api.post(t, loginPath, tt.body).expectError(t, http.StatusBadRequest, tt.code)
		})
	}

	t.Run("accepts a JSON body of exactly 64 KiB", func(t *testing.T) {
		atLimit := append(bytes.Clone(validBody), bytes.Repeat([]byte(" "), loginMaxBody-len(validBody))...)
		api.post(t, loginPath, atLimit).expectError(t, http.StatusUnauthorized, "invalid_credentials")
	})
}

func TestLoginMethod(t *testing.T) {
	api := newLoginTestAPI()
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		t.Run(method, func(t *testing.T) {
			response := api.send(t, method, loginPath, nil)
			response.expectStatus(t, http.StatusMethodNotAllowed)
			allowed := strings.Split(response.http.Header.Get("Allow"), ",")
			if !slices.ContainsFunc(allowed, func(method string) bool {
				return strings.TrimSpace(method) == http.MethodPost
			}) {
				t.Errorf("Allow = %q, want POST", response.http.Header.Get("Allow"))
			}
			response.expectNoSession(t)
		})
	}
}

type loginTestAPI struct {
	baseURL string
	client  *http.Client
}

func newLoginTestAPI() loginTestAPI {
	baseURL := os.Getenv("LOGIN_TEST_API_URL")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:8080"
	}
	return loginTestAPI{
		baseURL: strings.TrimRight(baseURL, "/"),
		client: &http.Client{
			Timeout: 5 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func loginTestEmail() string {
	return "login-test-" + strings.ToLower(rand.Text()) + "@example.com"
}

func loginBody(t *testing.T, email, password string) []byte {
	t.Helper()
	body, err := json.Marshal(map[string]string{"email": email, "password": password})
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func (api loginTestAPI) register(t *testing.T, password string) loginAccount {
	t.Helper()
	email := loginTestEmail()
	response := api.post(t, "/v1/auth/register", loginBody(t, email, password))
	response.expectStatus(t, http.StatusCreated)
	var account loginAccount
	response.decode(t, &account)
	if account.Email != email || strings.TrimSpace(account.ID) == "" {
		t.Fatal("registration fixture did not return the new user's id and email")
	}
	return account
}

func (api loginTestAPI) post(t *testing.T, path string, body []byte) loginResponse {
	t.Helper()
	return api.send(t, http.MethodPost, path, body)
}

func (api loginTestAPI) send(t *testing.T, method, path string, body []byte) loginResponse {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, api.baseURL+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := api.client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read %s %s response: %v", method, path, err)
	}
	return loginResponse{http: resp, body: data}
}

type loginResponse struct {
	http *http.Response
	body []byte
}

func (response loginResponse) expectStatus(t *testing.T, want int) {
	t.Helper()
	if response.http.StatusCode != want {
		t.Fatalf("%s %s returned HTTP %d, want %d", response.http.Request.Method,
			response.http.Request.URL.Path, response.http.StatusCode, want)
	}
}

func (response loginResponse) decode(t *testing.T, target any) {
	t.Helper()
	if err := json.Unmarshal(response.body, target); err != nil {
		t.Fatal("response does not match the expected JSON object")
	}
}

func (response loginResponse) expectJSON(t *testing.T, wantStatus int) map[string]json.RawMessage {
	t.Helper()
	response.expectStatus(t, wantStatus)
	contentType := response.http.Header.Get("Content-Type")
	if mediaType, _, _ := mime.ParseMediaType(contentType); mediaType != "application/json" {
		t.Fatalf("Content-Type = %q, want application/json", contentType)
	}
	var body map[string]json.RawMessage
	response.decode(t, &body)
	return body
}

func (response loginResponse) expectError(t *testing.T, status int, code string) {
	t.Helper()
	body := response.expectJSON(t, status)
	var got string
	if err := json.Unmarshal(body["code"], &got); err != nil || len(body) != 1 || got != code {
		t.Errorf("response must contain only the error code %q", code)
	}
	response.expectNoSession(t)
}

func (response loginResponse) expectSession(t *testing.T) {
	t.Helper()
	for _, cookie := range response.http.Cookies() {
		if cookie.Name != "session" {
			continue
		}
		if cookie.Value == "" || cookie.MaxAge < 0 || !cookie.HttpOnly || cookie.Path != "/" ||
			(cookie.SameSite != http.SameSiteLaxMode && cookie.SameSite != http.SameSiteStrictMode) {
			t.Error("session must be nonempty and active with HttpOnly, Path=/, and SameSite=Lax or Strict")
		}
		if response.http.Request.URL.Scheme == "https" && !cookie.Secure {
			t.Error("session cookie must be Secure over HTTPS")
		}
		return
	}
	t.Error("successful login did not set a session cookie")
}

func (response loginResponse) expectNoSession(t *testing.T) {
	t.Helper()
	for _, cookie := range response.http.Cookies() {
		if cookie.Name == "session" && cookie.Value != "" && cookie.MaxAge >= 0 {
			t.Error("failed login set an active session cookie")
		}
	}
}
