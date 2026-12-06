'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { GraphStore } = require('../app/project/store.cjs');
const { splitBeforeLine } = require('../app/project/manual-structure.cjs');

const TEX = '\uFEFF\\begin{verbatim}\r\nα😀 first\r\nβ second\r\nγ third\r\n\\end{verbatim}\r\nTail\r\n';
const DISK = { source: TEX, revision: 'r1' };
const FILE = 'paper.tex', WORKSPACE = '/papers';
const open = t => {
  const store = new GraphStore(':memory:');
  t.after(() => store.close());
  return store;
};
const top = (store, project) => store.children(store.root(project).id)[0];
const own = (store, project, module) => store.version(project, module.id, store.module(project, module.id).active_version_id).latex;
const split = (store, project, module, line) => store.split(project, module, store.module(project, module).active_version_id, line);
const merge = (store, project, parent, child) => store.mergeFirst(project, parent, child, store.module(project, parent).active_version_id);

test('manual split uses physical lines and preserves every byte, including mixed line endings', () => {
  assert.deepEqual(splitBeforeLine('🖋 first\r\nμ second\rthird\nlast', 3), ['🖋 first\r\nμ second\r', 'third\nlast']);
  assert.deepEqual(splitBeforeLine(TEX, 3), ['\uFEFF\\begin{verbatim}\r\nα😀 first\r\n', 'β second\r\nγ third\r\n\\end{verbatim}\r\nTail\r\n']);
  for (const line of [0, 1, 2.5, '2', 'invalid', 2 ** 49]) assert.throws(() => splitBeforeLine(TEX, line), /Choose a line/);
  assert.throws(() => splitBeforeLine('A\r\n', 2), /Choose a line/);
});

test('splitting a registered file keeps the upper module ID and protects against stale disk revisions', t => {
  const store = open(t);
  assert.throws(() => store.splitFile(WORKSPACE, FILE, DISK, 'stale revision', 3), /changed on disk/);
  assert.throws(() => store.splitFile(WORKSPACE, FILE, DISK, 'r1', 1), /Choose a line/);
  assert.equal(store.find(WORKSPACE, FILE), undefined);
  const project = store.import(WORKSPACE, FILE, DISK);
  const parent = top(store, project);
  const { opened } = store.splitFile(WORKSPACE, FILE, DISK, 'r1', 3);
  assert.equal(top(store, project).id, parent.id);
  assert.equal(store.children(parent.id)[0].id, opened);
  assert.equal(own(store, project, parent), splitBeforeLine(TEX, 3)[0]);
  assert.equal(store.assemble(project, opened), splitBeforeLine(TEX, 3)[1]);
  assert.throws(() => store.splitFile(WORKSPACE, FILE, DISK, 'r1', 3), /Open the relevant module/);
  assert.throws(() => store.activate(project, parent.id, parent.active_version_id), /current module boundaries/);
  assert.equal(store.undoStructure(project), parent.id);
  assert.deepEqual(store.children(parent.id), []);
  assert.equal(top(store, project).active_version_id, parent.active_version_id);
  assert.equal(store.assemble(project), TEX);
});

test('approved edits and activation are committed only if the split succeeds', t => {
  const store = open(t);
  const project = store.import(WORKSPACE, FILE, DISK), module = top(store, project);
  const inactive = store.modify(project, module.id, module.active_version_id, 'Original alternative\r\nLast line');
  const approved = { previous: 'Original alternative\r\nLast line', latex: 'Edited 😀\r\nLower\r\n', activate: true };
  assert.throws(() => store.split(project, module.id, inactive, 99, approved), /Choose a line/);
  assert.equal(store.assemble(project), TEX);
  assert.equal(store.version(project, module.id, inactive).latex, approved.previous);
  const lower = store.split(project, module.id, inactive, 2, approved);
  assert.equal(store.assemble(project, lower), 'Lower\r\n');
  assert.equal(store.assemble(project), approved.latex);
  store.undoStructure(project);
  assert.equal(store.module(project, module.id).active_version_id, inactive);
  assert.equal(store.assemble(project), approved.latex);
});

