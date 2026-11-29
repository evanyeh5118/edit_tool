'use strict';

const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { chmod, link, lstat, mkdir, open, opendir, realpath, rename, unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');

const MAX_SOURCE = 1024 * 1024;
const MAX_ENTRIES = 5000;
const texFile = name => /\.tex$/i.test(name);

function validateName(name, latex = false) {
  if (typeof name !== 'string' || !name || name !== name.trim() || name.startsWith('.') || /[/:\x00-\x1f]/.test(name) || Buffer.byteLength(name) > 255) {
    throw new Error('Use a visible name without slashes, colons, or leading or trailing spaces.');
  }
  return latex && !texFile(name) ? `${name}.tex` : name;
}

function validateSource(source) {
  if (typeof source !== 'string' || source.includes('\0') || Buffer.byteLength(source) > MAX_SOURCE) {
    throw new Error('A LaTeX file must contain text and be no larger than 1 MiB.');
  }
}

const revisionOf = bytes => createHash('sha256').update(bytes).digest('hex');

async function resolveEntry(root, relative, directory) {
  if (typeof relative !== 'string' || relative.includes('\0') || (!relative && !directory)) {
    throw new Error('Invalid workspace entry.');
  }
  const parts = relative ? relative.split('/') : [];
  if (parts.some(part => !part || part.startsWith('.'))) throw new Error('Invalid workspace entry.');
  // Refuse links along the entire path; the workspace does not browse symlink targets.
  let current = root;
  if (!(await lstat(root)).isDirectory()) throw new Error('The workspace folder is no longer available.');
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const info = await lstat(current);
    const expectDirectory = directory || index < parts.length - 1;
    if (expectDirectory ? !info.isDirectory() : !info.isFile()) throw new Error('The workspace entry is no longer available.');
  }
  const resolved = await realpath(current);
  const within = path.relative(root, resolved);
  if (within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within) || (!directory && !texFile(resolved))) {
    throw new Error('The entry is not a LaTeX file or folder in this workspace.');
  }
  return resolved;
}

class Workspace {
  static async open(directory) {
    const workspace = new Workspace(await realpath(directory));
    return { workspace, name: path.basename(workspace.root) || workspace.root, entries: await workspace.list('') };
  }

  constructor(root) {
    this.root = root;
  }

  async list(relative) {
    const folder = await opendir(await resolveEntry(this.root, relative, true));
    const entries = [];
    for await (const item of folder) {
      if (item.name.startsWith('.') || (!item.isDirectory() && !(item.isFile() && texFile(item.name)))) continue;
      if (entries.length >= MAX_ENTRIES) throw new Error(`This folder has more than ${MAX_ENTRIES} visible entries.`);
      entries.push({ name: item.name, path: relative ? `${relative}/${item.name}` : item.name, kind: item.isDirectory() ? 'folder' : 'tex' });
    }
    return entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }

  async read(relative) {
    const { mode, ...document } = await this.readDocument(relative);
    return document;
  }

  async readDocument(relative) {
    const file = await open(await resolveEntry(this.root, relative, false), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_SOURCE) throw new Error('Only LaTeX text files up to 1 MiB can be opened.');
      const bytes = Buffer.allocUnsafe(MAX_SOURCE + 1);
      let filled = 0;
      while (filled < bytes.length) {
        const { bytesRead } = await file.read(bytes, filled, bytes.length - filled, null);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      if (filled > MAX_SOURCE) throw new Error('The LaTeX file exceeds 1 MiB.');
      const contents = bytes.subarray(0, filled);
      if (contents.includes(0)) throw new Error('The LaTeX file is not plain text.');
      try { return { source: new TextDecoder('utf-8', { fatal: true }).decode(contents), revision: revisionOf(contents), mode: info.mode & 0o777 }; }
      catch { throw new Error('The LaTeX file must be UTF-8 text.'); }
    } finally {
      await file.close();
    }
  }

  async target(parent, input, latex) {
    const name = validateName(input, latex);
    if (Buffer.byteLength(name) > 255) throw new Error('The name is too long.');
    const folder = await resolveEntry(this.root, parent, true);
    return { target: path.join(folder, name), name, path: parent ? `${parent}/${name}` : name };
  }

  async createFolder(parent, name) {
    const entry = await this.target(parent, name, false);
    await mkdir(entry.target);
    return { name: entry.name, path: entry.path };
  }

  async createFile(parent, name, source) {
    validateSource(source);
    const entry = await this.target(parent, name, true);
    // Publish a complete new file without overwriting an existing name.
    const temp = path.join(path.dirname(entry.target), `.latex-desk-${randomUUID()}`);
    try {
      await writeFile(temp, source, { flag: 'wx' });
      await link(temp, entry.target);
    } finally { await unlink(temp).catch(() => {}); }
    return { name: entry.name, path: entry.path, revision: revisionOf(source) };
  }

  async save(relative, source, expectedRevision) {
    validateSource(source);
    const prior = await this.readDocument(relative);
    if ((prior.mode & 0o222) === 0) throw new Error('This file is read-only. Use Save As to save a separate copy.');
    if (prior.revision !== expectedRevision) throw new Error('This file changed on disk. Your edits were kept; use Save As to save a separate copy.');
    const target = await resolveEntry(this.root, relative, false);
    const temp = path.join(path.dirname(target), `.latex-desk-${randomUUID()}`);
    try {
      await writeFile(temp, source, { flag: 'wx', mode: 0o600 });
      await chmod(temp, prior.mode);
      const current = await this.readDocument(relative);
      if (current.revision !== expectedRevision) throw new Error('This file changed on disk during the save. Your edits were kept.');
      await rename(temp, target);
    } finally { await unlink(temp).catch(() => {}); }
    return { revision: revisionOf(source) };
  }

  async renameFile(relative, name) {
    const old = await resolveEntry(this.root, relative, false);
    const parent = path.posix.dirname(relative);
    const entry = await this.target(parent === '.' ? '' : parent, name, true);
    if (entry.path !== relative) {
      // The destination must be unused; link fails rather than replacing it.
      await link(old, entry.target);
      try { await unlink(old); }
      catch (error) { await unlink(entry.target).catch(() => {}); throw error; }
    }
    return { name: entry.name, path: entry.path };
  }

  async reveal(relative) {
    return resolveEntry(this.root, relative, false);
  }

  async locationForSave(absolute) {
    const folder = await realpath(path.dirname(absolute));
    const parent = path.relative(this.root, folder);
    if (parent === '..' || parent.startsWith(`..${path.sep}`) || path.isAbsolute(parent)) {
      throw new Error('Choose a location inside the open workspace folder.');
    }
    return { parent, name: path.basename(absolute) };
  }
}

module.exports = { Workspace };
