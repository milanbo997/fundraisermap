import { mergeMessages, resolveVisits, dayFromLabel, normalizeText } from '../core/addresses.mjs';
import { toMerc, toLonLat, georeference } from '../core/geo.mjs';
import { TileCache, drawScene, toScreen, toMap, sceneExtent, viewForExtent, renderExport, dayColorMap, fmtDate } from './render.mjs';
import { guessCrop, autoGeoref, mapCenter } from './georef.mjs';
import { streetSegments, streetKey } from '../core/streets.mjs';

const fm = window.fm;
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) n.append(kid);
  return n;
};
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in local time

let state;
const images = new Map(); // map id -> HTMLImageElement
const ui = {
  selectedMapId: null,
  dayFilter: 'all',
  labels: false,
  hoverId: null,
  shots: [], // { dataUrl, error }
  rows: null, // extracted visits for review
  mode: 'lines', // 'lines' = red lines along the street, 'points'
  geometry: new Map(), // streetKey -> centre lines (lon/lat)
  seg: { segments: [], unmatched: [] },
};

// ---------------------------------------------------------------- toast
let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 7000 : 3500);
}

// ---------------------------------------------------------------- tabs
function showTab(name) {
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === `tab-${name}`));
  ui.tab = name;
  if (name === 'map') resizeMap();
}
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------------------------------------------------------------- helpers
const mapUrl = (m) => `${state.assetBase}maps/${m.file}`;

function loadMapImage(m) {
  if (images.has(m.id)) return images.get(m.id).ready;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.ready = new Promise((resolve, reject) => {
    img.onload = () => { resolve(img); redraw(); };
    img.onerror = reject;
  });
  img.src = mapUrl(m);
  images.set(m.id, img);
  return img.ready;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bild konnte nicht gelesen werden'));
    img.src = src;
  });
}

/** Downscale big screenshots before sending them to Claude (long edge max 2000 px, JPEG). */
async function shrinkForApi(dataUrl) {
  const img = await loadImg(dataUrl);
  const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && dataUrl.length < 4_500_000) return dataUrl;
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale);
  c.height = Math.round(img.naturalHeight * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.9);
}

function visibleVisits() {
  const all = state.visits.filter((v) => Number.isFinite(v.lon));
  if (ui.dayFilter === 'all') return all;
  if (ui.dayFilter.startsWith('last')) {
    const days = Number(ui.dayFilter.slice(4));
    const from = new Date();
    from.setDate(from.getDate() - days + 1);
    const iso = from.toLocaleDateString('sv-SE');
    return all.filter((v) => v.date >= iso);
  }
  return all.filter((v) => v.date === ui.dayFilter);
}

function selectedMap() {
  return state.maps.find((m) => m.id === ui.selectedMapId) || null;
}

function shownMaps() {
  const m = selectedMap();
  return m && m.affine ? [{ ...m, img: images.get(m.id) }] : [];
}

// ---------------------------------------------------------------- map view
const canvas = $('#map');
const ctx = canvas.getContext('2d');
const tiles = new TileCache('', 'ortho', () => redraw());
let view = { cx: 0, cy: 0, res: 1.2, w: 800, h: 600 };
let raf = 0;

let viewReady = false;
function redraw() {
  if (raf || !state || !viewReady) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawScene(ctx, view, {
      tiles, maps: shownMaps(), visits: visibleVisits(), labels: ui.labels, highlightId: ui.hoverId,
      mode: ui.mode, segments: ui.seg.segments, unmatched: ui.seg.unmatched,
    });
  });
}

function resizeMap() {
  const r = canvas.getBoundingClientRect();
  if (!r.width) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  view = { ...view, w: r.width, h: r.height };
  redraw();
}
new ResizeObserver(resizeMap).observe(canvas);

function fitAll() {
  const ext = sceneExtent(shownMaps(), visibleVisits(), 40);
  if (ext) view = viewForExtent(ext, view.w, view.h);
  redraw();
}
$('#btnFit').addEventListener('click', fitAll);

let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
  canvas.setPointerCapture(e.pointerId);
  canvas.classList.add('drag');
});
canvas.addEventListener('pointermove', (e) => {
  if (drag) {
    view = { ...view, cx: drag.cx - (e.clientX - drag.x) * view.res, cy: drag.cy + (e.clientY - drag.y) * view.res };
    redraw();
    return;
  }
  hover(e);
});
canvas.addEventListener('pointerup', () => { drag = null; canvas.classList.remove('drag'); });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  const p = [e.clientX - r.left, e.clientY - r.top];
  const before = toMap(view, p);
  const res = Math.min(40, Math.max(0.12, view.res * Math.exp(e.deltaY * 0.0015)));
  view = { ...view, res };
  const after = toMap(view, p);
  view = { ...view, cx: view.cx + before[0] - after[0], cy: view.cy + before[1] - after[1] };
  redraw();
}, { passive: false });

