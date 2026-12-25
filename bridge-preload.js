// Preload for the hidden DAC bridge page: a small, explicit channel to the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bridge', {
  status: (s) => ipcRenderer.send('bridge:status', s),
  log: (msg) => ipcRenderer.send('bridge:log', String(msg)),
  onCommand: (cb) => ipcRenderer.on('bridge:command', (_e, c) => cb(c)),
});
