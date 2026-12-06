'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { proposeDecomposition, materializeDecomposition } = require('../app/project/decompose.cjs');
const { GraphStore } = require('../app/project/store.cjs');

const SOURCE = '\uFEFF' + String.raw`\documentclass{article}
% \section{Not a heading}
\begin{document}
\section{Introduction}
First paragraph.

Second paragraph.
\section{Results}
Third paragraph.
\end{document}
% preserved tail
`.replace(/\n/g, '\r\n');

function roundTrip(text, proposal) {
  assert.ok(proposal);
  assert.equal(proposal.prefix + proposal.parts.map(({ start, end }) => text.slice(start, end)).join('') + proposal.suffix, text);
  for (const [i, part] of proposal.parts.entries()) {
    assert.ok(part.start < part.end);
    if (i) assert.equal(part.start, proposal.parts[i - 1].end);
  }
}

function open(t) {
  const store = new GraphStore(':memory:');
  t.after(() => store.close());
  return store;
}

function importSource(store, workspace = '/a', file = 'Drafts/a.tex', source = SOURCE) {
  return store.import(workspace, file, { source, revision: 'r1' });
}

const rootOf = state => state.modules.find(module => module.parent_id === state.rootId);

function topology(state) {
  return { modules: state.modules.map(({ id, parent_id, position, title }) => ({ id, parent_id, position, title })), edges: state.edges };
}

test('decomposition preserves BOM, CRLF, document wrappers, and original slices', () => {
  const result = proposeDecomposition(SOURCE);
  roundTrip(SOURCE, result);
  assert.deepEqual(result.parts.map(part => part.title), ['Introduction', 'Results']);
  assert.ok(result.prefix.startsWith('\ufeff\\documentclass'));
  assert.ok(result.suffix.startsWith('\\end{document}'));
});

test('decomposition leaves comments, escaped characters, math, arguments and verbatim intact', () => {
  const source = String.raw`First paragraph with \% and \verb|{[\section{ignored}$%|.

\emph{Argument

Avoid cutting here.}

\[
a + b

= c
\]

\begin{verbatim}
\section{Not a heading}

{ not a real group
\end{verbatim}

% \section{Still not a heading}
Final paragraph.
`;
  const result = proposeDecomposition(source);
  roundTrip(source, result);
  assert.deepEqual(result.parts.map(part => source.slice(part.start, part.end).split('\n')[0]),
    ['First paragraph with \\% and \\verb|{[\\section{ignored}$%|.', '\\emph{Argument', '\\[', '\\begin{verbatim}']);
  assert.equal(proposeDecomposition('A\n\n\\begin{mystery}\nB\n\\end{mystery}'), null);
  assert.equal(proposeDecomposition('A\n\n\\emph{Unfinished\n\nB'), null);
  assert.equal(proposeDecomposition('A\n\n\\catcode`\\%=12\nB'), null);
  assert.equal(proposeDecomposition('A\n\n{\nB\n}'), null);
});

test('a fake model proposal can name slices but cannot alter LaTeX or cut inside a protected construct', () => {
  const source = 'Opening\n\n\\emph{Unsplit\n\nargument}\n\nClosing';
  const offline = proposeDecomposition(source);
  const fake = { parts: offline.parts.map(part => ({ ...part, title: 'Suggested module', latex: 'Not source' })) };
  const result = materializeDecomposition(source, fake);
  assert.equal(result.parts.map(part => part.latex).join(''), source);
  assert.ok(result.parts.every(part => part.title === 'Suggested module'));
  fake.parts[1].end = source.indexOf('argument');
  fake.parts[2].start = fake.parts[1].end;
  assert.throws(() => materializeDecomposition(source, fake), /Invalid decomposition proposal/);
});

test('registration is idempotent and the hidden manuscript root cannot be edited', t => {
  const store = open(t);
  const project = importSource(store);
  const { rootId, modules } = store.state(project, 'r1');
  assert.equal(modules.length, 1);
  assert.equal(modules[0].parent_id, rootId);
  assert.equal(store.import('/a', 'Drafts/a.tex', { source: 'Changed on disk', revision: 'r2' }).id, project.id);
  assert.equal(store.state(project, 'r2').stale, true);
  assert.equal(store.assemble(project), SOURCE);
  assert.throws(() => store.visibleModule(project, rootId), /not an editable module/);
});

