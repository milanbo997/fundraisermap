// The evening flow from end to end, as a person would do it on a phone: sign in, add the area, pick the
// chat screenshots, wait, look at the result, share. The real window (desktop renderer in a headless
// browser), the real address service and real basemap.at tiles; only the language model is replaced by
// the checked transcriptions of test/fixtures.
//
//   NODE_USE_ENV_PROXY=1 node web/test/e2e/abend.mjs [folder for screenshots]
//
// The "leader's screenshot" is made here from the aerial photo of the fixture's area, and the "chat
// screenshots" are plain pictures: no real screenshot is needed and none is stored in the repository.
// Exit code 0: every check passed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/app.mjs';
import { createAuth } from '../../server/auth.mjs';
import { recordedReader } from '../../server/reader.mjs';
import { createRuns } from '../../server/runs.mjs';
import { createTeams } from '../../server/teams.mjs';
import { tile } from '../../server/window.mjs';
import { mergeMessages, resolveVisits } from '../../../src/core/addresses.mjs';
import { chatPage, DAY as CHAT_DAY } from './chat-attrappe.mjs';
import { toMerc, tileXY } from '../../../src/core/geo.mjs';

const require = createRequire(import.meta.url);
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const { chromium, devices } = require('playwright');
const { geocodeAll } = require('../../../src/main/geocode.cjs');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DAY = '2026-11-19';
const out = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-e2e-')));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-e2e-daten-'));
fs.mkdirSync(out, { recursive: true });
const tilesDir = path.join(os.tmpdir(), 'dorvo-e2e-kacheln'); // kept between runs
const results = [];
const check = (name, fn) => Promise.resolve().then(fn).then(
  (note) => { results.push([true, name, note || '']); console.log(`  gut     ${name}${note ? ` – ${note}` : ''}`); },
  (err) => { results.push([false, name, err.message]); console.log(`  FEHLER  ${name} – ${err.message.split('\n')[0]}`); });
const key = (street, number) => `${String(street || '').toLowerCase().replace(/[^a-zäöüß]/g, '')} ${String(number).toLowerCase()}`;

// ---- what the desktop app's logic makes of the fixture: the houses we expect
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/2026-11-19-messages.json'), 'utf8'));
const expectedRows = resolveVisits(mergeMessages(fixture.map((b) => b.map((m) => ({ ...m, day: DAY })))), { myName: 'Ich' }).filter((v) => v.street && v.number);
const geo = await geocodeAll(fetch, expectedRows.map((v) => ({ street: v.street, number: v.number })), {});
const found = geo.filter((g) => g?.ok);
assert.ok(found.length > 10, 'the address service answers');
const lons = found.map((g) => g.lon).sort((a, b) => a - b), lats = found.map((g) => g.lat).sort((a, b) => a - b);
const center = [lons[Math.floor(lons.length / 2)], lats[Math.floor(lats.length / 2)]];

// ---- the "leader's screenshot": aerial photo around the houses (zoom 17, 5 x 7 tiles, a phone's shape)
async function areaPicture() {
  const Z = 17, [fx, fy] = tileXY(toMerc(center), Z), x0 = Math.floor(fx) - 2, y0 = Math.floor(fy) - 3, W = 5, H = 7;
  const data = Buffer.alloc(W * 256 * H * 256 * 4, 255);
  for (let ty = 0; ty < H; ty++) for (let tx = 0; tx < W; tx++) {
    const t = await tile(tilesDir, 'ortho', String(Z), String(y0 + ty), String(x0 + tx));
    assert.equal(t.status, 200, 'basemap.at answers');
    const img = jpeg.decode(t.body, { useTArray: true });
    for (let y = 0; y < 256; y++) Buffer.from(img.data.buffer, img.data.byteOffset + y * 256 * 4, 256 * 4).copy(data, ((ty * 256 + y) * W * 256 + tx * 256) * 4);
  }
  return jpeg.encode({ data, width: W * 256, height: H * 256 }, 88).data;
}
const mapFile = path.join(work, `Karte-${DAY}.jpg`);
fs.writeFileSync(mapFile, await areaPicture());

