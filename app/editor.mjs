const STARTER = String.raw`\documentclass{article}
\usepackage{amsmath}

\begin{document}
\section*{Hello, LaTeX}

Edit this document, then choose \textbf{Compile PDF}.

\[
  \int_0^1 x^2\,dx = \frac{1}{3}
\]

\end{document}
`;

const get = id => document.getElementById(id);
const source = get('source');
const compile = get('compile');
const workspace = get('workspace');
const divider = get('preview-divider');
const pdfPanel = get('pdf-panel');
const togglePreview = get('toggle-preview');
const minPreview = 220;
const minEditor = 300;
let preferredWidth = 390;
let dragging = false;
let preview;
let previewTask;
let page = 1;
let rendering;
let renderGeneration = 0;
let busy = false;
let buildingDocument;
const scratch = Symbol('scratch');
const previews = new Map();
const maxPreviewBytes = 32 * 1024 * 1024;
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
let lastMessage = 'Ready';
let openedFolder = false;
let activeFile;
let activeRevision;
let activeFolder = '';
let lastDirty = false;
const expanded = new Set();
let documentGeneration = 0;
let switching = false;
source.value = STARTER;
let baseline = source.value;

function previewKey() {
  return activeFile ?? (openedFolder ? undefined : scratch);
}

function rememberPreview(key, record) {
  if (key === undefined) return;
  previews.delete(key);
  previews.set(key, record);
  let bytes = [...previews.values()].reduce((total, item) => total + (item.good?.pdf.byteLength ?? 0), 0);
  while (previews.size > 8 || bytes > maxPreviewBytes) {
    const oldest = previews.keys().next().value;
    bytes -= previews.get(oldest).good?.pdf.byteLength ?? 0;
    previews.delete(oldest);
  }
}

function status(message = lastMessage) {
  lastMessage = message;
  const key = previewKey();
  const record = previews.get(key);
  const good = record?.good;
  const stale = good && (record.error || good.input !== source.value);
  const target = activeFile ?? (openedFolder ? 'No file selected' : 'main.tex (scratch)');
  get('preview-target').textContent = target;
  get('preview-target').title = target;
  const build = get('preview-build');
  const pending = buildingDocument === documentGeneration;
  const [state, label] = key === undefined ? ['idle', 'Select a LaTeX file']
    : pending ? ['building', preview ? 'Compiling… · showing previous PDF' : 'Compiling…']
      : record?.error ? (good ? ['stale', 'Stale · build failed'] : ['failed', 'Build failed'])
        : good ? (stale ? ['stale', 'Stale · source changed'] : preview ? ['current', 'Up to date'] : ['building', 'Restoring preview…'])
          : ['idle', 'Not compiled'];
  build.dataset.state = state;
  build.textContent = label;
  const time = get('preview-built-at');
  time.hidden = !good;
  if (good) {
    time.dateTime = good.finishedAt.toISOString();
    time.title = `Last successful build: ${good.finishedAt.toLocaleString()}`;
    time.textContent = clock.format(good.finishedAt);
  }
  get('status').textContent = `${message}${preview && stale ? ' · Showing last successful PDF' : ''}`;
}

function previewLimit() {
  const sidebar = workspace.querySelector('.files').offsetWidth;
  return Math.max(minPreview, workspace.clientWidth - sidebar - divider.offsetWidth - minEditor);
}

function setPreviewWidth(width, remember = false) {
  const max = previewLimit();
  const value = Math.max(minPreview, Math.min(Math.round(width), max));
  if (remember) preferredWidth = value;
  workspace.style.setProperty('--preview-width', `${value}px`);
  divider.setAttribute('aria-valuemax', String(max));
  divider.setAttribute('aria-valuenow', String(value));
  divider.setAttribute('aria-valuetext', `${value} pixels`);
}

function resizePreview() {
  if (!pdfPanel.hidden) setPreviewWidth(preferredWidth);
}

new ResizeObserver(resizePreview).observe(workspace);
togglePreview.addEventListener('click', () => {
  const visible = pdfPanel.hidden;
  pdfPanel.hidden = divider.hidden = !visible;
  workspace.classList.toggle('preview-hidden', !visible);
  togglePreview.textContent = visible ? 'Hide PDF' : 'Show PDF';
  togglePreview.setAttribute('aria-expanded', String(visible));
  resizePreview();
});

