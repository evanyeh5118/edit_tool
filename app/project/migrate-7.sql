CREATE TABLE project_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE materials (
  file TEXT PRIMARY KEY NOT NULL
) STRICT;

PRAGMA user_version = 7;
