CREATE TABLE materials (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    original_url text NOT NULL,
    normalized_url text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    current_attempt_no integer NOT NULL DEFAULT 1 CHECK (current_attempt_no > 0),
    UNIQUE (user_id, normalized_url)
);

CREATE INDEX materials_owner_created_idx ON materials (user_id, created_at DESC, id DESC);

CREATE TABLE material_attempts (
    material_id uuid NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    attempt_no integer NOT NULL CHECK (attempt_no > 0),
    status text NOT NULL DEFAULT 'queued',
    requested_at timestamptz NOT NULL DEFAULT now(),
    deadline_at timestamptz NOT NULL DEFAULT (now() + interval '180 seconds'),
    PRIMARY KEY (material_id, attempt_no)
);