divider.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  divider.setPointerCapture(event.pointerId);
  dragging = true;
  workspace.classList.add('resizing');
});
divider.addEventListener('pointermove', event => {
  if (!dragging || !divider.hasPointerCapture(event.pointerId)) return;
  setPreviewWidth(workspace.getBoundingClientRect().right - event.clientX - divider.offsetWidth / 2, true);
});
divider.addEventListener('lostpointercapture', () => {
  dragging = false;
  workspace.classList.remove('resizing');
});
divider.addEventListener('keydown', event => {
  const width = Number(divider.getAttribute('aria-valuenow'));
  const next = { ArrowLeft: width + 24, ArrowRight: width - 24, Home: minPreview, End: previewLimit() }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  setPreviewWidth(next, true);
});
function updateControls() {
  get('open-folder').disabled = switching;
  get('workspace-name').disabled = !openedFolder || switching;
  get('file-actions').hidden = !openedFolder;
  get('new-file').disabled = get('new-folder').disabled = switching;
  source.readOnly = switching;
  source.disabled = openedFolder && !activeFile;
  compile.disabled = busy || switching || source.disabled;
  get('save').disabled = switching || source.disabled;
  const dirty = source.value !== baseline;
  get('source-state').textContent = dirty ? 'Modified · not saved' : activeFile ? 'On disk' : openedFolder ? '' : 'Scratch · not saved';
  if (dirty !== lastDirty) {
    lastDirty = dirty;
    window.latexDesk.setDirty(dirty);
  }
}

source.addEventListener('input', () => {
  updateControls();
  status(buildingDocument === documentGeneration ? 'Compiling…' : 'Source edited');
});

function parentOf(file) {
  return file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
}

function selectFolder(folder) {
  activeFolder = folder;
  get('creation-folder').textContent = `Create in: ${folder || 'workspace root'}`;
}

function useEntry(entry) {
  activeFile = entry?.path;
  get('source-name').textContent = entry?.name ?? 'No file selected';
  get('source-name').title = entry?.path ?? '';
  get('file-tree').querySelector('[aria-current]')?.removeAttribute('aria-current');
  if (activeFile) {
    selectFolder(parentOf(activeFile));
    for (const button of get('file-tree').querySelectorAll('[data-file]')) {
      if (button.dataset.file === activeFile) button.setAttribute('aria-current', 'true');
    }
  }
}

function replaceDocument(entry, text = '', revision) {
  useEntry(entry);
  activeRevision = revision;
  source.value = text;
  baseline = source.value;
  source.placeholder = entry ? '' : 'Select a .tex file in the Files sidebar.';
  selectPreview(entry ? `Opened ${entry.path}` : 'Select a LaTeX file');
}

function showCompileError(error) {
  get('errors').hidden = !error;
  get('errors').open = !!error;
  get('log').textContent = error ?? '';
}

function selectPreview(message) {
  const generation = ++documentGeneration;
  ++renderGeneration;
  rendering?.cancel();
  const old = previewTask;
  preview = previewTask = undefined;
  const key = previewKey();
  const record = previews.get(key);
  get('pdf-empty').textContent = key === undefined ? 'Select a .tex file to get started.' : 'Compile this file to preview it here.';
  get('pdf-empty').hidden = false;
  get('page-controls').hidden = true;
  get('pdf-page').replaceChildren();
  void old?.destroy().catch(() => {});
  showCompileError(record?.error);
  status(message);
  if (record?.good) {
    rememberPreview(key, record);
    void restorePreview(record.good, generation);
  }
}

async function checked(result) {
  const reply = await result;
  if (reply.error) throw new Error(reply.error);
  return reply;
}

async function transact(action, leaving = false) {
  if (switching) return;
  switching = true;
  updateControls();
  try {
    if (leaving && source.value !== baseline) {
      const { action: choice } = await checked(window.latexDesk.confirmLeave());
      if (choice === 'cancel' || (choice === 'save' && !(await saveCurrent()))) return;
    }
    await action();
  } catch (error) { status(error.message); }
  finally { switching = false; updateControls(); }
}

function notice(message) {
  const p = document.createElement('p');
  p.className = 'sidebar-note';
  p.textContent = message;
  return p;
}

