const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('blueclip', {
  getHistory: () => ipcRenderer.invoke('get-history'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setRetention: (days) => ipcRenderer.invoke('set-retention', days),
  cleanup: (days) => ipcRenderer.invoke('cleanup', days),
  copyItem: (id) => ipcRenderer.invoke('copy-item', { id }),
  hideWindow: () => ipcRenderer.invoke('hide-window'),
  onFocusSearch: (callback) => ipcRenderer.on('focus-search', () => callback()),
  deleteItem: (id) => ipcRenderer.invoke('delete-item', id),
  updateItem: (data) => ipcRenderer.invoke('update-item', data),
  toggleProtection: (id) => ipcRenderer.invoke('toggle-protection', id),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  onHistoryUpdated: (callback) => ipcRenderer.on('history-updated', callback)
});
