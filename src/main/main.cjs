const { app, BrowserWindow, ipcMain, protocol, net, safeStorage, dialog, clipboard, nativeImage, nativeTheme, powerMonitor, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { Store } = require('./store.cjs');
const { CLAUDE_CODE, readMapStreets, transcribeScreenshot, describeError, MODELS, modelOrDefault } = require('./claude.cjs');
const claudeCode = require('./claude-code.cjs');
const { geocodeAll } = require('./geocode.cjs');
const { streetLines, streetNamesAround, streetsAround } = require('./streets.cjs');
const { areaLayers } = require('./layers.cjs');
const { setupAutomation } = require('./auto-setup.cjs');

const fetchNet = (url, init) => net.fetch(url, init);
const areaNames = new Map(); // rounded centre -> street names around it

// Map tiles: basemap.at (Austrian administration), served by Stadt Wien.
const TILE_SOURCES = {
  ortho: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${z}/${y}/${x}.jpeg`,
  map: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/geolandbasemap/normal/google3857/${z}/${y}/${x}.png`,
  // street names and labels on a transparent background (for the detailed map)
  overlay: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmapoverlay/normal/google3857/${z}/${y}/${x}.png`,
};

const APP_NAME = 'FundraisingKnecht';
const SMOKE = process.argv.includes('--smoke-test');
const HIDDEN = process.argv.includes('--hidden'); // started with Windows: run in the background

// Data folder: %APPDATA%\FundraisingKnecht. Until version 0.1 the app was called "FundraiserMap";
// its folder (maps, visits, encrypted API key) is moved over on the first start.
app.setName(APP_NAME);
if (!SMOKE) {
  const appData = app.getPath('appData');
  let dataDir = path.join(appData, APP_NAME);
  const oldDir = path.join(appData, 'FundraiserMap');
  if (!fs.existsSync(dataDir) && fs.existsSync(oldDir)) {
    try { fs.renameSync(oldDir, dataDir); } catch { dataDir = oldDir; } // keep using the old folder rather than lose data
  }
  app.setPath('userData', dataDir);
}

// German/Austrian formats in date fields (19.11.2026) regardless of the Windows display language.
app.commandLine.appendSwitch('lang', 'de-AT');

protocol.registerSchemesAsPrivileged([
  { scheme: 'fm', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

let store;
let win;
let auto = null; // WhatsApp automation
let quitting = false;
const TITLEBAR_HEIGHT = 48; // px, the height of the header in style.css

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml',
};
const SRC_DIR = path.join(__dirname, '..');
const OPENCV_JS = require.resolve('@techstark/opencv-js/dist/opencv.js');

function fileResponse(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  return new Response(fs.readFileSync(file), {
    headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*' },
  });
}

async function handleAsset(request) {
  try {
    return await serveAsset(request);
  } catch (err) {
    // e.g. offline while loading a map tile: answer instead of failing the request handler
    return new Response(String(err?.message || err), { status: 503 });
  }
}

const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

async function serveAsset(request) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.host === 'app') {
    // The UI itself (fm://app/renderer/index.html), so that the web worker for image matching shares its origin.
    if (parts[0] === 'vendor' && parts[1] === 'opencv.js') return fileResponse(OPENCV_JS);
    const file = path.normalize(path.join(SRC_DIR, ...parts));
    if (!file.startsWith(SRC_DIR + path.sep) || !isFile(file)) return new Response('not found', { status: 404 });
    return fileResponse(file);
  }
  if (url.host === 'maps') {
    const file = path.join(store.mapsDir, path.basename(parts[0] || ''));
    if (!isFile(file)) return new Response('not found', { status: 404 });
    return fileResponse(file);
  }
  if (url.host === 'tiles') {
    const [layer, z, y, xFile] = parts;
    const x = String(xFile || '').split('.')[0];
    if (!TILE_SOURCES[layer] || ![z, y, x].every((n) => /^\d+$/.test(n))) return new Response('bad tile', { status: 400 });
    const ext = layer === 'ortho' ? 'jpeg' : 'png';
    const cached = path.join(app.getPath('userData'), 'tiles', layer, z, y, `${x}.${ext}`);
    if (isFile(cached)) return fileResponse(cached);
    const res = await net.fetch(TILE_SOURCES[layer](z, y, x));
    if (!res.ok) return new Response('tile error', { status: res.status });
    const buf = Buffer.from(await res.arrayBuffer());
    // never keep an error page or an empty answer as a map tile
    if (!buf.length || !String(res.headers.get('content-type') || '').startsWith('image/')) return new Response('tile error', { status: 502 });
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(cached, buf);
    return fileResponse(cached);
  }
  return new Response('not found', { status: 404 });
}

// ---------------------------------------------------------------- automatic updates (GitHub Releases)
const update = { state: 'idle', version: null, percent: 0, error: null };
// macOS: the app is not signed by Apple, so it cannot replace itself. It only says that a new
// version is there; the button opens the download page.
const MANUAL_UPDATES = process.platform === 'darwin';
const RELEASES_URL = 'https://github.com/milanbo997/fundraisermap/releases/latest';
let autoUpdater = null;

function sendUpdate() {
  if (win && !win.isDestroyed()) win.webContents.send('update:status', { ...update, current: app.getVersion() });
}

function checkForUpdates() {
  if (!autoUpdater) return Promise.resolve();
  return autoUpdater.checkForUpdates().catch(() => {}); // errors arrive via the 'error' event
}

function setupUpdates() {
  // only the installed app updates itself (not `npm start`, not the CI self-test)
  if (!app.isPackaged || SMOKE) { update.state = 'dev'; return; }
  ({ autoUpdater } = require('electron-updater'));
  autoUpdater.autoDownload = !MANUAL_UPDATES; // download in the background ...
  autoUpdater.autoInstallOnAppQuit = !MANUAL_UPDATES; // ... and install when the app is closed, if not restarted earlier
  autoUpdater.on('checking-for-update', () => { update.state = 'checking'; sendUpdate(); });
  autoUpdater.on('update-not-available', () => { update.state = 'current'; update.error = null; sendUpdate(); });
  autoUpdater.on('update-available', (info) => {
    update.state = MANUAL_UPDATES ? 'available' : 'downloading';
    update.version = info.version;
    update.percent = 0;
    sendUpdate();
  });
  autoUpdater.on('download-progress', (p) => { update.percent = Math.round(p.percent); sendUpdate(); });
  autoUpdater.on('update-downloaded', (info) => { update.state = 'ready'; update.version = info.version; sendUpdate(); });
  autoUpdater.on('error', (err) => { update.state = 'error'; update.error = String(err?.message || err).split('\n')[0].slice(0, 200); sendUpdate(); });
  setTimeout(checkForUpdates, 5000);
  setInterval(checkForUpdates, 4 * 60 * 60 * 1000);
  // Running in the tray, the app is hardly ever closed: install a ready update when nobody uses the PC
  // and the automation is not working.
  setInterval(() => {
    if (update.state !== 'ready' || !auto?.keepRunning() || auto.automation.running) return;
    let idle = 'unknown';
    try { idle = powerMonitor.getSystemIdleState(600); } catch { /* ignore */ }
    if (idle !== 'idle' && idle !== 'locked') return;
    quitting = true;
    autoUpdater.quitAndInstall(true, true);
  }, 10 * 60 * 1000);
}

/** Middle of the geocoded streets that lie close together (a misread name elsewhere is left out). */
function locateFromHits(hits, names) {
  if (!hits.length) return null;
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const mid = [median(hits.map((h) => h.lon)), median(hits.map((h) => h.lat))];
  const km = (h) => Math.hypot((h.lon - mid[0]) * 74.4, (h.lat - mid[1]) * 111.2); // km per degree in Vienna
  const close = hits.filter((h) => km(h) <= 1.5);
  if (close.length < Math.min(2, hits.length)) return null;
  return {
    center: [close.reduce((a, h) => a + h.lon, 0) / close.length, close.reduce((a, h) => a + h.lat, 0) / close.length],
    streets: close.length,
    read: names.length,
    district: close[0].district || null,
  };
}

function publicState() {
  return {
    settings: store.data.settings,
    maps: store.data.maps,
    visits: store.data.visits,
    drawings: store.data.drawings || [],
    hasApiKey: store.hasApiKey(),
    claudeVia: store.claudeVia(),
    claudeReady: store.claudeVia() === 'code' || store.hasApiKey(),
    appName: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    recoveredFile: store.recovered || null,
    model: modelOrDefault(store.data.settings.model),
    models: Object.entries(MODELS).map(([id, m]) => ({ id, label: m.label })),
    assetBase: 'fm://',
  };
}

const THEMES = ['system', 'light', 'dark'];
const themeOrDefault = (t) => (THEMES.includes(t) ? t : 'system');
// Window colours per theme: must match --bg in style.css (Windows draws its title bar buttons in them).
const CHROME = { dark: { bg: '#0d0f12', symbols: '#e8eaed' }, light: { bg: '#f4f5f7', symbols: '#1c1f23' } };
const chrome = () => CHROME[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];

function applyTheme() {
  nativeTheme.themeSource = themeOrDefault(store.data.settings.theme);
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(chrome().bg);
  if (process.platform === 'win32') win.setTitleBarOverlay({ color: chrome().bg, symbolColor: chrome().symbols, height: TITLEBAR_HEIGHT });
}

/** Runs `fn` over `items`, at most `limit` at a time; results like Promise.allSettled. */
async function settledPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try { results[i] = { status: 'fulfilled', value: await fn(items[i]) }; } catch (reason) { results[i] = { status: 'rejected', reason }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function dataUrlToBuffer(dataUrl) {
  const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
  if (!m) throw new Error('Ungültiges Bild');
  return { mediaType: m[1], bytes: Buffer.from(m[2], 'base64') };
}

function registerIpc() {
  ipcMain.handle('state', () => publicState());

  ipcMain.handle('update:status', () => ({ ...update, current: app.getVersion() }));
  ipcMain.handle('update:check', async () => { await checkForUpdates(); return { ...update, current: app.getVersion() }; });
  ipcMain.handle('update:install', () => {
    if (MANUAL_UPDATES) return shell.openExternal(RELEASES_URL);
    if (update.state === 'ready' && autoUpdater) setImmediate(() => { quitting = true; autoUpdater.quitAndInstall(false, true); });
  });

  ipcMain.handle('settings:set', (_e, patch = {}) => {
    const clean = {};
    if ('theme' in patch) clean.theme = themeOrDefault(patch.theme);
    if ('myName' in patch) clean.myName = String(patch.myName || 'Ich').trim() || 'Ich';
    if ('displayMode' in patch) clean.displayMode = patch.displayMode === 'points' ? 'points' : 'lines';
    if ('model' in patch) clean.model = modelOrDefault(patch.model);
    if ('claudeVia' in patch) clean.claudeVia = patch.claudeVia === 'code' ? 'code' : 'api';
    if ('liftOverrides' in patch && patch.liftOverrides && typeof patch.liftOverrides === 'object') {
      clean.liftOverrides = Object.fromEntries(Object.entries(patch.liftOverrides).filter(([, v]) => v === 'ja' || v === 'nein'));
    }
    if ('exportFrame' in patch) clean.exportFrame = ['surroundings', 'detail'].includes(patch.exportFrame) ? patch.exportFrame : 'screenshot';
    store.setSettings(clean);
    if ('theme' in clean) applyTheme();
    return publicState();
  });

  ipcMain.handle('claudecode:status', () => claudeCode.status());

  ipcMain.handle('apikey:set', (_e, key) => {
    store.setApiKey(key);
    return publicState();
  });

  ipcMain.handle('map:add', (_e, { date, dataUrl, width, height, crop }) => {
    const { mediaType, bytes } = dataUrlToBuffer(dataUrl);
    const ext = mediaType === 'image/png' ? 'png' : mediaType === 'image/webp' ? 'webp' : 'jpg';
    return store.addMap({ date, bytes, ext, width, height, crop });
  });
  ipcMain.handle('map:update', (_e, id, patch) => store.updateMap(id, patch));
  ipcMain.handle('map:delete', (_e, id) => store.deleteMap(id));

  ipcMain.handle('transcribe', async (_e, images) => {
    let auth;
    try { auth = store.claudeAuth(CLAUDE_CODE); } catch (err) { return { ok: false, error: err.message }; }
    // a few at a time: twenty screenshots at once would run into the API's rate limit
    // (Claude Code: every request is a program of its own, so fewer in parallel)
    const results = await settledPool(images, auth === CLAUDE_CODE ? 2 : 4, (dataUrl) => {
      const { mediaType, bytes } = dataUrlToBuffer(dataUrl);
      return transcribeScreenshot(auth, { mediaType, base64: bytes.toString('base64') }, store.data.settings.model, { withUsage: true });
    });
    return {
      ok: true,
      cost: results.reduce((sum, r) => sum + (r.status === 'fulfilled' ? r.value.cost : 0), 0),
      batches: results.map((r) => (r.status === 'fulfilled' ? r.value.messages : null)),
      errors: results.map((r) => (r.status === 'rejected' ? describeError(r.reason) : null)),
    };
  });

  ipcMain.handle('layers:get', async (_e, bbox, opts) => {
    store.data.layercache ||= {};
    const r = await areaLayers(fetchNet, bbox, store.data.layercache, { force: !!opts?.force });
    store.save();
    return r;
  });

  ipcMain.handle('streets:around', async (_e, center) => {
    try { return await streetsAround(fetchNet, center); } catch { return []; }
  });

  ipcMain.handle('streets', async (_e, names) => {
    store.data.streetcache ||= {};
    try {
      const lines = await streetLines(fetchNet, names, store.data.streetcache);
      store.save();
      return lines;
    } catch {
      return {}; // offline: the map falls back to points
    }
  });

  // Roughly where a leader's map lies: Claude reads the street names on it, the address service
  // finds them; the middle of the hits that lie close together. null if that does not work out.
  ipcMain.handle('map:locate', async (_e, id) => {
    const m = store.data.maps.find((x) => x.id === id);
    if (!m) return null;
    let auth;
    try { auth = store.claudeAuth(CLAUDE_CODE); } catch { return null; } // Claude not set up: search without
    try {
      // Claude sees pictures at most 1568 px long anyway; sending that size makes its pixel positions exact.
      let img = nativeImage.createFromPath(path.join(store.mapsDir, m.file));
      const full = img.getSize();
      const f = Math.min(1, 1568 / Math.max(full.width, full.height));
      if (f < 1) img = img.resize({ width: Math.round(full.width * f), height: Math.round(full.height * f), quality: 'best' });
      const size = img.getSize();
      const read = await readMapStreets(auth, { mediaType: 'image/jpeg', base64: img.toJPEG(88).toString('base64') }, store.data.settings.model, size);
      const streets = read.streets.slice(0, 12);
      // each name once for the address service
      const names = [...new Set(streets.map((s) => s.name))];
      const found = await geocodeAll(fetchNet, names.map((n) => ({ street: n, number: streets.find((s) => s.name === n).number || '1' })), store.data.geocache);
      const byName = new Map(names.map((n, i) => [n, found[i]]));
      const hits = found.filter((r) => r?.ok && !r.corrected);
      const where = locateFromHits(hits, names);
      if (where) {
        // where each label is written + where its street runs: lets the app check a placement
        try {
          store.data.streetcache ||= {};
          const official = [...new Set(hits.map((h) => h.street))];
          const lines = await streetLines(fetchNet, official, store.data.streetcache);
          const near = ([lon, lat]) => Math.hypot((lon - where.center[0]) * 74.4, (lat - where.center[1]) * 111.2) < 2.5;
          where.labels = streets.flatMap((s) => {
            const h = byName.get(s.name);
            if (!h?.ok || h.corrected || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return [];
            const parts = (lines[h.street.toLowerCase()] || []).filter((l) => l.some(near));
            return parts.length ? [{ street: h.street, x: s.x / f, y: s.y / f, lines: parts }] : [];
          });
        } catch { /* offline: the hint alone still helps */ }
      }
      store.save();
      return where;
    } catch (err) {
      console.log('map:locate', err?.message || err);
      return null;
    }
  });

  ipcMain.handle('geocode', async (_e, items, center) => {
    // The working area (around the current map) helps with misspelt streets ("Hammerlingplatz").
    let ctx = {};
    if (Array.isArray(center)) {
      const key = center.map((c) => c.toFixed(2)).join(',');
      if (!areaNames.has(key)) {
        try { areaNames.set(key, await streetNamesAround(fetchNet, center)); } catch { /* offline: try again next time */ }
      }
      ctx = { center, names: areaNames.get(key) || [] };
    }
    const results = await geocodeAll(fetchNet, items, store.data.geocache, ctx);
    store.save();
    return results;
  });

  ipcMain.handle('visits:add', (_e, visits) => store.addVisits(visits));
  ipcMain.handle('visits:delete', (_e, ids) => store.deleteVisits(ids));
  ipcMain.handle('visits:update', (_e, id, patch) => store.updateVisit(id, patch));
  ipcMain.handle('drawings:add', (_e, d) => store.addDrawing(d));
  ipcMain.handle('drawings:delete', (_e, ids) => store.deleteDrawings(ids));

  ipcMain.handle('export:save', async (_e, dataUrl, suggestedName) => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Karte speichern',
      defaultPath: path.join(app.getPath('pictures'), suggestedName),
      filters: [{ name: 'Bild', extensions: [path.extname(suggestedName).slice(1) || 'jpg'] }],
    });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, dataUrlToBuffer(dataUrl).bytes);
    shell.showItemInFolder(filePath);
    return { ok: true, filePath };
  });

  ipcMain.handle('backup:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Sicherung speichern',
      defaultPath: path.join(app.getPath('documents'), `FundraisingKnecht-Sicherung-${new Date().toLocaleDateString('sv-SE')}.json`),
      filters: [{ name: 'FundraisingKnecht-Sicherung', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, JSON.stringify(store.exportBackup()));
    return { ok: true, filePath };
  });

  ipcMain.handle('backup:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Sicherung importieren',
      filters: [{ name: 'FundraisingKnecht-Sicherung', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (canceled || !filePaths[0]) return { ok: false };
    let backup;
    try {
      backup = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
    } catch {
      throw new Error('Die Datei ist keine lesbare FundraisingKnecht-Sicherung.');
    }
    const result = store.importBackup(backup);
    return { ok: true, ...result, state: publicState() };
  });

  ipcMain.handle('export:clipboard', (_e, dataUrl) => {
    clipboard.writeImage(nativeImage.createFromDataURL(dataUrl));
    return { ok: true };
  });
  ipcMain.handle('clipboard:image', () => {
    const img = clipboard.readImage();
    return img.isEmpty() ? null : img.toDataURL();
  });
  ipcMain.handle('clipboard:text', (_e, text) => { clipboard.writeText(String(text || '')); return { ok: true }; });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    title: `${APP_NAME} ${app.getVersion()}`,
    backgroundColor: chrome().bg,
    // No separate title bar: the app's own header carries the window buttons
    // (Windows: on the right, drawn in the theme's colours; macOS: the three dots on the left).
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden', titleBarOverlay: { color: chrome().bg, symbolColor: chrome().symbols, height: TITLEBAR_HEIGHT } }
      : {}),
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 18, y: 17 } } : {}),
    show: !(HIDDEN && store.data.settings.auto?.enabled),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  // The window only ever shows the app itself (no links, no dropped files opening as pages).
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('fm://app/')) e.preventDefault(); });
  win.loadURL('fm://app/renderer/index.html');
  // With the WhatsApp automation on, closing the window keeps the app running in the tray.
  win.on('close', (e) => {
    if (!quitting && auto?.keepRunning()) { e.preventDefault(); win.hide(); }
  });
}

// `FundraisingKnecht --smoke-test`: start, check that the UI and the image matcher load, exit (used by CI).
if (SMOKE) app.setPath('userData', path.join(app.getPath('temp'), `fundraisingknecht-smoke-${process.pid}`));

async function smokeTest() {
  const js = (code) => win.webContents.executeJavaScript(code);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await js('window.__fmReady === true').catch(() => false)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const report = await js(`(async () => ({
    ready: window.__fmReady === true,
    opencv: (await fetch('fm://app/vendor/opencv.js')).status,
    module: (await fetch('fm://app/core/geo.mjs')).status,
    api: typeof window.fm?.transcribe,
  }))()`).catch((err) => ({ error: String(err) }));
  console.log('SMOKE', JSON.stringify(report));
  const ok = report.ready && report.opencv === 200 && report.module === 200 && report.api === 'function';
  app.exit(ok ? 0 : 1);
}

// Only one window: two running copies would overwrite each other's data file.
if (!SMOKE && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (!win) return;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'), safeStorage);
  protocol.handle('fm', handleAsset);
  registerIpc();
  nativeTheme.themeSource = themeOrDefault(store.data.settings.theme);
  nativeTheme.on('updated', applyTheme);
  createWindow();
  setupUpdates();
  if (!SMOKE) auto = setupAutomation({ store, getWin: () => win, onQuitRequest: () => { quitting = true; app.quit(); } });
  if (SMOKE) win.webContents.once('did-finish-load', smokeTest);
});

app.on('before-quit', () => { quitting = true; auto?.stop(); });
app.on('window-all-closed', () => app.quit());
