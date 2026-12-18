// Covering the names on chat screenshots (web/public/namen.mjs), checked on chat pictures built here:
// a page that looks like a messenger's group chat is photographed in a headless browser, so the test
// knows exactly where every name, phone number, profile picture, message text and time is.
//
//   node web/test/e2e/namen.mjs [folder for the pictures]
//
// Checked for each look (light, dark, with and without profile pictures, two phone sizes):
//   - every name line, quoted name, phone number, profile picture and the header is covered,
//   - no message text, time or date line is changed by a single pixel,
//   - the same sender gets the same stand-in in every picture, different senders different ones.
// These are imitations. How well it works on real screenshots must be looked at on real phones
// (the app shows the covered pictures before anything is sent).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE = fs.readFileSync(path.join(HERE, '..', '..', 'public', 'namen.mjs'), 'utf8');
const out = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-namen-')));
fs.mkdirSync(out, { recursive: true });

import { chatPage, DAY, LATER } from './chat-attrappe.mjs';

const results = [];
const check = (name, fn) => Promise.resolve().then(fn).then(
  (note) => { results.push(true); console.log(`  gut     ${name}${note ? ` – ${note}` : ''}`); },
  (err) => { results.push(false); console.log(`  FEHLER  ${name} – ${err.message.split('\n')[0]}`); });

// LCD=1 draws text with coloured fringes (as some computers do): grey text must still not count as coloured
const browser = await chromium.launch(process.env.LCD ? { args: ['--enable-lcd-text', '--disable-lcd-text=false', '--enable-font-antialiasing', '--force-device-scale-factor=1'] } : {});
const worker = await browser.newPage(); // here the module runs, as it does on the phone
await worker.route('https://dorvo.test/**', (r) => (r.request().url().endsWith('namen.mjs') ? r.fulfill({ body: MODULE, contentType: 'text/javascript' }) : r.fulfill({ body: '<!doctype html><canvas id="c"></canvas>', contentType: 'text/html' })));
await worker.goto('https://dorvo.test/');
await worker.evaluate(async () => { const m = await import('https://dorvo.test/namen.mjs'); window.namen = m; window.labelFor = m.standIns(); });

