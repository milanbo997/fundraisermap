// End-to-end check of the UI in headless Chromium, without Electron.
// Serves the renderer at https://fm.test/app/..., replaces window.fm with a stub backed by this
// Node process (real geocoding, real basemap.at tiles, fixture data instead of the Claude API).
//
//   NODE_USE_ENV_PROXY=1 node test/e2e/harness.cjs <teamleiter-screenshot> <outdir> [whatsapp screenshots...]
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const { geocodeAll } = require('../../src/main/geocode.cjs');
const { streetLines, streetNamesAround, streetsAround } = require('../../src/main/streets.cjs');
const { areaLayers } = require('../../src/main/layers.cjs');
const layerCache = {};

const ROOT = path.join(__dirname, '..', '..');
const [leaderShot, outDir, ...waShots] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const TILE_CACHE = path.join(outDir, '.tiles');

const MIME = { html: 'text/html', mjs: 'text/javascript', js: 'text/javascript', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const fixture = JSON.parse(fs.readFileSync(process.env.FIXTURE || path.join(ROOT, 'test/fixtures/2026-11-19-messages.json'), 'utf8'));
// Which fixture batch belongs to which WhatsApp screenshot (matched by content hash).
const shotBatch = new Map();
const hash = (b64) => crypto.createHash('sha1').update(b64).digest('hex');
const order = (process.env.SHOT_BATCHES || '').split(',').map(Number);
waShots.forEach((f, i) => shotBatch.set(hash(fs.readFileSync(f).toString('base64')), fixture[order[i] ?? i]));

const db = { settings: { myName: 'Ich', theme: process.env.THEME || 'dark', drawStyle: process.env.STYLE || 'neu', baseMap: process.env.BASE || 'luft', showDistricts: !!process.env.DISTRICTS, greyMap: !!process.env.GREY, showShot: process.env.SHOT !== '0', greyShot: !!process.env.GREY_SHOT, ...(process.env.FRAME ? { exportFrame: process.env.FRAME } : {}) }, maps: [], visits: [], drawings: [], files: new Map(), geocache: {}, streetcache: {} };
if (process.env.SEED) {
  // start from an earlier backup (e.g. the previous shift)
  const seed = JSON.parse(fs.readFileSync(process.env.SEED, 'utf8'));
  for (const { image, ...m } of seed.maps) { db.maps.push(m); db.files.set(m.file, { mt: 'image/jpeg', buf: Buffer.from(image, 'base64') }); }
  db.visits.push(...seed.visits);
}
const areaNames = new Map();
const state = () => ({ appName: 'FundraisingKnecht', version: '0.3.0', settings: db.settings, maps: db.maps, visits: db.visits, drawings: db.drawings, hasApiKey: true, claudeVia: db.settings.claudeVia || 'api', claudeReady: true, platform: process.env.PLATFORM || 'linux', model: 'claude-haiku-5-5', models: [{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }], assetBase: 'https://fm.test/' });

const api = {
  state: () => state(),
  setSettings: (p) => { db.settings = { ...db.settings, ...p }; return state(); },
  log: () => null,
  claudeCodeStatus: async () => ({ ok: true, version: '2.1.347', path: '/usr/bin/claude' }),
  // HINT=lon,lat: where the street names on a map are (as Claude + address service would say)
  // HINT=lon,lat or HINT=<picture width>:lon,lat;<width>:lon,lat (per picture); answers after ~4 s like Claude
  locateMap: async (id, opts) => {
    if (opts?.thorough) return null; // the second, thorough reading: nothing more in the test
    if (process.env.LOCATE) {
      // LOCATE=<json file> {"<map date>": {center, labels:[{street,x,y}]}} – real answers recorded earlier
      const e = JSON.parse(fs.readFileSync(process.env.LOCATE, 'utf8'))[db.maps.find((m) => m.id === id)?.date];
      await new Promise((r) => setTimeout(r, (e?.secs || 4) * 1000));
      const extra = { placesRead: e?.placesRead || [], postcode: e?.postcode || null, districtRead: e?.districtRead || null };
      if (process.env.NO_STREETS && e) return { center: null, streets: 0, ...extra }; // as if no street name was readable
      if (!e?.center) return e && (extra.placesRead.length || extra.postcode || extra.districtRead) ? { center: null, streets: 0, ...extra } : null;
      const lines = await streetLines(fetch, e.labels.map((l) => l.street), db.streetcache);
      const near = ([lon, lat]) => Math.hypot((lon - e.center[0]) * 74.4, (lat - e.center[1]) * 111.2) < 2.5;
      return { center: e.center, streets: 5, ...extra, labels: e.labels.map((l) => ({ ...l, lines: (lines[l.street.toLowerCase()] || []).filter((p) => p.some(near)) })) };
    }
    if (!process.env.HINT) return null;
    await new Promise((r) => setTimeout(r, 4000));
    const w = db.maps.find((m) => m.id === id)?.width;
    const entry = process.env.HINT.split(';').map((e) => e.split(':')).find((e) => e.length === 1 || Number(e[0]) === w);
    if (!entry) return null;
    const center = entry.at(-1).split(',').map(Number);
    // LABELS=<json file> {"<picture width>": [{ "street": official name, "x", "y" }]}: where Claude read the names
    const labels = process.env.LABELS ? JSON.parse(fs.readFileSync(process.env.LABELS, 'utf8'))[w] : null;
    if (!labels) return { center, streets: 5 };
    const lines = await streetLines(fetch, labels.map((l) => l.street), db.streetcache);
    const near = ([lon, lat]) => Math.hypot((lon - center[0]) * 74.4, (lat - center[1]) * 111.2) < 2.5;
    return { center, streets: 5, labels: labels.map((l) => ({ ...l, lines: (lines[l.street.toLowerCase()] || []).filter((p) => p.some(near)) })) };
  },
  setApiKey: () => state(),
  updateStatus: () => ({ state: 'dev', current: '0.3.0' }),
  checkUpdates: () => ({ state: 'dev', current: '0.3.0' }),
  installUpdate: () => null,
  onUpdate: () => null,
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
  geocode: async (items, center) => {
    let ctx = {};
    if (center) {
      const k = center.map((c) => c.toFixed(2)).join(',');
      if (!areaNames.has(k)) areaNames.set(k, await streetNamesAround(fetch, center));
      ctx = { center, names: areaNames.get(k) };
    }
    return geocodeAll(fetch, items, db.geocache, ctx);
  },
  streets: (names) => streetLines(fetch, names, db.streetcache),
  streetsAround: (center) => streetsAround(fetch, center),
  areaLayers: (bbox, opts) => areaLayers(fetch, bbox, layerCache, opts || {}),
  addVisits: (visits) => {
    const key = (v) => `${v.date}|${v.label}`.toLowerCase();
    const have = new Set(db.visits.map(key));
    let added = 0;
    for (const v of visits) if (!have.has(key(v))) { have.add(key(v)); db.visits.push({ ...v, id: crypto.randomUUID() }); added++; }
    return { added, skipped: visits.length - added };
  },
  deleteVisits: (ids) => { db.visits = db.visits.filter((v) => !ids.includes(v.id)); return null; },
  updateVisit: (id, patch) => Object.assign(db.visits.find((v) => v.id === id), { date: patch.date }),
  addDrawing: (d) => { const x = { ...d, id: crypto.randomUUID() }; db.drawings.push(x); return x; },
  deleteDrawings: (ids) => { db.drawings = db.drawings.filter((d) => !ids.includes(d.id)); return null; },
  exportSave: (dataUrl, name) => {
    const file = path.join(outDir, name);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    return { ok: true, filePath: file };
  },
  readClipboardImage: () => (process.env.ENRICH ? `data:image/jpeg;base64,${fs.readFileSync(leaderShot).toString('base64')}` : null),
  copyText: (text) => { fs.writeFileSync(path.join(outDir, 'Text.txt'), text); return { ok: true }; },
  autoStatus: () => ({ config: { enabled: false, mode: 'probe', group: 'Team Wien', leader: 'Teamleiter', morning: true, morningFrom: '07:00', morningTo: '13:00', interval: 5, evening: true, eveningAt: '20:30' }, running: null, log: [], state: {}, platformOk: false, startWithWindows: false }),
  onAutoStatus: () => null,
  onAutoCall: () => null,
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
      if (process.env.NO_ORTHO && layer === 'ortho') return reply('tile', 'text/plain', 404); // picture matching cannot work
      const cached = path.join(TILE_CACHE, layer, z, y, xf);
      if (!fs.existsSync(cached)) {
        const up = layer === 'ortho'
          ? `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/${z}/${y}/${xf}`
          : `https://mapsneu.wien.gv.at/basemap/${{ overlay: 'bmapoverlay', grey: 'bmapgrau' }[layer] || 'geolandbasemap'}/normal/google3857/${z}/${y}/${xf}`;
        const res = await fetch(up, { signal: AbortSignal.timeout(20000) });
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
  if (process.env.DEBUG_TIMES) await page.addInitScript(() => { globalThis.FM_DEBUG = true; });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[browser]', m.type(), m.text()); });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  page.on('response', (r) => { if (r.status() >= 400) console.log('[http]', r.status(), r.url()); });
  await page.route('https://fm.test/**', route);
  await page.addInitScript(STUB);
  // PLATFORM=darwin: look like a Mac (⌘ instead of Strg)
  if (process.env.PLATFORM === 'darwin') await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await page.goto('https://fm.test/app/renderer/index.html');
  await page.waitForFunction(() => window.__fmReady === true);
  // DAYS=1: tick days off and on in the list of days, switch maps, check the choice stays per map
  if (process.env.DAYS) {
    const legend = async () => (await page.$$eval('#legend label.day', (ls) => ls.map((l) => `${l.querySelector('input').checked ? '[x]' : '[ ]'} ${l.textContent.trim()}`))).join(' | ');
    await page.waitForTimeout(2500);
    console.log('start:', await legend());
    await page.screenshot({ path: path.join(outDir, 'days-1.png') });
    await page.locator('#legend label.day input').first().uncheck();
    await page.waitForTimeout(1500);
    console.log('after untick:', await legend(), '| saved:', JSON.stringify(db.maps.map((m) => m.hiddenDays || [])));
    await page.screenshot({ path: path.join(outDir, 'days-2.png') });
    await page.locator('#mapList li').nth(1).click();
    await page.waitForTimeout(1500);
    console.log('other map:', await legend());
    await page.locator('#mapList li').nth(0).click();
    await page.waitForTimeout(1500);
    console.log('back:', await legend());
    await page.locator('#mapList li').nth(1).click();
    await page.waitForTimeout(1500);
    await page.click('#daysNone');
    await page.waitForTimeout(800);
    console.log('none:', await legend(), '|', await page.textContent('#legend'));
    await page.click('#daysAll');
    await page.waitForTimeout(800);
    console.log('all:', await legend());
    await page.locator('#legend label.day input').nth(1).uncheck();
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(outDir, 'days-3.png') });
    await browser.close();
    return;
  }
  // VIEW=<district number>: right-click menu of a map, its large view, search in the chosen district
  if (process.env.VIEW) {
    await page.locator('#mapList li').first().click({ button: 'right' });
    await page.waitForSelector('#ctxMenu:not([hidden])');
    await page.screenshot({ path: path.join(outDir, 'view-menu.png') });
    await page.locator('#ctxMenu button').first().click();
    await page.waitForSelector('#viewModal:not([hidden])');
    await page.selectOption('#viewDistrict', process.env.VIEW);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(outDir, 'view-large.png') });
    const t0 = Date.now();
    await page.click('#btnViewSearch');
    for (let i = 0; i < Number(process.env.WAIT || 600); i++) {
      await page.waitForTimeout(1000);
      if (db.maps[0].affine || (await page.evaluate(() => [...(window.__georefs || new Map())].some(([, g]) => g.error)))) break;
    }
    console.log('district search:', db.maps[0].affine ? db.maps[0].georefMethod : 'NICHT', `${((Date.now() - t0) / 1000).toFixed(0)} s`, '|', await page.textContent('#georefStatus'), '|', await page.textContent('#toast'));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(outDir, 'view-after.png') });
    fs.writeFileSync(path.join(outDir, 'maps.json'), JSON.stringify(db.maps, null, 1));
    await browser.close();
    return;
  }
  // DROP=<picture>: drag a leader's screenshot from the "desktop" onto the map tab
  if (process.env.DROP) {
    // several pictures: DROP=a.jpg|b.jpg|… (the file names count: the app reads the date from them)
    const pics = process.env.DROP.split('|').map((f) => ({ name: path.basename(f), b64: fs.readFileSync(f).toString('base64'), type: f.endsWith('.png') ? 'image/png' : 'image/jpeg' }));
    const before = db.maps.length;
    const dt = await page.evaluateHandle((pics) => {
      const d = new DataTransfer();
      for (const p of pics) d.items.add(new File([Uint8Array.from(atob(p.b64), (c) => c.charCodeAt(0))], p.name, { type: p.type, lastModified: Date.UTC(2026, 10, 25) }));
      return d;
    }, pics);
    await page.dispatchEvent('#map', 'dragenter', { dataTransfer: dt });
    await page.dispatchEvent('#map', 'dragover', { dataTransfer: dt });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, 'drop-over.png') });
    const t0 = Date.now();
    await page.dispatchEvent('#map', 'drop', { dataTransfer: dt });
    // DROP_AGAIN=1: drop the same picture again while the first is still being placed
    if (process.env.DROP_AGAIN) { await page.waitForTimeout(700); await page.dispatchEvent('#map', 'drop', { dataTransfer: dt }); }
    const want = before + pics.length * (process.env.DROP_AGAIN ? 2 : 1);
    for (let i = 0; i < 60 && db.maps.length < want; i++) await page.waitForTimeout(500);
    console.log('in der Liste nach', ((Date.now() - t0) / 1000).toFixed(0), 's:', db.maps.length - before, 'Karten, Daten:', db.maps.slice(before).map((m) => m.date).join(', '));
    await page.screenshot({ path: path.join(outDir, 'drop-list.png') });
    // WAIT=<seconds> how long to wait for all placements; each map's time is noted
    const when = new Map();
    const settled = () => db.maps.slice(before).every((m) => m.affine || /Keine sichere/.test(m.lastError || ''));
    for (let i = 0; i < Number(process.env.WAIT || 600) && !(db.maps.length >= want && settled()); i++) {
      await page.waitForTimeout(1000);
      for (const m of db.maps.slice(before)) if (m.affine && !when.has(m.date)) when.set(m.date, (Date.now() - t0) / 1000);
      for (const [id, text] of await page.evaluate(() => [...(window.__georefs || new Map())].filter(([, g]) => g.error).map(([id, g]) => [id, g.text]))) {
        const m = db.maps.find((x) => x.id === id);
        if (m && !m.lastError) { m.lastError = text; when.set(m.date, (Date.now() - t0) / 1000); }
      }
    }
    for (const m of db.maps.slice(before)) console.log('  ', m.date, m.affine ? m.georefMethod : 'NICHT', when.has(m.date) ? `nach ${when.get(m.date).toFixed(0)} s` : 'noch nicht fertig', m.lastError || '');
    console.log('placed:', db.maps.slice(before).map((m) => (m.affine ? 'ja' : 'nein')).join(', '), `${((Date.now() - t0) / 1000).toFixed(0)} s`, '|', await page.textContent('#toast'));
    await page.waitForTimeout(1500);
    console.log('maps before/after:', before, await page.evaluate(() => document.querySelectorAll('#mapList li').length));
    await page.screenshot({ path: path.join(outDir, 'drop-after.png') });
    fs.writeFileSync(path.join(outDir, 'maps.json'), JSON.stringify(db.maps.slice(before), null, 1));
    // area info still loading in the background (slow sources) must not keep the run open
    await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]);
    process.exit(0);
  }
  if (process.env.SNAP_ONLY) {
    await page.waitForTimeout(Number(process.env.SNAP_WAIT || 1500));
    await page.screenshot({ path: path.join(outDir, 'start.png') });
    if (process.env.TOUR) {
      // TOUR=1 (with SEED): the map options one after the other, each with the picture for sharing
      const copy = async (file) => {
        await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
        await page.click('#btnCopy');
        await page.waitForFunction(() => /Zwischenablage/.test(document.querySelector('#toast').textContent), null, { timeout: 90000 });
        fs.renameSync(path.join(outDir, 'Karte-mit-Hausnummern.jpg'), path.join(outDir, file));
      };
      await page.click('#daysAll').catch(() => {});
      await page.setChecked('#showDistricts', true);
      await page.waitForTimeout(1500);
      console.log('district hint:', (await page.isVisible('#districtHint')) ? await page.textContent('#districtHint') : '(keiner – ein Bezirk)');
      await page.screenshot({ path: path.join(outDir, 'tour-luft-neu.png') });
      await copy('bild-luft-neu.jpg');
      await page.click('#baseMap button[data-base="plan"]');
      await page.waitForTimeout(4000);
      await page.screenshot({ path: path.join(outDir, 'tour-plan-neu.png') });
      await copy('bild-plan-neu.jpg');
      await page.click('#drawStyle button[data-draw="klassisch"]');
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(outDir, 'tour-plan-klassisch.png') });
      await page.setChecked('#showShot', true);
      await copy('bild-plan-klassisch-umgebung.jpg');
      await page.click('#baseMap button[data-base="luft"]');
      await page.waitForTimeout(2500);
      await page.screenshot({ path: path.join(outDir, 'tour-luft-klassisch.png') });
      await page.setChecked('#showShot', true);
      await copy('bild-klassisch-screenshot.jpg');
      // the maps in grey: aerial photo, street map, and the team leader's screenshot as well
      await page.setChecked('#showShot', false);
      await page.click('#btnGrey');
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(outDir, 'tour-luft-grau.png') });
      await copy('bild-luft-grau.jpg');
      await page.click('#baseMap button[data-base="plan"]');
      await page.click('#drawStyle button[data-draw="neu"]');
      await page.waitForTimeout(4000);
      await page.screenshot({ path: path.join(outDir, 'tour-plan-grau.png') });
      await copy('bild-plan-grau.jpg');
      await page.evaluate(() => document.querySelector('#greyShot').click());
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(outDir, 'tour-plan-grau-screenshot-grau.png') });
      await page.setChecked('#showShot', true);
      await copy('bild-screenshot-grau.jpg');
      console.log('settings:', JSON.stringify(db.settings));
    }
    await page.click('nav button[data-tab="settings"]');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, 'settings.png') });
    await page.click('.seg button[data-via="code"]');
    await page.waitForTimeout(600);
    await page.locator('#viaCode').locator('xpath=..').screenshot({ path: path.join(outDir, 'settings-claude.png') });
    if (process.env.PLATFORM !== 'darwin') await page.locator('#autoCard').screenshot({ path: path.join(outDir, 'settings-auto.png') });
    await page.click('nav button[data-tab="msgs"]');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, 'msgs-empty.png') });
    if (process.env.LOOK) {
      // LOOK=1: the rest of the settings and the dialogs, for a look at colours and layout
      await page.click('nav button[data-tab="settings"]');
      await page.evaluate(() => { document.querySelector('#tab-settings').scrollTop = 99999; });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(outDir, 'settings-end.png') });
      await page.click('nav button[data-tab="map"]');
      const snap = async (name, open) => {
        try {
          await open();
          await page.waitForTimeout(1500);
          await page.screenshot({ path: path.join(outDir, name) });
        } catch (e) { console.log('look:', name, e.message.split('\n')[0]); }
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
      };
      await snap('dlg-anreichern.png', () => page.click('#btnEnrich'));
      await snap('dlg-gross.png', async () => { await page.click('#mapList li'); await page.waitForTimeout(100); await page.click('#mapList li'); });
      await snap('dlg-menue.png', () => page.click('#mapList li', { button: 'right' }));
      await snap('dlg-von-hand.png', () => page.click('#btnManual'));
      await snap('dlg-loeschen.png', () => page.click('#btnDeleteMap'));
    }
    await browser.close();
    return;
  }

  // the "Anreichern" button: team leader's map from the clipboard -> picture to send back
  if (process.env.ENRICH) {
    await page.click('#btnEnrich');
    await page.screenshot({ path: path.join(outDir, 'enrich-1-start.png') });
    const t0 = Date.now();
    await page.click('#btnEnrichPaste');
    await page.waitForFunction(() => /busy|done/.test(document.querySelector('#enrichSteps li[data-step="info"]').className), null, { timeout: 180000 });
    await page.screenshot({ path: path.join(outDir, 'enrich-2-progress.png') });
    await page.waitForFunction(() => !document.querySelector('#enrichResult').hidden || /bad/.test(document.querySelector('#enrichSteps').innerHTML), null, { timeout: 300000 });
    console.log('enrich:', ((Date.now() - t0) / 1000).toFixed(0), 's |', (await page.textContent('#enrichSteps')).replace(/\s+/g, ' ').trim());
    await page.screenshot({ path: path.join(outDir, 'enrich-3-result.png') });
    await page.click('#btnEnrichCopyImg');
    await page.click('#btnEnrichCopyText');
    console.log('text:', JSON.stringify(await page.inputValue('#enrichText')));
    fs.renameSync(path.join(outDir, 'Karte-mit-Hausnummern.jpg'), path.join(outDir, 'Angereichert.jpg'));
    await browser.close();
    return;
  }

  // 1) the team leader's screenshot -> automatic georeferencing
  const t0 = Date.now();
  const mapsBefore = db.maps.length;
  await page.setInputFiles('#mapFile', leaderShot);
  await page.waitForFunction((n) => {
    const s = document.querySelector('#georefStatus');
    const items = document.querySelectorAll('#mapList li img').length;
    return items > n && s && (s.classList.contains('ok') || s.classList.contains('bad'));
  }, mapsBefore, { timeout: 180000 });
  const georef = await page.textContent('#georefStatus');
  console.log('georef:', georef, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log('map:', JSON.stringify(db.maps.at(-1)?.affine), JSON.stringify(db.maps.at(-1)?.crop));
  console.log('days after adding map:', (await page.textContent('#legend')).trim());
  if (process.env.INFO_CARD) {
    await page.waitForFunction(() => !/Lade/.test(document.querySelector('#infoStatus').textContent) && !document.querySelector('#btnInfoCopy').disabled, null, { timeout: 180000 });
    console.log('info:', 'neu', await page.textContent('#cntNew'), '| heime', await page.textContent('#cntDorm'), '| gemeindebau', await page.textContent('#cntCouncil'), '|', await page.textContent('#infoStatus'));
    await page.click('#btnInfoCopy');
    await page.waitForFunction(() => /Infokarte/.test(document.querySelector('#toast').textContent), null, { timeout: 60000 })
      .catch(async (err) => { console.log('toast:', await page.textContent('#toast')); throw err; });
    fs.renameSync(path.join(outDir, 'Karte-mit-Hausnummern.jpg'), path.join(outDir, 'Infokarte.jpg'));
    await page.screenshot({ path: path.join(outDir, 'app-info.png') });
  }
  if (process.env.MAP_DATE) {
    await page.fill('#mapDate', process.env.MAP_DATE);
    await page.dispatchEvent('#mapDate', 'change');
    await page.waitForTimeout(500);
    console.log('after setting map date | legend:', (await page.textContent('#legend')).trim());
  }

  // 2) WhatsApp screenshots -> read -> review
  if (waShots.length) {
    await page.click('nav button[data-tab="msgs"]');
    await page.fill('#msgDate', process.env.MSG_DATE || '2026-11-19');
    await page.setInputFiles('#shotFiles', waShots);
    await page.click('#btnRead');
    await page.waitForSelector('#resultBlock:not([hidden])', { timeout: 120000 });
    console.log('read:', await page.textContent('#readStatus'), '|', await page.textContent('#resultSummary'));
    await page.screenshot({ path: path.join(outDir, 'review.png'), fullPage: false });
    // the phone on the left shows the screenshot of the clicked row
    await page.locator('#resultTable tbody tr').nth(Number(process.env.ROW || 1)).locator('td').nth(2).click();
    await page.waitForTimeout(400);
    console.log('phone:', await page.textContent('#phoneCap'), '|', (await page.textContent('#phoneMsg')).trim());
    await page.screenshot({ path: path.join(outDir, 'review-phone.png') });
    // scrolling through the phone moves the caption on; the arrow jumps back
    await page.evaluate(() => { const sc = document.querySelector('#phoneScreen'); sc.scrollTop = sc.scrollHeight; });
    await page.waitForTimeout(900);
    await page.evaluate(() => { const sc = document.querySelector('#phoneScreen'); sc.scrollTop = sc.scrollHeight; sc.dispatchEvent(new Event('scroll')); });
    await page.waitForTimeout(300);
    console.log('phone after scrolling to the end:', await page.textContent('#phoneCap'));
    await page.screenshot({ path: path.join(outDir, 'review-scrolled.png') });
    await page.click('#phonePrev');
    await page.waitForTimeout(500);
    console.log('phone after the back arrow:', await page.textContent('#phoneCap'));
    await page.click('#phoneScreen');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, 'review-big.png') });
    await page.keyboard.press('Escape');
    console.log('big view closed:', await page.locator('#shotView').isHidden());
    await page.setViewportSize({ width: 1440, height: 2500 });
    await page.locator('#resultBlock').screenshot({ path: path.join(outDir, 'review-table.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('#btnCommit');
    await page.waitForFunction(() => document.querySelector('#tab-map').classList.contains('active'));
  }

  // 3) map view + export
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(outDir, 'app-map.png') });
  if (process.env.SHOW_ALL) await page.click('#daysAll').catch(() => {});
  // UNTICK=YYYY-MM-DD: take that day off the map
  if (process.env.UNTICK) await page.locator('#legend label.day', { hasText: process.env.UNTICK.split('-').reverse().join('.') }).locator('input').uncheck();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(outDir, 'app-map-lines.png') });
  const exportAs = async (mode, labels, frame, file) => {
    await page.click(`.seg button[data-mode="${mode}"]`);
    await page.setChecked('#showLabels', labels);
    await page.setChecked('#showShot', frame !== 'detail');
    await page.waitForTimeout(800);
    await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
    await page.click('#btnCopy');
    await page.waitForFunction(() => /Zwischenablage/.test(document.querySelector('#toast').textContent), null, { timeout: 60000 });
    console.log(`export ${file}:`, await page.textContent('#toast'));
    fs.renameSync(path.join(outDir, 'Karte-mit-Hausnummern.jpg'), path.join(outDir, file));
  };
  await exportAs('lines', false, 'screenshot', 'Karte-Linien-Screenshot.jpg');
  await exportAs('lines', false, 'surroundings', 'Karte-Linien.jpg');
  await exportAs('lines', true, 'surroundings', 'Karte-Linien-Hausnummern.jpg');
  await exportAs('points', true, 'surroundings', 'Karte-Punkte-Hausnummern.jpg');
  await exportAs('lines', true, 'detail', 'Karte-Detail-Hausnummern.jpg');
  await page.click('.seg button[data-mode="lines"]');

  // correcting mistakes: draw a forgotten street by hand, select a visit and delete it
  if (process.env.DRAW_FROM && process.env.DRAW_TO) {
    const box = await page.locator('#map').boundingBox();
    const at = async (ll) => { const [x, y] = await page.evaluate(([lon, lat]) => window.__fmScreenOf(lon, lat), ll); return [box.x + x, box.y + y]; };
    await page.click('#btnDraw');
    await page.waitForTimeout(3000); // street geometry of the area
    for (const ll of [process.env.DRAW_FROM, process.env.DRAW_TO]) {
      const [x, y] = await at(ll.split(',').map(Number));
      await page.mouse.click(x, y);
      await page.waitForTimeout(200);
    }
    await page.screenshot({ path: path.join(outDir, 'app-drawing.png') });
    await page.click('#btnDrawDone');
    await page.waitForTimeout(800);
    console.log('drawing:', db.drawings.length, 'line(s),', db.drawings[0]?.coords.length, 'points');
    const before = db.visits.length;
    const v = db.visits.find((x) => x.date === (process.env.MSG_DATE || '2026-11-19'));
    const [x, y] = await at([v.lon, v.lat]);
    await page.mouse.click(x, y);
    await page.waitForSelector('#selCard:not([hidden])');
    await page.screenshot({ path: path.join(outDir, 'app-selected.png') });
    await page.click('#selCard .danger-solid');
    await page.waitForTimeout(600);
    console.log('delete via map:', before, '->', db.visits.length, `(${v.label})`);
    await page.screenshot({ path: path.join(outDir, 'app-after-edit.png') });
  }

  await page.click('#btnSave');
  await page.waitForFunction(() => /Gespeichert/.test(document.querySelector('#toast').textContent), null, { timeout: 60000 });
  console.log('export:', await page.textContent('#toast'));
  console.log('visits stored:', db.visits.length);
  const backup = {
    app: 'FundraisingKnecht', version: 1, exportedAt: new Date().toISOString(), settings: db.settings,
    maps: db.maps.map((m) => ({ ...m, image: db.files.get(m.file).buf.toString('base64') })),
    visits: db.visits,
  };
  fs.writeFileSync(path.join(outDir, 'FundraisingKnecht-Sicherung.json'), JSON.stringify(backup));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
