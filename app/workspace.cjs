'use strict';

const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { chmod, link, lstat, mkdir, open, opendir, realpath, rename, rmdir, unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');

const MAX_SOURCE = 1024 * 1024;
const MAX_ENTRIES = 5000;
const texFile = name => /\.tex$/i.test(name);
const pdfFile = name => /\.pdf$/i.test(name);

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

async function resolveEntry(root, relative, directory, accepts = texFile) {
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
  if (within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within) || (!directory && !accepts(resolved))) {
    throw new Error('The entry is not a supported file or folder in this workspace.');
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
      const kind = item.isDirectory() ? 'folder' : item.isFile() ? (texFile(item.name) ? 'tex' : pdfFile(item.name) ? 'pdf' : null) : null;
      if (item.name.startsWith('.') || !kind) continue;
      if (entries.length >= MAX_ENTRIES) throw new Error(`This folder has more than ${MAX_ENTRIES} visible entries.`);
      entries.push({ name: item.name, path: relative ? `${relative}/${item.name}` : item.name, kind });
    }
    return entries.sort((a, b) => {
      if ((a.kind === 'folder') !== (b.kind === 'folder')) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }

  async read(relative) {
    const { mode, ...document } = await this.readDocument(relative);
    return document;
  }

  async readDocument(relative, { preserveBOM = false } = {}) {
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
      try { return { source: new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveBOM }).decode(contents), revision: revisionOf(contents), mode: info.mode & 0o777 }; }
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

  async renameItem(relative, name, kind = 'tex', beforeRename) {
    if (!['tex', 'pdf', 'folder'].includes(kind) || !relative) throw new Error('Choose a file or subfolder to rename.');
    const folder = kind === 'folder';
    const old = await resolveEntry(this.root, relative, folder, kind === 'pdf' ? pdfFile : texFile);
    const parent = path.posix.dirname(relative);
    if (kind === 'pdf' && !pdfFile(name)) name = `${validateName(name)}.pdf`;
    const entry = await this.target(parent === '.' ? '' : parent, name, kind === 'tex');
    if (entry.path === relative) return { name: entry.name, path: entry.path };
    beforeRename?.(entry.path);
    if (folder) {
      // Reserve the new name exclusively before replacing our own empty directory.
      await mkdir(entry.target);
      try { await rename(old, entry.target); }
      catch (error) { await rmdir(entry.target).catch(() => {}); throw error; }
    } else {
      // The destination must be unused; link fails rather than replacing it.
      await link(old, entry.target);
      try { await unlink(old); }
      catch (error) { await unlink(entry.target).catch(() => {}); throw error; }
    }
    return { name: entry.name, path: entry.path };
  }

  async renameFile(relative, name) {
    return this.renameItem(relative, name, 'tex');
  }

  async publishPdf(relative, pdf) {
    if (!Buffer.isBuffer(pdf) || pdf.length > 16 * 1024 * 1024 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('The compiler did not produce a valid PDF for publishing.');
    }
    const source = await resolveEntry(this.root, relative, false);
    const destination = source.replace(/\.tex$/i, '.pdf');
    const temp = path.join(path.dirname(source), `.latex-desk-${randomUUID()}.tmp`);
    try {
      await writeFile(temp, pdf, { flag: 'wx' });
      await resolveEntry(this.root, relative, false);
      const existing = await lstat(destination).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (existing && (!existing.isFile() || (existing.mode & 0o222) === 0)) {
        throw new Error('The PDF output path is not a writable regular file.');
      }
      if (existing) await chmod(temp, existing.mode & 0o777);
      await rename(temp, destination);
    } finally { await unlink(temp).catch(() => {}); }
    return relative.replace(/\.tex$/i, '.pdf');
  }

  async readPdf(relative) {
    const target = await resolveEntry(this.root, relative, false, pdfFile);
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const limit = 32 * 1024 * 1024;
      const info = await file.stat();
      if (!info.isFile() || info.size > limit) throw new Error('Only PDF files up to 32 MiB can be opened.');
      const bytes = Buffer.allocUnsafe(info.size);
      let filled = 0;
      while (filled < bytes.length) {
        const { bytesRead } = await file.read(bytes, filled, bytes.length - filled, null);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      if (!bytes.subarray(0, filled).subarray(0, 1024).includes('%PDF-')) throw new Error('This file is not a PDF.');
      return bytes.subarray(0, filled);
    } finally { await file.close(); }
  }

  async reveal(relative, allowPdf = false) {
    return resolveEntry(this.root, relative, false, name => texFile(name) || (allowPdf && pdfFile(name)));
  }

  async revealFolder(relative) {
    return resolveEntry(this.root, relative, true);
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