function hover(e) {
  const r = canvas.getBoundingClientRect();
  const p = [e.clientX - r.left, e.clientY - r.top];
  let best = null, bestD = 12;
  for (const v of visibleVisits()) {
    const s = toScreen(view, toMerc([v.lon, v.lat]));
    const d = Math.hypot(s[0] - p[0], s[1] - p[1]);
    if (d < bestD) { best = v; bestD = d; }
  }
  const tip = $('#tooltip');
  const id = best?.id || null;
  if (id !== ui.hoverId) { ui.hoverId = id; redraw(); }
  if (!best) { tip.hidden = true; return; }
  tip.hidden = false;
  tip.innerHTML = '';
  tip.append(
    el('b', {}, best.label), el('br'),
    `${fmtDate(best.date)} · ${best.time || ''} · ${best.person || ''}`,
    best.note ? el('div', { class: 'status warn' }, best.note) : null,
  );
  tip.style.left = `${p[0] + 14}px`;
  tip.style.top = `${p[1] + 14}px`;
}

// ---------------------------------------------------------------- sidebar: maps
function renderMapList() {
  const list = $('#mapList');
  list.innerHTML = '';
  const maps = [...state.maps].sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const m of maps) {
    list.append(el('li', { class: m.id === ui.selectedMapId ? 'sel' : '', onclick: () => selectMap(m.id) },
      el('img', { src: mapUrl(m), alt: '' }),
      el('div', { class: 'meta' },
        el('span', {}, fmtDate(m.date)),
        el('span', { class: `chip ${m.affine ? 'ok' : 'warn'}` }, m.affine ? 'eingepasst' : 'nicht eingepasst')),
    ));
  }
  if (!maps.length) list.append(el('li', { class: 'hint' }, 'Noch keine Karte.'));
}

function renderMapPanel() {
  const m = selectedMap();
  $('#mapPanel').hidden = !m;
  if (!m) return;
  $('#mapDate').value = m.date;
  const st = $('#georefStatus');
  if (m.affine) {
    st.className = 'status ok';
    st.textContent = m.georefMethod === 'manual'
      ? `Von Hand eingepasst (Abweichung ± ${m.rmsMeters?.toFixed(1)} m)`
      : 'Automatisch eingepasst ✓';
  } else {
    st.className = 'status warn';
    st.textContent = 'Noch nicht eingepasst.';
  }
  const [x0, y0, x1, y1] = m.crop;
  const set = (id, max, val) => { const i = $(id); i.max = max; i.value = val; };
  set('#cropTop', m.height / 2, y0);
  set('#cropBottom', m.height / 2, m.height - y1);
  set('#cropLeft', m.width / 2, x0);
  set('#cropRight', m.width / 2, m.width - x1);
  $('#opacity').value = m.opacity ?? 1;
}

async function selectMap(id) {
  ui.selectedMapId = id;
  renderMapList();
  renderMapPanel();
  const m = selectedMap();
  if (m) await loadMapImage(m);
  redraw();
}

async function addMapFromDataUrl(dataUrl) {
  const img = await loadImg(dataUrl);
  const crop = guessCrop(img);
  const m = await fm.addMap({ date: today(), dataUrl, width: img.naturalWidth, height: img.naturalHeight, crop });
  state.maps.push(m);
  await selectMap(m.id);
  toast('Karte hinzugefügt – wird eingepasst …');
  await runAutoGeoref();
}

$('#mapFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) await addMapFromDataUrl(await readFileAsDataUrl(f));
});

async function patchMap(patch) {
  const m = selectedMap();
  if (!m) return;
  const updated = await fm.updateMap(m.id, patch);
  Object.assign(m, updated);
  renderMapList();
  renderMapPanel();
  redraw();
}

$('#mapDate').addEventListener('change', (e) => patchMap({ date: e.target.value }));
$('#opacity').addEventListener('input', (e) => { const m = selectedMap(); if (m) { m.opacity = Number(e.target.value); redraw(); } });
$('#opacity').addEventListener('change', (e) => patchMap({ opacity: Number(e.target.value) }));
for (const id of ['#cropTop', '#cropBottom', '#cropLeft', '#cropRight']) {
  const apply = () => {
    const m = selectedMap();
    if (!m) return null;
    m.crop = [Number($('#cropLeft').value), Number($('#cropTop').value), m.width - Number($('#cropRight').value), m.height - Number($('#cropBottom').value)];
    redraw();
    return m.crop;
  };
  $(id).addEventListener('input', apply);
  $(id).addEventListener('change', () => { const c = apply(); if (c) patchMap({ crop: c }); });
}

