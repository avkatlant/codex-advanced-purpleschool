package materials

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"

	"codex-advanced-purpleschool/backend/api/internal/auth"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func Statuses(db *pgxpool.Pool) http.HandlerFunc {
	return auth.WithSession(db, func(w http.ResponseWriter, r *http.Request, user auth.User) {
		if err := expire(r.Context(), db, user.ID); err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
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
			IDs []string `json:"ids"`
		}
		if mediaType != "application/json" || decoder.Decode(&input) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
			auth.WriteError(w, 400, "invalid_json")
			return
		}
		if len(input.IDs) == 0 || len(input.IDs) > 100 {
			auth.WriteError(w, 400, "invalid_ids")
			return
		}
		ids := make([]pgtype.UUID, len(input.IDs))
		seen := make(map[pgtype.UUID]bool, len(ids))
		for i, raw := range input.IDs {
			if ids[i].Scan(raw) != nil || seen[ids[i]] {
				auth.WriteError(w, 400, "invalid_ids")
				return
			}
			seen[ids[i]] = true
		}
		rows, err := db.Query(r.Context(), selectCard+` WHERE m.user_id=$1 AND m.deleted_at IS NULL AND m.id=ANY($2::uuid[])`, user.ID, ids)
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		defer rows.Close()
		items := make([]card, 0, len(ids))
		found := make(map[string]bool, len(ids))
		for rows.Next() {
			var item card
			if scanCard(rows, &item) != nil {
				auth.WriteError(w, 500, "internal_error")
				return
			}
			items = append(items, item)
			found[item.ID] = true
		}
		if rows.Err() != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		missing := make([]string, 0)
		for _, id := range ids {
			if !found[id.String()] {
				missing = append(missing, id.String())
			}
		}
		auth.WriteJSON(w, 200, struct {
			Items   []card   `json:"items"`
			Missing []string `json:"missing_ids"`
		}{items, missing})
	})
}