test('a split of the edited file text keeps the original revision and line endings', t => {
  const store = open(t);
  const { project, opened } = store.splitFile(WORKSPACE, FILE, DISK, 'r1', 2, 'Edited\nLower\n');
  assert.equal(store.assemble(project, opened), 'Lower\r\n');
  assert.equal(store.assemble(project), '\ufeffEdited\r\nLower\r\n');
  assert.equal(store.state(project, DISK.revision).stale, false);
});

test('repeated splits prepend children and splitting a child goes one level deeper', t => {
  const store = open(t);
  const project = store.import(WORKSPACE, FILE, DISK), parent = top(store, project).id;
  const last = split(store, project, parent, 5);
  const next = split(store, project, parent, 3);
  const first = split(store, project, parent, 2);
  assert.deepEqual(store.children(parent).map(child => child.id), [first, next, last]);
  const deeper = split(store, project, next, 2);
  assert.equal(store.children(next)[0].id, deeper);
  assert.equal(store.assemble(project), TEX);
  assert.equal(store.state(project, 'r1').modules.length, 5);
});

test('first-child merge keeps the parent, promotes grandchildren in order, and can be undone', t => {
  const store = open(t);
  const project = store.import(WORKSPACE, FILE, DISK), parent = top(store, project);
  const tail = split(store, project, parent.id, 5);
  const first = split(store, project, parent.id, 3);
  const grandchild = split(store, project, first, 2);
  const before = store.state(project, 'r1');
  assert.throws(() => merge(store, project, parent.id, tail), /first child/);
  assert.equal(merge(store, project, parent.id, first), parent.id);
  assert.equal(own(store, project, parent), splitBeforeLine(TEX, 4)[0]);
  assert.deepEqual(store.children(parent.id).map(child => child.id), [grandchild, tail]);
  assert.equal(store.assemble(project), TEX);
  assert.equal(store.undoStructure(project), parent.id);
  assert.deepEqual(store.state(project, 'r1').modules, before.modules);
  assert.deepEqual(store.state(project, 'r1').versions, before.versions);
  assert.equal(store.assemble(project), TEX);
});

test('reset compiles only the replacement module and undo restores exactly the previous live tree', t => {
  const store = open(t);
  const project = store.import(WORKSPACE, FILE, DISK), parent = top(store, project).id;
  const retired = split(store, project, parent, 3);
  merge(store, project, parent, retired);
  const child = split(store, project, parent, 4);
  const grandchild = split(store, project, child, 2);
  const revision = store.modify(project, grandchild, store.module(project, grandchild).active_version_id, 'Graph-only edit\r\n');
  store.activate(project, grandchild, revision);
  const before = store.assemble(project);
  const stateBefore = store.state(project, 'r1');
  assert.notEqual(before, TEX);
  const replacement = store.resetGraph(project);
  const after = store.state(project, 'r1');
  assert.equal(after.rootId, stateBefore.rootId);
  assert.deepEqual(after.modules.map(module => module.id), [replacement]);
  assert.equal(store.assemble(project), before);
  assert.equal(store.assemble(project, replacement), before);
  assert.throws(() => store.resetGraph(project), /already has one module/);
  assert.ok(store.get('SELECT retired_by FROM modules WHERE id = ?', grandchild).retired_by);
  assert.equal(store.undoStructure(project), parent);
  assert.deepEqual(store.state(project, 'r1').modules, stateBefore.modules);
  assert.ok(store.get('SELECT retired_by FROM modules WHERE id = ?', retired).retired_by);
  assert.equal(store.assemble(project), before);
});

