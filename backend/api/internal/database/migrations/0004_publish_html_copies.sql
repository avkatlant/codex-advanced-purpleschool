ALTER TABLE materials ADD COLUMN deleted_at timestamptz;
ALTER TABLE material_attempts
    ADD COLUMN started_at timestamptz,
    ADD COLUMN finished_at timestamptz,
    ADD COLUMN worker_id text,
    ADD COLUMN error_code text,
    ADD COLUMN error_stage text,
    ADD CONSTRAINT material_attempt_status CHECK (status IN ('queued','running','succeeded','failed','cancelled'));
CREATE INDEX material_attempts_queued_idx ON material_attempts (requested_at, material_id) WHERE status='queued';

CREATE TABLE material_copies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    material_id uuid NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attempt_no integer NOT NULL,
    kind text NOT NULL DEFAULT 'html' CHECK (kind='html'),
    title text NOT NULL CHECK (octet_length(title) BETWEEN 1 AND 2048),
    final_url text NOT NULL,
    extractor_version text NOT NULL,
    quality text NOT NULL DEFAULT 'ready' CHECK (quality='ready'),
    diagnostics jsonb NOT NULL DEFAULT '[]',
    html text NOT NULL CHECK (octet_length(html) BETWEEN 1 AND 1048576),
    html_sha256 text NOT NULL CHECK (html_sha256 ~ '^[0-9a-f]{64}$'),
    published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (material_id,attempt_no),
    FOREIGN KEY (material_id,attempt_no) REFERENCES material_attempts(material_id,attempt_no) ON DELETE CASCADE
);
ALTER TABLE materials ADD COLUMN published_copy_id uuid REFERENCES material_copies(id) ON DELETE SET NULL;
