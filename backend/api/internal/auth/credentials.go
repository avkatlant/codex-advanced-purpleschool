package auth

import (
	"encoding/json"
	"io"
	"net/http"
	"net/mail"
	"strings"
)

type Credentials struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

type User struct {
	ID    string `json:"id"`
	Email string `json:"email"`
}

// ReadCredentials decodes the request and applies the same email rules for registration and login.
func ReadCredentials(w http.ResponseWriter, r *http.Request) (Credentials, bool) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	var input *Credentials
	if err := decoder.Decode(&input); err != nil || input == nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
		WriteError(w, http.StatusBadRequest, "invalid_json")
		return Credentials{}, false
	}

	input.Email = strings.ToLower(strings.TrimSpace(input.Email))
	address, err := mail.ParseAddress(input.Email)
	if err != nil || address.Address != input.Email {
		WriteError(w, http.StatusBadRequest, "invalid_email")
		return Credentials{}, false
	}
	return *input, true
}

func WriteError(w http.ResponseWriter, status int, code string) {
	WriteJSON(w, status, struct {
		Code string `json:"code"`
	}{Code: code})
}

func WriteJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
