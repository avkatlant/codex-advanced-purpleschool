package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"time"

	"codex-advanced-purpleschool/backend/api/internal/auth"
	"codex-advanced-purpleschool/backend/api/internal/database"
	"codex-advanced-purpleschool/backend/api/internal/login"
	"codex-advanced-purpleschool/backend/api/internal/materials"
	"codex-advanced-purpleschool/backend/api/internal/registration"

	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	addr := os.Getenv("API_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return fmt.Errorf("configure database: %w", err)
	}
	defer db.Close()
	if err := database.Migrate(ctx, db); err != nil {
		return fmt.Errorf("migrate database: %w", err)
	}
	cancel()

	expiryCtx, stopExpiry := context.WithCancel(context.Background())
	defer stopExpiry()
	go materials.ExpirePending(expiryCtx, db)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, "{\"status\":\"ok\"}\n")
	})
	mux.HandleFunc("POST /v1/auth/register", registration.Handler(db))
	mux.HandleFunc("POST /v1/auth/login", login.Handler(db, os.Getenv("SESSION_COOKIE_SECURE") != "false"))
	mux.HandleFunc("GET /v1/me", auth.SessionHandler(db))
	mux.HandleFunc("GET /v1/materials", materials.List(db))
	mux.HandleFunc("POST /v1/materials", materials.Save(db))
	mux.HandleFunc("POST /v1/materials/statuses", materials.Statuses(db))
	mux.HandleFunc("POST /v1/materials/{id}/retry", materials.Retry(db))
	mux.HandleFunc("DELETE /v1/materials/{id}", materials.Delete(db))
	mux.HandleFunc("GET /v1/materials/{id}", materials.Detail(db))
	mux.HandleFunc("GET /v1/materials/{id}/content", materials.Content(db))
	mux.HandleFunc("GET /v1/materials/{id}/resources/{resource}", materials.Resources(db, materials.NewS3Reader()))

	server := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
	}

	log.Printf("API listening on %s", addr)
	return server.ListenAndServe()
}