/** Photographs a chat, covers the names, and compares with what the page knows. */
async function run(label, { theme, avatars, viewport, messages, fresh = true, jpeg = 0 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 3 });
  const page = await ctx.newPage();
  await page.setContent(chatPage(theme, avatars, messages));
  const shot = await page.screenshot({ fullPage: true, ...(jpeg ? { type: 'jpeg', quality: jpeg } : {}) });
  // text that wraps gives one box per line
  const boxes = await page.$$eval('[data-kind]', (els) => els.flatMap((e) => [...(['link', 'text'].includes(e.dataset.kind) ? e.getClientRects() : [e.getBoundingClientRect()])].map((r) => ({ kind: e.dataset.kind, sender: e.dataset.sender || null, x0: r.left * 3, y0: r.top * 3, x1: r.right * 3, y1: r.bottom * 3 }))));
  await ctx.close();
  if (fresh) await worker.evaluate(() => { window.labelFor = window.namen.standIns(); });
  const res = await worker.evaluate(async ({ b64, boxes }) => {
    const img = new Image();
    await new Promise((ok) => { img.onload = ok; img.src = `data:image/${b64.startsWith('/9j/') ? 'jpeg' : 'png'};base64,${b64}`; });
    const c = document.querySelector('#c'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx2 = c.getContext('2d', { willReadFrequently: true });
    ctx2.drawImage(img, 0, 0);
    const before = ctx2.getImageData(0, 0, c.width, c.height).data.slice();
    const t0 = performance.now();
    const { covered, people, found } = window.namen.coverNames(c, window.labelFor);
    const ms = Math.round(performance.now() - t0);
    const after = ctx2.getImageData(0, 0, c.width, c.height).data;
    const W = c.width;
    const rects = [...found.names, ...found.inline, { x0: 0, y0: 0, x1: W, y1: found.header }, { x0: 0, y0: found.header, x1: found.gutter, y1: c.height }];
    const out = boxes.map((b) => {
      const x0 = Math.ceil(b.x0), y0 = Math.ceil(b.y0), x1 = Math.floor(b.x1), y1 = Math.floor(b.y1);
      // for text: only the letters count (what differs from the background in the box's corner), not the empty line box
      const lettersOnly = ['name', 'quotename', 'phone', 'link'].includes(b.kind);
      const k = (y0 * W + x0) * 4, bg = [before[k], before[k + 1], before[k + 2]];
      let changed = 0, inside = 0, n = 0, all = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        all++;
        const i = (y * W + x) * 4;
        if (before[i] !== after[i] || before[i + 1] !== after[i + 1] || before[i + 2] !== after[i + 2]) changed++;
        if (lettersOnly && Math.abs(before[i] - bg[0]) + Math.abs(before[i + 1] - bg[1]) + Math.abs(before[i + 2] - bg[2]) < 24) continue;
        n++;
        if (rects.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1)) inside++;
      }
      // which stand-in was written over this name
      const hit = found.names.find((r) => (b.x0 + b.x1) / 2 >= r.x0 && (b.x0 + b.x1) / 2 < r.x1 && (b.y0 + b.y1) / 2 >= r.y0 && (b.y0 + b.y1) / 2 < r.y1);
      return { ...b, changed: changed / all, inside: n ? inside / n : 1, label: hit ? window.labelFor(hit.colour) : null };
    });
    return { out, covered, people, ms, png: c.toDataURL('image/png').split(',')[1], size: [c.width, c.height] };
  }, { b64: shot.toString('base64'), boxes });
  fs.writeFileSync(path.join(out, `${label}-vorher.${jpeg ? 'jpg' : 'png'}`), shot);
  fs.writeFileSync(path.join(out, `${label}-nachher.png`), Buffer.from(res.png, 'base64'));
  return res;
}

function expectCovered(res, letters = 0.995) {
  for (const b of res.out) {
    if (['name', 'quotename', 'phone', 'link', 'avatar', 'header'].includes(b.kind)) assert.ok(b.inside >= (b.kind === 'avatar' || b.kind === 'header' ? 0.97 : letters), `${b.kind}${b.sender ? ` (${b.sender})` : ''} nur zu ${Math.round(b.inside * 100)} % überdeckt`);
    if (['text', 'time', 'date', 'sign'].includes(b.kind)) assert.equal(b.changed, 0, `${b.kind} wurde verändert (${(b.changed * 100).toFixed(1)} % der Punkte, bei x ${Math.round(b.x0)} y ${Math.round(b.y0)})`);
  }
  const bySender = new Map();
  for (const b of res.out.filter((x) => x.kind === 'name' || x.kind === 'quotename')) {
    assert.ok(b.label, `kein Ersatzname für ${b.sender}`);
    if (bySender.has(b.sender)) assert.equal(b.label, bySender.get(b.sender), `${b.sender} hat zwei Ersatznamen`);
    bySender.set(b.sender, b.label);
  }
  assert.equal(new Set(bySender.values()).size, bySender.size, 'zwei Personen teilen sich einen Ersatznamen');
  return bySender;
}

console.log(`Namen überdecken (Bilder in ${out})`);
const ANDROID = { width: 360, height: 780 }, IPHONE = { width: 390, height: 844 };
for (const [label, opts] of [
  ['hell-mit-bildern', { theme: 'light', avatars: true, viewport: ANDROID }],
  ['hell-ohne-bilder', { theme: 'light', avatars: false, viewport: IPHONE }],
  ['dunkel-mit-bildern', { theme: 'dark', avatars: true, viewport: IPHONE }],
  ['dunkel-ohne-bilder', { theme: 'dark', avatars: false, viewport: ANDROID }],
]) {
  await check(`${label}: Namen, Nummern, Bilder und Kopfzeile überdeckt; Texte und Zeiten unberührt`, async () => {
    const res = await run(label, { ...opts, messages: DAY });
    const people = expectCovered(res);
    return `${res.size.join(' × ')}, ${people.size} Personen, ${res.ms} ms`;
  });
}

