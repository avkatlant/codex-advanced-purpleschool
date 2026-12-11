package auth

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SessionHandler identifies the user from the opaque session, never from request data.
func SessionHandler(db *pgxpool.Pool) http.HandlerFunc {
	return WithSession(db, func(w http.ResponseWriter, _ *http.Request, user User) {
		WriteJSON(w, http.StatusOK, user)
	})
}

// WithSession passes only the server-verified owner to a personal API operation.
func WithSession(db *pgxpool.Pool, next func(http.ResponseWriter, *http.Request, User)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		cookie, err := r.Cookie("session")
		if err != nil {
			WriteError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		token, err := base64.RawURLEncoding.Strict().DecodeString(cookie.Value)
		if err != nil || len(token) != 32 {
			WriteError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		hash := sha256.Sum256(token)
		var user User
		err = db.QueryRow(r.Context(), `
			SELECT users.id::text, users.email
			FROM user_sessions JOIN users ON users.id = user_sessions.user_id
			WHERE token_hash = $1 AND expires_at > now()
		`, hash[:]).Scan(&user.ID, &user.Email)
		if errors.Is(err, pgx.ErrNoRows) {
			WriteError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		if err != nil {
			log.Printf("look up session: %v", err)
			WriteError(w, http.StatusInternalServerError, "internal_error")
			return
		}
		next(w, r, user)
	}
}
