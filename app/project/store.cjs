'use strict';

const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { closeSync, openSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { splitBeforeLine } = require('./manual-structure.cjs');

const MAX_SOURCE = 1024 * 1024;
const MAX_MODULES = 400;
const MAX_VERSIONS = 800;
const MAX_HISTORY_BYTES = 64 * MAX_SOURCE;
// Leave existing UNIQUE(parent_id, position) intact. Live siblings are compact;
// temporary moves and retired subtree roots occupy separate position ranges.
const REORDER_OFFSET = 10_000;
const RETIRED_START = 1_000_000;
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
        if (version < 0 || version > 3) throw new Error('This manuscript database requires another version of LaTeX Desk.');
        if (version === 0) this.db.exec(readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
        if (version < 2) this.db.exec(readFileSync(path.join(__dirname, 'migrate-2.sql'), 'utf8'));
        if (version < 3) {
          this.db.exec(readFileSync(path.join(__dirname, 'migrate-3.sql'), 'utf8'));
          this.migrateLegacyGraphs();
        }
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

  import(workspace, file, disk) {
    return this.transaction(() => this.find(workspace, file) ?? this.importSnapshot(workspace, file, disk));
  }

  importSnapshot(workspace, file, { source, revision }) {
    checkSource(source);
    const project = randomUUID();
    this.run('INSERT INTO manuscripts VALUES (?, ?, ?, ?)', project, workspace, file, revision);
    const root = this.insertModule(project, null, 0, 'Manuscript', '');
    this.insertModule(project, root, 0, path.posix.basename(file, path.posix.extname(file)), source);
    return this.requireProject(workspace, file);
  }

  insertModule(project, parent, position, title, source) {
    const module = randomUUID(), version = randomUUID();
    this.run(`INSERT INTO modules (id, manuscript_id, parent_id, position, title, active_version_id)
              VALUES (?, ?, ?, ?, ?, ?)`, module, project, parent, position, title, version);
    this.run('INSERT INTO versions (id, module_id, ordinal, parent_version_id, latex) VALUES (?, ?, 1, NULL, ?)', version, module, source);
    return module;
  }

  state(project, diskRevision) {
    const rootId = this.root(project).id;
    const modules = this.all(`SELECT id, parent_id, position, title, active_version_id
                              FROM modules WHERE manuscript_id = ? AND parent_id IS NOT NULL AND retired_by IS NULL ORDER BY parent_id, position`, project.id);
    const versions = this.all(`SELECT v.id, v.module_id, v.ordinal, v.parent_version_id FROM versions v
                               JOIN modules m ON m.id = v.module_id WHERE m.manuscript_id = ? AND m.parent_id IS NOT NULL
                               AND m.retired_by IS NULL AND v.fragment_epoch = m.fragment_epoch ORDER BY v.ordinal`, project.id);
    const edges = [];
    for (let i = 1; i < modules.length; i++) {
      const before = modules[i - 1], after = modules[i];
      // Ordered siblings define the sequence edges, so assembly and the graph cannot diverge.
      if (after.parent_id && after.parent_id === before.parent_id) edges.push({ source: before.id, target: after.id, type: 'sequence' });
    }
    const undo = this.get('SELECT blocked, undo_state FROM structure_undo WHERE manuscript_id = ?', project.id);
    const inverse = undo && JSON.parse(undo.undo_state);
    const structureUndo = undo ? { blocked: !!undo.blocked, affected: [inverse.parent, ...inverse.created] } : null;
    return { rootId, modules, versions, edges, structureUndo, stale: project.source_revision !== diskRevision };
  }

  module(project, module) {
    const row = this.get('SELECT * FROM modules WHERE manuscript_id = ? AND id = ? AND retired_by IS NULL', project.id, id(module));
    if (!row) throw new Error('That module is not in this manuscript.');
    return row;
  }

  version(project, module, version) {
    const row = this.module(project, module);
    const found = this.get('SELECT * FROM versions WHERE module_id = ? AND id = ? AND fragment_epoch = ?', row.id, id(version), row.fragment_epoch);
    if (!found) throw new Error('That version is not available for the current module boundaries.');
    return found;
  }

  checkCapacity(project, newModules, newVersions, newBytes) {
    const { modules, versions, bytes } = this.get(`SELECT count(DISTINCT m.id) AS modules, count(*) AS versions,
      coalesce(sum(length(CAST(v.latex AS BLOB))), 0) AS bytes
      FROM modules m JOIN versions v ON v.module_id = m.id WHERE m.manuscript_id = ? AND (m.retired_by IS NULL OR m.retired_by NOT LIKE 'legacy:%')`, project.id);
    if (modules + newModules > MAX_MODULES || versions + newVersions > MAX_VERSIONS || bytes + newBytes > MAX_HISTORY_BYTES) {
      throw new Error('This manuscript has reached the local graph history limit.');
    }
  }

  visibleModule(project, module) {
    const row = this.module(project, module);
    if (!row.parent_id) throw new Error('The manuscript root is not an editable module.');
    return row;
  }

  migrateLegacyGraphs() {
    for (const project of this.all('SELECT id, file FROM manuscripts')) {
      const root = this.root(project);
      if (!root) throw new Error('Cannot migrate a manuscript without a root.');
      const legacyAssembly = row => row.use_children
        ? row.prefix + this.children(row.id).map(legacyAssembly).join('') + row.suffix
        : this.version(project, row.id, row.active_version_id).latex;
      const before = legacyAssembly(root);
      const fragment = (title, latex) => ({ title, latex, children: [] });
      const descriptor = row => row.use_children ? {
        title: row.title, latex: row.prefix, children: describeChildren(row),
      } : fragment(row.title, this.version(project, row.id, row.active_version_id).latex);
      const describeChildren = row => [
        ...this.children(row.id).map(descriptor),
        ...(row.suffix ? [fragment('Trailing LaTeX', row.suffix)] : []),
      ];
      const nodes = root.use_children ? [
        ...(root.prefix ? [fragment('Leading LaTeX', root.prefix)] : []), ...describeChildren(root),
      ] : [fragment(path.posix.basename(project.file, path.posix.extname(project.file)), before)];
      // Preserve every old version and branch, but never offer an old complete
      // source as an active fragment beside its converted descendants.
      for (const old of this.children(root.id)) this.retire(project, old.id, `legacy:${project.id}`);
      this.run('UPDATE modules SET split_version_id = NULL, prefix = \'\', suffix = \'\', use_children = 0 WHERE id = ?', root.id);
      const insert = (node, parent, position) => {
        const module = this.insertModule(project.id, parent, position, node.title, node.latex);
        node.children.forEach((child, index) => insert(child, module, index));
      };
      nodes.forEach((node, index) => insert(node, root.id, index));
      this.assertUnchanged(project, before);
      // Old undo payloads refer to the replaced layout; the archived DB rows remain.
      this.run('DELETE FROM structure_undo WHERE manuscript_id = ?', project.id);
    }
  }

  modify(project, module, version, latex) {
    checkSource(latex);
    return this.transaction(() => {
      const row = this.visibleModule(project, module);
      const base = this.version(project, module, version);
      if (base.latex === latex) throw new Error('Change the LaTeX before saving a new version.');
      this.checkCapacity(project, 0, 1, Buffer.byteLength(latex));
      const next = this.appendVersion(row, base.id, latex);
      this.blockUndo(project);
      return next;
    });
  }

  activate(project, module, version) {
    this.transaction(() => {
      const row = this.visibleModule(project, module);
      this.version(project, module, version);
      if (row.active_version_id !== version) {
        this.run('UPDATE modules SET active_version_id = ? WHERE id = ?', version, module);
        this.blockUndo(project);
      }
    });
  }

  appendVersion(row, parentVersion, latex, epoch = row.fragment_epoch) {
    const { ordinal } = this.get('SELECT max(ordinal) + 1 AS ordinal FROM versions WHERE module_id = ?', row.id);
    const next = randomUUID();
    this.run('INSERT INTO versions (id, module_id, ordinal, parent_version_id, latex, fragment_epoch) VALUES (?, ?, ?, ?, ?, ?)',
      next, row.id, ordinal, parentVersion, latex, epoch);
    return next;
  }

  replaceFragment(row, latex, epoch) {
    const next = this.appendVersion(row, row.active_version_id, latex, epoch);
    this.run('UPDATE modules SET active_version_id = ?, fragment_epoch = ? WHERE id = ?', next, epoch, row.id);
  }

  root(project) {
    return this.get('SELECT * FROM modules WHERE manuscript_id = ? AND parent_id IS NULL AND retired_by IS NULL', project.id);
  }

  children(parent) {
    return this.all('SELECT * FROM modules WHERE parent_id = ? AND retired_by IS NULL ORDER BY position', parent);
  }

  nextPosition(parent) {
    return this.get('SELECT coalesce(max(position) + 1, 0) AS next FROM modules WHERE parent_id = ? AND retired_by IS NULL', parent).next;
  }

  orderChildren(parent, ids) {
    const existing = new Set(this.children(parent).map(row => row.id));
    if (ids.length !== existing.size || !ids.every(module => existing.delete(module))) {
      throw new Error('The sibling order changed. Refresh the graph and try again.');
    }
    this.run('UPDATE modules SET position = position + ? WHERE parent_id = ? AND retired_by IS NULL', REORDER_OFFSET, parent);
    for (const [position, module] of ids.entries()) this.run('UPDATE modules SET position = ? WHERE id = ?', position, module);
  }

  retire(project, module, action) {
    const row = this.module(project, module);
    if (!row.parent_id) throw new Error('The manuscript root cannot be retired.');
    const { highest } = this.get('SELECT max(position) AS highest FROM modules WHERE parent_id = ?', row.parent_id);
    this.run('UPDATE modules SET position = ? WHERE id = ?', Math.max(RETIRED_START, highest + 1), module);
    this.run(`WITH RECURSIVE subtree(id) AS (
      SELECT ? UNION ALL SELECT m.id FROM modules m JOIN subtree s ON m.parent_id = s.id WHERE m.retired_by IS NULL
    ) UPDATE modules SET retired_by = ? WHERE id IN (SELECT id FROM subtree)`, module, action);
  }

  blockUndo(project) {
    this.run('UPDATE structure_undo SET blocked = 1 WHERE manuscript_id = ?', project.id);
  }

  assertUnchanged(project, before) {
    if (this.assemble(project, undefined, Infinity) !== before) throw new Error('The structure change would alter the assembled LaTeX. Nothing was changed.');
  }

  recordStructure(project, action, inverse, before) {
    this.assertUnchanged(project, before);
    this.run(`INSERT INTO structure_undo (manuscript_id, action_id, undo_state) VALUES (?, ?, ?)
      ON CONFLICT(manuscript_id) DO UPDATE SET action_id = excluded.action_id, undo_state = excluded.undo_state, blocked = 0`,
    project.id, action, JSON.stringify(inverse));
  }

  splitFile(workspace, file, disk, revision, line) {
    return this.transaction(() => {
      if (disk.revision !== revision) throw new Error('The saved file changed on disk. Reopen it before splitting.');
      const project = this.find(workspace, file) ?? this.importSnapshot(workspace, file, disk);
      const [first, ...others] = this.children(this.root(project).id);
      if (!first || others.length || this.children(first.id).length || project.source_revision !== disk.revision ||
          this.version(project, first.id, first.active_version_id).latex !== disk.source) {
        throw new Error('The graph no longer matches the original file. Open the relevant module to split it.');
      }
      return { project, opened: this.applySplit(project, first.id, first.active_version_id, line) };
    });
  }

  split(project, module, version, line) {
    return this.transaction(() => this.applySplit(project, module, version, line));
  }

  applySplit(project, module, version, line) {
    const row = this.visibleModule(project, module);
    if (version !== row.active_version_id) throw new Error('Activate this saved version before splitting it.');
    const { latex } = this.version(project, module, version);
    const [upper, lower] = splitBeforeLine(latex, line);
    const before = this.assemble(project, undefined, Infinity);
    this.checkCapacity(project, 1, 2, Buffer.byteLength(latex));
    const order = this.children(module).map(child => child.id);
    const action = randomUUID();
    this.replaceFragment(row, upper, action);
    const child = this.insertModule(project.id, module, this.nextPosition(module), `Part ${order.length + 2}`, lower);
    this.orderChildren(module, [child, ...order]);
    this.recordStructure(project, action, { parent: module, order, created: [child], version: row.active_version_id, epoch: row.fragment_epoch }, before);
    return child;
  }

  moveModule(module, parent) {
    this.run('UPDATE modules SET parent_id = ?, position = ? WHERE id = ?', parent, this.nextPosition(parent), module);
  }

  mergeFirst(project, module, child, version) {
    return this.transaction(() => {
      const parent = this.visibleModule(project, module), first = this.visibleModule(project, child);
      const order = this.children(parent.id).map(item => item.id);
      if (order[0] !== first.id) throw new Error('Merge requires the parent’s first child.');
      if (parent.active_version_id !== version) throw new Error('Activate this saved version before merging.');
      const before = this.assemble(project, undefined, Infinity);
      const latex = this.version(project, parent.id, version).latex + this.version(project, first.id, first.active_version_id).latex;
      checkSource(latex);
      this.checkCapacity(project, 0, 1, Buffer.byteLength(latex));
      const action = randomUUID();
      const promoted = this.children(first.id).map(item => item.id);
      for (const id of promoted) this.moveModule(id, parent.id);
      this.retire(project, first.id, action);
      this.replaceFragment(parent, latex, action);
      this.orderChildren(parent.id, [...promoted, ...order.slice(1)]);
      this.recordStructure(project, action, { parent: parent.id, order, created: [], retired: first.id, promoted,
        version, epoch: parent.fragment_epoch }, before);
      return parent.id;
    });
  }

  undoStructure(project) {
    return this.transaction(() => {
      const undo = this.get('SELECT action_id, undo_state, blocked FROM structure_undo WHERE manuscript_id = ?', project.id);
      if (!undo) throw new Error('There is no manual structure change to undo.');
      if (undo.blocked) throw new Error('Cannot undo this structure change because the graph has newer saved edits.');
      const { parent, order, created, retired, promoted, version, epoch } = JSON.parse(undo.undo_state);
      const before = this.assemble(project, undefined, Infinity), archive = randomUUID();
      for (const module of created) this.retire(project, module, archive);
      if (retired) {
        this.run('UPDATE modules SET position = ?, retired_by = NULL WHERE id = ? AND retired_by = ?', this.nextPosition(parent), retired, undo.action_id);
        for (const module of promoted) this.moveModule(module, retired);
        this.orderChildren(retired, promoted);
      }
      this.run('UPDATE modules SET active_version_id = ?, fragment_epoch = ? WHERE id = ?', version, epoch, parent);
      this.orderChildren(parent, order);
      this.assertUnchanged(project, before);
      this.run('DELETE FROM structure_undo WHERE manuscript_id = ?', project.id);
      return parent;
    });
  }

  assemble(project, module, limit = MAX_SOURCE) {
    let bytes = 0;
    const chunks = [];
    const append = text => {
      bytes += Buffer.byteLength(text);
      if (bytes > limit) throw new Error('The assembled manuscript exceeds the 1 MiB preview limit.');
      chunks.push(text);
    };
    const appendModule = row => {
      if (row.parent_id) append(this.version(project, row.id, row.active_version_id).latex);
      for (const child of this.children(row.id)) appendModule(child);
    };
    const root = module ? this.module(project, module) : this.root(project);
    if (!root) throw new Error('The manuscript graph has no root module.');
    appendModule(root);
    return chunks.join('');
  }
}

module.exports = { GraphStore };
