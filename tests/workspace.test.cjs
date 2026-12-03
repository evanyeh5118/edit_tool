'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Workspace } = require('../app/workspace.cjs');

test('workspace reader only traverses visible folders and opens UTF-8 LaTeX files inside its root', async t => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'latex-desk-scope-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const folder = path.join(fixture, 'Project');
  await mkdir(path.join(folder, 'Sub'), { recursive: true });
  await writeFile(path.join(fixture, 'outside.tex'), 'outside');
  await symlink(path.join(fixture, 'outside.tex'), path.join(folder, 'outside.tex'));
  await symlink(fixture, path.join(folder, 'outside-link'));
  await writeFile(path.join(folder, '.hidden.tex'), 'hidden');
  await writeFile(path.join(folder, 'notes.txt'), 'notes');
  await writeFile(path.join(folder, 'Sub', 'Paper.TEX'), 'π');
  await writeFile(path.join(folder, 'Sub', 'Bad.tex'), Buffer.from([0xff]));
  await writeFile(path.join(folder, 'Sub', 'Large.tex'), Buffer.alloc(1024 * 1024 + 1, 0x20));
  const { workspace, name, entries } = await Workspace.open(folder);
  assert.equal(name, 'Project');
  assert.deepEqual(entries, [{ name: 'Sub', path: 'Sub', kind: 'folder' }]);
  assert.equal((await workspace.read('Sub/Paper.TEX')).source, 'π');
  for (const invalid of ['../outside.tex', 'outside.tex', '.hidden.tex', 'notes.txt', 'outside-link/outside.tex', '/outside.tex']) {
    await assert.rejects(workspace.read(invalid));
  }
  await assert.rejects(workspace.list('outside-link'));
  await assert.rejects(workspace.read('Sub/Bad.tex'), /UTF-8/);
  await assert.rejects(workspace.read('Sub/Large.tex'), /1 MiB/);
});

test('writes named files and folders, refuses clobbering, and detects concurrent edits', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'latex-desk-writes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { workspace } = await Workspace.open(root);
  await workspace.createFolder('', 'Chapters');
  const first = await workspace.createFile('Chapters', 'paper', 'starter');
  await assert.rejects(workspace.createFile('Chapters', 'paper.tex', 'collision'), { code: 'EEXIST' });
  await assert.rejects(workspace.createFile('..', 'outside', 'bad'));
  const saved = await workspace.save(first.path, 'edited', first.revision);
  await writeFile(path.join(root, first.path), 'from another editor');
  await assert.rejects(workspace.save(first.path, 'stale buffer', saved.revision), /changed on disk/);
  assert.equal(await readFile(path.join(root, first.path), 'utf8'), 'from another editor');
  const renamed = await workspace.renameFile(first.path, 'renamed');
  assert.equal(renamed.path, 'Chapters/renamed.tex');
  assert.equal((await workspace.read(renamed.path)).source, 'from another editor');
  assert.deepEqual((await workspace.list('Chapters')).map(entry => entry.path), [renamed.path]);
  await workspace.createFolder('', 'Existing');
  await assert.rejects(workspace.renameItem('Chapters', 'Existing', 'folder'), { code: 'EEXIST' });
  await assert.rejects(workspace.renameItem('', 'New Root', 'folder'));
  assert.equal((await workspace.renameItem('Chapters', 'Sections', 'folder')).path, 'Sections');
  assert.equal((await workspace.read('Sections/renamed.tex')).source, 'from another editor');
  assert.equal(path.basename(await workspace.revealFolder('Sections')), 'Sections');
});

test('publishes a PDF next to a nested source and does not follow an output symlink', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'latex-desk-publish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'Sections'));
  await writeFile(path.join(root, 'Sections', 'intro.TEX'), 'LaTeX source');
  const { workspace } = await Workspace.open(root);
  const first = Buffer.from('%PDF-1.7\nfirst');
  const second = Buffer.from('%PDF-1.7\nsecond');
  const output = path.join(root, 'Sections', 'intro.pdf');
  assert.equal(await workspace.publishPdf('Sections/intro.TEX', first), 'Sections/intro.pdf');
  assert.deepEqual(await readFile(output), first);
  await workspace.publishPdf('Sections/intro.TEX', second);
  await assert.rejects(workspace.publishPdf('Sections/intro.TEX', Buffer.from('not a PDF')), /valid PDF/);
  assert.deepEqual(await readFile(output), second);
  assert.deepEqual(await workspace.readPdf('Sections/intro.pdf'), second);
  assert.ok((await workspace.list('Sections')).some(item => item.path === 'Sections/intro.pdf' && item.kind === 'pdf'));
  await assert.rejects(workspace.readPdf('Sections/intro.TEX'));
  await rm(output);
  const unrelated = path.join(root, 'untouched.pdf');
  await writeFile(unrelated, first);
  await symlink(unrelated, output);
  await assert.rejects(workspace.publishPdf('Sections/intro.TEX', second), /regular file/);
  await assert.rejects(workspace.readPdf('Sections/intro.pdf'));
  assert.deepEqual(await readFile(unrelated), first);
});
