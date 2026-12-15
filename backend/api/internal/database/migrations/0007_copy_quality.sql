-- Preserve already published phase-1 copies while adopting the Node vocabulary.
ALTER TABLE material_copies DROP CONSTRAINT material_copies_quality_check;
ALTER TABLE material_copies ALTER COLUMN quality DROP DEFAULT;
UPDATE material_copies SET quality='complete' WHERE quality='ready';
ALTER TABLE material_copies ALTER COLUMN quality SET DEFAULT 'complete';
ALTER TABLE material_copies ADD CONSTRAINT material_copies_quality_check CHECK (quality IN ('complete','partial'));
ALTER TABLE material_copies ADD CONSTRAINT material_copies_diagnostics_check CHECK (
  jsonb_typeof(diagnostics)='array'
  AND diagnostics <@ '["teaser","access_restricted","structure_loss"]'::jsonb
  AND ((quality='complete' AND diagnostics='[]'::jsonb)
    OR (quality='partial' AND jsonb_array_length(diagnostics) BETWEEN 1 AND 3))
  AND jsonb_array_length(diagnostics) =
    (CASE WHEN diagnostics ? 'teaser' THEN 1 ELSE 0 END +
     CASE WHEN diagnostics ? 'access_restricted' THEN 1 ELSE 0 END +
     CASE WHEN diagnostics ? 'structure_loss' THEN 1 ELSE 0 END)
);
