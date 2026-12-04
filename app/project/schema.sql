CREATE TABLE manuscripts (
  id TEXT PRIMARY KEY NOT NULL,
  workspace TEXT NOT NULL,
  file TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  UNIQUE (workspace, file)
) STRICT;

CREATE TABLE modules (
  id TEXT PRIMARY KEY NOT NULL,
  manuscript_id TEXT NOT NULL REFERENCES manuscripts(id),
  parent_id TEXT,
  position INTEGER NOT NULL CHECK (position >= 0),
  title TEXT NOT NULL,
  active_version_id TEXT NOT NULL,
  split_version_id TEXT,
  prefix TEXT NOT NULL DEFAULT '',
  suffix TEXT NOT NULL DEFAULT '',
  use_children INTEGER NOT NULL DEFAULT 0 CHECK (use_children IN (0, 1)),
  CHECK (use_children = 0 OR (split_version_id IS NOT NULL AND active_version_id = split_version_id)),
  UNIQUE (id, manuscript_id),
  UNIQUE (parent_id, position),
  FOREIGN KEY (parent_id, manuscript_id) REFERENCES modules(id, manuscript_id),
  FOREIGN KEY (active_version_id, id) REFERENCES versions(id, module_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (split_version_id, id) REFERENCES versions(id, module_id)
) STRICT;

CREATE UNIQUE INDEX one_root_per_manuscript ON modules(manuscript_id) WHERE parent_id IS NULL;

CREATE TABLE versions (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id),
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  parent_version_id TEXT,
  latex TEXT NOT NULL,
  UNIQUE (id, module_id),
  UNIQUE (module_id, ordinal),
  FOREIGN KEY (parent_version_id, module_id) REFERENCES versions(id, module_id)
) STRICT;

PRAGMA user_version = 1;
