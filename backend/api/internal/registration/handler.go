package registration

import (
	"errors"
	"log"
	"net/http"
	"unicode/utf8"

	"codex-advanced-purpleschool/backend/api/internal/auth"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Handler creates users and returns their public registration details.
func Handler(db *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		input, ok := auth.ReadCredentials(w, r)
		if !ok {
			return
		}
		if utf8.RuneCountInString(input.Password) < 8 {
			auth.WriteError(w, http.StatusBadRequest, "invalid_password")
			return
		}

		var created auth.User
		err := db.QueryRow(r.Context(), `
			INSERT INTO users (email, password_hash) VALUES ($1, $2)
			ON CONFLICT ON CONSTRAINT users_email_key DO NOTHING
			RETURNING id::text, email
		`, input.Email, auth.HashPassword(input.Password)).Scan(&created.ID, &created.Email)
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, http.StatusConflict, "email_already_registered")
			return
		}
		if err != nil {
			log.Printf("insert user: %v", err)
			auth.WriteError(w, http.StatusInternalServerError, "internal_error")
			return
		}

		auth.WriteJSON(w, http.StatusCreated, created)
	}
}
