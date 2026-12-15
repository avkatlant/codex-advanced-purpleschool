// Bootstrap has separate credentials; neither application service needs bucket administration.
package main

import (
	"codex-advanced-purpleschool/backend/worker/internal/processing"
	"context"
	"log"
	"time"
)

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := processing.NewS3Store().CreateBucket(ctx); err != nil {
		log.Fatal("private bucket initialization failed")
	}
}
