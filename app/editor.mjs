import { button, createGraphPanel, el, review, versionLabel } from '/graph.mjs';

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
const graphDocs = new Map();
const sourceTab = tab => tab?.kind === 'tex' || tab?.kind === 'module';
const dirty = tab => !!tab && (tab.kind === 'tex' || tab.kind === 'module') && tab.buffer !== tab.baseline;
const parentOf = file => file.slice(0, Math.max(0, file.lastIndexOf('/')));
const tabLabel = tab => tab.path || (tab.kind === 'module' ? moduleTrail(tab) : tab.graphSource ? `${tab.graphSource.path} / ${tab.name}` : `${tab.name} (scratch)`);
const status = message => { get('status').textContent = message; };
const show = (id, yes) => { get(id).hidden = !yes; };
const graph = createGraphPanel({ api: api.graph, checked, current: currentGraph,
  selection: () => active?.kind === 'tex' ? currentGraph()?.state?.rootId : active?.moduleId,
  openNode: (doc, module) => module.id === doc.state.rootId ? openManuscript(doc) : openModule(doc, module),
  createGraphModule, placeGraphModule, resetGraph, undoStructure, syncManuscript, hasOriginalDraft: doc => dirty(originalTab(doc)),
  onState: reflectManuscript,
  transact, status });

function currentGraph() {
  if (active?.graphSource) return active.graphSource;
  if (active?.kind !== 'tex' || !active.path || active.material) return;
  if (!graphDocs.has(active.path)) graphDocs.set(active.path, { path: active.path, name: active.name, collapsed: new Set() });
  return graphDocs.get(active.path);
}

async function checked(result) {
  const reply = await result;
  if (reply.error) throw new Error(reply.error);
  return reply;
}

function controls() {
  graph.setBusy(switching);
  get('open-folder').disabled = switching;
  get('workspace-name').disabled = !folderName || switching;
  show('file-actions', !!folderName);
  const doc = currentGraph();
  const managedFile = active?.kind === 'tex' && doc?.state?.managed;
  const graphMode = !!active?.graphSource || managedFile;
  get('graph-editor-controls').inert = switching;
  get('module-name-editor').inert = switching;
  source.readOnly = switching || !sourceTab(active) || !!managedFile;
  source.disabled = !sourceTab(active);
  get('save').disabled = switching || !(active?.kind === 'tex' && !managedFile || (active?.kind === 'module' && dirty(active)));
  get('save').textContent = active?.kind === 'module' ? 'Save version' : 'Save';
  show('split-line', (active?.kind === 'tex' && !!active.path && !active.material && !managedFile) ||
    (active?.kind === 'module' && !doc?.state?.modules?.find(item => item.id === active.moduleId)?.unlinked));
  get('split-line').disabled = switching;
  show('view-manuscript', !!active?.graphSource);
  get('view-manuscript').disabled = switching;
  get('compile-label').textContent = graphMode ? 'Compile Manuscript' : 'Compile PDF';
  get('compile').title = active?.material ? 'Materials are not compiled' : graphMode ? 'Compile Manuscript (⌘↵)' : 'Compile PDF (⌘↵)';
  get('compile').disabled = busy || switching || !!active?.material || (!graphMode && active?.kind !== 'tex');
  const anyDirty = tabs.some(dirty);
  if (anyDirty !== lastDirty) {
    lastDirty = anyDirty;
    api.setDirty(anyDirty);
  }
}

