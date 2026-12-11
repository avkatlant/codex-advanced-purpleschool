package materials

import (
	"codex-advanced-purpleschool/backend/api/internal/auth"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"net/http"
	"time"
)

type copyMetadata struct {
	ID               string    `json:"id"`
	AttemptNo        int       `json:"attempt_no"`
	Kind             string    `json:"kind"`
	Title            string    `json:"title"`
	FinalURL         string    `json:"final_url"`
	ExtractorVersion string    `json:"extractor_version"`
	Quality          string    `json:"quality"`
	HTMLSHA256       string    `json:"html_sha256"`
	PublishedAt      time.Time `json:"published_at"`
}

func Detail(db *pgxpool.Pool) http.HandlerFunc {
	return auth.WithSession(db, func(w http.ResponseWriter, r *http.Request, user auth.User) {
		if err := expire(r.Context(), db, user.ID); err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		var id pgtype.UUID
		if id.Scan(r.PathValue("id")) != nil {
			auth.WriteError(w, 404, "not_found")
			return
		}
		var material card
		err := scanCard(db.QueryRow(r.Context(), selectCard+` WHERE m.id=$1 AND m.user_id=$2 AND m.deleted_at IS NULL`, id, user.ID), &material)
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, 404, "not_found")
			return
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		copy, _, err := readCopy(r, db, id, user.ID)
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, 404, "not_found")
			return
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		auth.WriteJSON(w, 200, struct {
			Material card          `json:"material"`
			Copy     *copyMetadata `json:"copy"`
		}{material, copy})
	})
}

func readCopy(r *http.Request, db *pgxpool.Pool, id pgtype.UUID, owner string) (*copyMetadata, string, error) {
	var copyID *string
	var copy copyMetadata
	var html string
	err := db.QueryRow(r.Context(), `SELECT c.id::text,COALESCE(c.attempt_no,0),COALESCE(c.kind,''),COALESCE(c.title,''),COALESCE(c.final_url,''),COALESCE(c.extractor_version,''),COALESCE(c.quality,''),COALESCE(c.html_sha256,''),COALESCE(c.published_at,m.created_at),COALESCE(c.html,'')
 FROM materials m LEFT JOIN material_copies c ON c.id=m.published_copy_id AND c.material_id=m.id AND c.user_id=m.user_id
 WHERE m.id=$1 AND m.user_id=$2 AND m.deleted_at IS NULL`, id, owner).Scan(&copyID, &copy.AttemptNo, &copy.Kind, &copy.Title, &copy.FinalURL, &copy.ExtractorVersion, &copy.Quality, &copy.HTMLSHA256, &copy.PublishedAt, &html)
	if err != nil {
		return nil, "", err
	}
	if copyID == nil {
		return nil, "", nil
	}
	copy.ID = *copyID
	return &copy, html, nil
}

func Content(db *pgxpool.Pool) http.HandlerFunc {
	return auth.WithSession(db, func(w http.ResponseWriter, r *http.Request, user auth.User) {
		if err := expire(r.Context(), db, user.ID); err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		var id pgtype.UUID
		if id.Scan(r.PathValue("id")) != nil {
			auth.WriteError(w, 404, "not_found")
			return
		}
		copy, html, err := readCopy(r, db, id, user.ID)
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, 404, "not_found")
			return
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		if copy == nil {
			auth.WriteError(w, 409, "not_ready")
			return
		}
		hash := sha256.Sum256([]byte(html))
		if hex.EncodeToString(hash[:]) != copy.HTMLSHA256 {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		auth.WriteJSON(w, 200, struct {
			*copyMetadata
			HTML string `json:"html"`
		}{copy, html})
	})
}
