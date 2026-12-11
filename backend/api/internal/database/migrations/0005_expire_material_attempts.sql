CREATE INDEX material_attempts_deadline_idx ON material_attempts (deadline_at)
    WHERE status IN ('queued', 'running');

CREATE FUNCTION expire_material_attempts(owner_id uuid DEFAULT NULL) RETURNS void
LANGUAGE sql AS $$
    UPDATE material_attempts a
    SET status = 'failed', finished_at = clock_timestamp(),
        error_code = 'timeout', error_stage = 'deadline'
    WHERE a.status IN ('queued', 'running') AND a.deadline_at <= clock_timestamp()
      AND (owner_id IS NULL OR EXISTS (
          SELECT 1 FROM materials m WHERE m.id = a.material_id AND m.user_id = owner_id
      ));
$$;
