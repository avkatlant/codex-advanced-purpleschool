package materials

import (
	"errors"
	"net/http"

	"codex-advanced-purpleschool/backend/api/internal/auth"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func Delete(db *pgxpool.Pool) http.HandlerFunc {
	return auth.WithSession(db, func(w http.ResponseWriter, r *http.Request, user auth.User) {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		if r.Header.Get("Origin") != scheme+"://"+r.Host {
			auth.WriteError(w, 403, "invalid_origin")
			return
		}
		var id pgtype.UUID
		if id.Scan(r.PathValue("id")) != nil {
			auth.WriteError(w, 400, "invalid_id")
			return
		}
		err := pgx.BeginFunc(r.Context(), db, func(tx pgx.Tx) error {
			var locked pgtype.UUID
			// The material lock serializes deletion with retry and publication.
			if err := tx.QueryRow(r.Context(), `SELECT id FROM materials WHERE id=$1 AND user_id=$2 FOR UPDATE`, id, user.ID).Scan(&locked); err != nil {
				return err
			}
			if _, err := tx.Exec(r.Context(), `UPDATE materials SET deleted_at=COALESCE(deleted_at,clock_timestamp()) WHERE id=$1`, id); err != nil {
				return err
			}
			_, err := tx.Exec(r.Context(), `UPDATE material_attempts SET status='cancelled',finished_at=clock_timestamp() WHERE material_id=$1 AND status IN ('queued','running')`, id)
			return err
		})
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, 404, "not_found")
			return
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
