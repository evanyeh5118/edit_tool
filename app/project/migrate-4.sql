ALTER TABLE versions ADD COLUMN removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1));
PRAGMA user_version = 4;
