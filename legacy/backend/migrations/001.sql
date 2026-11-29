CREATE TABLE projects (
    id TEXT PRIMARY KEY, title TEXT NOT NULL,
    root_unit_id TEXT REFERENCES writing_units(id),
    head_root_version_id TEXT REFERENCES writing_versions(id)
);
CREATE TABLE writing_units (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    parent_unit_id TEXT REFERENCES writing_units(id),
    title TEXT NOT NULL, unit_type TEXT NOT NULL
);
CREATE UNIQUE INDEX one_root ON writing_units(project_id) WHERE parent_unit_id IS NULL;
CREATE INDEX children ON writing_units(parent_unit_id);
CREATE TABLE writing_versions (
    id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES writing_units(id),
    ordinal INTEGER NOT NULL, title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('text', 'composite')),
    latex_source TEXT, wrapper_prefix TEXT NOT NULL, wrapper_suffix TEXT NOT NULL,
    operation TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(unit_id, ordinal),
    CHECK((kind = 'text' AND latex_source IS NOT NULL AND wrapper_prefix = '' AND wrapper_suffix = '')
       OR (kind = 'composite' AND latex_source IS NULL))
);
CREATE TABLE evolution_edges (
    version_id TEXT NOT NULL REFERENCES writing_versions(id),
    parent_version_id TEXT NOT NULL REFERENCES writing_versions(id),
    PRIMARY KEY(version_id, parent_version_id), CHECK(version_id <> parent_version_id)
);
CREATE TABLE composition_items (
    composite_version_id TEXT NOT NULL REFERENCES writing_versions(id),
    position INTEGER NOT NULL CHECK(position >= 0),
    child_version_id TEXT NOT NULL REFERENCES writing_versions(id), separator_after TEXT NOT NULL,
    PRIMARY KEY(composite_version_id, position)
);
CREATE TABLE graph_layouts (
    workspace_id TEXT NOT NULL REFERENCES writing_versions(id),
    view_kind TEXT NOT NULL CHECK(view_kind IN ('composition', 'history')),
    state TEXT NOT NULL, PRIMARY KEY(workspace_id, view_kind)
);
CREATE TABLE builds (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    root_version_id TEXT NOT NULL REFERENCES writing_versions(id),
    fingerprint TEXT NOT NULL, toolchain TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'failed', 'succeeded')),
    log TEXT NOT NULL DEFAULT '', diagnostics TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
PRAGMA user_version = 1;
