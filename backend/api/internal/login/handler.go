package login

import (
	"errors"
	"log"
	"mime"
	"net/http"

	"codex-advanced-purpleschool/backend/api/internal/auth"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Handler verifies credentials and creates an opaque session for the authenticated user.
func Handler(db *pgxpool.Pool, secureCookie bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if contentType != "application/json" {
			auth.WriteError(w, http.StatusBadRequest, "invalid_json")
			return
		}

		input, ok := auth.ReadCredentials(w, r)
		if !ok {
			return
		}
		if input.Password == "" {
			auth.WriteError(w, http.StatusBadRequest, "invalid_password")
			return
		}

		var user auth.User
		var passwordHash string
		err := db.QueryRow(r.Context(), `
			SELECT id::text, email, password_hash
			FROM users
			WHERE email = $1
		`, input.Email).Scan(&user.ID, &user.Email, &passwordHash)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			log.Printf("look up login user: %v", err)
			auth.WriteError(w, http.StatusInternalServerError, "internal_error")
			return
		}
		if !auth.MatchesPassword(input.Password, passwordHash) {
			auth.WriteError(w, http.StatusUnauthorized, "invalid_credentials")
			return
		}

		session, err := issueSession(r.Context(), db, user.ID)
		if err != nil {
			log.Printf("insert login session: %v", err)
			auth.WriteError(w, http.StatusInternalServerError, "internal_error")
			return
		}

		http.SetCookie(w, &http.Cookie{
			Name:     "session",
			Value:    session.token,
			Path:     "/",
			Expires:  session.expiresAt,
			HttpOnly: true,
			Secure:   secureCookie || r.TLS != nil,
			SameSite: http.SameSiteLaxMode,
		})
		auth.WriteJSON(w, http.StatusOK, user)
	}
}