for (const [label, opts] of [['jpeg-hell', { theme: 'light', avatars: true, viewport: ANDROID, jpeg: 75 }], ['jpeg-dunkel', { theme: 'dark', avatars: false, viewport: IPHONE, jpeg: 75 }]]) {
  await check(`${label}: auch bei einem weitergeleiteten, komprimierten Bild (JPEG)`, async () => {
    const res = await run(label, { ...opts, messages: DAY });
    return `${expectCovered(res, 0.98).size} Personen`; // compression leaves faint halos beside the letters
  });
}

await check('Dieselbe Person heißt im nächsten Bild gleich', async () => {
  const a = expectCovered(await run('folge-1', { theme: 'light', avatars: true, viewport: ANDROID, messages: DAY }));
  const b = expectCovered(await run('folge-2', { theme: 'light', avatars: true, viewport: ANDROID, messages: LATER, fresh: false }));
  for (const [sender, label] of b) assert.equal(label, a.get(sender), sender);
});

await check('Langer, gescrollter Screenshot', async () => {
  const res = await run('lang', { theme: 'dark', avatars: true, viewport: ANDROID, messages: [...DAY, ...LATER, ...DAY.slice(1), ...LATER, ...DAY.slice(1)] });
  expectCovered(res);
  return `${res.size.join(' × ')}, ${res.ms} ms`;
});

await check('Foto eines Hausnummernschilds bleibt unberührt (groß, klein, quer)', async () => {
  const res = await worker.evaluate(() => {
    const out = [];
    for (const [W, H, signW] of [[3000, 4000, 900], [3000, 4000, 350], [4000, 3000, 500], [1200, 1600, 160]]) {
      const c = document.querySelector('#c'); c.width = W; c.height = H;
      const x = c.getContext('2d', { willReadFrequently: true });
      const img = x.createImageData(W, H);
      for (let i = 0; i < img.data.length; i += 4) { const v = 150 + ((i * 2654435761) >>> 26); img.data[i] = v; img.data[i + 1] = v - 10; img.data[i + 2] = v - 30; img.data[i + 3] = 255; }
      x.putImageData(img, 0, 0);
      const sh = Math.round(signW * 0.32), sx = Math.round(W * 0.3), sy = Math.round(H * 0.4);
      x.fillStyle = 'rgb(28,62,140)'; x.fillRect(sx, sy, signW, sh);
      x.fillStyle = '#fff'; x.font = `bold ${Math.round(sh * 0.42)}px sans-serif`; x.textBaseline = 'middle';
      x.fillText('Schelleing. 31', sx + sh * 0.2, sy + sh / 2);
      const before = x.getImageData(0, 0, W, H).data.slice();
      const r = window.namen.coverNames(c, window.namen.standIns());
      const after = x.getImageData(0, 0, W, H).data;
      let changed = 0; for (let i = 0; i < before.length; i += 4) if (before[i] !== after[i]) changed++;
      out.push({ size: `${W}×${H}`, covered: r.covered, changed });
    }
    return out;
  });
  for (const r of res) assert.deepEqual([r.covered, r.changed], [0, 0], r.size);
  return `${res.length} Fotos, nichts verändert`;
});

await check('Ein Bild ohne Chat bleibt, wie es ist', async () => {
  const res = await worker.evaluate(() => {
    const c = document.querySelector('#c'); c.width = 360; c.height = 780;
    const ctx = c.getContext('2d'); ctx.fillStyle = 'rgb(236,229,221)'; ctx.fillRect(0, 0, 360, 780);
    return window.namen.coverNames(c, window.namen.standIns()).covered;
  });
  assert.equal(res, 0);
});

await browser.close();
const bad = results.filter((ok) => !ok).length;
console.log(bad ? `${bad} von ${results.length} Prüfungen fehlgeschlagen.` : `Alle ${results.length} Prüfungen bestanden.`);
process.exit(bad ? 1 : 0);
