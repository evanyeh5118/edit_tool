const STARTER = String.raw`\documentclass{article}
\usepackage{amsmath}

\begin{document}
\section*{Hello, LaTeX}

Save this document and choose \textbf{Compile PDF}.
Then open the generated PDF from the Files sidebar.

\[
  \int_0^1 x^2\,dx = \frac{1}{3}
\]

\end{document}
`;

const get = id => document.getElementById(id);
const source = get('source');
const api = window.latexDesk;
let folderName;
let folderEpoch = 0;
let activeFolder = '';
let switching = false;
let menuOpen = false;
let lastDirty = false;
let busy = false;
let build;
let tabs = [];
let active;
let serial = 0;
const expanded = new Set();
const dirty = tab => tab.kind === 'tex' && tab.buffer !== tab.baseline;
const parentOf = file => file.slice(0, Math.max(0, file.lastIndexOf('/')));
const tabLabel = tab => tab.path || `${tab.name} (scratch)`;
const status = message => { get('status').textContent = message; };
const show = (id, yes) => { get(id).hidden = !yes; };

async function checked(result) {
  const reply = await result;
  if (reply.error) throw new Error(reply.error);
  return reply;
}

function controls() {
  get('open-folder').disabled = switching;
  get('workspace-name').disabled = !folderName || switching;
  show('file-actions', !!folderName);
  source.readOnly = switching;
  source.disabled = active?.kind !== 'tex';
  get('save').disabled = switching || source.disabled;
  get('compile').disabled = busy || switching || source.disabled;
  const anyDirty = tabs.some(dirty);
  if (anyDirty !== lastDirty) {
    lastDirty = anyDirty;
    api.setDirty(anyDirty);
  }
}

function sourceState() {
  if (active?.kind !== 'tex') return;
  get('source-state').textContent = dirty(active) ? 'Modified · not saved' : active.path ? 'On disk' : 'Scratch · not saved';
  show('errors', !!active.error);
  get('errors').open = !!active.error;
  get('log').textContent = active.error ?? '';
}

function selectFolder(path) {
  activeFolder = path;
  get('creation-folder').textContent = `Create in: ${path || 'workspace root'}`;
}