// ---- the "chat screenshots": one plain picture per fixture batch; the reader answers with that batch
const byHash = new Map(), chatFiles = [];
fixture.forEach((batch, i) => {
  const png = new PNG({ width: 360, height: 780 });
  for (let p = 0; p < png.data.length; p += 4) png.data.set([236 - i * 9, 229, 221, 255], p);
  const bytes = PNG.sync.write(png);
  chatFiles.push(path.join(work, `chat-${i + 1}.png`));
  fs.writeFileSync(chatFiles.at(-1), bytes);
  byHash.set(crypto.createHash('sha1').update(bytes).digest('hex'), batch);
});

// ---- the server, as main.mjs starts it, with the recorded reader
let lastCode = null;
const log = [];
const auth = createAuth({ dir: work, teams: [{ id: 'team-wien', name: 'Team Wien', emails: ['teamleiter@example.org'] }], sendCode: async (_e, c) => { lastCode = c; } });
const teams = createTeams({ dir: work, onLog: (l) => log.push(l), locate: async () => ({ center, streets: 5 }) });
// DELAY=<ms> per picture: as slow as the language model (for the interruption check the run must take a moment)
const runs = createRuns({ dir: work, teams, reader: recordedReader(byHash, { delayMs: 1500 }), onLog: (l) => log.push(l) });
const server = createApp({ auth, runs, teams, dataDir: work, secure: false, onLog: (l) => log.push(l) });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const store = teams.get('team-wien').store;

const browser = await chromium.launch();
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
// what the share sheet would receive
const SHARE_SPY = () => { window.__shared = []; navigator.canShare = (d) => !!d?.files?.length; navigator.share = async (d) => { window.__shared.push({ keys: Object.keys(d), files: d.files.map((f) => ({ name: f.name, type: f.type, size: f.size })) }); }; };

console.log(`Abendablauf am Handy (Bilder in ${out})`);
const phone = await browser.newContext({ ...devices['Pixel 7'] });
await phone.addInitScript(SHARE_SPY);
let page = await phone.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
let runId = null, seconds = null;

await check('Anmelden mit Code', async () => {
  await page.goto(`${base}/?tag=${DAY}`);
  await page.fill('#email', 'teamleiter@example.org');
  await page.screenshot({ path: path.join(out, '1-anmelden.png') });
  await page.getByRole('button', { name: 'Code schicken' }).click();
  await page.fill('#code', lastCode);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await page.getByText('Noch kein Gebiet').waitFor();
  await page.screenshot({ path: path.join(out, '2-start-ohne-gebiet.png') });
});

await check('Gebiet wählen, Screenshots wählen, Lauf startet', async () => {
  await page.getByLabel('Gebiet hinzufügen').setInputFiles(mapFile);
  await page.getByText('Neues Gebiet gewählt').waitFor();
  await page.screenshot({ path: path.join(out, '3-gebiet-gewaehlt.png') });
  const t0 = Date.now();
  await page.getByLabel('Tag auswerten').setInputFiles(chatFiles);
  await page.waitForURL(/\/lauf\/[a-f0-9]{32}$/);
  runId = page.url().split('/').pop();
  page.__t0 = t0;
  await page.getByText('Wird ausgewertet').waitFor();
  assert.ok(await noSideScroll(page));
});

