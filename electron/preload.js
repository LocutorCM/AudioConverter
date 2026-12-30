const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('audioConverter', {
  processAudio: payload => ipcRenderer.invoke('audio:preview', payload),
  exportAudio: payload => ipcRenderer.invoke('audio:export', payload)
});