function sourceState() {
  if (!sourceTab(active)) return;
  const doc = currentGraph();
  const syncPending = doc?.state?.sync?.status === 'pending';
  get('source-state').textContent = active.kind === 'module'
    ? `${dirty(active) ? 'Version · not saved' : 'Saved version'}${syncPending ? ' · Manuscript sync pending' : ''}`
    : active.material ? (dirty(active) ? 'Material · not saved' : 'Material · not compiled')
    : doc?.state?.managed ? (dirty(active) ? 'Unsaved edits kept' : doc.state.sync?.status === 'synced' ? 'Synced from graph' : 'Sync pending')
    : dirty(active) ? 'Modified · not saved' : active.path ? 'On disk' : 'Scratch · not saved';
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
    if (button.dataset.file === (active?.path ?? active?.graphSource?.path)) button.setAttribute('aria-current', 'true');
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
  show('source-panel', sourceTab(active));
  show('pdf-panel', active?.kind === 'pdf');
  show('empty-panel', !active);
  if (sourceTab(active)) {
    const tab = active;
    source.value = tab.buffer;
    source.setSelectionRange(tab.start ?? 0, tab.end ?? 0);
    source.scrollTop = tab.scroll ?? 0;
    get('source-name').textContent = tab.name;
    get('source-name').title = tabLabel(tab);
    get('source-panel').setAttribute('aria-labelledby', `tab-${tab.id}`);
    sourceState();
    graphEditorControls();
  } else if (active?.kind === 'pdf') {
    get('pdf-title').textContent = active.graphSource ? active.name : tabLabel(active);
    get('pdf-title').title = tabLabel(active);
    show('refresh-pdf', !active.graphSource);
    get('pdf-panel').setAttribute('aria-labelledby', `tab-${active.id}`);
    void loadPdf(active);
  }
  if (active) applyZoom(active);
  controls();
  void graph.refresh();
}

function stashCursor() {
  if (!sourceTab(active)) return;
  active.start = source.selectionStart;
  active.end = source.selectionEnd;
  active.scroll = source.scrollTop;
}

async function activate(tab, remember = false) {
  if (active === tab) return;
  stashCursor();
  active = tab;
  const file = tab?.path ?? tab?.graphSource?.path;
  if (file) selectFolder(parentOf(file));
  showActive();
  status(tab ? (build?.tab === tab ? `Compiling ${tabLabel(tab)}…` : `Opened ${tabLabel(tab)}`) : 'Choose a file');
  if (remember && tab?.path && tab.kind === 'tex') await checked(api.selectSource(tab.path));
}

function textTab({ path, name, source: text, revision, material = false }) {
  // Match textarea line-ending normalization so loading a file never marks it dirty.
  const buffer = originalBuffer(text);
  return { id: ++serial, kind: 'tex', path, name, buffer, baseline: buffer, revision, material };
}

async function openEntry(entry) {
  const open = tabs.find(tab => tab.path === entry.path);
  if (open) { await activate(open, true); return; }
  const tab = entry.kind === 'pdf' ? { ...entry, id: ++serial, page: 1 } : textTab({ ...entry, ...await checked(api.readSource(entry.path)) });
  tabs.push(tab);
  await activate(tab);
}

