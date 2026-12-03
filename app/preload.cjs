'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('latexDesk', {
  compile: source => ipcRenderer.invoke('latex:compile', source),
  openFolder: () => ipcRenderer.invoke('workspace:choose'),
  restoreWorkspace: () => ipcRenderer.invoke('workspace:restore'),
  listFolder: relative => ipcRenderer.invoke('workspace:list', relative),
  readSource: relative => ipcRenderer.invoke('workspace:read', relative),
  newFile: (parent, name, source) => ipcRenderer.invoke('workspace:new-file', parent, name, source),
  newFolder: (parent, name) => ipcRenderer.invoke('workspace:new-folder', parent, name),
  save: (relative, source, revision) => ipcRenderer.invoke('workspace:save', relative, source, revision),
  saveAs: (source, relative, revision) => ipcRenderer.invoke('workspace:save-as', source, relative, revision),
  rename: (relative, name) => ipcRenderer.invoke('workspace:rename', relative, name),
  reveal: relative => ipcRenderer.invoke('workspace:reveal', relative),
  confirmLeave: () => ipcRenderer.invoke('document:leave-choice'),
  setDirty: value => ipcRenderer.send('document:dirty', value),
  allowExit: command => ipcRenderer.invoke('document:allow-exit', command),
  onCommand: callback => { ipcRenderer.on('document:command', (_event, command) => callback(command)); },
});
