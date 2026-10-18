const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ditado', {
  // gravador
  onRecorderCommand: (cb) => ipcRenderer.on('recorder:command', (_e, cmd) => cb(cmd)),
  sendAudio: (buffer, durationMs, peakLevel) => ipcRenderer.send('recorder:audio', buffer, durationMs, peakLevel),
  sendRecorderError: (message) => ipcRenderer.send('recorder:error', message),
  sendLevel: (level) => ipcRenderer.send('recorder:level', level),
  sendReady: (info) => ipcRenderer.send('recorder:ready', info),
  // overlay
  onOverlayState: (cb) => ipcRenderer.on('overlay:state', (_e, state) => cb(state)),
  onOverlayLevel: (cb) => ipcRenderer.on('overlay:level', (_e, level) => cb(level)),
});
