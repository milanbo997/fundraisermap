// End-to-end check of the UI in headless Chromium, without Electron.
// Serves the renderer at https://fm.test/app/..., replaces window.fm with a stub backed by this
// Node process (real geocoding, real basemap.at tiles, fixture data instead of the Claude API).
//
//   NODE_USE_ENV_PROXY=1 node test/e2e/harness.cjs <faraz-screenshot> <outdir> [whatsapp screenshots...]
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const { geocodeAll } = require('../../src/main/geocode.cjs');

const ROOT = path.join(__dirname, '..', '..');
const [farazShot, outDir, ...waShots] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const TILE_CACHE = path.join(outDir, '.tiles');

const MIME = { html: 'text/html', mjs: 'text/javascript', js: 'text/javascript', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/2026-11-19-messages.json'), 'utf8'));
// Which fixture batch belongs to which WhatsApp screenshot (matched by content hash).
const shotBatch = new Map();
const hash = (b64) => crypto.createHash('sha1').update(b64).digest('hex');
const order = (process.env.SHOT_BATCHES || '').split(',').map(Number);
waShots.forEach((f, i) => shotBatch.set(hash(fs.readFileSync(f).toString('base64')), fixture[order[i] ?? i]));

const db = { settings: { myName: 'Ich' }, maps: [], visits: [], files: new Map(), geocache: {} };
const state = () => ({ settings: db.settings, maps: db.maps, visits: db.visits, hasApiKey: true, model: 'claude-opus-5-5', assetBase: 'https://fm.test/' });

const api = {
  state: () => state(),
  setSettings: (p) => { db.settings = { ...db.settings, ...p }; return state(); },
  setApiKey: () => state(),
  addMap: ({ date, dataUrl, width, height, crop }) => {
    const [, mt, b64] = /^data:([^;]+);base64,(.*)$/.exec(dataUrl);
    const id = crypto.randomUUID();
    const file = `${id}.${mt.split('/')[1]}`;
    db.files.set(file, { mt, buf: Buffer.from(b64, 'base64') });
    const m = { id, date, file, width, height, crop, affine: null, rmsMeters: null, opacity: 1 };
    db.maps.push(m);
    return m;
  },
  updateMap: (id, patch) => Object.assign(db.maps.find((m) => m.id === id), patch),
  deleteMap: (id) => { db.maps = db.maps.filter((m) => m.id !== id); return null; },
  transcribe: (images) => ({
    ok: true,
    batches: images.map((d) => shotBatch.get(hash(d.split(',')[1])) || null),
    errors: images.map((d) => (shotBatch.has(hash(d.split(',')[1])) ? null : 'unbekannter Test-Screenshot')),
  }),
  geocode: (items) => geocodeAll(fetch, items, db.geocache),
  addVisits: (visits) => {
    const key = (v) => `${v.date}|${v.label}`.toLowerCase();
    const have = new Set(db.visits.map(key));
    let added = 0;
    for (const v of visits) if (!have.has(key(v))) { have.add(key(v)); db.visits.push({ ...v, id: crypto.randomUUID() }); added++; }
    return { added, skipped: visits.length - added };
  },
  deleteVisits: (ids) => { db.visits = db.visits.filter((v) => !ids.includes(v.id)); return null; },
  exportSave: (dataUrl, name) => {
    const file = path.join(outDir, name);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    return { ok: true, filePath: file };
  },
  exportClipboard: (dataUrl) => {
    fs.writeFileSync(path.join(outDir, 'Karte-mit-Hausnummern.jpg'), Buffer.from(dataUrl.split(',')[1], 'base64'));
    return { ok: true };
  },
};

const STUB = `window.fm = new Proxy({}, { get: (_, name) => (...args) =>
  fetch('https://fm.test/api/' + name, { method: 'POST', body: JSON.stringify(args) }).then((r) => r.json()) });`;

async function route(r) {
  const url = new URL(r.request().url());
  const parts = url.pathname.split('/').filter(Boolean);
  const reply = (body, type, status = 200) => r.fulfill({ status, body, headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' } });
  try {
    if (parts[0] === 'api') {
      const args = JSON.parse(r.request().postData() || '[]');
      const out = await api[parts[1]](...args);
      return reply(JSON.stringify(out ?? null), 'application/json');
    }
    if (parts[0] === 'app') {
      const file = parts[1] === 'vendor' ? require.resolve('@techstark/opencv-js/dist/opencv.js') : path.join(ROOT, 'src', ...parts.slice(1));
      return reply(fs.readFileSync(file), MIME[path.extname(file).slice(1)]);
    }
    if (parts[0] === 'maps') {
      const f = db.files.get(parts[1]);
      return f ? reply(f.buf, f.mt) : reply('nf', 'text/plain', 404);
    }
    if (parts[0] === 'tiles') {
      const [, layer, z, y, xf] = parts;
      const cached = path.join(TILE_CACHE, layer, z, y, xf);
      if (!fs.existsSync(cached)) {
        const up = layer === 'ortho'
          ? `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${z}/${y}/${xf}`
          : `https://mapsneu.wien.gv.at/basemap/geolandbasemap/normal/google3857/${z}/${y}/${xf}`;
        const res = await fetch(up);
        if (!res.ok) return reply('tile', 'text/plain', res.status);
        fs.mkdirSync(path.dirname(cached), { recursive: true });
        fs.writeFileSync(cached, Buffer.from(await res.arrayBuffer()));
      }
      return reply(fs.readFileSync(cached), layer === 'ortho' ? 'image/jpeg' : 'image/png');
    }
    return reply('nf', 'text/plain', 404);
  } catch (err) {
    console.error('route error', url.href, err);
    return reply(String(err), 'text/plain', 500);
  }
}

(async () => {
  const scale = Number(process.env.SCALE || 1);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[browser]', m.type(), m.text()); });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.route('https://fm.test/**', route);
  await page.addInitScript(STUB);
  await page.goto('https://fm.test/app/renderer/index.html');
  await page.waitForFunction(() => window.__fmReady === true);

  // 1) Faraz' screenshot -> automatic georeferencing
  const t0 = Date.now();
  await page.setInputFiles('#mapFile', farazShot);
  await page.waitForFunction(() => {
    const s = document.querySelector('#georefStatus');
    return s && (s.classList.contains('ok') || s.classList.contains('bad'));
  }, null, { timeout: 180000 });
  const georef = await page.textContent('#georefStatus');
  console.log('georef:', georef, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log('map:', JSON.stringify(db.maps[0]?.affine), JSON.stringify(db.maps[0]?.crop));
  if (process.env.MAP_DATE) {
    await page.fill('#mapDate', process.env.MAP_DATE);
    await page.dispatchEvent('#mapDate', 'change');
  }

  // 2) WhatsApp screenshots -> read -> review
  if (waShots.length) {
    await page.click('nav button[data-tab="msgs"]');
    await page.fill('#msgDate', '2026-11-19');
    await page.setInputFiles('#shotFiles', waShots);
    await page.click('#btnRead');
    await page.waitForSelector('#resultBlock:not([hidden])', { timeout: 120000 });
    console.log('read:', await page.textContent('#readStatus'), '|', await page.textContent('#resultSummary'));
    await page.screenshot({ path: path.join(outDir, 'review.png'), fullPage: false });
    await page.setViewportSize({ width: 1440, height: 2500 });
    await page.locator('#resultBlock').screenshot({ path: path.join(outDir, 'review-table.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('#btnCommit');
    await page.waitForFunction(() => document.querySelector('#tab-map').classList.contains('active'));
  }

  // 3) map view + export
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(outDir, 'app-map.png') });
  await page.click('#btnSave');
  await page.waitForFunction(() => /Gespeichert/.test(document.querySelector('#toast').textContent), null, { timeout: 60000 });
  console.log('export:', await page.textContent('#toast'));
  await page.check('#showLabels');
  await page.click('#btnCopy');
  await page.waitForFunction(() => /Zwischenablage/.test(document.querySelector('#toast').textContent), null, { timeout: 60000 });
  console.log('visits stored:', db.visits.length);
  const backup = {
    app: 'FundraiserMap', version: 1, exportedAt: new Date().toISOString(), settings: db.settings,
    maps: db.maps.map((m) => ({ ...m, image: db.files.get(m.file).buf.toString('base64') })),
    visits: db.visits,
  };
  fs.writeFileSync(path.join(outDir, 'FundraiserMap-Sicherung.json'), JSON.stringify(backup));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
