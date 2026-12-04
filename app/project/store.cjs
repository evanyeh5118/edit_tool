'use strict';

const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { closeSync, openSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { materializeDecomposition } = require('./decompose.cjs');

const MAX_SOURCE = 1024 * 1024;
const MAX_MODULES = 400;
const MAX_VERSIONS = 800;
const MAX_HISTORY_BYTES = 64 * MAX_SOURCE;
const id = value => {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw new Error('Invalid graph selection.');
  return value;
};

function checkSource(source) {
  if (typeof source !== 'string' || source.includes('\0') || /[\uD800-\uDFFF]/u.test(source) || Buffer.byteLength(source) > MAX_SOURCE) {
    throw new Error('A module must contain valid LaTeX text up to 1 MiB.');
  }
}

class GraphStore {
  constructor(filename) {
    if (filename !== ':memory:') closeSync(openSync(filename, 'a', 0o600));
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500;');
      this.transaction(() => {
        const { user_version: version } = this.get('PRAGMA user_version');
        if (version === 0) this.db.exec(readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
        else if (version !== 1) throw new Error('This manuscript database requires another version of LaTeX Desk.');
      });
    } catch (error) { this.close(); throw error; }
  }

  close() { this.db.close(); }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  find(workspace, file) {
    return this.get('SELECT id, source_revision FROM manuscripts WHERE workspace = ? AND file = ?', workspace, file);
  }

  requireProject(workspace, file) {
    const project = this.find(workspace, file);
    if (!project) throw new Error('Import the saved document into the graph first.');
    return project;
  }

  // Preflight before touching the filesystem. If an old project already owns a
  // destination path, never merge its history into the renamed document.
  renamePlan(workspace, from, to, folder) {
    if (from === to) return [];
    const rows = folder
      ? this.all('SELECT id, file FROM manuscripts WHERE workspace = ? AND substr(file, 1, ?) = ?', workspace, Array.from(from).length + 1, `${from}/`)
      : this.all('SELECT id, file FROM manuscripts WHERE workspace = ? AND file = ?', workspace, from);
    return rows.map(row => {
      const file = to + row.file.slice(from.length);
      if (this.find(workspace, file)) throw new Error('A manuscript graph already uses a destination path. Choose another name.');
      return { id: row.id, file };
    });
  }

  applyRename(plan) {
    if (plan.length) this.transaction(() => {
      for (const { id: project, file } of plan) this.run('UPDATE manuscripts SET file = ? WHERE id = ?', file, project);
    });
  }

  import(workspace, file, { source, revision }) {
    checkSource(source);
    return this.transaction(() => {
      const existing = this.find(workspace, file);
      if (existing) return existing;
      const project = randomUUID();
      this.run('INSERT INTO manuscripts VALUES (?, ?, ?, ?)', project, workspace, file, revision);
      this.insertModule(project, null, 0, 'Manuscript', source);
      return this.requireProject(workspace, file);
    });
  }

  insertModule(project, parent, position, title, source) {
    const module = randomUUID(), version = randomUUID();
    this.run(`INSERT INTO modules (id, manuscript_id, parent_id, position, title, active_version_id)
              VALUES (?, ?, ?, ?, ?, ?)`, module, project, parent, position, title, version);
    this.run('INSERT INTO versions VALUES (?, ?, 1, NULL, ?)', version, module, source);
    return module;
  }

  state(project, diskRevision) {
    const modules = this.all(`SELECT id, parent_id, position, title, active_version_id, split_version_id, use_children
                              FROM modules WHERE manuscript_id = ? ORDER BY parent_id, position`, project.id);
    const versions = this.all(`SELECT v.id, v.module_id, v.ordinal, v.parent_version_id FROM versions v
                               JOIN modules m ON m.id = v.module_id WHERE m.manuscript_id = ? ORDER BY v.ordinal`, project.id);
    const edges = [];
    for (let i = 1; i < modules.length; i++) {
      const before = modules[i - 1], after = modules[i];
      // Ordered siblings define the sequence edges, so assembly and the graph cannot diverge.
      if (after.parent_id && after.parent_id === before.parent_id) edges.push({ source: before.id, target: after.id, type: 'sequence' });
    }
    return { modules, versions, edges, stale: project.source_revision !== diskRevision };
  }

  module(project, module) {
    const row = this.get('SELECT * FROM modules WHERE manuscript_id = ? AND id = ?', project.id, id(module));
    if (!row) throw new Error('That module is not in this manuscript.');
    return row;
  }

  version(project, module, version) {
    const row = this.module(project, module);
    const found = this.get('SELECT * FROM versions WHERE module_id = ? AND id = ?', row.id, id(version));
    if (!found) throw new Error('That version is not in this module.');
    return found;
  }

  checkCapacity(project, newModules, newVersions, newBytes) {
    const { modules, versions, bytes } = this.get(`SELECT count(DISTINCT m.id) AS modules, count(*) AS versions,
      coalesce(sum(length(CAST(v.latex AS BLOB))), 0) AS bytes
      FROM modules m JOIN versions v ON v.module_id = m.id WHERE m.manuscript_id = ?`, project.id);
    if (modules + newModules > MAX_MODULES || versions + newVersions > MAX_VERSIONS || bytes + newBytes > MAX_HISTORY_BYTES) {
      throw new Error('This manuscript has reached the local graph history limit.');
    }
  }

  propose(project, module, version) {
    const row = this.module(project, module);
    if (row.split_version_id) throw new Error('This module already has a child graph.');
    const { latex } = this.version(project, module, version);
    const proposal = materializeDecomposition(latex);
    if (!proposal) throw new Error('No safe decomposition was found for this LaTeX. The source was not changed.');
    return proposal;
  }

  decompose(project, module, version) {
    return this.transaction(() => {
      const { prefix, suffix, parts } = this.propose(project, module, version);
      this.checkCapacity(project, parts.length, parts.length, parts.reduce((bytes, part) => bytes + Buffer.byteLength(part.latex), 0));
      for (const [position, part] of parts.entries()) this.insertModule(project.id, module, position, part.title, part.latex);
      this.run('UPDATE modules SET split_version_id = ?, prefix = ?, suffix = ? WHERE id = ?', version, prefix, suffix, module);
    });
  }

  modify(project, module, version, latex) {
    checkSource(latex);
    return this.transaction(() => {
      const base = this.version(project, module, version);
      if (base.latex === latex) throw new Error('Change the LaTeX before saving a new version.');
      this.checkCapacity(project, 0, 1, Buffer.byteLength(latex));
      const { ordinal } = this.get('SELECT max(ordinal) + 1 AS ordinal FROM versions WHERE module_id = ?', module);
      const next = randomUUID();
      this.run('INSERT INTO versions VALUES (?, ?, ?, ?, ?)', next, module, ordinal, base.id, latex);
      return next;
    });
  }

  activate(project, module, version) {
    this.transaction(() => {
      this.version(project, module, version);
      this.run('UPDATE modules SET use_children = CASE WHEN active_version_id = ? THEN use_children ELSE 0 END, active_version_id = ? WHERE id = ?', version, version, module);
    });
  }

  useChildren(project, module, enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Invalid assembly mode.');
    this.transaction(() => {
      const row = this.module(project, module);
      if (!row.split_version_id || (enabled && row.split_version_id !== row.active_version_id)) {
        throw new Error('Activate the version this child graph was created from before using its children.');
      }
      this.run('UPDATE modules SET use_children = ? WHERE id = ?', Number(enabled), module);
    });
  }

  assemble(project) {
    let bytes = 0;
    const chunks = [];
    const append = text => {
      bytes += Buffer.byteLength(text);
      if (bytes > MAX_SOURCE) throw new Error('The assembled manuscript exceeds the 1 MiB preview limit.');
      chunks.push(text);
    };
    const appendModule = row => {
      if (!row.use_children) { append(this.version(project, row.id, row.active_version_id).latex); return; }
      append(row.prefix);
      const children = this.all('SELECT * FROM modules WHERE parent_id = ? ORDER BY position', row.id);
      if (!children.length) throw new Error('The manuscript graph is missing child modules.');
      for (const child of children) appendModule(child);
      append(row.suffix);
    };
    const root = this.get('SELECT * FROM modules WHERE manuscript_id = ? AND parent_id IS NULL', project.id);
    if (!root) throw new Error('The manuscript graph has no root module.');
    appendModule(root);
    return chunks.join('');
  }
}

module.exports = { GraphStore };