test('the assembled equality guard rolls back all graph writes on mismatch', t => {
  const store = open(t);
  const project = store.import(WORKSPACE, FILE, DISK), parent = top(store, project);
  store.db.exec(`CREATE TRIGGER alter_split AFTER INSERT ON versions WHEN NEW.module_id <> '${parent.id}'
    BEGIN UPDATE versions SET latex = latex || 'changed' WHERE id = NEW.id; END;`);
  assert.throws(() => split(store, project, parent.id, 3), /would alter the assembled LaTeX/);
  assert.equal(store.assemble(project), TEX);
  assert.equal(store.state(project, 'r1').modules.length, 1);
  assert.equal(store.state(project, 'r1').structureUndo, null);
});

test('newer saved edits block structure undo and inactive versions cannot be split', t => {
  const store = open(t);
  const { project, opened } = store.splitFile(WORKSPACE, FILE, DISK, 'r1', 3);
  const module = store.module(project, opened);
  const version = store.modify(project, opened, module.active_version_id, 'An edited version\nAnother line');
  assert.equal(store.state(project, 'r1').structureUndo.blocked, true);
  assert.throws(() => store.split(project, opened, version, 2), /Activate/);
  assert.throws(() => store.undoStructure(project), /newer saved edits/);
  assert.equal(store.assemble(project), TEX);
});

test('legacy graphs with wrappers and inactive branches migrate exactly, and new undo persists across reopen', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'latexdesk-structure-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'graph.sqlite');
  const legacy = new DatabaseSync(filename);
  const projectId = randomUUID();
  for (const sql of ['schema.sql', 'migrate-2.sql']) legacy.exec(readFileSync(path.join(__dirname, '../app/project', sql), 'utf8'));
  legacy.exec('PRAGMA foreign_keys = ON; BEGIN');
  legacy.prepare('INSERT INTO manuscripts VALUES (?, ?, ?, ?)').run(projectId, WORKSPACE, FILE, 'r1');
  const add = (parent, position, title, source, prefix = '', suffix = '') => {
    const id = randomUUID(), version = randomUUID();
    legacy.prepare('INSERT INTO modules (id, manuscript_id, parent_id, position, title, active_version_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, projectId, parent, position, title, version);
    legacy.prepare('INSERT INTO versions VALUES (?, ?, 1, NULL, ?)').run(version, id, source);
    if (prefix || suffix) legacy.prepare('UPDATE modules SET split_version_id = ?, use_children = 1, prefix = ?, suffix = ? WHERE id = ?')
      .run(version, prefix, suffix, id);
    return id;
  };
  const root = add(null, 0, 'Manuscript', 'OLD ROOT', 'Header\r\n', 'Footer\r\n');
  const group = add(root, 0, 'Nested group', 'OLD GROUP', 'Begin\r\n', 'End\r\n');
  const leaf = add(group, 0, 'Active piece', 'α😀\r\n');
  const inactive = add(leaf, 0, 'Do not include', 'UNUSED');
  add(root, 1, 'Tail', 'Line A\r\nLine B\r\n');
  legacy.exec('COMMIT');
  legacy.close();
  const expected = 'Header\r\nBegin\r\nα😀\r\nEnd\r\nLine A\r\nLine B\r\nFooter\r\n';
  let store = new GraphStore(filename);
  try {
    const project = store.requireProject(WORKSPACE, FILE);
    assert.equal(store.assemble(project), expected);
    assert.ok(store.get('SELECT retired_by FROM modules WHERE id = ?', inactive).retired_by.startsWith('legacy:'));
    assert.equal(store.get('SELECT latex FROM versions WHERE module_id = ?', group).latex, 'OLD GROUP');
    const tail = store.children(root).find(item => item.title === 'Tail');
    split(store, project, tail.id, 2);
    store.close();
    store = new GraphStore(filename);
    assert.equal(store.undoStructure(project), tail.id);
    assert.equal(store.assemble(project), expected);
  } finally { store.close(); }
});
