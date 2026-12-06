'use strict';

const { DatabaseSync } = require('node:sqlite');
const { createHash, randomUUID } = require('node:crypto');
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
const digest = value => createHash('sha256').update(value).digest('hex');
const id = value => {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw new Error('Invalid graph selection.');
  return value;
};

function checkSource(source) {
  if (typeof source !== 'string' || source.includes('\0') || /[\uD800-\uDFFF]/u.test(source) || Buffer.byteLength(source) > MAX_SOURCE) {
    throw new Error('A module must contain valid LaTeX text up to 1 MiB.');
  }
}

function graphName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Enter a name between 1 and 255 characters.');
  return name;
}

class GraphStore {
  constructor(filename) {
    if (filename !== ':memory:') closeSync(openSync(filename, 'a', 0o600));
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1500;');
      this.transaction(() => {
        const { user_version: version } = this.get('PRAGMA user_version');
        if (version < 0 || version > 9) throw new Error('This manuscript database requires another version of LaTeX Desk.');
        if (version === 0) this.db.exec(readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
        if (version < 2) this.db.exec(readFileSync(path.join(__dirname, 'migrate-2.sql'), 'utf8'));
        if (version < 3) this.db.exec(readFileSync(path.join(__dirname, 'migrate-3.sql'), 'utf8'));
        if (version < 4) this.db.exec(readFileSync(path.join(__dirname, 'migrate-4.sql'), 'utf8'));
        if (version < 5) this.db.exec(readFileSync(path.join(__dirname, 'migrate-5.sql'), 'utf8'));
        if (version < 6) this.db.exec(readFileSync(path.join(__dirname, 'migrate-6.sql'), 'utf8'));
        if (version < 7) this.db.exec(readFileSync(path.join(__dirname, 'migrate-7.sql'), 'utf8'));
        if (version < 8) this.db.exec(readFileSync(path.join(__dirname, 'migrate-8.sql'), 'utf8'));
        if (version < 9) this.db.exec(readFileSync(path.join(__dirname, 'migrate-9.sql'), 'utf8'));
        if (version < 3) this.migrateLegacyGraphs();
        if (version < 5) {
          // A v4 registration had just the root and one source version. Keep
          // untouched registrations editable; otherwise preserve the graph and
          // let the window reconcile its first sync against the original hash.
          for (const project of this.all('SELECT id, source_revision FROM manuscripts')) {
            const { nodes, versions } = this.get(`SELECT count(DISTINCT m.id) AS nodes, count(*) AS versions
              FROM modules m JOIN versions v ON v.module_id = m.id WHERE m.manuscript_id = ?`, project.id);
            if (nodes !== 2 || versions !== 2 ||
                createHash('sha256').update(this.assemble(project, undefined, Infinity)).digest('hex') !== project.source_revision) {
              this.markManaged(project);
            }
          }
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
    return this.get('SELECT id, source_revision, synced_revision, managed FROM manuscripts WHERE workspace = ? AND file = ?', workspace, file);
  }

  requireProject(workspace, file) {
    const project = this.find(workspace, file);
    if (!project) throw new Error('Import the saved document into the graph first.');
    return project;
  }

  hasMaterial(file) {
    return !!this.get('SELECT 1 FROM materials WHERE file = ?', file);
  }

  addMaterial(file) {
    this.run('INSERT OR IGNORE INTO materials (file) VALUES (?)', file);
  }

  get initialized() {
    return !!this.get("SELECT 1 FROM project_settings WHERE key = 'initialized'");
  }

  initializeProject(scope, legacy, root) {
    this.transaction(() => {
      if (this.initialized) return;
      if (legacy) {
        // Module and version rows reference one another. Validate the complete copy at commit.
        this.db.exec('PRAGMA defer_foreign_keys = ON');
        const copy = (table, query, ...params) => {
          const columns = this.all(`PRAGMA table_info(${table})`).map(column => column.name);
          const insert = this.db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
          for (const row of legacy.db.prepare(query).iterate(...params)) insert.run(...columns.map(column => row[column]));
        };
        copy('manuscripts', 'SELECT id, ? AS workspace, file, source_revision, synced_revision, managed FROM manuscripts WHERE workspace = ?', scope, root);
        copy('modules', 'SELECT m.* FROM modules m JOIN manuscripts p ON p.id = m.manuscript_id WHERE p.workspace = ?', root);
        copy('versions', `SELECT v.* FROM versions v JOIN modules m ON m.id = v.module_id
          JOIN manuscripts p ON p.id = m.manuscript_id WHERE p.workspace = ?`, root);
        copy('module_positions', `SELECT l.* FROM module_positions l JOIN modules m ON m.id = l.module_id
          JOIN manuscripts p ON p.id = m.manuscript_id WHERE p.workspace = ?`, root);
        copy('structure_undo', 'SELECT u.* FROM structure_undo u JOIN manuscripts p ON p.id = u.manuscript_id WHERE p.workspace = ?', root);
      }
      this.run("INSERT INTO project_settings VALUES ('initialized', '1')");
    });
  }

  // Preflight before touching the filesystem. If an old project already owns a
  // destination path, never merge its history into the renamed document.
  renamePlan(workspace, from, to, folder) {
    if (from === to) return [];
    const rows = folder
      ? this.all('SELECT id, file FROM manuscripts WHERE workspace = ? AND substr(file, 1, ?) = ?', workspace, Array.from(from).length + 1, `${from}/`)
      : this.all('SELECT id, file FROM manuscripts WHERE workspace = ? AND file = ?', workspace, from);
    const materials = folder
      ? this.all('SELECT file FROM materials WHERE substr(file, 1, ?) = ?', Array.from(from).length + 1, `${from}/`)
      : this.all('SELECT file FROM materials WHERE file = ?', from);
    return [...rows, ...materials].map(row => {
      const file = to + row.file.slice(from.length);
      if (this.find(workspace, file) || this.hasMaterial(file)) throw new Error('A project entry already uses a destination path. Choose another name.');
      return row.id ? { id: row.id, file } : { material: row.file, file };
    });
  }

  applyRename(plan) {
    if (plan.length) this.transaction(() => {
      for (const { id: project, file, material } of plan) {
        if (material) this.run('UPDATE materials SET file = ? WHERE file = ?', file, material);
        else this.run('UPDATE manuscripts SET file = ? WHERE id = ?', file, project);
      }
    });
  }

  import(workspace, file, disk) {
    return this.transaction(() => this.find(workspace, file) ?? this.importSnapshot(workspace, file, disk));
  }

  importSnapshot(workspace, file, { source, revision }) {
    checkSource(source);
    const project = randomUUID();
    this.run('INSERT INTO manuscripts (id, workspace, file, source_revision, synced_revision) VALUES (?, ?, ?, ?, ?)', project, workspace, file, revision, revision);
    const root = this.insertModule(project, null, 0, 'Manuscript', '');
    this.insertModule(project, root, 0, path.posix.basename(file, path.posix.extname(file)), source);
    return this.requireProject(workspace, file);
  }

  insertModule(project, parent, position, title, source, unlinked = 0) {
    const module = randomUUID(), version = randomUUID();
    this.run(`INSERT INTO modules (id, manuscript_id, parent_id, position, title, active_version_id, unlinked)
              VALUES (?, ?, ?, ?, ?, ?, ?)`, module, project, parent, position, title, version, unlinked);
    this.run('INSERT INTO versions (id, module_id, ordinal, parent_version_id, latex) VALUES (?, ?, 1, NULL, ?)', version, module, source);
    return module;
  }

  state(project, diskRevision) {
    const rootId = this.root(project).id;
    const modules = this.all(`SELECT id, parent_id, position, title, active_version_id, unlinked
                              FROM modules WHERE manuscript_id = ? AND id <> ? AND retired_by IS NULL ORDER BY parent_id, position, id`, project.id, rootId);
    const versions = this.all(`SELECT v.id, v.module_id, v.ordinal, v.label, v.parent_version_id FROM versions v
                               JOIN modules m ON m.id = v.module_id WHERE m.manuscript_id = ? AND m.id <> ?
                               AND m.retired_by IS NULL AND v.fragment_epoch = m.fragment_epoch AND v.removed = 0 ORDER BY v.ordinal`, project.id, rootId);
    const edges = [];
    for (let i = 1; i < modules.length; i++) {
      const before = modules[i - 1], after = modules[i];
      // Ordered siblings define the sequence edges, so assembly and the graph cannot diverge.
      if (after.parent_id && after.parent_id === before.parent_id) edges.push({ source: before.id, target: after.id, type: 'sequence' });
    }
    const undo = this.get('SELECT blocked, undo_state FROM structure_undo WHERE manuscript_id = ?', project.id);
    const inverse = undo && JSON.parse(undo.undo_state);
    const structureUndo = undo ? { blocked: !!undo.blocked, affected: inverse.move ? [] : [inverse.parent, ...inverse.created],
      ...(inverse.move && { kind: 'placement' }) } : null;
    const positions = Object.fromEntries(this.all(`SELECT l.module_id, l.x, l.y FROM module_positions l
      JOIN modules m ON m.id = l.module_id WHERE m.manuscript_id = ? AND m.retired_by IS NULL`, project.id)
      .map(({ module_id, x, y }) => [module_id, { x, y }]));
    return { rootId, modules, versions, edges, positions, structureUndo, placementRevision: this.placementRevision(project), managed: !!project.managed,
      stale: (project.synced_revision ?? project.source_revision) !== diskRevision };
  }

  markManaged(project) {
    this.run('UPDATE manuscripts SET managed = 1 WHERE id = ? AND managed = 0', project.id);
  }

  recordSync(project, revision) {
    this.run('UPDATE manuscripts SET synced_revision = ? WHERE id = ?', revision, project.id);
  }

  rebasePlain(project, source, revision) {
    this.transaction(() => {
      if (this.get('SELECT managed FROM manuscripts WHERE id = ?', project.id).managed) throw new Error('Edit the modules to update this manuscript.');
      const [module] = this.children(this.root(project).id);
      this.run('UPDATE versions SET latex = ? WHERE id = ?', source, module.active_version_id);
      this.run('UPDATE manuscripts SET source_revision = ?, synced_revision = ? WHERE id = ?', revision, revision, project.id);
    });
  }

  module(project, module) {
    const row = this.get('SELECT * FROM modules WHERE manuscript_id = ? AND id = ? AND retired_by IS NULL', project.id, id(module));
    if (!row) throw new Error('That module is not in this manuscript.');
    return row;
  }

  version(project, module, version) {
    const row = this.module(project, module);
    const found = this.get('SELECT * FROM versions WHERE module_id = ? AND id = ? AND fragment_epoch = ? AND removed = 0', row.id, id(version), row.fragment_epoch);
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
    if (!row.parent_id && !row.unlinked) throw new Error('The manuscript root is not an editable module.');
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

  renameModule(project, module, name) {
    this.transaction(() => {
      const row = this.visibleModule(project, module);
      this.run('UPDATE modules SET title = ? WHERE id = ?', graphName(name), row.id);
    });
  }

  renameVersion(project, module, version, name) {
    this.transaction(() => {
      this.visibleModule(project, module);
      const row = this.version(project, module, version);
      this.run('UPDATE versions SET label = ? WHERE id = ?', graphName(name), row.id);
    });
  }

  modify(project, module, version, latex) {
    checkSource(latex);
    return this.transaction(() => {
      const row = this.visibleModule(project, module);
      const base = this.version(project, module, version);
      this.checkCapacity(project, 0, 1, Buffer.byteLength(latex));
      const next = this.appendVersion(row, base.id, latex);
      if (!row.unlinked) this.blockUndo(project);
      return next;
    });
  }

  saveVersion(project, module, version, previous, latex) {
    checkSource(latex);
    this.transaction(() => {
      const row = this.visibleModule(project, module);
      const base = this.version(project, module, version);
      if (base.latex !== previous) throw new Error('This version changed elsewhere. Your edits have not been saved.');
      if (base.latex === latex) return;
      this.checkCapacity(project, 0, 0, Buffer.byteLength(latex) - Buffer.byteLength(base.latex));
      this.run('UPDATE versions SET latex = ? WHERE id = ?', latex, base.id);
      if (!row.unlinked) this.blockUndo(project);
    });
  }

  deleteVersion(project, module, version, deleteModule) {
    if (typeof deleteModule !== 'boolean') throw new Error('Invalid delete request.');
    return this.transaction(() => {
      const row = this.visibleModule(project, module);
      this.version(project, module, version);
      const remaining = this.all(`SELECT id FROM versions WHERE module_id = ? AND fragment_epoch = ?
        AND removed = 0 AND id <> ? ORDER BY ordinal DESC`, module, row.fragment_epoch, version);
      if (deleteModule !== !remaining.length) throw new Error('The remaining versions changed. Refresh the graph and try again.');
      if (remaining.length) {
        const selected = row.active_version_id === version ? remaining[0].id : row.active_version_id;
        this.run('UPDATE modules SET active_version_id = ? WHERE id = ?', selected, module);
        this.run('UPDATE versions SET removed = 1 WHERE id = ?', version);
        if (!row.unlinked) this.blockUndo(project);
        return { version: selected };
      }
      if (row.unlinked) {
        this.run('UPDATE modules SET retired_by = ? WHERE id = ?', randomUUID(), row.id);
        return {};
      }
      // Delete only this module's contribution, not its children's text.
      const children = this.children(module);
      const siblings = this.children(row.parent_id).map(item => item.id);
      for (const child of children) this.moveModule(child.id, row.parent_id);
      this.retire(project, module, randomUUID());
      const order = siblings.flatMap(item => item === module ? children.map(child => child.id) : item);
      this.orderChildren(row.parent_id, order);
      this.blockUndo(project);
      return { opened: children[0]?.id ?? order[Math.min(siblings.indexOf(module), order.length - 1)] };
    });
  }

  activate(project, module, version) {
    this.transaction(() => {
      const row = this.visibleModule(project, module);
      this.version(project, module, version);
      if (row.active_version_id !== version) {
        this.run('UPDATE modules SET active_version_id = ? WHERE id = ?', version, module);
        if (!row.unlinked) this.blockUndo(project);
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
    return this.get('SELECT * FROM modules WHERE manuscript_id = ? AND parent_id IS NULL AND unlinked = 0 AND retired_by IS NULL', project.id);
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
    this.markManaged(project);
    this.run('UPDATE structure_undo SET blocked = 1 WHERE manuscript_id = ?', project.id);
  }

  assertUnchanged(project, before) {
    if (this.assemble(project, undefined, Infinity) !== before) throw new Error('The structure change would alter the assembled LaTeX. Nothing was changed.');
  }

  recordStructure(project, action, inverse, before) {
    this.assertUnchanged(project, before);
    this.saveStructureUndo(project, action, inverse);
  }

  saveStructureUndo(project, action, inverse) {
    this.markManaged(project);
    this.run(`INSERT INTO structure_undo (manuscript_id, action_id, undo_state) VALUES (?, ?, ?)
      ON CONFLICT(manuscript_id) DO UPDATE SET action_id = excluded.action_id, undo_state = excluded.undo_state, blocked = 0`,
    project.id, action, JSON.stringify(inverse));
  }

  placementRevision(project) {
    return digest(JSON.stringify(this.all(`SELECT id, parent_id, position FROM modules
      WHERE manuscript_id = ? AND retired_by IS NULL ORDER BY id`, project.id)));
  }

  writePositions(project, positions) {
    if (!Array.isArray(positions) || positions.length > MAX_MODULES) throw new Error('Invalid canvas layout.');
    for (const point of positions) {
      const { module, x, y } = point ?? {};
      if (![x, y].every(n => Number.isInteger(n) && n >= 0 && n <= 24000)) throw new Error('Invalid canvas position.');
      this.module(project, module);
      this.run(`INSERT INTO module_positions VALUES (?, ?, ?)
        ON CONFLICT(module_id) DO UPDATE SET x = excluded.x, y = excluded.y`, module, x, y);
    }
  }

  positionModules(project, positions) {
    this.transaction(() => this.writePositions(project, positions));
  }

  createModule(project, name, point) {
    return this.transaction(() => {
      this.checkCapacity(project, 1, 1, 0);
      const module = this.insertModule(project.id, null, 0, graphName(name), '', 1);
      if (point !== undefined) this.writePositions(project, [{ ...point, module }]);
      return module;
    });
  }

  placeModule(project, module, placement) {
    return this.transaction(() => {
      const row = this.visibleModule(project, module);
      const { target, relation, index, revision, positions } = placement ?? {};
      if (revision !== this.placementRevision(project)) throw new Error('The graph changed. Refresh and choose the placement again.');
      const anchor = this.module(project, target);
      if (anchor.unlinked) throw new Error('Choose a target in the Manuscript tree.');
      if (anchor.id === row.id) throw new Error('A module cannot be placed relative to itself.');
      if (!['before', 'after', 'child'].includes(relation) || (relation !== 'child' && !anchor.parent_id)) {
        throw new Error('Invalid placement. The Manuscript root only accepts children.');
      }
      const parent = relation === 'child' ? anchor.id : anchor.parent_id;
      for (let ancestor = parent; ancestor; ancestor = this.module(project, ancestor).parent_id) {
        if (ancestor === row.id) throw new Error('A module cannot be moved into its own branch.');
      }
      const oldOrder = row.parent_id ? this.children(row.parent_id).map(item => item.id) : [];
      const destination = this.children(parent).map(item => item.id).filter(item => item !== row.id);
      const slot = relation === 'child' ? index : destination.indexOf(anchor.id) + Number(relation === 'after');
      if (!Number.isInteger(slot) || slot < 0 || slot > destination.length) throw new Error('Invalid child position.');
      destination.splice(slot, 0, row.id);
      if (parent === row.parent_id && destination.every((item, i) => item === oldOrder[i])) return row.id;

      const before = digest(this.assemble(project, undefined, Infinity));
      const destinationOrder = parent === row.parent_id ? undefined : this.children(parent).map(item => item.id);
      if (parent !== row.parent_id) {
        this.moveModule(row.id, parent);
        if (row.parent_id) this.orderChildren(row.parent_id, oldOrder.filter(item => item !== row.id));
      }
      this.orderChildren(parent, destination);
      if (positions !== undefined) this.writePositions(project, positions);
      this.saveStructureUndo(project, randomUUID(), { move: row.id, from: row.parent_id, to: parent, oldOrder, destinationOrder, before });
      return row.id;
    });
  }

  splitFile(workspace, file, disk, revision, line, edited) {
    return this.transaction(() => {
      if (disk.revision !== revision) throw new Error('The saved file changed on disk. Reopen it before splitting.');
      const project = this.find(workspace, file) ?? this.importSnapshot(workspace, file, disk);
      const [first, ...others] = this.children(this.root(project).id);
      if (!first || others.length || this.children(first.id).length || (project.synced_revision ?? project.source_revision) !== disk.revision ||
          this.version(project, first.id, first.active_version_id).latex !== disk.source) {
        throw new Error('The graph no longer matches the original file. Open the relevant module to split it.');
      }
      if (edited !== undefined) {
        checkSource(edited);
        const endings = new Set(disk.source.match(/\r\n|\r|\n/g) ?? []);
        const ending = endings.size === 1 ? [...endings][0] : '\n';
        const bom = disk.source.startsWith('\ufeff') && !edited.startsWith('\ufeff') ? '\ufeff' : '';
        const base = this.version(project, first.id, first.active_version_id);
        this.updateFragment(project, base, disk.source, bom + edited.replace(/\r\n?|\n/g, ending));
      }
      return { project, opened: this.applySplit(project, first.id, first.active_version_id, line) };
    });
  }

  updateFragment(project, base, previous, latex) {
    checkSource(latex);
    if (base.latex !== previous) throw new Error('This version changed elsewhere. Reopen it before splitting.');
    if (latex === previous) return;
    this.checkCapacity(project, 0, 0, Buffer.byteLength(latex) - Buffer.byteLength(previous));
    this.run('UPDATE versions SET latex = ? WHERE id = ?', latex, base.id);
  }

  split(project, module, version, line, approved) {
    return this.transaction(() => {
      if (approved !== undefined) {
        const row = this.visibleModule(project, module);
        const base = this.version(project, module, version);
        this.updateFragment(project, base, approved.previous, approved.latex);
        if (row.active_version_id !== version) {
          if (approved.activate !== true) throw new Error('The active version changed. Refresh the graph and try again.');
          this.run('UPDATE modules SET active_version_id = ? WHERE id = ?', version, module);
        }
      }
      return this.applySplit(project, module, version, line);
    });
  }

  applySplit(project, module, version, line) {
    const row = this.visibleModule(project, module);
    if (row.unlinked) throw new Error('Link this module to the manuscript before splitting it.');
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
    this.run('UPDATE modules SET parent_id = ?, position = ?, unlinked = 0 WHERE id = ?', parent, this.nextPosition(parent), module);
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

  resetGraph(project) {
    return this.transaction(() => {
      const root = this.root(project);
      const children = this.children(root.id);
      if (children.length === 1 && !this.children(children[0].id).length) {
        throw new Error('The graph already has one module under the manuscript root.');
      }
      const before = this.assemble(project);
      checkSource(before);
      this.checkCapacity(project, 1, 1, Buffer.byteLength(before));
      const order = children.map(child => child.id), action = randomUUID();
      for (const child of order) this.retire(project, child, action);
      const title = children[0]?.title ?? 'Source';
      const module = this.insertModule(project.id, root.id, 0, title, before);
      this.recordStructure(project, action, { parent: root.id, order, created: [module], reset: true }, before);
      return module;
    });
  }

  undoStructure(project) {
    return this.transaction(() => {
      const undo = this.get('SELECT action_id, undo_state, blocked FROM structure_undo WHERE manuscript_id = ?', project.id);
      if (!undo) throw new Error('There is no structure change to undo.');
      if (undo.blocked) throw new Error('Cannot undo this structure change because the graph has newer saved edits.');
      const inverse = JSON.parse(undo.undo_state);
      if (inverse.move) {
        const { move, from, to, oldOrder, destinationOrder, before } = inverse;
        if (from !== to) {
          if (from) this.moveModule(move, from);
          else this.run('UPDATE modules SET parent_id = NULL, position = 0, unlinked = 1 WHERE id = ?', move);
          this.orderChildren(to, destinationOrder);
        }
        if (from) this.orderChildren(from, oldOrder);
        if (digest(this.assemble(project, undefined, Infinity)) !== before) {
          throw new Error('Undo would not restore the previous manuscript text. Nothing was changed.');
        }
        this.run('DELETE FROM structure_undo WHERE manuscript_id = ?', project.id);
        return move;
      }
      const { parent, order, created, retired, promoted, version, epoch, reset } = inverse;
      const before = this.assemble(project, undefined, Infinity), archive = randomUUID();
      for (const module of created) this.retire(project, module, archive);
      if (reset) {
        for (const module of order) {
          this.run('UPDATE modules SET position = ?, retired_by = NULL WHERE id = ? AND retired_by = ?', this.nextPosition(parent), module, undo.action_id);
        }
        this.run('UPDATE modules SET retired_by = NULL WHERE manuscript_id = ? AND retired_by = ?', project.id, undo.action_id);
      } else {
        if (retired) {
          this.run('UPDATE modules SET position = ?, retired_by = NULL WHERE id = ? AND retired_by = ?', this.nextPosition(parent), retired, undo.action_id);
          for (const module of promoted) this.moveModule(module, retired);
          this.orderChildren(retired, promoted);
        }
        this.run('UPDATE modules SET active_version_id = ?, fragment_epoch = ? WHERE id = ?', version, epoch, parent);
      }
      this.orderChildren(parent, order);
      this.assertUnchanged(project, before);
      this.run('DELETE FROM structure_undo WHERE manuscript_id = ?', project.id);
      return reset ? order[0] : parent;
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
      if (row.parent_id || row.unlinked) append(this.version(project, row.id, row.active_version_id).latex);
      for (const child of this.children(row.id)) appendModule(child);
    };
    const root = module ? this.module(project, module) : this.root(project);
    if (!root) throw new Error('The manuscript graph has no root module.');
    appendModule(root);
    return chunks.join('');
  }
}

module.exports = { GraphStore };
