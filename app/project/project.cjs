'use strict';

const { DatabaseSync, backup } = require('node:sqlite');
const { lstat, mkdir, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { GraphStore } = require('./store.cjs');

// The database belongs to one project, so its graph namespace never depends on
// the absolute path where that project happens to be open.
const PROJECT_SCOPE = '.';

async function info(filename) {
  return lstat(filename).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

async function openProject(root, legacyPath, create) {
  const directory = path.join(root, '.latexdesk');
  const filename = path.join(directory, 'project.sqlite');
  if (!(await info(root))?.isDirectory()) throw new Error('The project folder is unavailable.');
  const folder = await info(directory);
  if (folder && !folder.isDirectory()) throw new Error('The project metadata folder must not be a symbolic link.');
  const existing = await info(filename);
  if (existing && !existing.isFile()) throw new Error('The project database must be a regular file.');
  for (const suffix of ['-journal', '-shm', '-wal']) {
    const sidecar = await info(filename + suffix);
    if (sidecar && !sidecar.isFile()) throw new Error('Invalid SQLite companion file in the project folder.');
  }
  let store, legacy, snapshot, temporary;
  try {
    if (existing) {
      store = new GraphStore(filename);
      if (store.initialized) return store;
    }
    if ((await info(legacyPath))?.isFile()) {
      legacy = new DatabaseSync(legacyPath, { readOnly: true });
      if (legacy.prepare('SELECT 1 FROM manuscripts WHERE workspace = ? LIMIT 1').get(root)) {
        // Upgrade a consistent snapshot, never the original database. Only the
        // selected project's rows are copied into its new local database.
        temporary = await mkdtemp(path.join(tmpdir(), 'latexdesk-legacy-'));
        const copy = path.join(temporary, 'legacy.sqlite');
        await backup(legacy, copy);
        snapshot = new GraphStore(copy);
      }
    }
    if (!store && !create && !snapshot) return undefined;
    if (!store) {
      await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      if (!(await info(directory))?.isDirectory()) throw new Error('Invalid project metadata folder.');
      const target = await info(filename);
      if (target && !target.isFile()) throw new Error('The project database must be a regular file.');
      store = new GraphStore(filename);
    }
    store.initializeProject(PROJECT_SCOPE, snapshot, root);
    return store;
  } catch (error) {
    store?.close();
    throw error;
  } finally {
    snapshot?.close();
    legacy?.close();
    if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { openProject, PROJECT_SCOPE };
