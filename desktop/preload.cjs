const { contextBridge, ipcRenderer } = require('electron');

// The only bridge the token dialog gets: no raw ipcRenderer, no Node APIs.
contextBridge.exposeInMainWorld('tokenDialog', {
  save: (token) => ipcRenderer.invoke('token:save', token),
});