$('#btnDeleteMap').addEventListener('click', async () => {
  const m = selectedMap();
  if (!m || !confirm(`Karte vom ${fmtDate(m.date)} löschen? Die Besuche bleiben erhalten.`)) return;
  await fm.deleteMap(m.id);
  state.maps = state.maps.filter((x) => x.id !== m.id);
  ui.selectedMapId = state.maps.at(-1)?.id || null;
  renderMapList();
  renderMapPanel();
  redraw();
});

function searchCenter() {
  // Search around the current view; it starts at the last map / the visits.
  return toLonLat([view.cx, view.cy]);
}

async function runAutoGeoref() {
  const m = selectedMap();
  if (!m) return;
  const img = await loadMapImage(m);
  const st = $('#georefStatus');
  const btn = $('#btnAuto');
  btn.disabled = true;
  st.className = 'status';
  try {
    // Earlier placed screenshots look like the new one (same Google Maps style) -> try them first.
    const earlier = state.maps
      .filter((x) => x.id !== m.id && x.affine)
      .sort((a, b) => ((b.createdAt || b.date) > (a.createdAt || a.date) ? 1 : -1));
    const refs = [];
    for (const x of earlier.slice(0, 3)) {
      const refImg = await loadMapImage(x).catch(() => null);
      if (refImg) refs.push({ img: refImg, crop: x.crop, affine: x.affine });
    }
    const res = await autoGeoref({
      img, crop: m.crop, center: searchCenter(), assetBase: state.assetBase, refs,
      onProgress: (msg) => { st.textContent = msg; },
    });
    await patchMap({ affine: res.affine, rmsMeters: null, georefMethod: 'auto' });
    fitAll();
    toast(`Karte eingepasst (${res.inliers} übereinstimmende Punkte, über ${res.via}).`);
  } catch (err) {
    st.className = 'status bad';
    st.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}
$('#btnAuto').addEventListener('click', runAutoGeoref);

// ---------------------------------------------------------------- sidebar: filter, legend, export
function renderFilter() {
  const sel = $('#dayFilter');
  const dates = [...new Set(state.visits.map((v) => v.date))].sort().reverse();
  const opts = [['all', 'Alle Tage'], ['last7', 'Letzte 7 Tage'], ['last30', 'Letzte 30 Tage'], ...dates.map((d) => [d, `Nur ${fmtDate(d)}`])];
  if (!opts.some(([v]) => v === ui.dayFilter)) ui.dayFilter = 'all';
  sel.innerHTML = '';
  for (const [v, t] of opts) sel.append(el('option', { value: v, selected: v === ui.dayFilter }, t));
  renderLegend();
  refreshSegments();
}
$('#dayFilter').addEventListener('change', (e) => { ui.dayFilter = e.target.value; renderLegend(); refreshSegments(); });

/** Loads street centre lines for the shown visits and turns them into marked street sections. */
let segJob = 0;
async function refreshSegments() {
  const job = ++segJob;
  const visits = visibleVisits();
  if (ui.mode === 'lines') {
    const missing = [...new Set(visits.map((v) => v.street).filter((s) => s && !ui.geometry.has(streetKey(s))))];
    if (missing.length) {
      const got = await fm.streets(missing).catch(() => ({}));
      for (const s of missing) ui.geometry.set(streetKey(s), got[streetKey(s)] || []);
    }
  }
  if (job !== segJob) return;
  ui.seg = streetSegments(visits, ui.geometry);
  redraw();
}

$('#displayMode').addEventListener('change', async (e) => {
  ui.mode = e.target.value;
  renderLegend();
  await refreshSegments();
  state = await fm.setSettings({ displayMode: ui.mode });
});
$('#showLabels').addEventListener('change', (e) => { ui.labels = e.target.checked; redraw(); });

function renderLegend() {
  const visits = visibleVisits();
  const colors = dayColorMap(visits.map((v) => v.date));
  const box = $('#legend');
  box.innerHTML = '';
  for (const [date, color] of colors) {
    const n = visits.filter((v) => v.date === date).length;
    const dot = el('span', { class: ui.mode === 'lines' ? 'dash' : 'dot' });
    dot.style.background = color;
    box.append(el('div', {}, dot, `${fmtDate(date)} · ${n} Häuser`));
  }
  if (!colors.size) box.append(el('div', { class: 'hint' }, 'Keine Besuche im gewählten Zeitraum.'));
}

async function exportCanvas() {
  const maps = shownMaps();
  const visits = visibleVisits();
  if (!maps.length && !visits.length) throw new Error('Nichts zum Exportieren.');
  const newest = visits.map((v) => v.date).sort().at(-1) || selectedMap()?.date || today();
  const exportTiles = new TileCache(state.assetBase, 'ortho');
  const canvas = await renderExport({
    tiles: exportTiles, maps, visits, labels: ui.labels, title: `Besuchte Häuser · Stand ${fmtDate(newest)}`,
    mode: ui.mode, segments: ui.seg.segments, unmatched: ui.seg.unmatched,
  });
  // JPEG keeps the aerial photo at 1–2 MB instead of ~9 MB as PNG.
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.88), name: `Karte-${newest}.jpg` };
}

