package materials

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"

	"codex-advanced-purpleschool/backend/api/internal/articleurl"
	"codex-advanced-purpleschool/backend/api/internal/auth"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type card struct {
	PublishedCopyID    string    `json:"published_copy_id,omitempty"`
	PublishedAttemptNo int       `json:"published_attempt_no,omitempty"`
	Quality            string    `json:"quality,omitempty"`
	ID                 string    `json:"id"`
	OriginalURL        string    `json:"original_url"`
	CreatedAt          time.Time `json:"created_at"`
	AttemptNo          int       `json:"attempt_no"`
	Status             string    `json:"status"`
	DeadlineAt         time.Time `json:"deadline_at"`
	ErrorCode          string    `json:"error_code,omitempty"`
	Title              string    `json:"title,omitempty"`
}

const cardColumns = `SELECT m.id::text, m.original_url, m.created_at, m.current_attempt_no,
    CASE a.status WHEN 'succeeded' THEN 'ready' WHEN 'failed' THEN 'error' ELSE 'processing' END,
    a.deadline_at, COALESCE(a.error_code,''), COALESCE(c.title,''), COALESCE(c.quality,''),
    COALESCE(c.id::text,''), COALESCE(c.attempt_no,0)`

const cardFrom = ` FROM materials m JOIN material_attempts a
    ON a.material_id=m.id AND a.attempt_no=m.current_attempt_no
    LEFT JOIN material_copies c ON c.id=m.published_copy_id AND c.material_id=m.id AND c.user_id=m.user_id`

const selectCard = cardColumns + cardFrom

func scanCard(row pgx.Row, result *card, extra ...any) error {
	fields := []any{&result.ID, &result.OriginalURL, &result.CreatedAt, &result.AttemptNo, &result.Status, &result.DeadlineAt, &result.ErrorCode, &result.Title, &result.Quality, &result.PublishedCopyID, &result.PublishedAttemptNo}
	return row.Scan(append(fields, extra...)...)
}

func List(db *pgxpool.Pool) http.HandlerFunc {
	return auth.WithSession(db, func(w http.ResponseWriter, r *http.Request, user auth.User) {
		if err := expire(r.Context(), db, user.ID); err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		rows, err := db.Query(r.Context(), selectCard+` WHERE m.user_id=$1 AND m.deleted_at IS NULL ORDER BY m.created_at DESC,m.id DESC LIMIT 20`, user.ID)
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		defer rows.Close()
		items := make([]card, 0, 20)
		for rows.Next() {
			var item card
			if err := scanCard(rows, &item); err != nil {
				auth.WriteError(w, 500, "internal_error")
				return
			}
			items = append(items, item)
		}
		if rows.Err() != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		auth.WriteJSON(w, 200, struct {
			Items []card `json:"items"`
		}{items})
	})
}

func Save(db *pgxpool.Pool) http.HandlerFunc {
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
		if mediaType != "application/json" {
			auth.WriteError(w, 400, "invalid_json")
			return
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		var input *struct {
			URL string `json:"url"`
		}
		if decoder.Decode(&input) != nil || input == nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
			auth.WriteError(w, 400, "invalid_json")
			return
		}
		original := strings.TrimSpace(input.URL)
		parsed, err := url.Parse(original)
		if err != nil || parsed.Hostname() == "" || parsed.User != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			auth.WriteError(w, 400, "invalid_url")
			return
		}
		if port := parsed.Port(); port != "" && !((parsed.Scheme == "http" && port == "80") || (parsed.Scheme == "https" && port == "443")) {
			auth.WriteError(w, 400, "invalid_url")
			return
		}
		normalized, err := articleurl.Normalize(original)
		if err != nil {
			auth.WriteError(w, 400, "invalid_url")
			return
		}
		tx, err := db.Begin(r.Context())
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		defer tx.Rollback(r.Context())
		var result card
		err = tx.QueryRow(r.Context(), `INSERT INTO materials (user_id,original_url,normalized_url) VALUES ($1,$2,$3)
            ON CONFLICT (user_id,normalized_url) WHERE deleted_at IS NULL DO NOTHING RETURNING id::text,original_url,created_at,current_attempt_no`, user.ID, original, normalized).Scan(&result.ID, &result.OriginalURL, &result.CreatedAt, &result.AttemptNo)
		status, code := http.StatusCreated, ""
		if errors.Is(err, pgx.ErrNoRows) {
			status, code = http.StatusOK, "already_saved"
			err = scanCard(tx.QueryRow(r.Context(), selectCard+` WHERE m.user_id=$1 AND m.normalized_url=$2 AND m.deleted_at IS NULL`, user.ID, normalized), &result)
		} else if err == nil {
			result.Status = "processing"
			err = tx.QueryRow(r.Context(), `INSERT INTO material_attempts (material_id,attempt_no) VALUES ($1,$2) RETURNING deadline_at`, result.ID, result.AttemptNo).Scan(&result.DeadlineAt)
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		if tx.Commit(r.Context()) != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		auth.WriteJSON(w, status, struct {
			Material card   `json:"material"`
			Code     string `json:"code,omitempty"`
		}{result, code})
	})
}
