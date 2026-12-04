/*
 * Desktop window adapted from Zettlr's create-main-window.ts by Hendrik Erz
 * and the Zettlr contributors (GPL-3.0-only, see README.md and LICENSE).
 * This app replaces Zettlr's document services and renderer with a LaTeX workspace.
 */
'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } = require('electron');
const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const { mkdir, readFile, rename, unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { compileLatex } = require('./latex.cjs');
const { Workspace } = require('./workspace.cjs');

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
const graphPath = () => path.join(app.getPath('userData'), 'manuscripts.sqlite');
let graphStore;
let graphQueue = Promise.resolve();
function graphs() {
  const { GraphStore } = require('./project/store.cjs');
  return graphStore ??= new GraphStore(graphPath());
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
    selectedWorkspace = undefined;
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
  if (window !== mainWindow || selectedWorkspace) return {};
  selectedWorkspace = opened.workspace;
  rememberedFile = typeof saved.file === 'string' ? saved.file : null;
  const result = { name: opened.name, entries: opened.entries };
  if (typeof saved.file === 'string') {
    try {
      const document = await opened.workspace.read(saved.file);
      result.file = { path: saved.file, name: path.posix.basename(saved.file), ...document };
    } catch { result.notice = 'The last file is unavailable. Choose a LaTeX file in the workspace.'; }
  }
  return result;
});
handle('workspace:choose', async window => {
  const choice = await dialog.showOpenDialog(window, { title: 'Open Workspace Folder', properties: ['openDirectory'] });
  if (choice.canceled || !choice.filePaths.length || window !== mainWindow) return {};
  const opened = await Workspace.open(choice.filePaths[0]);
  if (window !== mainWindow) return {};
  selectedWorkspace = opened.workspace;
  await rememberWorkspace(opened.workspace);
  return { name: opened.name, entries: opened.entries };
});
handle('workspace:list', async (_window, relative) => ({ entries: await workspaceOrThrow().list(relative) }));
handle('workspace:read', async (_window, relative) => {
  const workspace = workspaceOrThrow();
  const document = await workspace.read(relative);
  await rememberWorkspace(workspace, relative);
  return document;
});
handle('workspace:select-source', async (_window, relative) => {
  const workspace = workspaceOrThrow();
  await workspace.reveal(relative);
  await rememberWorkspace(workspace, relative);
  return {};
});
handle('workspace:read-pdf', async (_window, relative) => ({ pdf: new Uint8Array(await workspaceOrThrow().readPdf(relative)) }));
handle('workspace:new-file', async (_window, parent, name, source) => {
  const workspace = workspaceOrThrow();
  const entry = await workspace.createFile(parent, name, source);
  await rememberWorkspace(workspace, entry.path);
  return entry;
});
handle('workspace:new-folder', async (_window, parent, name) => workspaceOrThrow().createFolder(parent, name));
handle('workspace:save', async (_window, relative, source, revision) => workspaceOrThrow().save(relative, source, revision));
handle('workspace:rename', async (_window, relative, name, kind) => {
  const workspace = workspaceOrThrow();
  return queueGraph(async () => {
    let graphMoves = [];
    const entry = await workspace.renameItem(relative, name, kind, destination => {
      if (kind !== 'pdf' && (graphStore || existsSync(graphPath()))) {
        graphMoves = graphs().renamePlan(workspace.root, relative, destination, kind === 'folder');
      }
    });
    if (graphMoves.length) {
      try { graphs().applyRename(graphMoves); }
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
function graphWindow(window, relative, action) {
  const workspace = workspaceOrThrow();
  return queueGraph(async () => {
    const disk = await workspace.readDocument(relative, { preserveBOM: true });
    if (window !== mainWindow || workspace !== selectedWorkspace) throw new Error('The workspace changed. Try again.');
    return action(workspace.root, disk);
  });
}
function graphAction(channel, action) {
  handle(`graph:${channel}`, (window, relative, ...args) => graphWindow(window, relative, (root, disk) => {
    const store = graphs();
    return action(store, store.requireProject(root, relative), disk.revision, ...args);
  }));
}
handle('graph:state', (window, relative) => graphWindow(window, relative, (root, disk) => {
  const store = graphs();
  const project = store.find(root, relative) ?? store.import(root, relative, disk);
  return { state: store.state(project, disk.revision) };
}));
handle('graph:split-file', (window, relative, revision, line) => graphWindow(window, relative, (root, disk) => {
  const store = graphs();
  const { project, opened } = store.splitFile(root, relative, disk, revision, line);
  return { state: store.state(project, disk.revision), opened };
}));
graphAction('split-module', (store, project, revision, module, version, line) => {
  const opened = store.split(project, module, version, line);
  return { state: store.state(project, revision), opened };
});
graphAction('merge-first', (store, project, revision, module, child, version) => {
  const opened = store.mergeFirst(project, module, child, version);
  return { state: store.state(project, revision), opened };
});
graphAction('undo-structure', (store, project, revision) => {
  const opened = store.undoStructure(project);
  return { state: store.state(project, revision), opened };
});
function graphAssembly(window, relative) {
  return graphWindow(window, relative, root => {
    const store = graphs();
    return store.transaction(() => store.assemble(store.requireProject(root, relative)));
  });
}
handle('graph:assemble', async (window, relative) => ({ latex: await graphAssembly(window, relative) }));
handle('graph:export', async (window, relative) => {
  const workspace = workspaceOrThrow();
  const latex = await graphAssembly(window, relative);
  const name = path.posix.basename(relative).replace(/\.tex$/i, '') + '-assembled.tex';
  const choice = await dialog.showSaveDialog(window, {
    title: 'Export Assembled Manuscript', defaultPath: path.join(workspace.root, path.posix.dirname(relative), name),
    filters: [{ name: 'LaTeX', extensions: ['tex'] }],
  });
  if (choice.canceled || !choice.filePath || window !== mainWindow || workspace !== selectedWorkspace) return {};
  const destination = await workspace.locationForSave(choice.filePath);
  // Export only creates a new file. Even a confirmed existing path cannot replace the original.
  return workspace.createFile(destination.parent, destination.name, latex);
});
graphAction('version', (store, project, _rev, module, version) => {
  store.visibleModule(project, module);
  return { latex: store.version(project, module, version).latex };
});
graphAction('modify', (store, project, revision, module, version, latex) => {
  const nextVersion = store.modify(project, module, version, latex);
  return { state: store.state(project, revision), nextVersion };
});
graphAction('activate', (store, project, revision, module, version) => {
  store.activate(project, module, version);
  return { state: store.state(project, revision) };
});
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
    const template = targetIsFolder ? [item('New File…', 'new-file'), item('New Folder…', 'new-folder')] : [item('Open', 'open')];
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
  if (relative && target.path === relative) return { path: relative, name: target.name, ...await workspace.save(relative, source, revision) };
  const entry = await workspace.createFile(parent, name, source);
  if (opened && window === mainWindow) selectedWorkspace = workspace;
  await rememberWorkspace(workspace, entry.path);
  return { ...entry, workspaceName: opened?.name };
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
    await workspace.reveal(relative);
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
    const source = await graphAssembly(window, relative);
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
app.on('will-quit', () => { graphStore?.close(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
