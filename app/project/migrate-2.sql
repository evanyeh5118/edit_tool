ALTER TABLE modules ADD COLUMN retired_by TEXT;
CREATE INDEX retired_modules ON modules(manuscript_id, retired_by);

CREATE TABLE structure_undo (
  manuscript_id TEXT PRIMARY KEY NOT NULL REFERENCES manuscripts(id),
  action_id TEXT NOT NULL,
  undo_state TEXT NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1))
) STRICT;

PRAGMA user_version = 2;
