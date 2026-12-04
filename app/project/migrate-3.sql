ALTER TABLE modules ADD COLUMN fragment_epoch TEXT NOT NULL DEFAULT '';
ALTER TABLE versions ADD COLUMN fragment_epoch TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 3;
