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
	return readMaterial(db, false)
}

func Content(db *pgxpool.Pool) http.HandlerFunc {
	return readMaterial(db, true)
}

func readMaterial(db *pgxpool.Pool, withHTML bool) http.HandlerFunc {
	// Read the current attempt and published version in the same snapshot.
	const query = cardColumns + `, COALESCE(c.kind,''), COALESCE(c.final_url,''), COALESCE(c.extractor_version,''),
		COALESCE(c.html_sha256,''), COALESCE(c.published_at,m.created_at), COALESCE(c.html,'')` +
		cardFrom + ` WHERE m.id=$1 AND m.user_id=$2 AND m.deleted_at IS NULL`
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
		var metadata copyMetadata
		var html string
		err := scanCard(db.QueryRow(r.Context(), query, id, user.ID), &material,
			&metadata.Kind, &metadata.FinalURL, &metadata.ExtractorVersion, &metadata.HTMLSHA256, &metadata.PublishedAt, &html)
		if errors.Is(err, pgx.ErrNoRows) {
			auth.WriteError(w, 404, "not_found")
			return
		}
		if err != nil {
			auth.WriteError(w, 500, "internal_error")
			return
		}
		var copy *copyMetadata
		if material.PublishedCopyID != "" {
			metadata.ID, metadata.AttemptNo = material.PublishedCopyID, material.PublishedAttemptNo
			metadata.Title, metadata.Quality = material.Title, material.Quality
			copy = &metadata
		}
		if !withHTML {
			auth.WriteJSON(w, 200, struct {
				Material card          `json:"material"`
				Copy     *copyMetadata `json:"copy"`
			}{material, copy})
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
			Material card   `json:"material"`
			HTML     string `json:"html"`
		}{copy, material, html})
	})
}
