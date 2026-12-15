package main

import (
	"codex-advanced-purpleschool/backend/worker/internal/processing"
	"context"
	"github.com/jackc/pgx/v5/pgxpool"
	"log"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	address := os.Getenv("EXTRACTOR_ORIGIN")
	if address == "" {
		address = "http://extractor:8080"
	}
	target, err := url.Parse(address)
	if err != nil || target.Scheme != "http" || target.Host == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" || target.Path != "" {
		log.Fatal("invalid extractor origin")
	}
	config, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal("invalid worker database config")
	}
	config.MaxConns = 2
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		log.Fatal("configure worker database failed")
	}
	defer db.Close()
	host, _ := os.Hostname()
	worker := processing.Worker{Objects: processing.NewS3Store(), DB: db, ExtractorURL: address, ID: host + "-" + strconv.Itoa(os.Getpid())}
	log.Print("worker started")
	for ctx.Err() == nil {
		worked, err := worker.RunOne(ctx)
		if err != nil && ctx.Err() == nil {
			log.Print("worker database operation failed")
		}
		if worked && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
		case <-time.After(250 * time.Millisecond):
		}
	}
}
