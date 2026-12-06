'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { GraphStore } = require('../app/project/store.cjs');

const disk = { source: 'Body\r\n\\end{document}\r\n', revision: 'r1' };
const scope = 'project';
const filename = 'paper.tex';
const state = (store, project) => store.state(store.requireProject(scope, project), disk.revision);
const place = (store, project, module, target, relation, index) => store.placeModule(project, module, {
  target, relation, index, revision: store.placementRevision(project),
});
function blank(store, project, name, text) {
  const id = store.createModule(project, name);
  const { active_version_id: active } = store.module(project, id);
  store.saveVersion(project, id, active, '', text);
  return id;
}

function memory(t) {
  const store = new GraphStore(':memory:');
  t.after(() => store.close());
  return [store, store.import(scope, filename, disk)];
}

test('v7 migration preserves registered text and unlinked versions persist without claiming the manuscript', t => {
  const folder = mkdtempSync(path.join(tmpdir(), 'latex-desk-reverse-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const database = path.join(folder, 'project.sqlite');
  let store = new GraphStore(database);
  let project = store.import(scope, filename, disk);
  const before = state(store, filename);
  store.close();
  const old = new DatabaseSync(database);
  old.exec(`DROP TABLE module_positions; DROP INDEX one_root_per_manuscript; ALTER TABLE modules DROP COLUMN unlinked;
    CREATE UNIQUE INDEX one_root_per_manuscript ON modules(manuscript_id) WHERE parent_id IS NULL;
    PRAGMA user_version = 7;`);
  old.close();
  store = new GraphStore(database);
  project = store.requireProject(scope, filename);
  assert.deepEqual(state(store, filename), before);
  const draft = blank(store, project, 'Results', 'Results\r\n');
  const other = blank(store, project, 'Notes', 'Notes');
  store.positionModules(project, [{ module: draft, x: 123, y: 244 }, { module: before.rootId, x: 25, y: 36 }]);
  assert.equal(state(store, filename).placementRevision, store.placementRevision(project));
  const active = store.module(project, draft).active_version_id;
  const alternative = store.modify(project, draft, active, 'Alternative\r\n');
  store.activate(project, draft, alternative);
  store.close();

  store = new GraphStore(database);
  t.after(() => store.close());
  project = store.requireProject(scope, filename);
  assert.equal(project.managed, 0);
  assert.equal(store.assemble(project), disk.source);
  assert.equal(store.assemble(project, draft), 'Alternative\r\n');
  assert.deepEqual(state(store, filename).positions, { [draft]: { x: 123, y: 244 }, [before.rootId]: { x: 25, y: 36 } });
  assert.deepEqual(new Set(state(store, filename).modules.filter(module => module.unlinked).map(module => module.id)), new Set([draft, other]));
  assert.equal(state(store, filename).versions.filter(version => version.module_id === draft).length, 2);
});

test('link, move a complete branch, and undo update assembly without changing module versions', t => {
  const [store, project] = memory(t);
  const { rootId, modules: [body] } = state(store, filename);
  const end = store.split(project, body.id, body.active_version_id, 2);
  const results = blank(store, project, 'Results', 'Results\r\n');
  const version = store.module(project, results).active_version_id;
  place(store, project, results, end, 'before');
  assert.equal(store.assemble(project), 'Body\r\nResults\r\n\\end{document}\r\n');
  assert.equal(store.undoStructure(project), results);
  assert.equal(store.assemble(project), disk.source);
  assert.equal(store.module(project, results).unlinked, 1);
  assert.equal(store.module(project, results).active_version_id, version);

  place(store, project, results, end, 'before');
  const nested = blank(store, project, 'Data', 'Data\r\n');
  place(store, project, nested, results, 'child', 0);
  const prior = store.assemble(project);
  place(store, project, results, rootId, 'child', 0);
  assert.equal(store.assemble(project), 'Results\r\nData\r\n' + disk.source);
  assert.equal(store.module(project, nested).parent_id, results);
  store.undoStructure(project);
  assert.equal(store.assemble(project), prior);
  place(store, project, results, end, 'after');
  assert.equal(store.assemble(project), disk.source + 'Results\r\nData\r\n');
  store.undoStructure(project);
  assert.equal(store.assemble(project), prior);
});

test('invalid placements roll back and reset leaves unlinked modules untouched', t => {
  const [store, project] = memory(t);
  const { rootId, modules: [body] } = state(store, filename);
  const end = store.split(project, body.id, body.active_version_id, 2);
  const draft = blank(store, project, 'Not in manuscript', 'draft');
  const other = store.import(scope, 'other.tex', disk);
  const foreign = store.createModule(other, 'Other manuscript');
  const prior = state(store, filename);
  assert.throws(() => store.positionModules(project, [{ module: draft, x: 50, y: 70 }, { module: foreign, x: 10, y: 10 }]), /not in this manuscript/i);
  assert.throws(() => store.positionModules(project, [{ module: draft, x: -1, y: 70 }]), /invalid canvas position/i);
  assert.throws(() => store.placeModule(project, draft, { target: end, relation: 'after', revision: 'stale' }), /graph changed/i);
  assert.throws(() => place(store, project, draft, foreign, 'after'), /not in this manuscript/i);
  assert.throws(() => place(store, project, draft, rootId, 'before'), /only accepts children/i);
  assert.throws(() => place(store, project, draft, rootId, 'child', 99), /invalid child position/i);
  assert.throws(() => place(store, project, body.id, end, 'child', 0), /own branch/i);
  assert.throws(() => place(store, project, body.id, draft, 'after'), /Manuscript tree/i);
  assert.deepEqual(state(store, filename), prior);
  const orderChildren = store.orderChildren;
  store.orderChildren = () => { throw new Error('injected ordering failure'); };
  try { assert.throws(() => place(store, project, draft, end, 'before'), /injected/); }
  finally { store.orderChildren = orderChildren; }
  assert.deepEqual(state(store, filename), prior);

  store.resetGraph(project);
  assert.equal(store.assemble(project), disk.source);
  assert.equal(store.assemble(project, draft), 'draft');
  store.undoStructure(project);
  assert.deepEqual(state(store, filename).modules, prior.modules);
});