function populateTree(container, entries) {
  container.replaceChildren();
  if (!entries.length) container.append(notice('No visible .tex files or folders.'));
  for (const entry of entries) {
    if (entry.kind === 'folder') {
      const folder = document.createElement('details');
      folder.className = 'tree-folder';
      const summary = document.createElement('summary');
      summary.textContent = entry.name;
      summary.addEventListener('click', () => selectFolder(entry.path));
      const children = document.createElement('div');
      children.className = 'tree-children';
      folder.append(summary, children);
      container.append(folder);
      let loaded = false;
      let loading = false;
      folder.addEventListener('toggle', async () => {
        if (!folder.isConnected) return;
        if (folder.open) expanded.add(entry.path);
        else { expanded.delete(entry.path); return; }
        if (loaded || loading) return;
        loading = true;
        children.replaceChildren(notice('Loading…'));
        try {
          const result = await checked(window.latexDesk.listFolder(entry.path));
          if (!folder.isConnected) return;
          populateTree(children, result.entries);
          loaded = true;
        } catch (error) { children.replaceChildren(notice(error.message)); }
        finally { loading = false; }
      });
      folder.open = expanded.has(entry.path);
    } else {
      const button = document.createElement('button');
      button.className = 'file-entry tree-file';
      button.textContent = entry.name;
      button.title = entry.path;
      button.dataset.file = entry.path;
      if (entry.path === activeFile) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', () => {
        if (entry.path === activeFile) return;
        void transact(async () => {
          const result = await checked(window.latexDesk.readSource(entry.path));
          replaceDocument(entry, result.source, result.revision);
        }, true);
      });
      container.append(button);
    }
  }
}

function setWorkspace(name) {
  openedFolder = true;
  expanded.clear();
  previews.clear();
  selectFolder('');
  get('workspace-name').textContent = name;
}

function showWorkspace(result) {
  if (result.entries) {
    setWorkspace(result.name);
    const file = result.file;
    if (file) {
      for (let parent = parentOf(file.path); parent; parent = parentOf(parent)) expanded.add(parent);
    }
    replaceDocument(file, file?.source, file?.revision);
    populateTree(get('file-tree'), result.entries);
  }
  if (result.notice) status(result.notice);
}

function openFolder() {
  void transact(async () => showWorkspace(await checked(window.latexDesk.openFolder())), true);
}

async function refreshTree() {
  try {
    const { entries } = await checked(window.latexDesk.listFolder(''));
    populateTree(get('file-tree'), entries);
    return true;
  } catch (error) {
    status(`The file action succeeded, but the Files list could not be refreshed: ${error.message}`);
    return false;
  }
}

async function saveCurrent(copy = false) {
  if (source.disabled) return false;
  if (!copy && activeFile) {
    if (source.value !== baseline) {
      const result = await checked(window.latexDesk.save(activeFile, source.value, activeRevision));
      activeRevision = result.revision;
      baseline = source.value;
    }
    status(`Saved ${activeFile}`);
    return true;
  }
  const entry = await checked(window.latexDesk.saveAs(source.value, activeFile, activeRevision));
  if (!entry.path) return false;
  const changedFile = entry.path !== activeFile || !!entry.workspaceName;
  if (entry.workspaceName) setWorkspace(entry.workspaceName);
  useEntry(entry);
  activeRevision = entry.revision;
  baseline = source.value;
  if (changedFile) selectPreview(`Saved ${entry.path}`);
  for (let parent = parentOf(entry.path); parent; parent = parentOf(parent)) expanded.add(parent);
  if (await refreshTree()) status(`Saved ${entry.path}`);
  return true;
}

function askName(title, initial = '') {
  const dialog = get('name-dialog');
  get('name-title').textContent = title;
  const input = get('entry-name');
  input.value = initial;
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm' ? input.value.trim() : undefined), { once: true });
    dialog.showModal();
    input.select();
  });
}

function newEntry(folder) {
  if (!openedFolder) { status('Open a workspace folder first.'); return; }
  void transact(async () => {
    const parent = activeFolder;
    const name = await askName(folder ? 'New Folder' : 'New LaTeX File');
    if (!name) return;
    const entry = await checked(folder ? window.latexDesk.newFolder(parent, name) : window.latexDesk.newFile(parent, name, STARTER));
    for (let current = parent; current; current = parentOf(current)) expanded.add(current);
    if (folder) selectFolder(entry.path);
    else replaceDocument(entry, STARTER, entry.revision);
    if (await refreshTree()) status(`Created ${entry.path}`);
  }, !folder);
}

function renameFile() {
  if (!activeFile) { status('Select a LaTeX file to rename.'); return; }
  void transact(async () => {
    const name = await askName('Rename LaTeX File', get('source-name').textContent);
    if (!name) return;
    const entry = await checked(window.latexDesk.rename(activeFile, name));
    const record = previews.get(activeFile);
    previews.delete(activeFile);
    if (record) rememberPreview(entry.path, record);
    useEntry(entry);
    status();
    if (await refreshTree()) status(`Renamed to ${entry.path}`);
  });
}