source.addEventListener('input', () => {
  if (active?.kind !== 'tex' && active?.kind !== 'module') return;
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

function showEditingState(tab) {
  if (tab !== active) return;
  source.value = tab.buffer;
  updateTabLabel(tab);
  sourceState();
  graphEditorControls();
  controls();
}

const normalized = latex => latex.replace(/\r\n?/g, '\n');
const originalBuffer = latex => normalized(latex.replace(/^\ufeff/, ''));

async function openModule(doc, module) {
  let tab = tabs.find(item => item.kind === 'module' && item.graphSource === doc && item.moduleId === module.id);
  if (!tab || (!dirty(tab) && !doc.state?.managed && !module.unlinked)) {
    const { latex } = await checked(api.graph.version(doc.path, module.id, module.active_version_id));
    const buffer = normalized(latex);
    const saved = { version: module.active_version_id, latex, buffer, baseline: buffer };
    if (tab) Object.assign(tab, saved);
    else {
      tab = { id: ++serial, kind: 'module', graphSource: doc, moduleId: module.id, name: module.title, ...saved };
      tabs.push(tab);
    }
  }
  if (tab === active) showEditingState(tab);
  else await activate(tab);
  get(`tab-${tab.id}`)?.focus({ preventScroll: true });
}

function moduleTrail(tab) {
  const doc = tab.graphSource;
  const modules = doc.state?.modules;
  const byId = new Map((modules ?? []).map(item => [item.id, item]));
  const labels = [];
  if (byId.get(tab.moduleId)?.unlinked) return [doc.path, 'Unlinked Modules', tab.name].join(' / ');
  for (let item = byId.get(tab.moduleId); item?.parent_id; item = byId.get(item.parent_id)) {
    labels.unshift(`${item.position + 1} ${item.title}`);
  }
  return [doc.path, ...(labels.length ? labels : [tab.name])].join(' / ');
}

const originalTab = doc => tabs.find(tab => tab.kind === 'tex' && tab.path === doc.path);
const graphWrite = (doc, action, ...args) => checked(api.graph[action](doc.path, dirty(originalTab(doc)), ...args));

function reflectManuscript(doc) {
  const tab = originalTab(doc), disk = doc.state?.disk;
  if (tab && disk && !dirty(tab) && tab.revision !== disk.revision) {
    tab.buffer = tab.baseline = originalBuffer(disk.source);
    tab.revision = disk.revision;
    if (active === tab) source.value = tab.buffer;
  }
  let renamed = false;
  for (const item of tabs) {
    if (item.kind !== 'module' || item.graphSource !== doc) continue;
    const title = doc.state?.modules?.find(module => module.id === item.moduleId)?.title;
    if (title && title !== item.name) { item.name = title; renamed = true; }
  }
  if (renamed) drawTabs();
  if (active?.graphSource === doc && active.kind === 'module') {
    if (renamed) {
      get('source-name').textContent = active.name;
      get('source-name').title = tabLabel(active);
    }
    graphEditorControls();
    sourceState();
  }
  if (active === tab) { sourceState(); controls(); }
  else if (active?.graphSource === doc) controls();
}

async function openManuscript(doc) {
  await openEntry({ path: doc.path, name: doc.name, kind: 'tex' });
  await graph.refresh(true);
  get(`tab-${active?.id}`)?.focus({ preventScroll: true });
}

function setGraphState(doc, state) { graph.update(doc, state); }

async function syncManuscript(doc) {
  const tab = originalTab(doc);
  const pending = doc.state.sync;
  const held = dirty(tab);
  const detail = held
    ? 'Replace the unsaved edits in the original tab with the saved graph text? This cannot overwrite an externally changed file.'
    : 'Write the saved graph text to the original .tex file? Outside changes are protected.';
  if (!await review('Sync manuscript?', el('p', detail), 'Sync Manuscript')) return;
  const { state } = await checked(api.graph.sync(doc.path, false));
  if (held && state.sync?.status === 'synced') {
    tab.buffer = tab.baseline = originalBuffer(state.disk.source);
    tab.revision = state.disk.revision;
    showEditingState(tab);
    updateTabLabel(tab);
  }
  setGraphState(doc, state);
  status(state.sync?.status === 'synced' ? 'Manuscript synced to the original file.' : state.sync?.reason ?? pending?.reason ?? 'No changes to sync.');
}

function ensureNoDrafts(doc, affected) {
  for (const tab of tabs) {
    if (tab.graphSource === doc && dirty(tab) && affected.includes(tab.moduleId)) {
      throw new Error(`Save or discard the draft in ${tab.name} before changing its structure.`);
    }
  }
}

async function finishStructure(doc, { state, opened }, message) {
  setGraphState(doc, state);
  const live = new Set(state.modules.map(module => module.id));
  // Clean tabs for retired nodes close, but never silently discard a draft.
  tabs = tabs.filter(tab => tab.graphSource !== doc || tab.kind !== 'module' || live.has(tab.moduleId) || dirty(tab));
  for (const module of doc.collapsed) if (!live.has(module)) doc.collapsed.delete(module);
  for (const tab of tabs) {
    if (tab.kind !== 'module' || tab.graphSource !== doc || dirty(tab) || !live.has(tab.moduleId)) continue;
    if (state.versions.some(version => version.id === tab.version && version.module_id === tab.moduleId)) continue;
    const module = state.modules.find(item => item.id === tab.moduleId);
    const { latex } = await checked(api.graph.version(doc.path, module.id, module.active_version_id));
    const buffer = normalized(latex);
    Object.assign(tab, { latex, buffer, baseline: buffer, version: module.active_version_id, start: 0, end: 0, scroll: 0 });
    showEditingState(tab);
  }
  drawTabs();
  const target = state.modules.find(module => module.id === opened);
  if (target) { await openModule(doc, target); source.setSelectionRange(0, 0); source.focus(); }
  else await openManuscript(doc);
  status(message);
}

async function splitAtCaret() {
  const tab = active;
  if (!tab || (tab.kind !== 'tex' && tab.kind !== 'module')) return;
  const doc = currentGraph();
  if (!doc) throw new Error('Save the LaTeX file before splitting.');
  const line = 1 + (source.value.slice(0, source.selectionStart).match(/\n/g)?.length ?? 0);
  const changed = dirty(tab);
  let result, message;
  if (tab.kind === 'tex') {
    if (doc.state?.managed || (doc.state?.modules && (doc.state.stale || doc.state.modules.filter(item => !item.unlinked).length !== 1))) {
      throw new Error('Open the relevant module in the graph to split it; the original file no longer maps to a single module.');
    }
    if (changed && !await review('Split the edited text?',
      el('p', `Save the text in this editor to the original .tex file and split its graph before line ${line}. Outside changes are protected.`),
      'Use Edited Text and Split')) return;
    // The confirmation authorizes using this buffer, rather than replacing it with graph text.
    result = await checked(api.graph.splitFile(doc.path, false, tab.revision, line, changed ? tab.buffer : undefined));
    if (changed && result.state.sync?.status === 'synced') {
      tab.buffer = tab.baseline = originalBuffer(result.state.disk.source);
      tab.revision = result.state.disk.revision;
    }
    message = changed ? `Split before line ${line} using the edited manuscript.` : undefined;
  } else {
    const module = doc.state?.modules?.find(item => item.id === tab.moduleId);
    if (!module) throw new Error('Module state is unavailable. Try Refresh graph.');
    const activate = module.active_version_id !== tab.version;
    if (changed || activate) {
      const action = activate ? (changed ? 'Save, Activate and Split' : 'Activate and Split') : 'Save and Split';
      const detail = `${changed ? 'Save the edits in this version. ' : ''}${activate ? 'Make this version active in the manuscript. ' : ''}Then split before line ${line}.`;
      if (!await review('Split this module?', el('p', detail), action)) return;
      message = `Split before line ${line} using the ${changed ? 'edited' : 'newly active'} version.`;
    }
    result = await graphWrite(doc, 'splitModule', tab.moduleId, tab.version, line,
      { previous: tab.latex, latex: editedLatex(tab), activate });
    // The edits were committed with the split; reload the upper fragment in this tab.
    if (changed) tab.baseline = tab.buffer;
  }
  await finishStructure(doc, result, message ?? `Split before line ${line}. The assembled LaTeX is unchanged.`);
}

async function createGraphModule(doc, name, point) {
  const result = await graphWrite(doc, 'createModule', name, point);
  await finishStructure(doc, result, 'Created an unlinked module. It is not part of the manuscript yet.');
}

async function placeGraphModule(doc, module, placement) {
  const result = await graphWrite(doc, 'placeModule', module.id, placement);
  await finishStructure(doc, result, result.state.sync?.status === 'pending'
    ? 'Placement saved. Manuscript sync is pending.'
    : module.unlinked ? 'Module linked to the manuscript.' : 'Module placement saved.');
}

async function resetGraph(doc) {
  ensureNoDrafts(doc, doc.state.modules.filter(module => !module.unlinked).map(module => module.id));
  const confirmed = await review('Reset manuscript graph?',
    el('p', 'This replaces the current graph with one module containing the same assembled LaTeX. The original .tex file will not change. You can undo the reset until you save a newer graph edit.'), 'Reset Graph');
  if (!confirmed) return;
  const result = await graphWrite(doc, 'reset');
  doc.collapsed.clear();
  await finishStructure(doc, result, 'Graph reset to one module. The assembled LaTeX is unchanged.');
}

async function undoStructure(doc) {
  ensureNoDrafts(doc, doc.state.structureUndo.affected);
  const placement = doc.state.structureUndo.kind === 'placement';
  const result = await graphWrite(doc, 'undoStructure');
  await finishStructure(doc, result, placement
    ? (result.state.sync?.status === 'pending' ? 'Undid the placement. Manuscript sync is pending.' : 'Undid the placement and restored the previous manuscript text.')
    : 'Undid the last structure change. The assembled LaTeX is unchanged.');
}

function editedLatex(tab) {
  if (!dirty(tab)) return tab.latex;
  const endings = new Set(tab.latex.match(/\r\n|\r|\n/g) ?? []);
  const ending = endings.size === 1 ? [...endings][0] : '\n';
  return tab.buffer.replace(/\n/g, ending);
}

async function selectVersion(tab, version) {
  const { latex } = await checked(api.graph.version(tab.graphSource.path, tab.moduleId, version));
  const buffer = normalized(latex);
  Object.assign(tab, { version, latex, buffer, baseline: buffer });
  showEditingState(tab);
}

async function saveModule(tab) {
  if (!dirty(tab)) return true;
  const doc = tab.graphSource, latex = editedLatex(tab);
  const { state } = await graphWrite(doc, 'saveVersion', tab.moduleId, tab.version, tab.latex, latex);
  Object.assign(tab, { latex, baseline: tab.buffer });
  setGraphState(doc, state);
  updateTabLabel(tab);
  showEditingState(tab);
  status('Saved the selected version.');
  return true;
}

async function addVersion(tab) {
  const doc = tab.graphSource, latex = editedLatex(tab);
  const { state, nextVersion } = await graphWrite(doc, 'modify', tab.moduleId, tab.version, latex);
  Object.assign(tab, { latex, version: nextVersion, baseline: tab.buffer });
  setGraphState(doc, state);
  showEditingState(tab);
  status('Added an inactive version. Activate it to include it in the manuscript.');
}

function editNameInline(trigger, label, kind, save) {
  if (switching) return;
  const input = el('input', undefined, 'inline-graph-name');
  input.type = 'text';
  input.value = label;
  input.maxLength = 255;
  input.setAttribute('aria-label', `${kind} name`);
  input.title = 'Enter to save · Escape or click away to cancel';
  const restore = focus => {
    if (!input.isConnected) return;
    input.replaceWith(trigger);
    if (focus) trigger.focus({ preventScroll: true });
  };
  // A graph refresh can remove the focused input; don't replace it during that removal.
  input.addEventListener('blur', () => queueMicrotask(() => restore(false)));
  input.addEventListener('input', () => input.setCustomValidity(''));
  input.addEventListener('keydown', event => {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    const name = input.value.trim();
    if (event.key === 'Enter' && !name) {
      input.setCustomValidity('Enter a name.');
      input.reportValidity();
      return;
    }
    restore(true);
    if (event.key === 'Enter' && name !== label) void transact(() => save(name));
  });
  trigger.replaceWith(input);
  input.focus({ preventScroll: true });
  input.select();
}

async function renameGraphItem(tab, module, version, name) {
  const args = version ? [module.id, version.id, name] : [module.id, name];
  const { state } = await graphWrite(tab.graphSource, version ? 'renameVersion' : 'renameModule', ...args);
  setGraphState(tab.graphSource, state);
  status(`${version ? 'Version' : 'Module'} renamed to ${name}.`);
}

async function deleteVersion(tab, module, viewed, versions) {
  const doc = tab.graphSource, last = versions.length === 1;
  let detail = last
    ? (module.unlinked ? 'This is the only version. Delete this unlinked module?' : 'This is the only version. Delete the module and its text from the manuscript? Any children will stay in the graph.')
    : `Delete ${versionLabel(viewed)}?${tab.version === module.active_version_id ? ' The newest remaining version will become active.' : ''}`;
  if (dirty(tab)) detail += ' Unsaved edits in this version will be discarded.';
  if (!await review(last ? 'Delete module?' : 'Delete version?', el('p', detail), last ? 'Delete Module' : 'Delete Version')) return;
  const result = await graphWrite(doc, 'deleteVersion', tab.moduleId, tab.version, last);
  if (last) {
    tab.buffer = tab.baseline;
    await finishStructure(doc, result, module.unlinked ? 'Unlinked module deleted.' : 'Module deleted. Its children remain in the manuscript.');
  } else {
    setGraphState(doc, result.state);
    await selectVersion(tab, result.version);
    status('Version deleted.');
  }
}

function graphEditorControls() {
  const area = get('graph-editor-controls');
  const tab = active;
  const doc = tab?.graphSource;
  area.replaceChildren();
  area.hidden = !doc;
  const moduleNameEditor = get('module-name-editor');
  moduleNameEditor.replaceChildren();
  show('module-name-editor', false);
  show('source-name', true);
  if (!doc) return;
  const run = action => () => void transact(action);
  const state = doc.state;
  const module = state?.modules?.find(item => item.id === tab.moduleId);
  const versions = state?.versions?.filter(item => item.module_id === tab.moduleId) ?? [];
  const viewed = versions.find(item => item.id === tab.version);
  if (!module || !viewed) { area.append(el('p', 'Module state is unavailable. Try Refresh graph.', 'graph-note')); return; }
  const moduleName = button(module.title, () => editNameInline(moduleName, module.title, 'Module',
    name => renameGraphItem(tab, module, undefined, name)));
  moduleName.title = 'Click to rename module';
  moduleNameEditor.append(moduleName);
  show('source-name', false);
  show('module-name-editor', true);
  const row = el('div', undefined, 'graph-actions');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Module versions');
  row.append(el('span', 'Versions', 'graph-version-label'));
  for (const version of versions) {
    const selected = version.id === tab.version;
    const label = versionLabel(version);
    const pick = button(`${label}${module.active_version_id === version.id ? ' · Active' : ''}`, selected
      ? () => editNameInline(pick, label, 'Version', name => renameGraphItem(tab, module, version, name))
      : run(async () => { if (await allowLeaving([tab])) await selectVersion(tab, version.id); }));
    pick.title = selected ? 'Click to rename this version' : 'Select this version';
    pick.setAttribute('aria-pressed', String(selected));
    row.append(pick);
  }
  const actions = el('div', undefined, 'graph-actions');
  actions.append(button('Add New Version', run(() => addVersion(tab))),
    button('Delete', run(() => deleteVersion(tab, module, viewed, versions))));
  if (tab.version !== module.active_version_id) actions.append(button(`Activate ${versionLabel(viewed)}`, run(async () => {
    if (dirty(tab)) throw new Error('Save this version before activating it.');
    const { state: next } = await graphWrite(doc, 'activate', module.id, tab.version);
    setGraphState(doc, next);
    showEditingState(tab);
    status(`Activated ${versionLabel(viewed)}.`);
  })));
  const message = el('p', module.unlinked
    ? 'This module is not part of the manuscript. Link it from the graph to include its saved active version.'
    : 'Click the module name or the selected version to rename it. Only the saved active version contributes to the manuscript.', 'graph-note');
  area.append(el('div', moduleTrail(tab), 'graph-note graph-breadcrumb'), row, actions, message);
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
  graphDocs.clear();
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
  if (tab?.kind === 'module') {
    if (copy) { status('Use Save version to keep a module edit in the graph.'); return false; }
    return saveModule(tab);
  }
  if (tab?.kind !== 'tex') return false;
  if (graphDocs.get(tab.path)?.state?.managed) {
    status('Edit the modules to update this manuscript.');
    return false;
  }
  if (tab.path && !copy) {
    if (dirty(tab)) {
      const result = await checked(api.save(tab.path, tab.buffer, tab.revision));
      tab.revision = result.revision;
    }
  } else {
    const entry = await checked(api.saveAs(tab.buffer, tab.path, tab.revision));
    if (!entry.path) return false;
    if (entry.workspaceName) setWorkspace(entry.workspaceName);
    Object.assign(tab, { path: entry.path, name: entry.name, revision: entry.revision, material: entry.material ?? tab.material });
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
  if (tab === active) void graph.refresh(true);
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

function newEntry(folder, parent = activeFolder, material = false) {
  if (!folderName) { status('Open a workspace folder first.'); return; }
  void transact(async () => {
    const name = await askName(folder ? 'New Folder' : material ? 'New Material' : 'New LaTeX File', '',
      folder ? 'Create Folder' : material ? 'Create Material' : 'Create File');
    if (!name) return;
    const text = material ? '' : STARTER;
    const entry = await checked(folder ? api.newFolder(parent, name) : api.newFile(parent, name, text, material));
    for (let current = parent; current; current = parentOf(current)) expanded.add(current);
    if (folder) selectFolder(entry.path);
    else {
      const tab = textTab({ ...entry, source: text });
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
    for (const [file, doc] of [...graphDocs]) {
      if (!affects(file)) continue;
      graphDocs.delete(file);
      doc.path = remap(file);
      if (file === old) doc.name = entry.name;
      graphDocs.set(doc.path, doc);
    }
    for (const tab of tabs.filter(item => item.graphSource)) {
      if (tab.kind === 'pdf') tab.name = `${tab.graphSource.name} · Graph PDF`;
      if (tab !== active) continue;
      if (tab.kind === 'pdf') {
        get('pdf-title').textContent = tab.name;
        get('pdf-title').title = tabLabel(tab);
      } else {
        get('source-name').textContent = tab.name;
        get('source-name').title = tabLabel(tab);
      }
    }
    await refreshTree();
    drawTabs();
    void graph.refresh(true);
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
      if (action === 'new-material') newEntry(false, entry.path, true);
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
  if (sourceTab(tab)) {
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
    // PDF.js can transfer (detach) the buffer, so keep a copy for reopening the tab.
    const pdf = tab.graphSource ? tab.pdf.slice() : (await checked(api.readPdf(tab.path))).pdf;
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

async function showGraphPreview(tab, pdf) {
  let preview = tabs.find(item => item.kind === 'pdf' && item.graphSource === tab);
  if (!preview) {
    preview = { id: ++serial, kind: 'pdf', graphSource: tab, page: 1 };
    tabs.push(preview);
  }
  Object.assign(preview, { pdf, name: `${tab.name} · Graph PDF` });
  if (preview === active) showActive();
  else await activate(preview);
}

async function compileGraph(doc) {
  const tab = active;
  if (busy) return;
  tab.error = undefined;
  sourceState();
  status('Compiling from the synced .tex file…');
  try {
    const { pdf } = await checked(api.graph.preview(doc.path));
    await showGraphPreview(doc, pdf);
    status('Manuscript preview ready. No files written.');
  } catch (error) {
    if (!sourceTab(tab)) throw error;
    tab.error = error.message;
    if (active === tab) sourceState();
    if (error.message.startsWith('Sync pending')) {
      await graph.refresh(true);
      status(error.message);
    } else status('Manuscript compilation failed. Existing files are unchanged.');
  }
}

async function compileDocument() {
  if (busy || switching || active?.kind !== 'tex') return;
  if (active.material) { status('Materials are not compiled.'); return; }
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
  'new-material': () => newEntry(false, activeFolder, true),
  'new-folder': () => newEntry(true),
  save: () => void transact(() => saveTab(active)),
  'save-as': () => void transact(() => saveTab(active, true)),
  'split-line': () => void transact(splitAtCaret),
  'view-manuscript': () => void transact(() => { const doc = currentGraph(); if (doc) return openManuscript(doc); }),
  rename: () => renameItem(),
  reveal: () => revealItem(),
  'close-tab': () => closeTab(),
  close: () => exit('close'),
  quit: () => exit('quit'),
  compile: () => {
    const doc = currentGraph();
    if (active?.graphSource || doc?.state?.managed) void transact(() => compileGraph(doc));
    else void compileDocument();
  },
};
for (const id of ['open-folder', 'save', 'compile', 'split-line', 'view-manuscript']) get(id).addEventListener('click', commands[id]);
get('toggle-graph').addEventListener('click', event => {
  const visible = get('graph-panel').hidden;
  show('graph-panel', visible);
  event.currentTarget.setAttribute('aria-expanded', String(visible));
});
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
