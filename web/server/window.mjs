// The "window": the desktop app's own renderer (src/renderer), running unchanged in a headless browser
// on the server. It places the leader's map and draws the day's picture exactly as the desktop app
// does, because it is the same code (docs/web/ENTSCHEIDUNGEN.md, E-01 and E-02).
//
// The renderer talks to `window.fm`; in the desktop app that is Electron's main process, here it is
// `backend` below, working on one team's data (a Store of src/main/store.cjs).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { geocodeAll } = require('../../src/main/geocode.cjs');
const { streetLines, streetNamesAround, streetsAround } = require('../../src/main/streets.cjs');
const { areaLayers } = require('../../src/main/layers.cjs');

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const OPENCV_JS = require.resolve('@techstark/opencv-js/dist/opencv.js');
const ORIGIN = 'https://fm.test';
const MIME = { html: 'text/html; charset=utf-8', mjs: 'text/javascript', js: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', woff2: 'font/woff2', ttf: 'font/ttf' };

// Only these fixed addresses are ever fetched for map tiles (never one that a user supplies).
const TILE_SOURCES = {
  ortho: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${z}/${y}/${x}.jpeg`,
  map: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/geolandbasemap/normal/google3857/${z}/${y}/${x}.png`,
  grey: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmapgrau/normal/google3857/${z}/${y}/${x}.png`,
  overlay: (z, y, x) => `https://mapsneu.wien.gv.at/basemap/bmapoverlay/normal/google3857/${z}/${y}/${x}.png`,
};

const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

/** A map tile from the cache folder, fetched from basemap.at the first time. */
export async function tile(tilesDir, layer, z, y, xFile, fetchFn = fetch) {
  const x = String(xFile || '').split('.')[0];
  if (!TILE_SOURCES[layer] || ![z, y, x].every((n) => /^\d{1,7}$/.test(n)) || Number(z) > 20) return { status: 400 };
  const ext = layer === 'ortho' ? 'jpeg' : 'png';
  const cached = path.join(tilesDir, layer, z, y, `${x}.${ext}`);
  if (!isFile(cached)) {
    const res = await fetchFn(TILE_SOURCES[layer](z, y, x), { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return { status: res.status };
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(cached, Buffer.from(await res.arrayBuffer()));
  }
  return { status: 200, body: fs.readFileSync(cached), type: MIME[ext] };
}

/**
 * What is kept of a visit: the house and the day. Not who reported it, not when, not the message
 * (docs/web/SPEC.md, section 6: the app shows which houses were visited, not who was where when).
 */
export function minimalVisit(v) {
  const { date, label, street, number, lon, lat, status } = v;
  return { date, label, street, number, lon, lat, status };
}

/** The answers to the renderer's `window.fm` calls, on one team's store. */
function backend({ store, locate, fetchFn, version, toJpeg }) {
  const areaNames = new Map();
  const exported = [];
  const api = {
    state: () => ({
      appName: 'Dorvomap', version, platform: 'linux', assetBase: `${ORIGIN}/`,
      settings: store.data.settings, maps: store.data.maps, visits: store.data.visits, drawings: store.data.drawings || [],
      hasApiKey: true, claudeVia: 'api', claudeReady: true, model: null, models: [], recoveredFile: null, restoredFrom: null,
    }),
    setSettings: (patch) => { store.setSettings(patch || {}); return api.state(); },
    addMap: ({ date, dataUrl, width, height, crop }) => {
      const m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
      if (!m) throw new Error('Ungültiges Bild');
      const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg';
      return store.addMap({ date, bytes: Buffer.from(m[2], 'base64'), ext, width, height, crop });
    },
    locateMap: async (id, opts) => {
      const map = store.data.maps.find((x) => x.id === id);
      if (!map || !locate) return null;
      try { return await locate(map, path.join(store.mapsDir, map.file), opts || {}, { store, toJpeg }); } catch { return null; } // search without the reading
    },
    updateMap: (id, patch) => store.updateMap(id, patch),
    deleteMap: (id) => store.deleteMap(id),
    geocode: async (items, center) => {
      let ctx = {};
      if (Array.isArray(center)) {
        const key = center.map((c) => c.toFixed(2)).join(',');
        if (!areaNames.has(key)) areaNames.set(key, streetNamesAround(fetchFn, center).catch(() => { areaNames.delete(key); return []; }));
        ctx = { center, names: await areaNames.get(key) };
      }
      const out = await geocodeAll(fetchFn, items, store.data.geocache, ctx);
      store.saveCache();
      return out;
    },
    streets: async (names) => {
      store.data.streetcache ||= {};
      try { const lines = await streetLines(fetchFn, names, store.data.streetcache); store.saveCache(); return lines; } catch { return {}; }
    },
    streetsAround: async (center) => { try { return await streetsAround(fetchFn, center); } catch { return []; } },
    areaLayers: async (bbox, opts) => {
      store.data.layercache ||= {};
      const r = await areaLayers(fetchFn, bbox, store.data.layercache, { force: !!opts?.force, onRefreshed: () => store.saveCache() });
      store.saveCache();
      return r;
    },
    addVisits: (visits) => store.addVisits((visits || []).map(minimalVisit)),
    deleteVisits: (ids) => store.deleteVisits(ids),
    updateVisit: (id, patch) => store.updateVisit(id, patch),
    addDrawing: (d) => store.addDrawing(d),
    deleteDrawings: (ids) => store.deleteDrawings(ids),
    exportSave: (dataUrl, name) => { exported.push({ name, dataUrl }); return { ok: true, filePath: name }; },
    exportClipboard: (dataUrl) => { exported.push({ name: 'clipboard', dataUrl }); return { ok: true }; },
    copyText: () => ({ ok: true }),
    readClipboardImage: () => null,
    updateStatus: () => ({ state: 'dev', current: version }),
    checkUpdates: () => ({ state: 'dev', current: version }),
    claudeCodeStatus: () => ({ ok: false }),
    autoStatus: () => ({ config: { enabled: false }, running: null, log: [], state: {}, platformOk: false }),
    transcribe: () => ({ ok: false, error: 'Auslesen läuft auf dem Server.', batches: [], errors: [] }),
  };
  return { api, exported };
}

// In the page: `fm` forwards every call to the server process; the two automation hooks stay in the page.
const FM_STUB = `(() => {
  const local = { onAutoCall: (h) => { window.__dorvoAuto = h; }, onAutoStatus: () => null, onUpdate: () => null, log: () => null };
  window.fm = new Proxy({}, { get: (_, name) => local[name] || ((...args) =>
    fetch('${ORIGIN}/api/' + name, { method: 'POST', body: JSON.stringify(args) }).then(async (r) => {
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    })) });
})();`;

/**
 * Opens the window for one team.
 * @param {object} o
 * @param {import('../../src/main/store.cjs').Store} o.store  the team's data
 * @param {string} o.tilesDir  shared cache of map tiles
 * @param {Function} [o.locate]  (map, file, opts) => what was read on the map (street names …) or null
 * @param {Function} [o.fetchFn]
 * @param {(line: string) => void} [o.onLog]  errors of the page (never contains picture contents)
 */
export async function openWindow({ store, tilesDir, locate = null, fetchFn = fetch, onLog = () => {}, version = 'web' }) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  /** A stored map picture as JPEG, at most `longEdge` long – for the reading of its street names. */
  const toJpeg = async (mapFile, longEdge, quality) => {
    const r = await page.evaluate(async ({ url, longEdge, quality }) => {
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('Kartenbild nicht lesbar')); img.src = url; });
      const f = Math.min(1, longEdge / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * f); c.height = Math.round(img.naturalHeight * f);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return { full: { width: img.naturalWidth, height: img.naturalHeight }, size: { width: c.width, height: c.height }, b64: c.toDataURL('image/jpeg', quality).split(',')[1] };
    }, { url: `${ORIGIN}/maps/${encodeURIComponent(mapFile)}`, longEdge, quality });
    return { full: r.full, size: r.size, jpeg: Buffer.from(r.b64, 'base64') };
  };
  const { api, exported } = backend({ store, locate, fetchFn, version, toJpeg });
  page.on('pageerror', (e) => onLog(`Fehler im Fenster: ${e.message}`));

  await page.route(`${ORIGIN}/**`, async (r) => {
    const url = new URL(r.request().url());
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const reply = (status, body, type = 'text/plain') => r.fulfill({ status, body, headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' } });
    try {
      if (parts[0] === 'api') {
        const fn = api[parts[1]];
        if (!fn) return reply(200, 'null', MIME.json); // a desktop-only call (updates, automation …)
        const out = await fn(...JSON.parse(r.request().postData() || '[]'));
        return reply(200, JSON.stringify(out ?? null), MIME.json);
      }
      if (parts[0] === 'app') {
        const file = parts[1] === 'vendor' && parts[2] === 'opencv.js' ? OPENCV_JS : path.normalize(path.join(SRC, ...parts.slice(1)));
        if (file !== OPENCV_JS && (!file.startsWith(SRC + path.sep) || !isFile(file))) return reply(404, 'not found');
        return reply(200, fs.readFileSync(file), MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream');
      }
      if (parts[0] === 'maps') {
        const file = path.join(store.mapsDir, path.basename(parts[1] || ''));
        return isFile(file) ? reply(200, fs.readFileSync(file), MIME[path.extname(file).slice(1)] || 'image/jpeg') : reply(404, 'not found');
      }
      if (parts[0] === 'tiles') {
        const t = await tile(tilesDir, parts[1], parts[2], parts[3], parts[4], fetchFn);
        return t.status === 200 ? reply(200, t.body, t.type) : reply(t.status, 'tile');
      }
      return reply(404, 'not found');
    } catch (err) {
      onLog(`Fehler bei ${parts[0]}/${parts[1] || ''}: ${err.message}`);
      return reply(500, String(err.message || err));
    }
  });
  await page.addInitScript(FM_STUB);
  await page.goto(`${ORIGIN}/app/renderer/index.html`);
  await page.waitForFunction(() => window.__fmReady === true, null, { timeout: 60000 });

  const georefErrors = () => page.evaluate(() => [...(window.__georefs || new Map())].filter(([, g]) => g.error).map(([id, g]) => [id, g.text]));

  return {
    /**
     * Adds the leader's screenshot and places it, as dropping it onto the desktop app's map does.
     * @returns {{ ok: boolean, map?: object, seconds: number, error?: string, known?: boolean }}
     */
    async placeMap({ bytes, name, type = 'image/jpeg', lastModified = Date.now(), limitSeconds = 300 }) {
      const before = new Set(store.data.maps.map((m) => m.id));
      const t0 = Date.now();
      const dt = await page.evaluateHandle(({ b64, name, type, lastModified }) => {
        const d = new DataTransfer();
        d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type, lastModified }));
        return d;
      }, { b64: Buffer.from(bytes).toString('base64'), name, type, lastModified });
      await page.dispatchEvent('#map', 'drop', { dataTransfer: dt });
      const seconds = () => Math.round((Date.now() - t0) / 100) / 10;
      let map = null;
      while (seconds() < limitSeconds) {
        await page.waitForTimeout(500);
        map ||= store.data.maps.find((m) => !before.has(m.id));
        if (map?.affine) return { ok: true, map, seconds: seconds() };
        if (map) {
          const failed = (await georefErrors()).find(([id]) => id === map.id);
          if (failed) return { ok: false, map, seconds: seconds(), error: failed[1] };
        } else if (seconds() > 20) {
          // nothing was added: the app knows this picture already
          return { ok: true, known: true, seconds: seconds() };
        }
      }
      return { ok: false, map, seconds: seconds(), error: 'Zeit abgelaufen' };
    },

    /** The desktop app's evening report: the day's messages -> houses entered -> picture of the day. */
    async evening({ batches, date }) {
      return page.evaluate((args) => window.__dorvoAuto('evening', args), { batches, date });
    },

    /**
     * The picture(s) sent to the language model for one chat screenshot. The same rule as the desktop
     * app's partsForApi (src/renderer/app.mjs): at most 2000 px on the long edge; a long scrolled
     * screenshot is cut into overlapping pieces, because shrinking it would make the text unreadable.
     * @returns {Promise<Array<{ mediaType: string, base64: string }>>}
     */
    async chatParts({ bytes, type }) {
      const urls = await page.evaluate(async (dataUrl) => {
        const img = new Image();
        await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('Das Bild lässt sich nicht öffnen.')); img.src = dataUrl; });
        const { naturalWidth: w, naturalHeight: h } = img;
        const piece = (y0, y1) => {
          const scale = Math.min(1, 2000 / Math.max(w, y1 - y0));
          const c = document.createElement('canvas');
          c.width = Math.round(w * scale);
          c.height = Math.round((y1 - y0) * scale);
          c.getContext('2d').drawImage(img, 0, y0, w, y1 - y0, 0, 0, c.width, c.height);
          return c.toDataURL('image/jpeg', 0.9);
        };
        if (h <= 2.4 * w) return Math.max(w, h) <= 2000 && dataUrl.length < 4_500_000 ? [dataUrl] : [piece(0, h)];
        const step = Math.round(1.8 * w), overlap = Math.round(0.3 * w);
        const parts = [];
        for (let y = 0; y < h - overlap && parts.length < 12; y += step - overlap) parts.push(piece(y, Math.min(h, y + step)));
        return parts;
      }, `data:${type};base64,${Buffer.from(bytes).toString('base64')}`);
      return urls.map((u) => { const m = /^data:([^;]+);base64,(.*)$/.exec(u); return { mediaType: m[1], base64: m[2] }; });
    },

    /** After the team's data was changed from outside the window: the renderer reads it afresh. */
    async refresh() {
      await page.reload();
      await page.waitForFunction(() => window.__fmReady === true, null, { timeout: 60000 });
    },

    /** false once the headless browser is gone (crashed or closed) */
    alive: () => browser.isConnected() && !page.isClosed(),

    screenshot: (file) => page.screenshot({ path: file }),
    exported,
    close: () => browser.close(),
  };
}
