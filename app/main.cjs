/*
 * Desktop window adapted from Zettlr's create-main-window.ts by Hendrik Erz
 * and the Zettlr contributors (GPL-3.0-only, see README.md and LICENSE).
 * This app replaces Zettlr's document services and renderer with a LaTeX workspace.
 */
'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } = require('electron');
const { randomUUID } = require('node:crypto');
const { mkdir, readFile, rename, unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { compileLatex } = require('./latex.cjs');
const { Workspace } = require('./workspace.cjs');
const { openProject, PROJECT_SCOPE } = require('./project/project.cjs');

const HOME_URL = 'latexdesk://app/index.html';
const viewer = path.dirname(require.resolve('pdfjs-dist/package.json'));
const assets = new Map([
  ['/index.html', [path.join(__dirname, 'index.html'), 'text/html; charset=utf-8']],
  ['/editor.css', [path.join(__dirname, 'editor.css'), 'text/css; charset=utf-8']],
  ['/editor.mjs', [path.join(__dirname, 'editor.mjs'), 'text/javascript; charset=utf-8']],
  ['/graph.mjs', [path.join(__dirname, 'ui', 'graph.mjs'), 'text/javascript; charset=utf-8']],
  ['/pdf.mjs', [path.join(viewer, 'build', 'pdf.mjs'), 'text/javascript; charset=utf-8']],
  ['/pdf.worker.mjs', [path.join(viewer, 'build', 'pdf.worker.min.mjs'), 'text/javascript; charset=utf-8']],
]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

protocol.registerSchemesAsPrivileged([{
  scheme: 'latexdesk', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);
app.setName('LaTeX Desk');
let mainWindow;
let activeBuild;
let selectedWorkspace;
let rememberedFile = null;
let dirty = false;
let permitExit = false;
let pendingMemory = Promise.resolve();
const memoryPath = () => path.join(app.getPath('userData'), 'workspace.json');
const legacyGraphPath = () => path.join(app.getPath('userData'), 'manuscripts.sqlite');
let graphStore;
let graphQueue = Promise.resolve();
async function graphs(workspace, create = true) {
  if (workspace !== selectedWorkspace) throw new Error('The project changed. Try again.');
  return graphStore ??= await openProject(workspace.root, legacyGraphPath(), create);
}
function setWorkspace(workspace) {
  if (selectedWorkspace === workspace) return;
  graphStore?.close();
  graphStore = undefined;
  selectedWorkspace = workspace;
}
function queueGraph(action) {
  const result = graphQueue.then(action);
  graphQueue = result.catch(() => {});
  return result;
}

function rememberWorkspace(workspace, file = null) {
  rememberedFile = file;
  const data = JSON.stringify({ folder: workspace.root, file });
  pendingMemory = pendingMemory.then(async () => {
    const target = memoryPath();
    const temp = `${target}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(target), { recursive: true });
    try {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx' });
      await rename(temp, target);
    } finally { await unlink(temp).catch(() => {}); }
  }).catch(error => console.warn('Could not remember the workspace:', error.message));
  return pendingMemory;
}

const sendCommand = command => mainWindow?.webContents.send('document:command', command);

// Zettlr's sandboxed BrowserWindow and ready-to-show lifecycle, reduced to one window.
function createMainWindow() {
  const window = new BrowserWindow({
    width: 1200, height: 760, minWidth: 760, minHeight: 440, acceptFirstMouse: true, show: false,
    backgroundColor: '#f5f5f7', title: 'LaTeX Desk',
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('close', event => {
    if (!dirty || permitExit) return;
    event.preventDefault();
    sendCommand('close');
  });
  window.once('closed', () => {
    activeBuild?.abort();
    void queueGraph(() => setWorkspace(undefined));
    mainWindow = undefined;
    dirty = permitExit = false;
  });
  window.loadURL(HOME_URL).catch(error => dialog.showErrorBox('Could not open LaTeX Desk', error.message));
  mainWindow = window;
}

function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'File', submenu: [
      { label: 'Open Folder…', accelerator: 'CommandOrControl+O', click: () => sendCommand('open-folder') },
      { label: 'New File…', accelerator: 'CommandOrControl+N', click: () => sendCommand('new-file') },
      { label: 'New Material…', click: () => sendCommand('new-material') },
      { label: 'New Folder…', click: () => sendCommand('new-folder') },
      { type: 'separator' },
      { label: 'Save', accelerator: 'CommandOrControl+S', click: () => sendCommand('save') },
      { label: 'Save As…', accelerator: 'CommandOrControl+Shift+S', click: () => sendCommand('save-as') },
      { label: 'Rename File…', click: () => sendCommand('rename') },
      { label: 'Reveal in Finder', click: () => sendCommand('reveal') },
      { type: 'separator' },
      { label: 'Compile PDF', accelerator: 'CommandOrControl+Enter', click: () => sendCommand('compile') },
      { type: 'separator' },
      { label: 'Close Tab', accelerator: 'CommandOrControl+W', click: () => sendCommand('close-tab') },
      { role: 'close', label: 'Close Window', accelerator: 'CommandOrControl+Shift+W' },
    ] },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ]));
}

function fromEditor(event, window) {
  return event.sender === window?.webContents && event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === HOME_URL;
}

ipcMain.on('document:dirty', (event, value) => {
  if (fromEditor(event, mainWindow) && typeof value === 'boolean') dirty = value;
});

function handle(channel, action) {
  ipcMain.handle(channel, async (event, ...args) => {
    const window = mainWindow;
    if (!fromEditor(event, window)) {
      return { error: 'Only the editor window can use this command.' };
    }
    try { return await action(window, ...args); }
    catch (error) {
      if (error.code === 'EEXIST') return { error: 'That name is already in use. Choose a different name.' };
      return { error: error.code ? 'The file or folder is no longer available, or the operation is not permitted.' : error.message };
    }
  });
}

function workspaceOrThrow() {
  if (!selectedWorkspace) throw new Error('Open a workspace folder first.');
  return selectedWorkspace;
}

handle('workspace:restore', async window => {
  if (selectedWorkspace) return {};
  await pendingMemory;
  let saved;
  try { saved = JSON.parse(await readFile(memoryPath(), 'utf8')); }
  catch (error) { return error.code === 'ENOENT' ? {} : { notice: 'Could not read the last workspace settings.' }; }
  if (typeof saved?.folder !== 'string' || !path.isAbsolute(saved.folder)) return { notice: 'Could not read the last workspace settings.' };
  let opened;
  try {
    opened = await Workspace.open(saved.folder);
    if (opened.workspace.root !== saved.folder) throw new Error('Workspace path changed.');
  } catch { return { notice: 'The last workspace folder is unavailable. Use Open Folder to choose a workspace.' }; }
  return queueGraph(async () => {
    if (window !== mainWindow || selectedWorkspace) return {};
    setWorkspace(opened.workspace);
    rememberedFile = typeof saved.file === 'string' ? saved.file : null;
    const result = { name: opened.name, entries: opened.entries };
    if (typeof saved.file === 'string') {
      try {
        const document = await readProjectSource(opened.workspace, saved.file);
        result.file = { path: saved.file, name: path.posix.basename(saved.file), ...document };
      } catch (error) {
        result.notice = error.code === 'ENOENT' ? 'The last file is unavailable. Choose a LaTeX file in the workspace.' : `Could not reopen the last file: ${error.message}`;
      }
    }
    return result;
  });
});
handle('workspace:choose', async window => {
  const choice = await dialog.showOpenDialog(window, { title: 'Open Workspace Folder', properties: ['openDirectory'] });
  if (choice.canceled || !choice.filePaths.length || window !== mainWindow) return {};
  const opened = await Workspace.open(choice.filePaths[0]);
  return queueGraph(async () => {
    if (window !== mainWindow) return {};
    setWorkspace(opened.workspace);
    await rememberWorkspace(opened.workspace);
    return { name: opened.name, entries: opened.entries };
  });
});
handle('workspace:list', async (_window, relative) => ({ entries: await workspaceOrThrow().list(relative) }));
async function readProjectSource(workspace, relative) {
  const document = await workspace.read(relative);
  const store = await graphs(workspace, false);
  return { ...document, material: !!store?.hasMaterial(relative) };
}
handle('workspace:read', async (_window, relative) => {
  const workspace = workspaceOrThrow();
  return queueGraph(async () => {
    const document = await readProjectSource(workspace, relative);
    await rememberWorkspace(workspace, relative);
    return document;
  });
});
handle('workspace:select-source', async (_window, relative) => {
  const workspace = workspaceOrThrow();
  await workspace.reveal(relative);
  await rememberWorkspace(workspace, relative);
  return {};
});
handle('workspace:read-pdf', async (_window, relative) => ({ pdf: new Uint8Array(await workspaceOrThrow().readPdf(relative)) }));
async function createProjectSource(workspace, parent, name, source, material, store) {
  const { path: relative } = await workspace.target(parent, name, true);
  if (material ? store?.find(PROJECT_SCOPE, relative) : store?.hasMaterial(relative)) {
    throw new Error('That path is already associated with a different project file. Choose a different name.');
  }
  const entry = await workspace.createFile(parent, name, source);
  if (material) store.addMaterial(entry.path);
  await rememberWorkspace(workspace, entry.path);
  return { ...entry, material };
}
handle('workspace:new-file', async (_window, parent, name, source, asMaterial) => {
  const workspace = workspaceOrThrow();
  return queueGraph(async () => {
    const material = asMaterial === true;
    return createProjectSource(workspace, parent, name, source, material, await graphs(workspace, material));
  });
});
handle('workspace:new-folder', async (_window, parent, name) => workspaceOrThrow().createFolder(parent, name));
function savePlainFile(workspace, relative, source, revision) {
  return queueGraph(async () => {
    if (workspace !== selectedWorkspace) throw new Error('The workspace changed. Try again.');
    const store = await graphs(workspace, false);
    const project = store?.find(PROJECT_SCOPE, relative);
    if (project?.managed) throw new Error('Edit the modules to update this manuscript.');
    const result = await workspace.save(relative, source, revision);
    if (project) store.rebasePlain(project, source, result.revision);
    return result;
  });
}
handle('workspace:save', async (_window, relative, source, revision) => savePlainFile(workspaceOrThrow(), relative, source, revision));
handle('workspace:rename', async (_window, relative, name, kind) => {
  const workspace = workspaceOrThrow();
  return queueGraph(async () => {
    if (workspace !== selectedWorkspace) throw new Error('The project changed. Try again.');
    const store = kind === 'pdf' ? undefined : await graphs(workspace, false);
    let graphMoves = [];
    const entry = await workspace.renameItem(relative, name, kind, destination => {
      if (store) graphMoves = store.renamePlan(PROJECT_SCOPE, relative, destination, kind === 'folder');
    });
    if (graphMoves.length) {
      try { store.applyRename(graphMoves); }
      catch {
        try { await workspace.renameItem(entry.path, path.posix.basename(relative), kind); }
        catch { throw new Error('The file was renamed, but its graph association could not be updated. Reopen the workspace.'); }
        throw new Error('The rename was reverted because the manuscript graph could not be updated.');
      }
    }
    if (selectedWorkspace === workspace && (rememberedFile === relative || rememberedFile?.startsWith(`${relative}/`))) {
      await rememberWorkspace(workspace, entry.path + rememberedFile.slice(relative.length));
    }
    return entry;
  });
});

// Only the saved, workspace-scoped file may select a manuscript. The renderer
// cannot open arbitrary databases or supply a source snapshot for import.
function graphWindow(window, relative, action, allowUnavailable = false) {
  const workspace = workspaceOrThrow();
  return queueGraph(async () => {
    if (window !== mainWindow || workspace !== selectedWorkspace) throw new Error('The project changed. Try again.');
    const existing = await graphs(workspace, false);
    if (existing?.hasMaterial(relative)) throw new Error('Material files are editable but are not manuscripts.');
    const disk = await workspace.readDocument(relative, { preserveBOM: true }).catch(error => {
      if (!allowUnavailable || !existing?.find(PROJECT_SCOPE, relative)?.managed) throw error;
      return undefined;
    });
    return action(existing ?? await graphs(workspace), disk, workspace);
  });
}
// All graph changes and file writes run in graphQueue. The graph commits first;
// if a filesystem write is unsafe or fails, the graph remains saved and pending.
async function manuscriptState(store, workspace, relative, disk, { write = false, explicit = false, held = false } = {}) {
  const lookup = () => store.requireProject(PROJECT_SCOPE, relative);
  let project = lookup();
  let sync;
  if (project.managed) {
    const latex = store.assemble(project, undefined, Infinity);
    if (!disk) {
      sync = { status: 'pending', reason: 'The original .tex file is unavailable. It was not overwritten.', retryable: false };
    } else if (latex === disk.source) {
      if (project.synced_revision !== disk.revision) store.recordSync(project, disk.revision);
      sync = { status: 'synced' };
    } else if (disk.revision !== (project.synced_revision ?? project.source_revision)) {
      sync = { status: 'pending', reason: 'The .tex file changed outside the graph. It was not overwritten.', retryable: false };
    } else if (held) {
      sync = { status: 'pending', reason: 'The original tab has unsaved edits. Sync has not overwritten them.', retryable: true };
    } else if (project.synced_revision === null && !explicit) {
      sync = { status: 'pending', reason: 'This graph has not synced to its original file yet. Use Sync Manuscript to review the first write.', retryable: true };
    } else if (write) {
      try {
        if (workspace !== selectedWorkspace) throw new Error('The workspace changed.');
        const { revision } = await workspace.save(relative, latex, disk.revision);
        disk = { source: latex, revision };
        store.recordSync(project, revision);
        sync = { status: 'synced' };
      } catch (error) {
        const current = await workspace.readDocument(relative, { preserveBOM: true }).catch(() => undefined);
        const external = !current || current.revision !== disk.revision;
        disk = current;
        sync = { status: 'pending', reason: external ? 'The .tex file changed or is unavailable. It was not overwritten.' : `Could not sync the .tex file: ${error.message}`,
          retryable: !external };
      }
    } else {
      sync = { status: 'pending', reason: 'Saved graph changes have not been written to the .tex file yet.', retryable: true };
    }
    project = lookup();
  }
  return { ...store.state(project, disk?.revision), sync,
    disk: disk && { source: disk.source, revision: disk.revision } };
}

function graphMutation(channel, action) {
  handle(`graph:${channel}`, (window, relative, held, ...args) => graphWindow(window, relative, async (store, disk, workspace) => {
    const project = store.requireProject(PROJECT_SCOPE, relative);
    const before = store.assemble(project, undefined, Infinity);
    const result = action(store, project, ...args);
    const write = store.assemble(project, undefined, Infinity) !== before;
    return { ...result, state: await manuscriptState(store, workspace, relative, disk, { write, held: held === true }) };
  }, true));
}
handle('graph:state', (window, relative, held) => graphWindow(window, relative, async (store, disk, workspace) => {
  const project = store.find(PROJECT_SCOPE, relative) ?? store.import(PROJECT_SCOPE, relative, disk);
  // A file that has not entered graph mode is still an ordinary editable file.
  if (!project.managed && project.source_revision !== disk.revision) store.rebasePlain(project, disk.source, disk.revision);
  return { state: await manuscriptState(store, workspace, relative, disk, { held: held === true }) };
}, true));
handle('graph:sync', (window, relative, held) => graphWindow(window, relative, async (store, disk, workspace) => ({
  state: await manuscriptState(store, workspace, relative, disk, { write: true, explicit: true, held: held === true }),
}), true));
handle('graph:split-file', (window, relative, held, revision, line, edited) => graphWindow(window, relative, async (store, disk, workspace) => {
  const { project, opened } = store.splitFile(PROJECT_SCOPE, relative, disk, revision, line, edited);
  const write = store.assemble(project, undefined, Infinity) !== disk.source;
  return { opened, state: await manuscriptState(store, workspace, relative, disk, { write, held: held === true }) };
}));
graphMutation('split-module', (store, project, module, version, line, approved) => ({ opened: store.split(project, module, version, line, approved) }));
graphMutation('rename-module', (store, project, module, name) => store.renameModule(project, module, name));
graphMutation('rename-version', (store, project, module, version, name) => store.renameVersion(project, module, version, name));
graphMutation('create-module', (store, project, name, point) => ({ opened: store.createModule(project, name, point) }));
handle('graph:position-modules', (window, relative, positions) => graphWindow(window, relative, store => {
  store.positionModules(store.requireProject(PROJECT_SCOPE, relative), positions);
  return {};
}, true));
graphMutation('place-module', (store, project, module, placement) => ({ opened: store.placeModule(project, module, placement) }));
graphMutation('reset', (store, project) => ({ opened: store.resetGraph(project) }));
graphMutation('undo-structure', (store, project) => ({ opened: store.undoStructure(project) }));
handle('graph:version', (window, relative, module, version) => graphWindow(window, relative, store => {
  const project = store.requireProject(PROJECT_SCOPE, relative);
  store.visibleModule(project, module);
  return { latex: store.version(project, module, version).latex };
}, true));
graphMutation('modify', (store, project, module, version, latex) => ({ nextVersion: store.modify(project, module, version, latex) }));
graphMutation('save-version', (store, project, module, version, previous, latex) => store.saveVersion(project, module, version, previous, latex));
graphMutation('delete-version', (store, project, module, version, deleteModule) => store.deleteVersion(project, module, version, deleteModule));
graphMutation('activate', (store, project, module, version) => store.activate(project, module, version));
handle('workspace:reveal', async (_window, relative, folder) => {
  const workspace = workspaceOrThrow();
  const target = folder === true ? await workspace.revealFolder(relative) : await workspace.reveal(relative, true);
  shell.showItemInFolder(target);
  return {};
});
handle('workspace:item-menu', (window, kind) => {
  if (!['root', 'folder', 'tex', 'pdf'].includes(kind)) throw new Error('Unsupported file menu.');
  workspaceOrThrow();
  return new Promise(resolve => {
    const item = (label, action) => ({ label, click: () => resolve({ action }) });
    const targetIsFolder = kind === 'root' || kind === 'folder';
    const template = targetIsFolder ? [item('New File…', 'new-file'), item('New Material…', 'new-material'), item('New Folder…', 'new-folder')] : [item('Open', 'open')];
    if (kind !== 'root') template.push(item('Rename…', 'rename'));
    template.push({ type: 'separator' }, item('Reveal in Finder', 'reveal'));
    Menu.buildFromTemplate(template).popup({ window, callback: () => resolve({}) });
  });
});
handle('workspace:save-as', async (window, source, relative, revision) => {
  const choice = await dialog.showSaveDialog(window, {
    title: 'Save LaTeX File As', defaultPath: selectedWorkspace ? path.join(selectedWorkspace.root, path.basename(typeof relative === 'string' && relative ? relative : 'main.tex')) : 'main.tex',
    filters: [{ name: 'LaTeX', extensions: ['tex'] }],
  });
  if (choice.canceled || !choice.filePath || window !== mainWindow) return {};
  const opened = selectedWorkspace ? undefined : await Workspace.open(path.dirname(choice.filePath));
  const workspace = selectedWorkspace ?? opened.workspace;
  const { parent, name } = await workspace.locationForSave(choice.filePath);
  const target = await workspace.target(parent, name, true);
  if (relative && target.path === relative) return { path: relative, name: target.name, ...await savePlainFile(workspace, relative, source, revision) };
  return queueGraph(async () => {
    if (!opened) {
      const store = await graphs(workspace, false);
      return createProjectSource(workspace, parent, name, source, !!(relative && store?.hasMaterial(relative)), store);
    }
    if (window !== mainWindow || selectedWorkspace) return {};
    const store = await openProject(workspace.root, legacyGraphPath(), false);
    try {
      const entry = await createProjectSource(workspace, parent, name, source, false, store);
      setWorkspace(workspace);
      return { ...entry, workspaceName: opened.name };
    } finally { store?.close(); }
  });
});
handle('document:leave-choice', async (window, name) => {
  const choice = await dialog.showMessageBox(window, {
    type: 'warning', message: `Save changes to ${typeof name === 'string' ? name.slice(0, 300) : 'this document'}?`, detail: 'Unsaved changes will be lost if you discard them.',
    buttons: ['Save', 'Discard', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
  });
  return { action: ['save', 'discard', 'cancel'][choice.response] ?? 'cancel' };
});
handle('document:allow-exit', (window, command) => {
  if (command !== 'close' && command !== 'quit') throw new Error('Invalid window command.');
  permitExit = true;
  setImmediate(() => { if (command === 'quit') app.quit(); else if (window === mainWindow) window.close(); });
  return {};
});

handle('latex:compile', async (_window, relative, source) => {
  if (!relative) return { error: 'Save the LaTeX document before compiling.' };
  if (activeBuild) return { error: 'A PDF build is already running.' };
  const workspace = workspaceOrThrow();
  const controller = new AbortController();
  activeBuild = controller;
  try {
    await queueGraph(async () => {
      await workspace.reveal(relative);
      const store = await graphs(workspace, false);
      if (store?.hasMaterial(relative)) throw new Error('Materials are not compile targets.');
      if (store?.find(PROJECT_SCOPE, relative)?.managed) {
        throw new Error('Use Compile Manuscript to compile the synced .tex file.');
      }
    });
    const pdf = await compileLatex(source, { signal: controller.signal });
    controller.signal.throwIfAborted();
    const output = await workspace.publishPdf(relative, pdf);
    return { output };
  } catch (error) {
    return { error: error.message };
  } finally {
    activeBuild = undefined;
  }
});

handle('graph:preview', async (window, relative) => {
  if (activeBuild) throw new Error('A PDF build is already running.');
  const controller = new AbortController();
  activeBuild = controller;
  try {
    const workspace = workspaceOrThrow();
    const source = await graphWindow(window, relative, (store, disk) => {
      const project = store.requireProject(PROJECT_SCOPE, relative);
      if (!disk) throw new Error('Sync pending: the original .tex file is unavailable.');
      if (store.assemble(project, undefined, Infinity) !== disk.source) throw new Error('Sync pending: the original .tex file does not match the active manuscript.');
      if (project.synced_revision !== disk.revision) store.recordSync(project, disk.revision);
      return disk.source;
    }, true);
    const pdf = await compileLatex(source, { signal: controller.signal });
    controller.signal.throwIfAborted();
    if (window !== mainWindow || workspace !== selectedWorkspace) throw new Error('The workspace changed. Try again.');
    return { pdf: new Uint8Array(pdf) };
  } catch (error) {
    return { error: error.message };
  } finally {
    activeBuild = undefined;
  }
});

app.whenReady().then(() => {
  protocol.handle('latexdesk', async request => {
    const url = new URL(request.url);
    const asset = request.method === 'GET' && url.host === 'app' && assets.get(url.pathname);
    if (!asset) return new Response('Not found', { status: 404 });
    return new Response(await readFile(asset[0]), { headers: { 'Content-Type': asset[1], 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' } });
  });
  installMenu();
  createMainWindow();
  app.on('activate', () => { if (!mainWindow) createMainWindow(); });
}).catch(error => {
  dialog.showErrorBox('Could not start LaTeX Desk', error.message);
  app.quit();
});

app.on('before-quit', event => {
  if (dirty && mainWindow && !permitExit) {
    event.preventDefault();
    sendCommand('quit');
    return;
  }
  activeBuild?.abort();
});
app.on('will-quit', () => setWorkspace(undefined));
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