$('#btnCopy').addEventListener('click', async () => {
  try {
    const { dataUrl } = await exportCanvas();
    await fm.exportClipboard(dataUrl);
    toast('Bild in der Zwischenablage – in WhatsApp mit Strg+V einfügen.');
  } catch (err) { toast(err.message, true); }
});
$('#btnSave').addEventListener('click', async () => {
  try {
    const { dataUrl, name } = await exportCanvas();
    const r = await fm.exportSave(dataUrl, name);
    if (r.ok) toast(`Gespeichert: ${r.filePath}`);
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------- messages tab
function renderShots() {
  const box = $('#shots');
  box.innerHTML = '';
  ui.shots.forEach((s, i) => {
    box.append(el('div', { class: 'shot' },
      el('img', { src: s.dataUrl, alt: `Screenshot ${i + 1}` }),
      el('button', { title: 'Entfernen', onclick: () => { ui.shots.splice(i, 1); renderShots(); } }, '×'),
      s.error ? el('div', { class: 'err' }, s.error) : null,
    ));
  });
}

async function addShotFiles(files) {
  for (const f of files) if (f.type.startsWith('image/')) ui.shots.push({ dataUrl: await readFileAsDataUrl(f), error: null });
  renderShots();
}
$('#shotFiles').addEventListener('change', async (e) => { await addShotFiles([...e.target.files]); e.target.value = ''; });
$('#btnClearShots').addEventListener('click', () => { ui.shots = []; renderShots(); });
const dz = $('#dropzone');
dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('over'); addShotFiles([...e.dataTransfer.files]); });

document.addEventListener('paste', async (e) => {
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  if (ui.tab === 'msgs') await addShotFiles(files);
  else if (ui.tab === 'map') await addMapFromDataUrl(await readFileAsDataUrl(files[0]));
});

function statusOf(row) {
  if (!row.geo?.ok) return { cls: 'bad', text: row.street ? '✗ nicht gefunden' : '✗ Gasse unbekannt' };
  if (row.status === 'unsicher' || !row.geo.exact || row.geo.far) return { cls: 'warn', text: '⚠ prüfen' };
  return { cls: 'ok', text: '✓' };
}

function rowNote(row) {
  const notes = [];
  if (row.note) notes.push(row.note);
  if (row.geo?.ok && !row.geo.exact) notes.push(`Hausnummer nicht im Adressregister – Punkt bei ${row.geo.label} gesetzt`);
  else if (row.geo?.ok && row.geo.corrected) notes.push(`korrigiert zu ${row.geo.label}`);
  if (row.geo?.far) notes.push('liegt weit außerhalb des Einsatzgebiets – bitte prüfen');
  if (row.geo && !row.geo.ok) notes.push(row.geo.reason);
  if (row.before?.length) notes.push(`schon besucht: ${row.before.map((b) => `${fmtDate(b.date)}${b.person ? ` (${b.person})` : ''}`).join(', ')}`);
  return notes.join(' · ');
}

/** Earlier visits of the same house (other days). */
function earlierVisits(row) {
  if (!row.geo?.ok) return [];
  const date = row.date;
  const label = row.geo.label.toLowerCase();
  return state.visits.filter((v) => v.date !== date && String(v.label).toLowerCase() === label);
}

/** Centre of the working area: the current map, else the map view. */
function areaCenter() {
  const m = selectedMap();
  return m?.affine ? mapCenter(m) : toLonLat([view.cx, view.cy]);
}

function renderResults() {
  const block = $('#resultBlock');
  block.hidden = !ui.rows;
  if (!ui.rows) return;
  const tbody = $('#resultTable tbody');
  tbody.innerHTML = '';
  ui.rows.forEach((row) => {
    const st = statusOf(row);
    const input = el('input', { type: 'text', value: row.geo?.ok ? row.geo.label : `${row.street || ''} ${row.number}`.trim() });
    const regeocode = async () => {
      const m = input.value.trim().match(/^(.*?)\s*(\d+\s*[a-zA-Z]?(?:\s*-\s*\d+\s*[a-zA-Z]?)?)$/);
      if (!m) { toast('Bitte „Gasse Nummer“ eingeben.', true); return; }
      row.street = m[1];
      row.number = m[2].replace(/\s+/g, '');
      [row.geo] = await fm.geocode([{ street: row.street, number: row.number }], areaCenter());
      row.before = earlierVisits(row);
      row.status = 'ok';
      row.note = 'von Hand korrigiert';
      row.use = !!row.geo?.ok;
      renderResults();
    };
    input.addEventListener('change', regeocode);
    const dateInput = el('input', { type: 'date', value: row.date, title: row.dateFromChat ? 'Datum aus dem Chat' : 'Einsatztag' });
    dateInput.addEventListener('change', () => {
      // late reports ("Nachträge") can be moved to the day they belong to
      row.date = dateInput.value || row.date;
      row.dateFromChat = true;
      row.before = earlierVisits(row);
      renderResults();
    });
    const tr = el('tr', { class: row.use ? '' : 'off' },
      el('td', {}, el('input', { type: 'checkbox', checked: row.use, disabled: !row.geo?.ok, onchange: (e) => { row.use = e.target.checked; renderResults(); } })),
      el('td', {}, dateInput),
      el('td', {}, row.time || ''),
      el('td', {}, row.person || ''),
      el('td', {}, row.quote ? el('span', { class: 'quote' }, row.quote) : null, row.text || ''),
      el('td', {}, input),
      el('td', {}, el('span', { class: `badge ${st.cls}` }, st.text), el('span', { class: 'note' }, rowNote(row))),
    );
    tbody.append(tr);
  });
  const n = ui.rows.filter((r) => r.use).length;
  const warn = ui.rows.filter((r) => r.use && statusOf(r).cls === 'warn').length;
  const bad = ui.rows.filter((r) => statusOf(r).cls === 'bad').length;
  $('#resultSummary').textContent = `${n} zum Eintragen${warn ? ` · ${warn} bitte prüfen` : ''}${bad ? ` · ${bad} nicht gefunden` : ''}`;
  $('#btnCommit').disabled = n === 0;
}

async function buildRows(batches) {
  const merged = mergeMessages(batches);
  const visits = resolveVisits(merged, { myName: state.settings.myName });
  const qk = (day, time, text) => `${day || ''}|${time}|${text}`;
  const quoteOf = new Map(merged.map((m) => [qk(m.day, m.time, normalizeText(m.text)), m.quote ? `${m.quote.is_me ? 'Du' : m.quote.sender}: ${m.quote.text}` : null]));
  const fallbackDay = $('#msgDate').value || today();
  const rows = visits.map((v) => ({
    ...v,
    quote: quoteOf.get(qk(v.day, v.time, v.text)) || null,
    date: v.day || fallbackDay,
    dateFromChat: !!v.day,
  }));
  const lookups = rows.map((r) => (r.street ? { street: r.street, number: r.number } : null));
  const geo = await fm.geocode(lookups.filter(Boolean), areaCenter());
  let k = 0;
  rows.forEach((r, i) => {
    r.geo = lookups[i] ? geo[k++] : { ok: false, reason: 'Gasse unbekannt' };
    r.use = !!r.geo.ok;
    r.before = earlierVisits(r);
  });
  return rows;
}

$('#btnRead').addEventListener('click', async () => {
  if (!ui.shots.length) { toast('Bitte zuerst WhatsApp-Screenshots einfügen.', true); return; }
  if (!state.hasApiKey) { toast('Bitte zuerst den Claude-API-Schlüssel eintragen.', true); showTab('settings'); return; }
  const st = $('#readStatus');
  const btn = $('#btnRead');
  btn.disabled = true;
  st.className = 'status';
  st.textContent = `${ui.shots.length} Screenshot(s) werden gelesen …`;
  try {
    const images = await Promise.all(ui.shots.map((s) => shrinkForApi(s.dataUrl)));
    const res = await fm.transcribe(images);
    if (!res.ok) throw new Error(res.error);
    ui.shots.forEach((s, i) => { s.error = res.errors[i]; });
    renderShots();
    // dates from WhatsApp's date separators ("12.11.2026", "Gestern", "Montag")
    const batches = res.batches.filter(Boolean)
      .map((b) => b.map((m) => ({ ...m, day: dayFromLabel(m.date_label, today()) })));
    if (!batches.length) throw new Error(res.errors.find(Boolean) || 'Nichts erkannt.');
    st.textContent = 'Adressen werden geprüft …';
    ui.rows = await buildRows(batches);
    const failed = res.errors.filter(Boolean).length;
    st.className = failed ? 'status warn' : 'status ok';
    st.textContent = `${ui.rows.length} Adressen aus ${batches.length} Screenshot(s)${failed ? ` · ${failed} Screenshot(s) fehlgeschlagen` : ''}`;
    renderResults();
  } catch (err) {
    st.className = 'status bad';
    st.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#btnManualAdd').addEventListener('click', async () => {
  const text = $('#manualAddr').value.trim();
  if (!text) return;
  const batch = [{ time: '', sender: state.settings.myName, is_me: true, text, quote: null }];
  const rows = await buildRows([batch]);
  if (!rows.length) { toast('Bitte „Gasse Nummer“ eingeben.', true); return; }
  rows.forEach((r) => { r.note = 'von Hand ergänzt'; });
  ui.rows = [...(ui.rows || []), ...rows];
  $('#manualAddr').value = '';
  renderResults();
});
$('#manualAddr').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnManualAdd').click(); });

$('#msgDate').addEventListener('change', () => {
  // rows without a date from the chat follow the shift day
  for (const r of ui.rows || []) if (!r.dateFromChat) { r.date = $('#msgDate').value || today(); r.before = earlierVisits(r); }
  renderResults();
});

$('#btnCommit').addEventListener('click', async () => {
  const visits = ui.rows.filter((r) => r.use && r.geo?.ok).map((r) => ({
    // If the register lacks the house number, keep the reported number; the position is the nearest house.
    date: r.date, time: r.time, person: r.person,
    label: r.geo.exact ? r.geo.label : `${r.geo.street} ${r.number}`,
    street: r.geo.street, number: r.geo.exact ? r.geo.number : r.number,
    lon: r.geo.lon, lat: r.geo.lat, status: statusOf(r).cls === 'warn' ? 'unsicher' : 'ok', note: rowNote(r), text: r.text,
  }));
  const res = await fm.addVisits(visits);
  state = await fm.state();
  ui.rows = null;
  ui.shots = [];
  renderShots();
  renderResults();
  renderSaved();
  const dates = [...new Set(visits.map((v) => v.date))];
  ui.dayFilter = dates.length === 1 ? dates[0] : 'all';
  renderFilter();
  showTab('map');
  fitAll();
  toast(`${res.added} Häuser eingetragen${res.skipped ? ` (${res.skipped} waren schon drin)` : ''}.`);
});

function renderSaved() {
  const box = $('#savedVisits');
  box.innerHTML = '';
  const byDate = new Map();
  for (const v of state.visits) {
    if (!byDate.has(v.date)) byDate.set(v.date, []);
    byDate.get(v.date).push(v);
  }
  const dates = [...byDate.keys()].sort().reverse();
  if (!dates.length) box.append(el('p', { class: 'hint' }, 'Noch keine Besuche gespeichert.'));
  for (const d of dates) {
    const list = byDate.get(d).sort((a, b) => (a.label || '').localeCompare(b.label || '', 'de', { numeric: true }));
    box.append(el('details', { class: 'day' },
      el('summary', {}, `${fmtDate(d)} · ${list.length} Häuser `,
        el('button', { class: 'btn ghost small', onclick: async (e) => {
          e.preventDefault();
          if (!confirm(`Alle ${list.length} Besuche vom ${fmtDate(d)} löschen?`)) return;
          await fm.deleteVisits(list.map((v) => v.id));
          state = await fm.state();
          renderSaved(); renderFilter(); redraw();
        } }, 'Tag löschen')),
      el('ul', {}, list.map((v) => el('li', {},
        el('span', {}, `${v.label}`),
        el('span', { class: 'status' }, v.person || ''),
        el('button', { title: 'Löschen', onclick: async () => {
          await fm.deleteVisits([v.id]);
          state = await fm.state();
          renderSaved(); renderFilter(); redraw();
        } }, '×')))),
    ));
  }
}

// ---------------------------------------------------------------- settings
$('#btnSaveKey').addEventListener('click', async () => {
  state = await fm.setApiKey($('#apiKey').value);
  $('#apiKey').value = '';
  renderSettings();
  toast(state.hasApiKey ? 'API-Schlüssel gespeichert.' : 'API-Schlüssel entfernt.');
});
$('#btnSaveName').addEventListener('click', async () => {
  state = await fm.setSettings({ myName: $('#myName').value });
  renderSettings();
  toast('Gespeichert.');
});
$('#btnBackupExport').addEventListener('click', async () => {
  const r = await fm.exportBackup();
  if (r.ok) toast(`Sicherung gespeichert: ${r.filePath}`);
});
$('#btnBackupImport').addEventListener('click', async () => {
  try {
    const r = await fm.importBackup();
    if (!r.ok) return;
    state = r.state;
    if (!ui.selectedMapId) ui.selectedMapId = state.maps.at(-1)?.id || null;
    renderMapList(); renderMapPanel(); renderFilter(); renderSaved();
    const m = selectedMap();
    if (m) await loadMapImage(m).catch(() => {});
    fitAll();
    toast(`Importiert: ${r.maps} Karte(n), ${r.visits} Besuche.`);
  } catch (err) { toast(err.message, true); }
});

function renderSettings() {
  $('#keyStatus').className = state.hasApiKey ? 'status ok' : 'status warn';
  $('#keyStatus').textContent = state.hasApiKey ? 'Schlüssel ist gespeichert ✓' : 'Kein Schlüssel gespeichert';
  $('#myName').value = state.settings.myName || '';
  $('#modelName').textContent = state.model;
}

// ---------------------------------------------------------------- manual georeferencing
const manual = { pairs: [], pending: null, shotView: null, mapView: null };

function setupPanZoom(cv, getView, setView, draw, onClick) {
  let d = null;
  cv.addEventListener('pointerdown', (e) => { d = { x: e.clientX, y: e.clientY, moved: false, v: getView() }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.hypot(dx, dy) > 4) d.moved = true;
    if (d.moved) { setView({ ...d.v, cx: d.v.cx - dx * d.v.res, cy: d.v.cy + dy * d.v.res * (d.v.flipY ? -1 : 1) }); draw(); }
  });
  cv.addEventListener('pointerup', (e) => {
    if (d && !d.moved) {
      const r = cv.getBoundingClientRect();
      onClick([e.clientX - r.left, e.clientY - r.top]);
    }
    d = null;
  });
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const v = getView();
    const r = cv.getBoundingClientRect();
    const p = [e.clientX - r.left, e.clientY - r.top];
    const res = Math.min(v.maxRes || 40, Math.max(v.minRes || 0.05, v.res * Math.exp(e.deltaY * 0.0015)));
    const fx = (p[0] - v.w / 2), fy = (p[1] - v.h / 2) * (v.flipY ? -1 : 1);
    setView({ ...v, res, cx: v.cx + fx * (v.res - res), cy: v.cy - fy * (v.res - res) });
    draw();
  }, { passive: false });
}

