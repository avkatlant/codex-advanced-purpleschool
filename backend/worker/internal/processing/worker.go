package processing

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"time"
)

type Worker struct {
	Objects      ObjectStore
	DB           *pgxpool.Pool
	ExtractorURL string
	ID           string
}
type Job struct {
	MaterialID, UserID, URL string
	AttemptNo               int
	Deadline                time.Time
}

func (w *Worker) claim(ctx context.Context) (*Job, error) {
	var job Job
	err := pgx.BeginFunc(ctx, w.DB, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT a.material_id::text,m.user_id::text,m.original_url,a.attempt_no,a.deadline_at
  FROM material_attempts a JOIN materials m ON m.id=a.material_id
  WHERE a.status='queued' AND a.deadline_at>clock_timestamp() AND m.current_attempt_no=a.attempt_no AND m.deleted_at IS NULL
  ORDER BY a.requested_at,a.material_id LIMIT 1 FOR UPDATE OF a SKIP LOCKED`).Scan(&job.MaterialID, &job.UserID, &job.URL, &job.AttemptNo, &job.Deadline)
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `UPDATE material_attempts SET status='running',started_at=clock_timestamp(),worker_id=$3
  WHERE material_id=$1 AND attempt_no=$2 AND status='queued' AND deadline_at>clock_timestamp()
  RETURNING deadline_at`, job.MaterialID, job.AttemptNo, w.ID).Scan(&job.Deadline)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &job, nil
}

func (w *Worker) publish(ctx context.Context, job Job, result Result) (bool, error) {
	if !validQuality(result.Quality, result.Diagnostics) || !validResources(job, result) {
		return false, errors.New("invalid copy quality")
	}
	diagnostics, err := json.Marshal(result.Diagnostics)
	if err != nil {
		return false, err
	}
	published := false
	err = pgx.BeginFunc(ctx, w.DB, func(tx pgx.Tx) error {
		var locked string
		err := tx.QueryRow(ctx, `SELECT m.id::text FROM materials m JOIN material_attempts a ON a.material_id=m.id AND a.attempt_no=$3
  WHERE m.id=$1 AND m.user_id=$2 AND m.current_attempt_no=$3 AND m.deleted_at IS NULL AND a.status='running' AND a.worker_id=$4 AND a.deadline_at>clock_timestamp()
  FOR UPDATE OF m,a`, job.MaterialID, job.UserID, job.AttemptNo, w.ID).Scan(&locked)
		if err != nil {
			return err
		}
		var copyID string
		err = tx.QueryRow(ctx, `INSERT INTO material_copies(material_id,user_id,attempt_no,title,final_url,extractor_version,html,html_sha256,quality,diagnostics)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id::text`, job.MaterialID, job.UserID, job.AttemptNo, result.Title, result.FinalURL, result.ExtractorVersion, result.HTML, result.HTMLSHA256, result.Quality, string(diagnostics)).Scan(&copyID)
		if err != nil {
			return err
		}
		for _, resource := range result.Resources {
			tag, err := tx.Exec(ctx, `UPDATE material_resources SET copy_id=$4
              WHERE material_id=$1 AND attempt_no=$2 AND resource_id=$3 AND written_at IS NOT NULL AND cleanup_started_at IS NULL
                AND sha256=$5 AND byte_size=$6 AND content_type=$7 AND copy_id IS NULL`, job.MaterialID, job.AttemptNo, resource.ID, copyID, resource.SHA256, len(resource.Data), resource.ContentType)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return pgx.ErrNoRows
			}
		}
		if _, err = tx.Exec(ctx, "UPDATE materials SET published_copy_id=$2 WHERE id=$1", job.MaterialID, copyID); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE material_attempts SET status='succeeded',finished_at=clock_timestamp(),error_code=NULL,error_stage=NULL WHERE material_id=$1 AND attempt_no=$2 AND status='running' AND deadline_at>clock_timestamp()`, job.MaterialID, job.AttemptNo)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return pgx.ErrNoRows
		}
		published = true
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return published && err == nil, err
}

func (w *Worker) fail(ctx context.Context, job Job, code, stage string) error {
	_, err := w.DB.Exec(ctx, `UPDATE material_attempts SET status='failed',finished_at=clock_timestamp(),error_stage=$5,error_code=CASE WHEN deadline_at<=clock_timestamp() THEN 'timeout' ELSE $4 END WHERE material_id=$1 AND attempt_no=$2 AND status='running' AND worker_id=$3`, job.MaterialID, job.AttemptNo, w.ID, code, stage)
	return err
}

func (w *Worker) RunOne(ctx context.Context) (bool, error) {
	claimCtx, cancelClaim := context.WithTimeout(ctx, 5*time.Second)
	if _, err := w.DB.Exec(claimCtx, "SELECT expire_material_attempts()"); err != nil {
		cancelClaim()
		return false, err
	}
	job, err := w.claim(claimCtx)
	cancelClaim()
	if err != nil {
		return false, err
	}
	if job == nil {
		cleanupCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return false, w.cleanupResources(cleanupCtx)
	}
	attemptCtx, cancel := context.WithDeadline(ctx, job.Deadline)
	defer cancel()
	result, code := w.extract(attemptCtx, *job)
	stage := "extract"
	if code == "" {
		if err := w.stageResources(attemptCtx, *job, result); err != nil {
			code = "processing_failed"
			stage = "storage"
		}
	}
	if code == "" {
		published, _ := w.publish(attemptCtx, *job, result)
		if published {
			return true, nil
		}
		code = "processing_failed"
		stage = "publish"
	}
	if errors.Is(attemptCtx.Err(), context.DeadlineExceeded) {
		code = "timeout"
	}
	// Finishing a failed attempt needs a small DB budget after its network deadline.
	finishCtx, finishCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer finishCancel()
	return true, w.fail(finishCtx, *job, code, stage)
}