const commands = {
  'open-folder': openFolder,
  'new-file': () => newEntry(false),
  'new-folder': () => newEntry(true),
  save: () => void transact(() => saveCurrent()),
  'save-as': () => void transact(() => saveCurrent(true)),
  rename: renameFile,
  reveal: () => activeFile ? void transact(() => checked(window.latexDesk.reveal(activeFile))) : status('Select a LaTeX file to reveal.'),
  close: () => void transact(() => checked(window.latexDesk.allowExit('close')), true),
  quit: () => void transact(() => checked(window.latexDesk.allowExit('quit')), true),
  compile: () => void compileDocument(),
};
for (const id of ['open-folder', 'new-file', 'new-folder', 'save', 'compile']) get(id).addEventListener('click', commands[id]);
get('workspace-name').addEventListener('click', () => selectFolder(''));
window.latexDesk.onCommand(command => commands[command]?.());
updateControls();
status();
void transact(async () => showWorkspace(await checked(window.latexDesk.restoreWorkspace())));

async function paintPage(pdf, number, accept = () => true, onRender = () => {}) {
  const pdfPage = await pdf.getPage(number);
  if (!accept()) return;
  const natural = pdfPage.getViewport({ scale: 1 });
  const viewport = pdfPage.getViewport({ scale: Math.min(1.75, 1600 / Math.max(natural.width, natural.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `PDF page ${number}`);
  const task = pdfPage.render({ canvas, viewport });
  onRender(task);
  await task.promise;
  return canvas;
}

function showCanvas(canvas) {
  get('page-count').textContent = `${page} / ${preview.numPages}`;
  get('previous').disabled = page === 1;
  get('next').disabled = page === preview.numPages;
  get('pdf-page').replaceChildren(canvas);
  get('pdf-scroll').scrollTop = 0;
}

async function showPage() {
  if (!preview) return;
  const generation = ++renderGeneration;
  rendering?.cancel();
  const current = () => generation === renderGeneration;
  try {
    const canvas = await paintPage(preview, page, current, task => { rendering = task; });
    if (current()) showCanvas(canvas);
  } catch (error) {
    if (current()) status(`Could not render page: ${error.message}`);
  }
}

async function loadPreview(bytes, current) {
  const pdfjs = await import('/pdf.mjs');
  if (!current()) return;
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('/pdf.worker.mjs', location.href).href;
  // PDF.js takes ownership of its input buffer; keep the cached bytes reusable.
  const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false, useWasm: false, stopAtErrors: true });
  try {
    const pdf = await task.promise;
    const canvas = current() && await paintPage(pdf, 1, current);
    if (canvas && current()) return { task, pdf, canvas };
  } catch (error) {
    await task.destroy().catch(() => {});
    throw error;
  }
  await task.destroy().catch(() => {});
}

function installPreview({ task, pdf, canvas }) {
  ++renderGeneration;
  rendering?.cancel();
  const previous = previewTask;
  previewTask = task;
  preview = pdf;
  page = 1;
  get('pdf-empty').hidden = true;
  get('page-controls').hidden = false;
  showCanvas(canvas);
  void previous?.destroy().catch(() => {});
}

async function restorePreview(good, generation) {
  const current = () => generation === documentGeneration && previews.get(previewKey())?.good === good;
  try {
    const result = await loadPreview(good.pdf, current);
    if (!result) return;
    if (!current()) { await result.task.destroy().catch(() => {}); return; }
    installPreview(result);
    status();
  } catch (error) {
    if (!current()) return;
    previews.delete(previewKey());
    status(`Could not restore the PDF preview: ${error.message}`);
  }
}

get('previous').addEventListener('click', () => { if (preview && page > 1) { page--; void showPage(); } });
get('next').addEventListener('click', () => { if (preview && page < preview.numPages) { page++; void showPage(); } });

async function compileDocument() {
  if (busy || switching || source.disabled) return;
  const destination = documentGeneration;
  const current = () => destination === documentGeneration;
  const input = source.value;
  busy = true;
  buildingDocument = destination;
  updateControls();
  showCompileError();
  status('Compiling…');
  try {
    const result = await checked(window.latexDesk.compile(input));
    if (!current()) return;
    const staged = await loadPreview(result.pdf, current);
    if (!staged) return;
    if (!current()) { await staged.task.destroy().catch(() => {}); return; }
    rememberPreview(previewKey(), { good: { pdf: result.pdf, input, finishedAt: new Date() } });
    installPreview(staged);
    status('PDF compiled');
  } catch (error) {
    if (!current()) return;
    rememberPreview(previewKey(), { good: previews.get(previewKey())?.good, error: error.message });
    showCompileError(error.message);
    status('Compilation failed');
  } finally {
    busy = false;
    buildingDocument = undefined;
    updateControls();
    status();
  }
}

