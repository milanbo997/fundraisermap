const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fm', {
  state: () => ipcRenderer.invoke('state'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setApiKey: (key) => ipcRenderer.invoke('apikey:set', key),
  addMap: (map) => ipcRenderer.invoke('map:add', map),
  updateMap: (id, patch) => ipcRenderer.invoke('map:update', id, patch),
  deleteMap: (id) => ipcRenderer.invoke('map:delete', id),
  transcribe: (images) => ipcRenderer.invoke('transcribe', images),
  geocode: (items, center) => ipcRenderer.invoke('geocode', items, center),
  streets: (names) => ipcRenderer.invoke('streets', names),
  streetsAround: (center) => ipcRenderer.invoke('streets:around', center),
  addVisits: (visits) => ipcRenderer.invoke('visits:add', visits),
  deleteVisits: (ids) => ipcRenderer.invoke('visits:delete', ids),
  updateVisit: (id, patch) => ipcRenderer.invoke('visits:update', id, patch),
  addDrawing: (d) => ipcRenderer.invoke('drawings:add', d),
  deleteDrawings: (ids) => ipcRenderer.invoke('drawings:delete', ids),
  exportSave: (dataUrl, name) => ipcRenderer.invoke('export:save', dataUrl, name),
  exportClipboard: (dataUrl) => ipcRenderer.invoke('export:clipboard', dataUrl),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
});
