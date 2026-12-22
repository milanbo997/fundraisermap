const { app, BrowserWindow, ipcMain, protocol, net, safeStorage, dialog, clipboard, nativeImage, nativeTheme, powerMonitor, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Store, writeAtomic } = require('./store.cjs');
const log = require('./log.cjs');
const { CLAUDE_CODE, transcribeScreenshot, describeError, MODELS, modelOrDefault } = require('./claude.cjs');
const claudeCode = require('./claude-code.cjs');
const { geocodeAll } = require('./geocode.cjs');
const { streetLines, streetNamesAround, streetsAround } = require('./streets.cjs');
const { locateMap } = require('./map-locate.cjs');
const { areaLayers } = require('./layers.cjs');
const { setupAutomation } = require('./auto-setup.cjs');

// Requests to the city's services give up after 20 s instead of hanging forever on a bad connection.
const fetchNet = (url, init) => net.fetch(url, { signal: AbortSignal.timeout(20000), ...init });
const areaNames = new Map(); // rounded centre -> street names around it

// Map tiles: basemap.at (Austrian administration), served by Stadt Wien.
const TILE_SOURCES = {
  ortho: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${z}/${y}/${x}.jpeg`,
  map: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/geolandbasemap/normal/google3857/${z}/${y}/${x}.png`,
  grey: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmapgrau/normal/google3857/${z}/${y}/${x}.png`,
  // street names and labels on a transparent background (for the detailed map)
  overlay: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmapoverlay/normal/google3857/${z}/${y}/${x}.png`,
};

const APP_NAME = 'Dorvomap';
const SMOKE = process.argv.includes('--smoke-test');
const HIDDEN = process.argv.includes('--hidden'); // started with Windows: run in the background

