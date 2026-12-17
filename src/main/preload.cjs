const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fm', {
  updateStatus: () => ipcRenderer.invoke('update:status'),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (cb) => { ipcRenderer.on('update:status', (_e, s) => cb(s)); },
  state: () => ipcRenderer.invoke('state'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setApiKey: (key) => ipcRenderer.invoke('apikey:set', key),
  claudeCodeStatus: () => ipcRenderer.invoke('claudecode:status'),
  addMap: (map) => ipcRenderer.invoke('map:add', map),
  locateMap: (id, opts) => ipcRenderer.invoke('map:locate', id, opts),
  updateMap: (id, patch) => ipcRenderer.invoke('map:update', id, patch),
  deleteMap: (id) => ipcRenderer.invoke('map:delete', id),
  transcribe: (images) => ipcRenderer.invoke('transcribe', images),
  geocode: (items, center) => ipcRenderer.invoke('geocode', items, center),
  streets: (names) => ipcRenderer.invoke('streets', names),
  streetsAround: (center) => ipcRenderer.invoke('streets:around', center),
  areaLayers: (bbox, opts) => ipcRenderer.invoke('layers:get', bbox, opts),
  addVisits: (visits) => ipcRenderer.invoke('visits:add', visits),
  deleteVisits: (ids) => ipcRenderer.invoke('visits:delete', ids),
  updateVisit: (id, patch) => ipcRenderer.invoke('visits:update', id, patch),
  addDrawing: (d) => ipcRenderer.invoke('drawings:add', d),
  deleteDrawings: (ids) => ipcRenderer.invoke('drawings:delete', ids),
  exportSave: (dataUrl, name) => ipcRenderer.invoke('export:save', dataUrl, name),
  exportClipboard: (dataUrl) => ipcRenderer.invoke('export:clipboard', dataUrl),
  readClipboardImage: () => ipcRenderer.invoke('clipboard:image'),
  copyText: (text) => ipcRenderer.invoke('clipboard:text', text),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  exportDiagnose: () => ipcRenderer.invoke('diagnose:export'),
  log: (kind, message) => ipcRenderer.send('log', kind, message),
  // WhatsApp automation
  autoStatus: () => ipcRenderer.invoke('auto:status'),
  autoConfig: (patch) => ipcRenderer.invoke('auto:config', patch),
  autoRun: (job) => ipcRenderer.invoke('auto:run', job),
  autoTest: () => ipcRenderer.invoke('auto:test'),
  onAutoStatus: (cb) => { ipcRenderer.on('auto:status', (_e, s) => cb(s)); },
  /** The automation asks the window to do a step; `handler(fn, args)` returns the result. */
  onAutoCall: (handler) => {
    ipcRenderer.on('auto:call', async (_e, { id, fn, args }) => {
      try {
        ipcRenderer.send('auto:result', { id, ok: true, result: await handler(fn, args) });
      } catch (err) {
        ipcRenderer.send('auto:result', { id, ok: false, error: err?.message || String(err) });
      }
    });
  },
});
