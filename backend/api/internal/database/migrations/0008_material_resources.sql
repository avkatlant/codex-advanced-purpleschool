-- The ledger survives hard deletion as well as an unknown PUT outcome.
-- Object names are private; only material_id/resource_id appear in HTML.
CREATE TABLE material_resources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    material_id uuid NOT NULL,
    attempt_no integer NOT NULL CHECK (attempt_no > 0),
    resource_id text NOT NULL CHECK (resource_id ~ '^[1-9][0-9]*-[1-9][0-9]{0,4}$'),
    object_key text NOT NULL UNIQUE,
    content_type text NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/gif','image/webp')),
    byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    written_at timestamptz,
    copy_id uuid REFERENCES material_copies(id) ON DELETE SET NULL,
    cleanup_started_at timestamptz,
    UNIQUE (material_id, resource_id),
    CHECK (copy_id IS NULL OR (written_at IS NOT NULL AND cleanup_started_at IS NULL))
);
CREATE INDEX material_resources_cleanup_idx ON material_resources(created_at);