// Data folder: %APPDATA%\Dorvomap. The app was called "FundraisingKnecht" until 0.9 and "FundraiserMap"
// until 0.1; the folder of the older name (maps, visits, encrypted API key) is moved over on the first start.
app.setName(APP_NAME);
if (!SMOKE) {
  const appData = app.getPath('appData');
  let dataDir = path.join(appData, APP_NAME);
  if (!fs.existsSync(dataDir)) {
    const oldDir = ['FundraisingKnecht', 'FundraiserMap'].map((n) => path.join(appData, n)).find((d) => fs.existsSync(d));
    if (oldDir) {
      try { fs.renameSync(oldDir, dataDir); } catch { dataDir = oldDir; } // keep using the old folder rather than lose data
    }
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
const TITLEBAR_HEIGHT = 36; // px, the height of the header in style.css

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml',
};
const SRC_DIR = path.join(__dirname, '..');
const OPENCV_JS = require.resolve('@techstark/opencv-js/dist/opencv.js');

// `keep`: map tiles and map pictures never change, so the window may keep them in memory
async function fileResponse(file, keep = false) {
  const ext = path.extname(file).slice(1).toLowerCase();
  return new Response(await fs.promises.readFile(file), {
    headers: {
      'Content-Type': MIME[ext] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*',
      ...(keep ? { 'Cache-Control': 'max-age=31536000, immutable' } : {}),
    },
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
    return fileResponse(file, true);
  }
  if (url.host === 'tiles') {
    const [layer, z, y, xFile] = parts;
    const x = String(xFile || '').split('.')[0];
    if (!TILE_SOURCES[layer] || ![z, y, x].every((n) => /^\d{1,7}$/.test(n)) || Number(z) > 20) return new Response('bad tile', { status: 400 });
    const ext = layer === 'ortho' ? 'jpeg' : 'png';
    const cached = path.join(app.getPath('userData'), 'tiles', layer, z, y, `${x}.${ext}`);
    if (isFile(cached)) return fileResponse(cached, true);
    const res = await net.fetch(TILE_SOURCES[layer](z, y, x), { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return new Response('tile error', { status: res.status });
    const buf = Buffer.from(await res.arrayBuffer());
    // never keep an error page or an empty answer as a map tile
    if (!buf.length || !String(res.headers.get('content-type') || '').startsWith('image/')) return new Response('tile error', { status: 502 });
    // answer at once; the copy for next time is written on the side (whole or not at all)
    const tmp = `${cached}.${process.pid}.${Date.now()}.tmp`;
    fs.promises.mkdir(path.dirname(cached), { recursive: true })
      .then(() => fs.promises.writeFile(tmp, buf))
      .then(() => fs.promises.rename(tmp, cached))
      .catch(() => fs.promises.rm(tmp, { force: true }).catch(() => {}));
    return new Response(buf, { headers: { 'Content-Type': MIME[ext], 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=31536000, immutable' } });
  }
  return new Response('not found', { status: 404 });
}

/** Keeps the folder of saved map tiles below about 1.5 GB: the ones not used for longest go first. */
async function pruneTiles(limit = 1.5e9, target = 1e9) {
  const files = [];
  const walk = async (dir) => {
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else { const st = await fs.promises.stat(p).catch(() => null); if (st) files.push({ p, size: st.size, at: Math.max(st.atimeMs, st.mtimeMs) }); }
    }
  };
  await walk(path.join(app.getPath('userData'), 'tiles'));
  let total = files.reduce((a, f) => a + f.size, 0);
  if (total <= limit) return;
  files.sort((a, b) => a.at - b.at);
  for (const f of files) {
    if (total <= target) break;
    await fs.promises.rm(f.p, { force: true }).catch(() => {});
    total -= f.size;
  }
}

/**
 * Fetches the aerial photo of all of Vienna once, in the two coarse zoom levels the search for a
 * map's place uses (about 1,500 tiles, 30 MB), quietly in the background. After that a search does
 * not wait for downloads. Tiles already there are skipped; a marker file says it is done.
 */
async function preloadAerial() {
  const dir = path.join(app.getPath('userData'), 'tiles', 'ortho');
  const marker = path.join(dir, 'wien-vorab.json');
  if (isFile(marker)) return;
  const [minLon, minLat, maxLon, maxLat] = [16.18, 48.11, 16.58, 48.33];
  const jobs = [];
  for (const z of [14, 15]) {
    const n = 2 ** z;
    const tx = (lon) => Math.floor(((lon + 180) / 360) * n);
    const ty = (lat) => Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
    for (let x = tx(minLon); x <= tx(maxLon); x++) for (let y = ty(maxLat); y <= ty(minLat); y++) jobs.push([z, y, x]);
  }
  let failed = 0, next = 0;
  const work = async () => {
    while (next < jobs.length && failed < 40) {
      const [z, y, x] = jobs[next++];
      const file = path.join(dir, String(z), String(y), `${x}.jpeg`);
      if (isFile(file)) continue;
      try {
        const res = await net.fetch(TILE_SOURCES.ortho(z, y, x), { signal: AbortSignal.timeout(15000) });
        const buf = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
        if (!buf?.length || !String(res.headers.get('content-type') || '').startsWith('image/')) { failed++; continue; }
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(tmp, buf);
        await fs.promises.rename(tmp, file);
      } catch { failed++; }
      await new Promise((r) => setTimeout(r, 60)); // gently: this is not urgent
    }
  };
  await Promise.all([work(), work(), work()]);
  // offline or the server unwilling: tried again at the next start
  if (!failed) await fs.promises.writeFile(marker, JSON.stringify({ at: new Date().toISOString(), tiles: jobs.length })).catch(() => {});
}

/** At most `limit` of the given jobs run at the same time, however many are asked for. */
function limiter(limitOf) {
  let active = 0;
  const waiting = [];
  const next = () => {
    while (active < limitOf() && waiting.length) {
      active++;
      const { fn, resolve, reject } = waiting.shift();
      Promise.resolve().then(fn).then(resolve, reject).finally(() => { active--; next(); });
    }
  };
  return (fn) => new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next(); });
}

// ---------------------------------------------------------------- automatic updates (GitHub Releases)
const update = { state: 'idle', version: null, percent: 0, error: null };
// macOS: the app is not signed by Apple, so it cannot replace itself. It only says that a new
// version is there; the button opens the download page.
const MANUAL_UPDATES = process.platform === 'darwin';
const RELEASES_URL = 'https://github.com/milanbo997/fundraisermap/releases/latest';
let autoUpdater = null;
let downloaded = null; // version that is loaded and waits for the restart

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
  // The app looks again every few hours. A loaded update stays offered meanwhile, also if that check
  // fails (PC offline).
  const stillReady = () => { if (!downloaded) return false; update.state = 'ready'; update.version = downloaded; update.error = null; sendUpdate(); return true; };
  autoUpdater.on('checking-for-update', () => { if (stillReady()) return; update.state = 'checking'; sendUpdate(); });
  autoUpdater.on('update-not-available', () => { if (stillReady()) return; update.state = 'current'; update.error = null; sendUpdate(); });
  autoUpdater.on('update-available', (info) => {
    if (info.version === downloaded && stillReady()) return;
    downloaded = null; // a newer one replaces it
    update.state = MANUAL_UPDATES ? 'available' : 'downloading';
    update.version = info.version;
    update.percent = 0;
    sendUpdate();
  });
  autoUpdater.on('download-progress', (p) => { if (downloaded) return; update.percent = Math.round(p.percent); sendUpdate(); });
  autoUpdater.on('update-downloaded', (info) => {
    // a copy of the data as it was before the new version touches it
    store.backupBefore(`${app.getVersion()}-auf-${info.version}`);
    log.write('update', `${info.version} geladen`);
    downloaded = info.version;
    stillReady();
  });
  autoUpdater.on('error', (err) => { log.write('update-fehler', log.describe(err)); if (stillReady()) return; update.state = 'error'; update.error = String(err?.message || err).split('\n')[0].slice(0, 200); sendUpdate(); });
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
    restoredFrom: store.restoredFrom || null,
    model: modelOrDefault(store.data.settings.model),
    models: Object.entries(MODELS).map(([id, m]) => ({ id, label: m.label })),
    assetBase: 'fm://',
  };
}

const THEMES = ['system', 'light', 'dark'];
const themeOrDefault = (t) => (THEMES.includes(t) ? t : 'system');
// Window colours per theme: must match --bg in style.css (Windows draws its title bar buttons in them).
const CHROME = { dark: { bg: '#171614', symbols: '#f1efea' }, light: { bg: '#f4f3f0', symbols: '#1e1d1b' } };
const chrome = () => CHROME[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];

function applyTheme() {
  nativeTheme.themeSource = themeOrDefault(store.data.settings.theme);
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(chrome().bg);
  if (process.platform === 'win32') win.setTitleBarOverlay({ color: chrome().bg, symbolColor: chrome().symbols, height: TITLEBAR_HEIGHT });
}

function dataUrlToBuffer(dataUrl) {
  const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
  if (!m) throw new Error('Ungültiges Bild');
  return { mediaType: m[1], bytes: Buffer.from(m[2], 'base64') };
}

const readLimit = limiter(() => (store.claudeVia() === 'code' ? 2 : 4));
const locating = new Map(); // map id -> its running or finished street-name reading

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
    if ('drawStyle' in patch) clean.drawStyle = patch.drawStyle === 'klassisch' ? 'klassisch' : 'neu';
    if ('baseMap' in patch) clean.baseMap = patch.baseMap === 'plan' ? 'plan' : 'luft';
    if ('showDistricts' in patch) clean.showDistricts = patch.showDistricts === true;
    if ('greyMap' in patch) clean.greyMap = patch.greyMap === true;
    if ('showShot' in patch) clean.showShot = patch.showShot !== false;
    if ('greyShot' in patch) clean.greyShot = patch.greyShot === true;
    if ('exportFrame' in patch) clean.exportFrame = ['surroundings', 'screenshot'].includes(patch.exportFrame) ? patch.exportFrame : 'detail';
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
  ipcMain.handle('map:delete', (_e, id) => { locating.delete(id); locating.delete(`${id}:gründlich`); return store.deleteMap(id); });

  ipcMain.handle('transcribe', async (_e, images) => {
    let auth;
    try { auth = store.claudeAuth(CLAUDE_CODE); } catch (err) { return { ok: false, error: err.message }; }
    // a few at a time: twenty screenshots at once would run into the API's rate limit
    // (Claude Code: every request is a program of its own, so fewer in parallel).
    // The window sends them one by one to show progress; the limit holds over all of them.
    const results = await Promise.allSettled(images.map((dataUrl) => readLimit(() => {
      const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
      if (!m) throw new Error('Ungültiges Bild');
      return transcribeScreenshot(auth, { mediaType: m[1], base64: m[2] }, store.data.settings.model, { withUsage: true });
    })));
    return {
      ok: true,
      cost: results.reduce((sum, r) => sum + (r.status === 'fulfilled' ? r.value.cost : 0), 0),
      batches: results.map((r) => (r.status === 'fulfilled' ? r.value.messages : null)),
      errors: results.map((r) => (r.status === 'rejected' ? describeError(r.reason) : null)),
    };
  });

  ipcMain.handle('layers:get', async (_e, bbox, opts) => {
    store.data.layercache ||= {};
    const r = await areaLayers(fetchNet, bbox, store.data.layercache, { force: !!opts?.force, onRefreshed: () => store.saveCache() });
    store.saveCache();
    return r;
  });

  ipcMain.handle('streets:around', async (_e, center) => {
    try { return await streetsAround(fetchNet, center); } catch { return []; }
  });

  ipcMain.handle('streets', async (_e, names) => {
    store.data.streetcache ||= {};
    try {
      const lines = await streetLines(fetchNet, names, store.data.streetcache);
      store.saveCache();
      return lines;
    } catch {
      return {}; // offline: the map falls back to points
    }
  });

  // Where a leader's map lies, from the street names on it (see map-locate.cjs). null if that does not work out.
  ipcMain.handle('map:locate', async (_e, id, opts) => {
    const key = opts?.thorough ? `${id}:gründlich` : id;
    const m = store.data.maps.find((x) => x.id === id);
    if (!m) return null;
    let auth;
    try { auth = store.claudeAuth(CLAUDE_CODE); } catch { return null; } // Claude not set up: search without
    // One reading per map: asked again (second try, "Automatisch" once more) the answer is there at once.
    // A reading that failed or found nothing is tried afresh next time.
    if (!locating.has(key)) {
      const run = locateMap({
        thorough: !!opts?.thorough,
        auth, file: path.join(store.mapsDir, m.file), model: store.data.settings.model,
        fetchFn: fetchNet, geocache: store.data.geocache, streetcache: store.data.streetcache,
      }).then((where) => { store.saveCache(); if (!where) locating.delete(key); return where; },
        (err) => { locating.delete(key); log.write('lesen-fehler', err?.message || err); return null; });
      locating.set(key, run);
    }
    return locating.get(key);
  });

  ipcMain.handle('geocode', async (_e, items, center) => {
    // The working area (around the current map) helps with misspelt streets ("Hammerlingplatz").
    let ctx = {};
    if (Array.isArray(center)) {
      const key = center.map((c) => c.toFixed(2)).join(',');
      // around the middle of that square, not around whoever asked first: the list is used for all of it
      const middle = center.map((c) => Number(c.toFixed(2)));
      // asked once per area, also when several requests come in at the same time
      if (!areaNames.has(key)) areaNames.set(key, streetNamesAround(fetchNet, middle).catch(() => { areaNames.delete(key); return []; }));
      ctx = { center, names: await areaNames.get(key) };
    }
    const results = await geocodeAll(fetchNet, items, store.data.geocache, ctx);
    store.saveCache();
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
      defaultPath: path.join(app.getPath('documents'), `Dorvomap-Sicherung-${new Date().toLocaleDateString('sv-SE')}.json`),
      filters: [{ name: 'Dorvomap-Sicherung', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false };
    writeAtomic(filePath, JSON.stringify(store.exportBackup())); // never leaves half a backup behind
    return { ok: true, filePath };
  });

  // What the window reports: how long a placement took, errors in the page. Never addresses or names.
  ipcMain.on('log', (_e, kind, message) => {
    if (typeof kind === 'string' && /^[\w-]{1,24}$/.test(kind)) log.write(kind, typeof message === 'string' ? message : JSON.stringify(message));
  });

  ipcMain.handle('diagnose:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Diagnose speichern',
      defaultPath: path.join(app.getPath('documents'), `Dorvomap-Diagnose-${new Date().toLocaleDateString('sv-SE')}.txt`),
      filters: [{ name: 'Text', extensions: ['txt'] }],
    });
    if (canceled || !filePath) return { ok: false };
    writeAtomic(filePath, diagnose());
    return { ok: true, filePath };
  });

  ipcMain.handle('backup:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Sicherung importieren',
      filters: [{ name: 'Dorvomap-Sicherung', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (canceled || !filePaths[0]) return { ok: false };
    let backup;
    try {
      backup = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
    } catch {
      throw new Error('Die Datei ist keine lesbare Dorvomap-Sicherung.');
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

/** What helps to find an error, without addresses, names, the screenshots or the API key. */
function diagnose() {
  const s = store.data.settings;
  const maps = store.data.maps;
  const count = (list, key) => list.reduce((o, x) => { const k = key(x); o[k] = (o[k] || 0) + 1; return o; }, {});
  const info = {
    app: app.getVersion(),
    electron: process.versions.electron,
    system: `${process.platform} ${os.release()} ${process.arch}`,
    cpus: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    packaged: app.isPackaged,
    claude: store.claudeVia(),
    model: s.model || null,
    exportFrame: s.exportFrame || null,
    automation: !!s.auto?.enabled,
    maps: maps.length,
    mapsPlaced: count(maps, (m) => (m.affine ? m.georefMethod || 'ja' : 'nicht eingepasst')),
    visits: store.data.visits.length,
    drawings: store.data.drawings.length,
    update: update.state,
    recovered: !!store.recovered,
    restoredFrom: store.restoredFrom || null,
  };
  return [
    'Dorvomap – Diagnose',
    `erstellt: ${new Date().toISOString()}`,
    'Enthält keine Adressen, keine Namen, keine Screenshots und keinen API-Schlüssel.',
    '',
    JSON.stringify(info, null, 1),
    '',
    '--- Protokoll (die letzten Zeilen) ---',
    ...log.tail(600),
    '',
  ].join('\n');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    title: `${APP_NAME} ${app.getVersion()}`,
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'), // window and task bar (the installed app carries its own icon)
    backgroundColor: chrome().bg,
    // No separate title bar: the app's own header carries the window buttons
    // (Windows: on the right, drawn in the theme's colours; macOS: the three dots on the left).
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden', titleBarOverlay: { color: chrome().bg, symbolColor: chrome().symbols, height: TITLEBAR_HEIGHT } }
      : {}),
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 18, y: 11 } } : {}),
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
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log.write('fenster-fehler', `${e.message} (${String(e.sourceId || '').split('/').pop()}:${e.lineNumber})`); });
  win.webContents.on('render-process-gone', (_e, d) => log.write('fenster-absturz', `${d.reason} ${d.exitCode}`));
  win.webContents.on('unresponsive', () => log.write('fenster', 'reagiert nicht'));
  win.loadURL('fm://app/renderer/index.html');
  // With the WhatsApp automation on, closing the window keeps the app running in the tray.
  win.on('close', (e) => {
    if (!quitting && auto?.keepRunning()) { e.preventDefault(); win.hide(); }
  });
}

