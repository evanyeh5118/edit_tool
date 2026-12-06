ALTER TABLE manuscripts ADD COLUMN synced_revision TEXT;
ALTER TABLE manuscripts ADD COLUMN managed INTEGER NOT NULL DEFAULT 0 CHECK (managed IN (0, 1));
PRAGMA user_version = 5;