test('modification keeps topology and source intact until activation', t => {
  const store = open(t);
  const project = importSource(store);
  const root = rootOf(store.state(project, 'r1'));
  store.split(project, root.id, root.active_version_id, 8);
  const before = store.state(project, 'r1');
  const first = rootOf(before);
  const original = store.version(project, first.id, first.active_version_id).latex;
  const edit = original.replace('First paragraph.', 'An alternate paragraph.');
  const next = store.modify(project, first.id, first.active_version_id, edit);
  const after = store.state(project, 'r1');
  assert.equal(after.versions.find(version => version.id === next).parent_version_id, first.active_version_id);
  assert.deepEqual(topology(after), topology(before));
  assert.equal(store.assemble(project), SOURCE);
  store.activate(project, first.id, next);
  assert.equal(store.assemble(project), SOURCE.replace('First paragraph.', 'An alternate paragraph.'));
  assert.deepEqual(topology(store.state(project, 'r1')), topology(before));
  assert.equal(store.version(project, first.id, first.active_version_id).latex, original);
  assert.throws(() => store.activate(project, before.rootId, next), /not an editable module/);
});

test('versions can be saved in place, duplicated, deleted, and the final module deletion preserves children', t => {
  const store = open(t);
  const project = importSource(store);
  const first = rootOf(store.state(project, 'r1'));
  const child = store.split(project, first.id, first.active_version_id, 8);
  const current = store.module(project, first.id).active_version_id;
  const base = store.version(project, first.id, current).latex;
  const copy = store.modify(project, first.id, current, base);
  const edited = base.replace('First paragraph.', 'Updated in place.');
  store.saveVersion(project, first.id, copy, base, edited);
  assert.equal(store.assemble(project), SOURCE);
  assert.throws(() => store.saveVersion(project, first.id, copy, base, 'Conflicting edit'), /changed elsewhere/);
  store.saveVersion(project, first.id, current, base, edited);
  assert.match(store.assemble(project), /Updated in place/);
  assert.throws(() => store.deleteVersion(project, first.id, current, true), /remaining versions changed/);
  assert.deepEqual(store.deleteVersion(project, first.id, current, false), { version: copy });
  assert.throws(() => store.version(project, first.id, current), /not available/);
  assert.throws(() => store.deleteVersion(project, first.id, copy, false), /remaining versions changed/);
  const childSource = store.assemble(project, child);
  assert.deepEqual(store.deleteVersion(project, first.id, copy, true), { opened: child });
  assert.equal(store.assemble(project), childSource);
  assert.equal(store.module(project, child).parent_id, store.root(project).id);
  const childVersion = store.module(project, child).active_version_id;
  store.deleteVersion(project, child, childVersion, true);
  assert.deepEqual(store.state(project, 'r1').modules, []);
  assert.equal(store.assemble(project), '');
});

test('invalid SQLite writes and a partial split roll back', t => {
  const store = open(t);
  const project = importSource(store);
  const root = rootOf(store.state(project, 'r1'));
  const invalid = '00000000-0000-0000-0000-000000000000';
  assert.throws(() => store.transaction(() => store.run('UPDATE modules SET active_version_id = ? WHERE id = ?', invalid, root.id)), /FOREIGN KEY/);
  store.db.exec(`CREATE TRIGGER fail_child BEFORE INSERT ON modules WHEN NEW.parent_id = '${root.id}' BEGIN SELECT raise(ABORT, 'test rollback'); END;`);
  assert.throws(() => store.split(project, root.id, root.active_version_id, 8), /test rollback/);
  assert.equal(store.state(project, 'r1').modules.length, 1);
  assert.equal(store.state(project, 'r1').versions.length, 1);
  assert.equal(rootOf(store.state(project, 'r1')).active_version_id, root.active_version_id);
  assert.equal(store.assemble(project), SOURCE);
});

test('SQLite persists local history across reopen, scopes workspaces, and remaps renamed folders literally', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'latexdesk-graph-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'graph.sqlite');
  const store = new GraphStore(filename);
  const file = 'A_😀/a.tex';
  const project = importSource(store, '/one', file);
  const other = importSource(store, '/two', file);
  const untouched = importSource(store, '/one', 'AB😀/a.tex');
  store.applyRename(store.renamePlan('/one', 'A_😀', 'Notes', true));
  assert.equal(store.find('/one', file), undefined);
  const root = rootOf(store.state(project, 'r1'));
  assert.throws(() => store.version(other, root.id, root.active_version_id), /not in this manuscript/);
  assert.throws(() => store.renamePlan('/one', 'Notes/a.tex', 'AB😀/a.tex', false), /already uses/);
  store.close();
  const reopened = new GraphStore(filename);
  try {
    assert.equal(reopened.find('/one', 'Notes/a.tex').id, project.id);
    assert.equal(reopened.find('/one', 'AB😀/a.tex').id, untouched.id);
    assert.equal(reopened.find('/two', file).id, other.id);
    assert.equal(reopened.state(project, 'r2').stale, true);
    assert.equal(reopened.assemble(project), SOURCE);
  } finally { reopened.close(); }
});
