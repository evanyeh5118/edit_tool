ALTER TABLE modules ADD COLUMN unlinked INTEGER NOT NULL DEFAULT 0
  CHECK (unlinked IN (0, 1) AND (unlinked = 0 OR parent_id IS NULL));

DROP INDEX one_root_per_manuscript;
CREATE UNIQUE INDEX one_root_per_manuscript ON modules(manuscript_id)
  WHERE parent_id IS NULL AND unlinked = 0;

PRAGMA user_version = 8;
