package materials

import (
	"context"
	"log"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func expire(ctx context.Context, db *pgxpool.Pool, owner string) error {
	_, err := db.Exec(ctx, "SELECT expire_material_attempts($1::uuid)", owner)
	return err
}

// ExpirePending also runs independently of worker availability and client requests.
func ExpirePending(ctx context.Context, db *pgxpool.Pool) {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		sweepCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		_, err := db.Exec(sweepCtx, "SELECT expire_material_attempts()")
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Print("expire material attempts failed")
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
