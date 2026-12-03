'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('latexDesk', {
  compile: (relative, source) => ipcRenderer.invoke('latex:compile', relative, source),
  openFolder: () => ipcRenderer.invoke('workspace:choose'),
  restoreWorkspace: () => ipcRenderer.invoke('workspace:restore'),
  listFolder: relative => ipcRenderer.invoke('workspace:list', relative),
  readSource: relative => ipcRenderer.invoke('workspace:read', relative),
  selectSource: relative => ipcRenderer.invoke('workspace:select-source', relative),
  readPdf: relative => ipcRenderer.invoke('workspace:read-pdf', relative),
  newFile: (parent, name, source) => ipcRenderer.invoke('workspace:new-file', parent, name, source),
  newFolder: (parent, name) => ipcRenderer.invoke('workspace:new-folder', parent, name),
  save: (relative, source, revision) => ipcRenderer.invoke('workspace:save', relative, source, revision),
  saveAs: (source, relative, revision) => ipcRenderer.invoke('workspace:save-as', source, relative, revision),
  rename: (relative, name, kind) => ipcRenderer.invoke('workspace:rename', relative, name, kind),
  reveal: (relative, folder) => ipcRenderer.invoke('workspace:reveal', relative, folder),
  itemMenu: kind => ipcRenderer.invoke('workspace:item-menu', kind),
  confirmLeave: name => ipcRenderer.invoke('document:leave-choice', name),
  setDirty: value => ipcRenderer.send('document:dirty', value),
  allowExit: command => ipcRenderer.invoke('document:allow-exit', command),
  onCommand: callback => { ipcRenderer.on('document:command', (_event, command) => callback(command)); },
});
