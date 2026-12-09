package login

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const sessionLifetime = 7 * 24 * time.Hour

type issuedSession struct {
	token     string
	expiresAt time.Time
}

func issueSession(ctx context.Context, db *pgxpool.Pool, userID string) (issuedSession, error) {
	token := make([]byte, 32)
	rand.Read(token)
	tokenHash := sha256.Sum256(token)
	expiresAt := time.Now().Add(sessionLifetime).UTC().Truncate(time.Second)

	_, err := db.Exec(ctx, `
		INSERT INTO user_sessions (token_hash, user_id, expires_at)
		VALUES ($1, $2, $3)
	`, tokenHash[:], userID, expiresAt)
	if err != nil {
		return issuedSession{}, err
	}

	return issuedSession{
		token:     base64.RawURLEncoding.EncodeToString(token),
		expiresAt: expiresAt,
	}, nil
}
