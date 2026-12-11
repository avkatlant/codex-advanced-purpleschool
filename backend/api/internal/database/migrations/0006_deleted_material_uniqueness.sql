ALTER TABLE materials DROP CONSTRAINT materials_user_id_normalized_url_key;
CREATE UNIQUE INDEX materials_owner_url_active_idx ON materials (user_id, normalized_url)
    WHERE deleted_at IS NULL;