// `Dorvomap --smoke-test`: start, check that the UI and the image matcher load, exit (used by CI).
if (SMOKE) app.setPath('userData', path.join(app.getPath('temp'), `dorvomap-smoke-${process.pid}`));

async function smokeTest() {
  const js = (code) => win.webContents.executeJavaScript(code);
  // never hang (the build would wait for its time limit): give up after a minute
  setTimeout(() => { console.log('SMOKE timeout'); app.exit(1); }, 60000).unref?.();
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
    places: (await (await fetch('fm://app/data/orte.json')).json()).length > 1000,
    // a real picture comparison in the worker: a cut-out of a pattern must be found where it was cut out
    match: await new Promise((resolve) => {
      const W = 256, pic = new Uint8ClampedArray(W * W * 4);
      let seed = 7;
      for (let by = 0; by < W; by += 8) for (let bx = 0; bx < W; bx += 8) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        const v = seed % 256;
        for (let y = by; y < by + 8; y++) for (let x = bx; x < bx + 8; x++) pic.set([v, v, v, 255], (y * W + x) * 4);
      }
      const w = new Worker(new URL('./georef-worker.js', location.href));
      const timer = setTimeout(() => resolve('timeout'), 25000);
      w.onerror = (e) => { clearTimeout(timer); resolve('error ' + e.message); };
      w.onmessage = (ev) => {
        if (!ev.data.dense) return;
        clearTimeout(timer);
        const c = ev.data.dense[0];
        resolve(c && c.score > 0.8 && Math.abs(c.x - 80) < 3 && Math.abs(c.y - 64) < 3 ? 'ok' : 'wrong ' + JSON.stringify(c || ev.data.error));
      };
      w.postMessage({ dense: { angles: [0], scales: [1], tw: 96, hint: [128, 112], maxDist: 120, resM: 1, top: 1 },
        shot: { data: new Uint8ClampedArray(pic), width: W, height: W }, mosaic: { data: pic, width: W, height: W }, crop: [80, 64, 176, 160] });
    }),
  }))()`).catch((err) => ({ error: String(err) }));
  console.log('SMOKE', JSON.stringify(report));
  const ok = report.ready && report.opencv === 200 && report.module === 200 && report.api === 'function' && report.places === true && report.match === 'ok';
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

// An error nobody caught is written down; the app goes on (the data is saved after every change anyway).
process.on('uncaughtException', (err) => { log.write('fehler', log.describe(err)); });
process.on('unhandledRejection', (err) => { log.write('fehler-async', log.describe(err)); });
app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') log.write('prozess-absturz', `${d.type} ${d.reason} ${d.exitCode}`); });

app.whenReady().then(() => {
  log.init(app.getPath('userData'));
  log.write('start', `${app.getVersion()} ${process.platform} ${os.release()} ${process.arch}${SMOKE ? ' selbsttest' : ''}`);
  store = new Store(app.getPath('userData'), safeStorage);
  if (store.newer) {
    log.write('fehler', `Daten der Version ${store.newer}, diese App kennt nur ältere`);
    dialog.showErrorBox(APP_NAME, 'Die gespeicherten Daten stammen aus einer neueren Version von Dorvomap.\n\nBitte die neueste Version installieren. Damit nichts verloren geht, wird diese ältere Version jetzt beendet; an den Daten wurde nichts geändert.');
    app.exit(1);
    return;
  }
  if (store.recovered) log.write('daten', `data.json war beschädigt${store.restoredFrom ? `, Stand vom ${store.restoredFrom} geladen` : ''}`);
  protocol.handle('fm', handleAsset);
  registerIpc();
  nativeTheme.themeSource = themeOrDefault(store.data.settings.theme);
  nativeTheme.on('updated', applyTheme);
  createWindow();
  setupUpdates();
  if (!SMOKE) auto = setupAutomation({ store, getWin: () => win, onQuitRequest: () => { quitting = true; app.quit(); } });
  if (SMOKE) win.webContents.once('did-finish-load', smokeTest);
  else setTimeout(() => pruneTiles().catch(() => {}), 60000).unref?.();
  if (!SMOKE) setTimeout(() => preloadAerial().catch(() => {}), 90000).unref?.();
});

app.on('before-quit', () => { quitting = true; auto?.stop(); if (store?.cacheTimer) store.saveCacheNow(); });
app.on('window-all-closed', () => app.quit());