// Screenshot pane uses image pixels with y down: view {cx, cy, res, flipY:true}
const shotToScreen = (v, [x, y]) => [(x - v.cx) / v.res + v.w / 2, (y - v.cy) / v.res + v.h / 2];
const screenToShot = (v, [sx, sy]) => [v.cx + (sx - v.w / 2) * v.res, v.cy + (sy - v.h / 2) * v.res];

function sizeCanvas(cv) {
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr);
  cv.height = Math.round(r.height * dpr);
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [r.width, r.height];
}

function drawMarker(c, [x, y], n, color) {
  c.beginPath();
  c.arc(x, y, 9, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
  c.lineWidth = 2;
  c.strokeStyle = '#fff';
  c.stroke();
  c.fillStyle = '#fff';
  c.font = '600 11px "Segoe UI", sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(String(n), x, y + 0.5);
}

const manualTiles = new TileCache('', 'ortho', () => drawManual());
function drawManual() {
  const m = selectedMap();
  if (!m || $('#manualModal').hidden) return;
  const img = images.get(m.id);
  const sc = $('#manualShot').getContext('2d');
  const sv = manual.shotView;
  sc.save();
  sc.fillStyle = '#14171a';
  sc.fillRect(0, 0, sv.w, sv.h);
  sc.translate(sv.w / 2 - sv.cx / sv.res, sv.h / 2 - sv.cy / sv.res);
  sc.scale(1 / sv.res, 1 / sv.res);
  sc.drawImage(img, 0, 0);
  sc.restore();
  manual.pairs.forEach((p, i) => drawMarker(sc, shotToScreen(sv, p.px), i + 1, '#2fa36b'));
  if (manual.pending) drawMarker(sc, shotToScreen(sv, manual.pending), manual.pairs.length + 1, '#e6a700');

  const mc = $('#manualMap').getContext('2d');
  const mv = manual.mapView;
  drawScene(mc, mv, { tiles: manualTiles, maps: [], visits: [] });
  manual.pairs.forEach((p, i) => drawMarker(mc, toScreen(mv, toMerc(p.ll)), i + 1, '#2fa36b'));

  const info = $('#manualInfo');
  if (manual.pairs.length >= 2) {
    try {
      const { rmsMeters } = georeference(manual.pairs);
      info.textContent = `${manual.pairs.length} Paare · Abweichung ± ${rmsMeters.toFixed(1)} m`;
    } catch (err) { info.textContent = err.message; }
  } else {
    info.textContent = manual.pending ? 'Jetzt dieselbe Stelle rechts anklicken.' : `${manual.pairs.length} Paare – links eine Stelle anklicken.`;
  }
  $('#btnManualApply').disabled = manual.pairs.length < 2;
}

async function openManual() {
  const m = selectedMap();
  if (!m) return;
  const img = await loadMapImage(m);
  $('#manualModal').hidden = false;
  manualTiles.assetBase = state.assetBase;
  const [sw, sh] = sizeCanvas($('#manualShot'));
  const [mw, mh] = sizeCanvas($('#manualMap'));
  const res = Math.max(img.naturalWidth / sw, img.naturalHeight / sh);
  manual.shotView = { cx: img.naturalWidth / 2, cy: img.naturalHeight / 2, res, w: sw, h: sh, flipY: true, minRes: 0.1, maxRes: res * 2 };
  manual.mapView = { cx: view.cx, cy: view.cy, res: Math.max(0.5, Math.min(view.res, 2)), w: mw, h: mh };
  manual.pairs = [];
  manual.pending = null;
  drawManual();
}

setupPanZoom($('#manualShot'), () => manual.shotView, (v) => { manual.shotView = v; }, drawManual, (p) => {
  manual.pending = screenToShot(manual.shotView, p);
  drawManual();
});
setupPanZoom($('#manualMap'), () => manual.mapView, (v) => { manual.mapView = v; }, drawManual, (p) => {
  if (!manual.pending) { toast('Bitte zuerst links im Screenshot eine Stelle anklicken.'); return; }
  manual.pairs.push({ px: manual.pending, ll: toLonLat(toMap(manual.mapView, p)) });
  manual.pending = null;
  drawManual();
});
$('#btnManual').addEventListener('click', openManual);
$('#btnManualCancel').addEventListener('click', () => { $('#manualModal').hidden = true; });
$('#btnManualUndo').addEventListener('click', () => {
  if (manual.pending) manual.pending = null;
  else manual.pairs.pop();
  drawManual();
});
$('#btnManualApply').addEventListener('click', async () => {
  try {
    const { affine, rmsMeters } = georeference(manual.pairs);
    $('#manualModal').hidden = true;
    await patchMap({ affine, rmsMeters, georefMethod: 'manual' });
    fitAll();
    toast(`Eingepasst (Abweichung ± ${rmsMeters.toFixed(1)} m).`);
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------- start
async function init() {
  state = await fm.state();
  tiles.assetBase = state.assetBase;
  ui.mode = state.settings.displayMode === 'points' ? 'points' : 'lines';
  $('#displayMode').value = ui.mode;
  $('#msgDate').value = today();
  const georeffed = state.maps.filter((m) => m.affine).sort((a, b) => (a.date < b.date ? -1 : 1));
  ui.selectedMapId = (georeffed.at(-1) || state.maps.at(-1))?.id || null;
  renderMapList();
  renderMapPanel();
  renderFilter();
  renderSaved();
  renderSettings();
  resizeMap();
  const m = selectedMap();
  if (m) await loadMapImage(m).catch(() => {});
  const ext = sceneExtent(shownMaps(), visibleVisits(), 40);
  if (ext) view = viewForExtent(ext, view.w, view.h);
  else {
    const [cx, cy] = toMerc(m?.affine ? mapCenter(m) : [16.3495, 48.2095]); // Josefstadt
    view = { ...view, cx, cy, res: 1.5 };
  }
  viewReady = true;
  redraw();
  window.__fmReady = true;
}

init().catch((err) => toast(`Start fehlgeschlagen: ${err.message}`, true));