await check('Unterbrechung: Seite schließen, neu öffnen, der Lauf läuft weiter', async () => {
  const t0 = page.__t0;
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(out, '4-laeuft.png') });
  await page.close(); // the phone froze the page, or the person went to WhatsApp
  await new Promise((r) => setTimeout(r, 3000));
  page = await phone.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${base}/lauf/${runId}`);
  await page.getByRole('button', { name: 'Zur Startseite' }).waitFor({ timeout: 240000 });
  seconds = (Date.now() - t0) / 1000;
  if (process.env.DEBUG) console.log('   [seite]', (await page.innerText('#view')).replace(/\n+/g, ' | ').slice(0, 300), '| log:', log.join(' / '));
  await page.getByRole('heading', { name: /Tageskarte 19\.11\.2026/ }).waitFor();
  await page.waitForFunction(() => document.querySelector('img.result')?.complete);
  await page.screenshot({ path: path.join(out, '5-fertig.png') });
  await page.screenshot({ path: path.join(out, '5-fertig-ganze-seite.png'), fullPage: true });
  // asking for the start once more enters nothing twice
  const n = store.data.visits.length;
  const res = await page.evaluate((id) => fetch(`/api/laeufe/${id}/start`, { method: 'POST' }).then((r) => r.status), runId);
  assert.equal(res, 202);
  assert.equal(store.data.visits.length, n);
  return `fertig nach ${seconds.toFixed(0)} s (davon 4 × 1,5 s gespielte Lesezeit und 3 s Pause)`;
});

await check('Karte eingepasst wie erwartet', () => {
  const m = store.data.maps.find((x) => x.affine);
  assert.ok(m, 'placed');
  // the picture's middle must lie on the middle of the tiles it was made from
  const [a, b, c, d, e, f] = m.affine, cx = m.width / 2, cy = m.height / 2;
  const got = [a * cx + b * cy + c, d * cx + e * cy + f];
  const Z = 17, [fx, fy] = tileXY(toMerc(center), Z), res = 40075016.686 / 256 / 2 ** Z;
  const want = [(Math.floor(fx) - 2 + 2.5) * 256 * res - 20037508.343, 20037508.343 - (Math.floor(fy) - 3 + 3.5) * 256 * res];
  const off = Math.hypot(got[0] - want[0], got[1] - want[1]) * Math.cos((center[1] * Math.PI) / 180);
  assert.ok(off <= 40, `${off.toFixed(0)} m daneben`);
  return `${off.toFixed(1)} m daneben (${m.georefMethod})`;
});

await check('Adressen wie die Logik der Desktop-App', () => {
  const have = new Set(store.data.visits.map((v) => key(v.street, v.number)));
  const want = expectedRows.map((v, i) => ({ v, g: geo[i] })).filter(({ g }) => g?.ok);
  const missing = want.filter(({ v, g }) => !have.has(key(g.street, g.exact ? g.number : v.number)) && !have.has(key(v.street, v.number)));
  // houses far outside the area are left out on purpose (the evening report enters only what lies in or near it)
  const far = missing.filter(({ g }) => Math.hypot((g.lon - center[0]) * 74.4, (g.lat - center[1]) * 111.2) > 1.5);
  assert.deepEqual(missing.filter((m) => !far.includes(m)).map(({ v }) => `${v.street} ${v.number}`), []);
  return `${store.data.visits.length} Häuser eingetragen, ${want.length} erwartet, ${far.length} weit außerhalb ausgelassen, ${store.data.visits.filter((v) => v.status === 'unsicher').length} als unsicher markiert`;
});

await check('Gespeichert sind nur Haus und Tag; Screenshots sind gelöscht', () => {
  for (const v of store.data.visits) assert.deepEqual(Object.keys(v).sort(), ['date', 'id', 'label', 'lat', 'lon', 'number', 'status', 'street']);
  assert.equal(fs.existsSync(path.join(work, 'runs', runId)), false);
  // every text file the server wrote, the caches included: no sender's name, no message text, no time of day
  const names = [...new Set(fixture.flat().flatMap((m) => [m.sender, m.quote?.sender]).filter((s) => s && s.length > 3 && s !== 'Teamleiter'))];
  const texts = [...new Set(fixture.flat().map((m) => m.text).filter((x) => x && x.split(' ').length > 3))]; // chatter, not bare addresses
  const files = fs.readdirSync(work, { recursive: true }).map((f) => path.join(work, f)).filter((f) => fs.statSync(f).isFile() && /\.(json|log|txt)$/.test(f));
  assert.ok(files.length >= 3 && names.length >= 3 && texts.length >= 3, 'the check looks at something');
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    for (const n of names) assert.equal(new RegExp(`\\b${n}\\b`).test(content), false, `Name in ${path.basename(f)}`);
    for (const x of texts) assert.equal(content.includes(x), false, `Nachrichtentext in ${path.basename(f)}`);
    if (path.basename(f) === 'data.json') assert.equal(/"(time|person|text|note)"/.test(content), false, 'Uhrzeit, Person, Text oder Notiz in data.json');
  }
  assert.deepEqual(log.filter((l) => names.some((n) => l.includes(n)) || texts.some((x) => l.includes(x))), [], 'nothing of it in the log');
  return `${files.length} Dateien durchsucht nach ${names.length} Namen und ${texts.length} Nachrichtentexten`;
});

await check('Teilen übergibt nur die Bilddatei; Speichern geht ohne Teilen', async () => {
  await page.getByRole('button', { name: 'In WhatsApp teilen' }).click();
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared.length, 1);
  assert.deepEqual(shared[0].keys, ['files'], 'no text beside the picture');
  assert.deepEqual([shared[0].files.length, shared[0].files[0].type, shared[0].files[0].name], [1, 'image/jpeg', `Dorvomap-${DAY}.jpg`]);
  const res = await page.request.get(`${base}/api/laeufe/${runId}/bild?speichern`);
  assert.match(res.headers()['content-disposition'], /attachment/);
  const img = jpeg.decode(await res.body(), { useTArray: true, maxMemoryUsageInMB: 1024 });
  assert.ok(img.width >= 800 && img.height >= 800, `${img.width} × ${img.height}`);
  fs.writeFileSync(path.join(out, `Tageskarte-${DAY}.jpg`), await res.body());
  return `${img.width} × ${img.height} Punkte, ${Math.round(shared[0].files[0].size / 1024)} kB`;
});

await check('Unsicheres Haus entfernen zeichnet das Bild neu', async () => {
  const before = store.data.visits.length;
  const buttons = page.getByRole('button', { name: 'Entfernen' });
  if (!(await buttons.count())) return 'kein unsicheres Haus in diesem Testfall';
  await buttons.first().click();
  await page.waitForFunction((n) => document.querySelector('.facts b')?.textContent === String(n), before - 1, { timeout: 60000 });
  assert.equal(store.data.visits.length, before - 1);
  return `${before} → ${before - 1} Häuser`;
});

await check('Langer Screenshot wird zerlegt, nicht verkleinert', async () => {
  const tall = new PNG({ width: 400, height: 4000 });
  tall.data.fill(200);
  const parts = await teams.get('team-wien').withWindow((w) => w.chatParts({ bytes: PNG.sync.write(tall), type: 'image/png' }));
  assert.ok(parts.length >= 5, `${parts.length} Stücke`);
  for (const p of parts) { const d = jpeg.decode(Buffer.from(p.base64, 'base64'), { useTArray: true }); assert.equal(d.width, 400, 'full width, not shrunk'); assert.ok(d.height <= 2000); }
  return `${parts.length} Stücke in voller Breite`;
});

await check('Falsche Datei wird verständlich abgelehnt', async () => {
  await page.getByRole('button', { name: 'Zur Startseite' }).click();
  await page.getByText(/Gebiet vom 19\.11\.2026/).waitFor();
  await page.screenshot({ path: path.join(out, '6-start-mit-gebiet.png') });
  const pdf = path.join(work, 'falsch.png');
  fs.writeFileSync(pdf, '%PDF-1.7 kein Bild');
  await page.getByLabel('Tag auswerten').setInputFiles(pdf);
  await page.getByText(/kein Bild, das die App lesen kann/).waitFor();
  await page.screenshot({ path: path.join(out, '7-falsche-datei.png') });
});

await check('Namen werden am Gerät überdeckt, bevor das Bild hochgeladen wird', async () => {
  // a chat screenshot with (made-up) names on it
  const shotCtx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 3 });
  const shotPage = await shotCtx.newPage();
  await shotPage.setContent(chatPage('light', true, CHAT_DAY));
  const original = await shotPage.screenshot({ fullPage: true });
  const nameBox = await shotPage.$eval('[data-kind="name"]', (e) => { const r = e.getBoundingClientRect(); return { x: Math.round((r.left + 4) * 3), y: Math.round((r.top + r.height / 2) * 3), w: Math.round((r.width - 8) * 3) }; });
  await shotCtx.close();
  const file = path.join(work, 'chat-mit-namen.png');
  fs.writeFileSync(file, original);

  await page.goto(`${base}/?tag=${DAY}`);
  let sent = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && /\/bilder\?art=chat/.test(r.url())) sent++; });
  await page.getByLabel('Tag auswerten').setInputFiles(file);
  await page.getByRole('heading', { name: 'Namen sind überdeckt' }).waitFor();
  assert.equal(sent, 0, 'nothing is sent before the person has seen the covered pictures');
  assert.equal(await page.locator('.preview img').count(), 1);
  assert.ok(await noSideScroll(page));
  await page.screenshot({ path: path.join(out, '9-namen-ueberdeckt.png') });
  await page.locator('.preview img').first().click();
  await page.screenshot({ path: path.join(out, '9-namen-ueberdeckt-gross.png') });
  await page.getByRole('button', { name: 'Auswerten' }).click();
  await page.waitForURL(/\/lauf\/[a-f0-9]{32}$/);
  assert.equal(sent, 1);
  // what arrived at the server (the recorded reader does not know this picture, so it stays for another try)
  await page.getByRole('button', { name: 'Zur Startseite' }).waitFor({ timeout: 120000 });
  const arrived = fs.readFileSync(path.join(work, 'runs', page.url().split('/').pop(), '1.png'));
  const up = PNG.sync.read(arrived), orig = PNG.sync.read(original);
  assert.deepEqual([up.width, up.height], [orig.width, orig.height], 'same size, not shrunk');
  // along the middle of the first name: the letters are no longer what they were
  let differs = 0;
  for (let x = nameBox.x; x < nameBox.x + nameBox.w; x++) { const i = (nameBox.y * orig.width + x) * 4; if (Math.abs(up.data[i] - orig.data[i]) + Math.abs(up.data[i + 1] - orig.data[i + 1]) + Math.abs(up.data[i + 2] - orig.data[i + 2]) > 30) differs++; }
  assert.ok(differs > nameBox.w * 0.05, 'the name line was changed');
  return `${Math.round(arrived.length / 1024)} kB als PNG angekommen, gleiche Größe wie das Original`;
});

// ---- the other sizes: the finished run and the start page, no sideways scrolling
const state = await phone.storageState();
for (const [name, opts] of [['iPhone', devices['iPhone 14']], ['Tablet', devices['iPad Mini']], ['Tablet-quer', devices['Galaxy Tab S9 landscape']], ['PC', { viewport: { width: 1280, height: 800 } }]]) {
  await check(`${name}: Startseite und Ergebnis ohne seitliches Scrollen`, async () => {
    // Chromium with the device's size and touch: Safari itself is not installed here
    const { defaultBrowserType: _b, ...device } = opts;
    const ctx = await browser.newContext({ ...device, storageState: state });
    const p = await ctx.newPage();
    await p.goto(base);
    await p.getByText(/Gebiet vom/).waitFor();
    assert.ok(await noSideScroll(p), 'start');
    await p.screenshot({ path: path.join(out, `8-${name}-start.png`) });
    await p.goto(`${base}/lauf/${runId}`);
    await p.getByRole('button', { name: 'Zur Startseite' }).waitFor();
    await p.waitForFunction(() => document.querySelector('img.result')?.complete);
    assert.ok(await noSideScroll(p), 'result');
    assert.ok(await p.getByRole('button', { name: 'Abmelden' }).isVisible(), 'sign-out is reachable');
    if (name !== 'iPhone') { const list = await p.locator('.two > div').first().boundingBox(), pic = await p.locator('img.result').boundingBox(); assert.ok(pic.x > list.x + list.width - 1, 'list and map side by side'); }
    for (const b of await p.locator('.btn, .pick').all()) { const box = await b.boundingBox(); assert.ok(box.height >= 44 && box.width >= 44, `Knopf ${Math.round(box.width)} × ${Math.round(box.height)}`); }
    await p.screenshot({ path: path.join(out, `8-${name}-ergebnis.png`) });
    await ctx.close();
  });
}

await check('Keine Fehler in der Seite', () => assert.deepEqual(pageErrors, []));

await browser.close();
await teams.closeAll();
server.close();
fs.rmSync(work, { recursive: true, force: true });
const bad = results.filter(([ok]) => !ok).length;
console.log(bad ? `${bad} von ${results.length} Prüfungen fehlgeschlagen.` : `Alle ${results.length} Prüfungen bestanden.`);
process.exit(bad ? 1 : 0);