function markSelectedFile() {
  for (const button of get('file-tree').querySelectorAll('[data-file]')) {
    if (button.dataset.file === active?.path) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function updateTabLabel(tab) {
  const label = get(`tab-${tab.id}`);
  const indicator = get(`dirty-${tab.id}`);
  if (!label || !indicator) return;
  indicator.hidden = !dirty(tab);
  label.setAttribute('aria-label', `${tab.name}${dirty(tab) ? ' (modified)' : ''}`);
}

function drawTabs() {
  const bar = get('tabs');
  const previous = bar.scrollLeft;
  bar.replaceChildren();
  for (const [index, tab] of tabs.entries()) {
    const item = document.createElement('div');
    item.className = 'document-tab';
    const button = document.createElement('button');
    button.id = `tab-${tab.id}`;
    button.className = 'tab-title';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(active === tab));
    button.setAttribute('aria-controls', tab.kind === 'pdf' ? 'pdf-panel' : 'source-panel');
    button.tabIndex = tab === active ? 0 : -1;
    button.title = tabLabel(tab);
    button.append(tab.name);
    const indicator = document.createElement('span');
    indicator.id = `dirty-${tab.id}`;
    indicator.className = 'dirty-dot';
    indicator.setAttribute('aria-hidden', 'true');
    indicator.textContent = ' ●';
    button.append(indicator);
    button.addEventListener('click', () => void transact(() => activate(tab, true)));
    button.addEventListener('keydown', event => {
      const target = { ArrowRight: tabs[(index + 1) % tabs.length], ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length], Home: tabs[0], End: tabs.at(-1) }[event.key];
      if (!target) return;
      event.preventDefault();
      void transact(async () => { await activate(target, true); get(`tab-${target.id}`)?.focus(); });
    });
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.setAttribute('aria-label', `Close ${tab.name}`);
    close.textContent = '×';
    close.addEventListener('click', () => closeTab(tab));
    item.append(button, close);
    bar.append(item);
    updateTabLabel(tab);
  }
  bar.scrollLeft = previous;
  get(`tab-${active?.id}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function showActive() {
  disposePdf();
  drawTabs();
  markSelectedFile();
  show('source-panel', active?.kind === 'tex');
  show('pdf-panel', active?.kind === 'pdf');
  show('empty-panel', !active);
  if (active?.kind === 'tex') {
    const tab = active;
    source.value = tab.buffer;
    source.setSelectionRange(tab.start ?? 0, tab.end ?? 0);
    source.scrollTop = tab.scroll ?? 0;
    get('source-name').textContent = tab.name;
    get('source-name').title = tabLabel(tab);
    get('source-panel').setAttribute('aria-labelledby', `tab-${tab.id}`);
    sourceState();
  } else if (active?.kind === 'pdf') {
    get('pdf-title').textContent = active.path;
    get('pdf-title').title = active.path;
    get('pdf-panel').setAttribute('aria-labelledby', `tab-${active.id}`);
    void loadPdf(active);
  }
  if (active) applyZoom(active);
  controls();
}

function stashCursor() {
  if (active?.kind !== 'tex') return;
  active.start = source.selectionStart;
  active.end = source.selectionEnd;
  active.scroll = source.scrollTop;
}

async function activate(tab, remember = false) {
  if (active === tab) return;
  stashCursor();
  active = tab;
  if (tab?.path) selectFolder(parentOf(tab.path));
  showActive();
  status(tab ? (build?.tab === tab ? `Compiling ${tabLabel(tab)}…` : `Opened ${tabLabel(tab)}`) : 'Choose a file');
  if (remember && tab?.path && tab.kind === 'tex') await checked(api.selectSource(tab.path));
}

function textTab({ path, name, source: text, revision }) {
  // Match textarea line-ending normalization so loading a file never marks it dirty.
  const buffer = text.replace(/\r\n?/g, '\n');
  return { id: ++serial, kind: 'tex', path, name, buffer, baseline: buffer, revision };
}

async function openEntry(entry) {
  const open = tabs.find(tab => tab.path === entry.path);
  if (open) { await activate(open, true); return; }
  const tab = entry.kind === 'pdf' ? { ...entry, id: ++serial, page: 1 } : textTab({ ...entry, ...await checked(api.readSource(entry.path)) });
  tabs.push(tab);
  await activate(tab);
}

source.addEventListener('input', () => {
  if (active?.kind !== 'tex') return;
  active.buffer = source.value;
  updateTabLabel(active);
  sourceState();
  controls();
  status(build?.tab === active ? `Compiling ${tabLabel(active)}…` : 'Source edited');
});

async function transact(action) {
  if (switching) return;
  switching = true;
  controls();
  try { await action(); }
  catch (error) { status(error.message); }
  finally { switching = false; controls(); }
}

async function allowLeaving(leaving) {
  for (const tab of leaving.filter(dirty)) {
    const { action } = await checked(api.confirmLeave(tabLabel(tab)));
    if (action === 'cancel' || (action === 'save' && !(await saveTab(tab)))) return false;
  }
  return true;
}

function closeTab(tab = active) {
  if (!tab) return;
  void transact(async () => {
    if (!(await allowLeaving([tab]))) return;
    const index = tabs.indexOf(tab);
    tabs.splice(index, 1);
    if (active === tab) await activate(tabs[index] ?? tabs[index - 1], true);
    else { drawTabs(); controls(); }
  });
}

function notice(message) {
  const p = document.createElement('p');
  p.className = 'sidebar-note';
  p.textContent = message;
  return p;
}

function populateTree(container, entries, reveal) {
  const revealIfMatched = (node, path) => {
    if (reveal === path) requestAnimationFrame(() => { if (node.isConnected) node.scrollIntoView({ block: 'nearest' }); });
  };
  container.replaceChildren();
  if (!entries.length) container.append(notice('No visible .tex files, .pdf files, or folders.'));
  for (const entry of entries) {
    if (entry.kind === 'folder') {
      const folder = document.createElement('details');
      folder.className = 'tree-folder';
      const summary = document.createElement('summary');
      summary.textContent = entry.name;
      summary.addEventListener('click', () => selectFolder(entry.path));
      attachItemMenu(summary, entry);
      const children = document.createElement('div');
      children.className = 'tree-children';
      folder.append(summary, children);
      container.append(folder);
      revealIfMatched(summary, entry.path);
      let loading = false;
      let loaded = false;
      folder.addEventListener('toggle', async () => {
        if (!folder.isConnected) return;
        if (!folder.open) { expanded.delete(entry.path); return; }
        expanded.add(entry.path);
        if (loaded || loading) return;
        loading = true;
        children.replaceChildren(notice('Loading…'));
        try {
          const result = await checked(api.listFolder(entry.path));
          if (!folder.isConnected) return;
          populateTree(children, result.entries, reveal);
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
      if (entry.path === active?.path) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', () => void transact(() => openEntry(entry)));
      attachItemMenu(button, entry);
      container.append(button);
      revealIfMatched(button, entry.path);
    }
  }
}

function setWorkspace(name) {
  ++folderEpoch;
  folderName = name;
  expanded.clear();
  selectFolder('');
  get('workspace-name').textContent = name;
}

async function showWorkspace(result) {
  if (result.entries) {
    setWorkspace(result.name);
    const file = result.file;
    tabs = file ? [textTab(file)] : [];
    for (let parent = file && parentOf(file.path); parent; parent = parentOf(parent)) expanded.add(parent);
    await activate(tabs[0]);
    populateTree(get('file-tree'), result.entries);
  }
  if (result.notice) status(result.notice);
}

async function refreshTree(epoch = folderEpoch, reveal) {
  if (!folderName || epoch !== folderEpoch) return false;
  try {
    const { entries } = await checked(api.listFolder(''));
    if (epoch !== folderEpoch) return false;
    populateTree(get('file-tree'), entries, reveal);
    return true;
  } catch (error) {
    if (epoch === folderEpoch) status(`Could not refresh the Files list: ${error.message}`);
    return false;
  }
}

async function saveTab(tab, copy = false) {
  if (tab?.kind !== 'tex') return false;
  if (tab.path && !copy) {
    if (dirty(tab)) {
      const result = await checked(api.save(tab.path, tab.buffer, tab.revision));
      tab.revision = result.revision;
    }
  } else {
    const entry = await checked(api.saveAs(tab.buffer, tab.path, tab.revision));
    if (!entry.path) return false;
    if (entry.workspaceName) setWorkspace(entry.workspaceName);
    Object.assign(tab, { path: entry.path, name: entry.name, revision: entry.revision });
    if (tab === active) {
      selectFolder(parentOf(tab.path));
      get('source-name').textContent = tab.name;
      get('source-name').title = tab.path;
    }
    for (let parent = parentOf(entry.path); parent; parent = parentOf(parent)) expanded.add(parent);
    await refreshTree();
    drawTabs();
  }
  tab.baseline = tab.buffer;
  updateTabLabel(tab);
  sourceState();
  controls();
  status(`Saved ${tab.path}`);
  return true;
}

get('name-cancel').addEventListener('click', () => get('name-dialog').close('cancel'));

function askName(title, initial = '', actionLabel = 'Rename') {
  const dialog = get('name-dialog');
  get('name-title').textContent = title;
  get('name-confirm').textContent = actionLabel;
  const input = get('entry-name');
  input.value = initial;
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm' ? input.value.trim() : undefined), { once: true });
    dialog.showModal();
    input.select();
  });
}

function newEntry(folder, parent = activeFolder) {
  if (!folderName) { status('Open a workspace folder first.'); return; }
  void transact(async () => {
    const name = await askName(folder ? 'New Folder' : 'New LaTeX File', '', folder ? 'Create Folder' : 'Create File');
    if (!name) return;
    const entry = await checked(folder ? api.newFolder(parent, name) : api.newFile(parent, name, STARTER));
    for (let current = parent; current; current = parentOf(current)) expanded.add(current);
    if (folder) selectFolder(entry.path);
    else {
      const tab = textTab({ ...entry, source: STARTER });
      tabs.push(tab);
      await activate(tab);
    }
    if (await refreshTree(folderEpoch, entry.path)) status(`Created ${entry.path}`);
  });
}

function renameItem(target = active) {
  if (!target?.path) { status('Select a saved file or subfolder to rename.'); return; }
  const old = target.path;
  const folder = target.kind === 'folder';
  const affects = file => file === old || (folder && file?.startsWith(`${old}/`));
  if (build?.epoch === folderEpoch && (affects(build.path) || affects(build.path.replace(/\.tex$/i, '.pdf')))) {
    status('Wait until the current build finishes before renaming this item.');
    return;
  }
  void transact(async () => {
    const name = await askName(folder ? 'Rename Folder' : 'Rename File', target.name);
    if (!name) return;
    const entry = await checked(api.rename(old, name, target.kind));
    const remap = file => affects(file) ? entry.path + file.slice(old.length) : file;
    const previous = [...expanded];
    expanded.clear();
    for (const path of previous) expanded.add(remap(path));
    selectFolder(remap(activeFolder));
    const activeChanged = affects(active?.path);
    for (const tab of tabs) {
      if (tab.path === old) tab.name = entry.name;
      tab.path = remap(tab.path);
    }
    if (activeChanged && active.kind === 'tex') {
      get('source-name').textContent = active.name;
      get('source-name').title = active.path;
    } else if (activeChanged && active.kind === 'pdf') {
      get('pdf-title').textContent = get('pdf-title').title = active.path;
      void loadPdf(active);
    }
    await refreshTree();
    drawTabs();
    status(`Renamed to ${entry.path}`);
  });
}

function revealItem(target = active) {
  if (!target?.path && target?.kind !== 'root') { status('Select a saved file or folder to reveal.'); return; }
  void transact(() => checked(api.reveal(target.path, target.kind === 'root' || target.kind === 'folder')));
}

function attachItemMenu(node, entry) {
  const openMenu = async event => {
    if (!folderName) return;
    event.preventDefault();
    event.stopPropagation();
    if (switching || menuOpen) return;
    const epoch = folderEpoch;
    menuOpen = true;
    try {
      const { action } = await checked(api.itemMenu(entry.kind));
      if (epoch !== folderEpoch || switching) return;
      if (action === 'new-file') newEntry(false, entry.path);
      if (action === 'new-folder') newEntry(true, entry.path);
      if (action === 'open') void transact(() => openEntry(entry));
      if (action === 'rename') renameItem(entry);
      if (action === 'reveal') revealItem(entry);
    } catch (error) { status(error.message); }
    finally { menuOpen = false; }
  };
  node.addEventListener('contextmenu', openMenu);
  node.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) void openMenu(event);
  });
}

let pdfGeneration = 0;
let pdfTask;
let pdfDocument;
let pageRender;
let pageGeneration = 0;
let zoomTimer;

function applyZoom(tab, redraw = false) {
  const percent = tab.zoom ?? 100;
  if (tab.kind === 'tex') {
    source.style.setProperty('--source-zoom', percent / 100);
    get('source-zoom').textContent = `${percent}%`;
  } else {
    get('pdf-page').style.setProperty('--pdf-zoom', percent / 100);
    get('pdf-zoom').textContent = `${percent}%`;
    if (redraw && pdfDocument) {
      clearTimeout(zoomTimer);
      zoomTimer = setTimeout(() => {
        if (active === tab && pdfDocument) void drawPdfPage(tab, false);
      }, 120);
    }
  }
}

function changeZoom(percent) {
  if (!active) return;
  active.zoom = Math.max(50, Math.min(250, percent));
  applyZoom(active, true);
}

function controlScroll(event) {
  if (!event.ctrlKey || !event.deltaY || !active) return;
  event.preventDefault();
  changeZoom((active.zoom ?? 100) - Math.sign(event.deltaY) * 10);
}

function disposePdf() {
  clearTimeout(zoomTimer);
  ++pdfGeneration;
  ++pageGeneration;
  pageRender?.cancel();
  pageRender = undefined;
  void pdfTask?.destroy().catch(() => {});
  pdfTask = pdfDocument = undefined;
  get('pdf-page').replaceChildren();
  show('page-controls', false);
}

function pdfMessage(text) {
  get('pdf-message').textContent = text;
  show('pdf-message', !!text);
}

async function loadPdf(tab) {
  disposePdf();
  const generation = pdfGeneration;
  pdfMessage('Loading PDF…');
  try {
    const { pdf } = await checked(api.readPdf(tab.path));
    const pdfjs = await import('/pdf.mjs');
    if (generation !== pdfGeneration || active !== tab) return;
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('/pdf.worker.mjs', location.href).href;
    const task = pdfjs.getDocument({ data: pdf, enableXfa: false, useWasm: false, stopAtErrors: true });
    pdfTask = task;
    const document = await task.promise;
    if (generation !== pdfGeneration || active !== tab) return;
    pdfDocument = document;
    tab.page = Math.min(document.numPages, tab.page);
    await drawPdfPage(tab);
  } catch (error) {
    if (generation === pdfGeneration) {
      disposePdf();
      pdfMessage(error.message);
    }
  }
}

async function drawPdfPage(tab, resetScroll = true) {
  const generation = ++pageGeneration;
  pageRender?.cancel();
  try {
    const number = tab.page;
    const page = await pdfDocument.getPage(number);
    if (generation !== pageGeneration) return;
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(1.75 * (tab.zoom ?? 100) / 100, 2600 / Math.max(natural.width, natural.height)) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `PDF page ${number}`);
    pageRender = page.render({ canvas, viewport });
    await pageRender.promise;
    if (generation !== pageGeneration) return;
    get('pdf-page').replaceChildren(canvas);
    if (resetScroll) get('pdf-scroll').scrollTop = get('pdf-scroll').scrollLeft = 0;
    get('page-count').textContent = `${number} / ${pdfDocument.numPages}`;
    get('previous').disabled = number === 1;
    get('next').disabled = number === pdfDocument.numPages;
    show('page-controls', true);
    pdfMessage('');
  } catch (error) {
    if (generation === pageGeneration) pdfMessage(`Could not render page: ${error.message}`);
  }
}

async function compileDocument() {
  if (busy || switching || active?.kind !== 'tex') return;
  if (!active.path) { status('Save the LaTeX document before compiling.'); return; }
  const tab = active;
  const { path, buffer } = tab;
  const epoch = folderEpoch;
  busy = true;
  build = { tab, path, epoch };
  tab.error = undefined;
  sourceState();
  controls();
  status(`Compiling ${path}…`);
  try {
    const { output } = await checked(api.compile(path, buffer));
    if (epoch !== folderEpoch) return;
    await refreshTree(epoch);
    if (epoch !== folderEpoch) return;
    status(`Compiled ${output}`);
    if (active?.kind === 'pdf' && active.path === output) void loadPdf(active);
  } catch (error) {
    if (epoch !== folderEpoch) return;
    if (tab.path === path && tabs.includes(tab)) {
      tab.error = error.message;
      if (active === tab) sourceState();
    }
    status(`Compilation failed for ${path}. Existing PDF unchanged.`);
  } finally {
    busy = false;
    build = undefined;
    controls();
  }
}

const exit = command => void transact(async () => {
  if (await allowLeaving([...tabs])) await checked(api.allowExit(command));
});
const commands = {
  'open-folder': () => void transact(async () => {
    if (await allowLeaving([...tabs])) await showWorkspace(await checked(api.openFolder()));
  }),
  'new-file': () => newEntry(false),
  'new-folder': () => newEntry(true),
  save: () => void transact(() => saveTab(active)),
  'save-as': () => void transact(() => saveTab(active, true)),
  rename: () => renameItem(),
  reveal: () => revealItem(),
  'close-tab': () => closeTab(),
  close: () => exit('close'),
  quit: () => exit('quit'),
  compile: () => void compileDocument(),
};
for (const id of ['open-folder', 'save', 'compile']) get(id).addEventListener('click', commands[id]);
get('workspace-name').addEventListener('click', () => selectFolder(''));
for (const viewport of [source, get('pdf-scroll')]) viewport.addEventListener('wheel', controlScroll, { passive: false });
for (const id of ['source-zoom', 'pdf-zoom']) get(id).addEventListener('click', () => changeZoom(100));
attachItemMenu(document.querySelector('.files'), { kind: 'root', path: '' });
get('refresh-pdf').addEventListener('click', () => { if (active?.kind === 'pdf') void loadPdf(active); });
get('previous').addEventListener('click', () => { if (pdfDocument && active.page > 1) { active.page--; void drawPdfPage(active); } });
get('next').addEventListener('click', () => { if (pdfDocument && active.page < pdfDocument.numPages) { active.page++; void drawPdfPage(active); } });
api.onCommand(command => commands[command]?.());
tabs = [textTab({ name: 'main.tex', source: STARTER })];
active = tabs[0];
showActive();
void transact(async () => showWorkspace(await checked(api.restoreWorkspace())));
