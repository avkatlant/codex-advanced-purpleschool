package materials

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"codex-advanced-purpleschool/backend/api/internal/auth"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func Retry(db *pgxpool.Pool) http.HandlerFunc {
	return auth.WithSession(db, func(w http.ResponseWriter, r *http.Request, user auth.User) {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		if r.Header.Get("Origin") != scheme+"://"+r.Host {
			auth.WriteError(w, 403, "invalid_origin")
			return
		}
		mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		var input struct {
			Expected int32 `json:"expected_attempt_no"`
		}
		if mediaType != "application/json" || decoder.Decode(&input) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
			auth.WriteError(w, 400, "invalid_json")
			return
		}
		if input.Expected <= 0 {
			auth.WriteError(w, 400, "invalid_attempt_no")
			return
		}
		var id pgtype.UUID
		if id.Scan(r.PathValue("id")) != nil {
			auth.WriteError(w, 400, "invalid_id")
			return
		}
		if err := expire(r.Context(), db, user.ID); err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		tx, err := db.Begin(r.Context())
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		defer tx.Rollback(r.Context())
		var locked pgtype.UUID
		err = tx.QueryRow(r.Context(), `SELECT id FROM materials WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR UPDATE`, id, user.ID).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, 404, "not_found")
			return
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		// Read after acquiring the lock so concurrent retries see the committed attempt.
		var result card
		if err := scanCard(tx.QueryRow(r.Context(), selectCard+` WHERE m.id=$1`, id), &result); err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		retryable := result.Status == "error" || (result.Status == "ready" && result.Quality == "partial")
		if result.AttemptNo != int(input.Expected) || !retryable {
			auth.WriteError(w, 409, "retry_conflict")
			return
		}
		err = tx.QueryRow(r.Context(), `UPDATE materials SET current_attempt_no=current_attempt_no+1 WHERE id=$1 RETURNING current_attempt_no`, id).Scan(&result.AttemptNo)
		if err == nil {
			err = tx.QueryRow(r.Context(), `INSERT INTO material_attempts(material_id,attempt_no,requested_at,deadline_at)
			 SELECT $1,$2,t,t+interval '180 seconds' FROM (SELECT clock_timestamp() AS t) requested RETURNING deadline_at`, id, result.AttemptNo).Scan(&result.DeadlineAt)
		}
		if err != nil || tx.Commit(r.Context()) != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		result.Status, result.ErrorCode = "processing", ""
		auth.WriteJSON(w, 202, struct {
			Material card `json:"material"`
		}{result})
	})
}
