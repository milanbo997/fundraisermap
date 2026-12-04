import { mergeMessages, resolveVisits, dayFromLabel, normalizeText } from '../core/addresses.mjs';
import { toMerc, toLonLat, georeference, applyAffine, invertAffine } from '../core/geo.mjs';
import { detectArea, pointInPolygon } from '../core/area.mjs';
import { TileCache, drawScene, toScreen, toMap, sceneExtent, viewForExtent, renderExport, renderDetailMap, dayColorMap, fmtDate } from './render.mjs';
import { guessCrop, autoGeoref, mapCenter } from './georef.mjs';
import { streetSegments, streetKey, chainLines, snapToStreets, pathAlong } from '../core/streets.mjs';

const fm = window.fm;
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid);
  return n;
};
/** Element.append() would print "null" for missing parts. */
const appendAll = (node, ...kids) => node.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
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
  selected: null, // { kind: 'visit' | 'drawing', id }
  draw: null, // { points: [merc], snaps: [], steps: [] } while drawing a street by hand
  frame: 'screenshot', // export: 'screenshot' (like the team leader) or 'surroundings'
  extras: { mapId: null, data: null, loading: false, error: null }, // area info of the selected map
  exShown: null, // the part of it inside the drawn border, as shown
  showEx: { new: true, dorm: true, council: true, maybe: true },
};
const areas = new Map(); // map id -> detected working area (blue border)
const areaStreets = new Map(); // rounded centre -> [{ name, chains }] for drawing by hand

/** "ca. 0,004 $ (0,4 Cent)" – unambiguous, German number format. */
function formatCost(usd) {
  const nf = (v, d) => v.toLocaleString('de-AT', { minimumFractionDigits: d, maximumFractionDigits: d });
  const dollars = usd < 0.01 ? nf(usd, 4) : nf(usd, 2);
  return `ca. ${dollars} $ (${nf(usd * 100, usd * 100 < 10 ? 1 : 0)} Cent)`;
}

// ---------------------------------------------------------------- toast
let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  // errors from the main process arrive as "Error invoking remote method 'x': Error: …"
  t.textContent = String(msg).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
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

function inDayFilter(date) {
  if (ui.dayFilter === 'all') return true;
  if (ui.dayFilter.startsWith('last')) {
    const days = Number(ui.dayFilter.slice(4));
    const from = new Date();
    from.setDate(from.getDate() - days + 1);
    return date >= from.toLocaleDateString('sv-SE');
  }
  return date === ui.dayFilter;
}

function visibleVisits() {
  return state.visits.filter((v) => Number.isFinite(v.lon) && inDayFilter(v.date));
}

function visibleDrawings() {
  return (state.drawings || []).filter((d) => inDayFilter(d.date));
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
      tiles, maps: shownMaps(), visits: visibleVisits(), drawings: visibleDrawings(), labels: ui.labels,
      highlightId: ui.selected?.id || ui.hoverId, mode: ui.mode, segments: ui.seg.segments, unmatched: ui.seg.unmatched,
      extras: ui.exShown,
    });
    if (ui.draw?.points.length) drawPreview();
    $('#emptyState').hidden = state.maps.length > 0 || state.visits.length > 0;
  });
}

/** The line being drawn by hand (dashed until it is saved). */
function drawPreview() {
  const pts = ui.draw.points.map((p) => toScreen(view, p));
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 9;
  ctx.stroke();
  ctx.setLineDash([10, 6]);
  ctx.strokeStyle = '#ff5a4f';
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.setLineDash([]);
  for (const [x, y] of [pts[0], pts.at(-1)]) {
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
  }
  ctx.restore();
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
  const ext = sceneExtent(shownMaps(), visibleVisits(), 40, visibleDrawings());
  if (ext) view = viewForExtent(ext, view.w, view.h);
  redraw();
}
$('#btnFit').addEventListener('click', fitAll);

let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy, moved: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (drag) {
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
      drag.moved = true;
      canvas.classList.add('drag');
      $('#tooltip').hidden = true;
    }
    if (drag.moved) {
      view = { ...view, cx: drag.cx - (e.clientX - drag.x) * view.res, cy: drag.cy + (e.clientY - drag.y) * view.res };
      redraw();
    }
    return;
  }
  hover(e);
});
canvas.addEventListener('pointerup', (e) => {
  const click = drag && !drag.moved;
  drag = null;
  canvas.classList.remove('drag');
  if (!click) return;
  const r = canvas.getBoundingClientRect();
  const p = [e.clientX - r.left, e.clientY - r.top];
  if (ui.draw) addDrawPoint(p);
  else select(hitTest(p) || councilAt(p));
});
canvas.addEventListener('pointerleave', () => { $('#tooltip').hidden = true; if (ui.hoverId) { ui.hoverId = null; redraw(); } });

function zoomBy(f) {
  view = { ...view, res: Math.min(40, Math.max(0.12, view.res * f)) };
  redraw();
}
$('#btnZoomIn').addEventListener('click', () => zoomBy(1 / 1.5));
$('#btnZoomOut').addEventListener('click', () => zoomBy(1.5));

/** What is under the mouse: a visit (point) or a line drawn by hand. */
function hitTest(p) {
  let best = null, bestD = 12;
  for (const v of visibleVisits()) {
    const s = toScreen(view, toMerc([v.lon, v.lat]));
    const d = Math.hypot(s[0] - p[0], s[1] - p[1]);
    if (d < bestD) { best = { kind: 'visit', id: v.id }; bestD = d; }
  }
  if (best) return best;
  for (const dr of visibleDrawings()) {
    const pts = dr.coords.map((c) => toScreen(view, toMerc(c)));
    for (let i = 0; i < pts.length - 1; i++) {
      if (distToSegment(p, pts[i], pts[i + 1]) < 8) return { kind: 'drawing', id: dr.id };
    }
  }
  return null;
}

/** Tooltip for new buildings, dorms and council housing under the mouse. */
function extraTooltip(p) {
  const sh = ui.exShown;
  const tip = $('#tooltip');
  if (!sh) return false;
  const near = (ll) => { const s = toScreen(view, toMerc(ll)); return Math.hypot(s[0] - p[0], s[1] - p[1]) < 10; };
  let lines = null;
  const d = sh.dorms.find((x) => near([x.lon, x.lat]));
  const b = !d && sh.newBuildings.find((x) => near([x.lon, x.lat]));
  const c = !d && !b && sh.councilHousing.find((x) => x.rings.some((r) => pointInPolygon(p, r.map((q) => toScreen(view, toMerc(q))))));
  if (d) lines = [d.name, d.address, d.places ? `${d.places} Plätze` : null];
  else if (b) lines = [`Neubau ${b.completed || ''}`.trim(), b.type, [b.floors && `${b.floors} Geschosse`, b.apartments && `${b.apartments} Wohnungen`].filter(Boolean).join(' · ')];
  else if (c) lines = [`Gemeindebau: ${c.name}`, c.address !== c.name ? c.address : null, [c.year && `Baujahr ${c.year}`, c.floors && `${c.floors} Geschosse`, c.apartments && `${c.apartments} Wohnungen`].filter(Boolean).join(' · '), c.corrected ? `Lift: ${c.lift === 'wahrscheinlich' ? 'ja' : 'nein'} (von dir korrigiert)` : `Lift: ${c.lift} (Schätzung) – anklicken zum Korrigieren`];
  if (!lines) return false;
  tip.hidden = false;
  tip.innerHTML = '';
  appendAll(tip, lines.filter(Boolean).flatMap((l, i) => (i ? [el('br'), l] : [el('b', {}, l)])));
  tip.style.left = `${p[0] + 14}px`;
  tip.style.top = `${p[1] + 14}px`;
  return true;
}

/** Council housing under the mouse (also hidden ones, so a wrong estimate can be fixed). */
function councilAt(p) {
  const all = ui.exShown?.councilAll || [];
  const c = all.find((x) => x.rings.some((r) => pointInPolygon(p, r.map((q) => toScreen(view, toMerc(q))))));
  return c ? { kind: 'council', id: c.id } : null;
}

async function setLiftOverride(id, value) {
  const ov = { ...(state.settings.liftOverrides || {}) };
  if (value) ov[id] = value; else delete ov[id];
  state = await fm.setSettings({ liftOverrides: ov });
  computeExShown();
  renderInfoCard();
  renderSelCard();
  redraw();
}

function distToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// ---------------------------------------------------------------- selection: fix or delete one entry
function select(sel) {
  ui.selected = sel;
  renderSelCard();
  redraw();
}

function renderSelCard() {
  const card = $('#selCard');
  card.innerHTML = '';
  const sel = ui.selected;
  const v = sel?.kind === 'visit' ? state.visits.find((x) => x.id === sel.id) : null;
  const d = sel?.kind === 'drawing' ? (state.drawings || []).find((x) => x.id === sel.id) : null;
  const c = sel?.kind === 'council' ? (ui.exShown?.councilAll || []).find((x) => x.id === sel.id) : null;
  if (c) {
    card.hidden = false;
    const ov = (state.settings.liftOverrides || {})[c.id];
    appendAll(card,
      el('button', { class: 'close', title: 'Schließen', onclick: () => select(null) }, '✕'),
      el('h4', {}, c.name),
      el('div', { class: 'meta' }, [c.year && `Baujahr ${c.year}`, c.floors && `${c.floors} Geschosse`, c.apartments && `${c.apartments} Wohnungen`].filter(Boolean).join(' · ')),
      el('div', { class: 'status' }, ov ? `Lift: ${ov} (von dir festgelegt)` : `Lift laut Schätzung: ${c.lift}`),
      el('div', { class: 'row gap' },
        el('button', { class: `btn small ${ov === 'ja' ? 'primary' : ''}`, onclick: () => setLiftOverride(c.id, 'ja') }, 'Lift ja'),
        el('button', { class: `btn small ${ov === 'nein' ? 'primary' : ''}`, onclick: () => setLiftOverride(c.id, 'nein') }, 'Lift nein'),
        ov ? el('button', { class: 'btn small ghost', onclick: () => setLiftOverride(c.id, null) }, 'Schätzung') : null,
      ),
    );
    return;
  }
  if (!v && !d) { card.hidden = true; ui.selected = null; return; }
  card.hidden = false;
  const dateInput = el('input', { type: 'date', value: (v || d).date });
  appendAll(card,
    el('button', { class: 'close', title: 'Schließen', onclick: () => select(null) }, '✕'),
    el('h4', {}, v ? v.label : 'Von Hand eingezeichnet'),
    el('div', { class: 'meta' }, v ? `${[v.time, v.person].filter(Boolean).join(' · ') || 'ohne Uhrzeit'}` : 'Linie für eine Gasse, die nicht im Chat stand'),
    v?.note ? el('div', { class: 'status warn' }, v.note) : null,
    el('label', { class: 'row' }, 'Tag', dateInput),
    el('div', { class: 'row gap' },
      el('button', { class: 'btn small', onclick: async () => {
        if (!dateInput.value) return;
        if (v) await fm.updateVisit(v.id, { date: dateInput.value });
        else {
          await fm.addDrawing({ date: dateInput.value, coords: d.coords, note: d.note });
          await fm.deleteDrawings([d.id]);
        }
        await reloadState();
        toast(`Auf den ${fmtDate(dateInput.value)} verschoben.`);
      } }, 'Tag ändern'),
      el('button', { class: 'btn small danger-solid', onclick: deleteSelected }, 'Löschen'),
    ),
  );
}

async function deleteSelected() {
  const sel = ui.selected;
  if (!sel) return;
  if (sel.kind === 'visit') await fm.deleteVisits([sel.id]);
  else await fm.deleteDrawings([sel.id]);
  ui.selected = null;
  await reloadState();
  toast('Gelöscht.');
}

/** Reload everything after a change and refresh all views. */
async function reloadState() {
  state = await fm.state();
  renderSaved();
  renderFilter();
  renderSelCard();
  redraw();
}

document.addEventListener('keydown', (e) => {
  if (!$('#enrichModal').hidden) { if (e.key === 'Escape') $('#enrichModal').hidden = true; return; }
  if (e.target.closest?.('input, select, textarea')) return;
  if (ui.tab !== 'map' && ui.tab !== undefined) return;
  if (e.key === 'Escape') { if (ui.draw) stopDrawing(); else select(null); }
  if (e.key === 'Delete' && ui.selected) deleteSelected();
  if (e.key === 'Enter' && ui.draw) finishDrawing();
});

// ---------------------------------------------------------------- drawing a street by hand
async function streetsForDrawing() {
  const [lon, lat] = toLonLat([view.cx, view.cy]);
  const key = `${lon.toFixed(2)},${lat.toFixed(2)}`;
  if (!areaStreets.has(key)) {
    const raw = await fm.streetsAround([lon, lat]).catch(() => []);
    areaStreets.set(key, raw.map((st) => ({ name: st.name, chains: chainLines(st.lines.map((l) => l.map(toMerc))) })));
  }
  return areaStreets.get(key);
}

async function startDrawing() {
  ui.draw = { points: [], snaps: [], steps: [], streets: [] };
  select(null);
  $('#btnDraw').classList.add('on');
  $('#drawBar').hidden = false;
  canvas.classList.add('drawing');
  const single = /^\d{4}-/.test(ui.dayFilter) ? ui.dayFilter : null;
  $('#drawDate').value = single || $('#drawDate').value || today();
  updateDrawBar();
  ui.draw.streets = await streetsForDrawing();
  updateDrawBar();
}

function stopDrawing() {
  ui.draw = null;
  $('#btnDraw').classList.remove('on');
  $('#drawBar').hidden = true;
  canvas.classList.remove('drawing');
  redraw();
}

function updateDrawBar() {
  const n = ui.draw?.points.length || 0;
  $('#drawInfo').textContent = n === 0
    ? 'Anfang der Gasse anklicken, dann das Ende.'
    : n === 1 ? 'Jetzt das Ende anklicken.' : 'Weiter klicken oder „Fertig“ (Enter).';
  $('#btnDrawDone').disabled = n < 2;
}

function addDrawPoint(p) {
  const d = ui.draw;
  const m = toMap(view, p);
  const snap = d.streets.length ? snapToStreets(m, d.streets, 18 * view.res) : null;
  const prev = d.snaps.at(-1);
  const along = prev && snap ? pathAlong(prev, snap) : null;
  const before = d.points.length;
  if (along && along.length > 1) d.points.push(...along.slice(1));
  else d.points.push(snap ? snap.point : m);
  d.snaps.push(snap);
  d.steps.push(d.points.length - before);
  updateDrawBar();
  redraw();
}

async function finishDrawing() {
  const d = ui.draw;
  if (!d || d.points.length < 2) return;
  const date = $('#drawDate').value || today();
  await fm.addDrawing({ date, coords: d.points.map(toLonLat), note: 'von Hand eingezeichnet' });
  stopDrawing();
  await reloadState();
  toast(`Linie für den ${fmtDate(date)} gespeichert. Anklicken zum Ändern oder Löschen.`);
}

$('#btnDraw').addEventListener('click', () => (ui.draw ? stopDrawing() : startDrawing()));
$('#btnDrawCancel').addEventListener('click', stopDrawing);
$('#btnDrawDone').addEventListener('click', finishDrawing);
$('#btnDrawUndo').addEventListener('click', () => {
  const d = ui.draw;
  if (!d?.steps.length) return;
  d.points.splice(d.points.length - d.steps.pop());
  d.snaps.pop();
  updateDrawBar();
  redraw();
});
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
  if (ui.draw) return;
  const r = canvas.getBoundingClientRect();
  const p = [e.clientX - r.left, e.clientY - r.top];
  const hit = hitTest(p);
  const best = hit?.kind === 'visit' ? state.visits.find((v) => v.id === hit.id) : null;
  canvas.style.cursor = hit ? 'pointer' : '';
  if (!best && extraTooltip(p)) return;
  const tip = $('#tooltip');
  const id = best?.id || null;
  if (id !== ui.hoverId) { ui.hoverId = id; redraw(); }
  if (!best) { tip.hidden = true; return; }
  tip.hidden = false;
  tip.innerHTML = '';
  appendAll(tip,
    el('b', {}, best.label), el('br'),
    [fmtDate(best.date), best.time, best.person].filter(Boolean).join(' · '),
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
    st.className = 'pill ok';
    st.textContent = m.georefMethod === 'manual'
      ? `Von Hand eingepasst (Abweichung ± ${m.rmsMeters?.toFixed(1)} m)`
      : 'Automatisch eingepasst ✓';
  } else {
    st.className = 'pill warn';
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

/** A map belongs to one day: selecting it shows that day's visits (other days: "Alle Tage"). */
function followMapDate(m) {
  if (!m?.date) return;
  ui.dayFilter = m.date;
  renderFilter();
}

async function selectMap(id, { followDate = true } = {}) {
  ui.selectedMapId = id;
  renderMapList();
  renderMapPanel();
  if (followDate) followMapDate(selectedMap());
  const m = selectedMap();
  if (m) await loadMapImage(m);
  redraw();
  loadExtras();
}

// ---------------------------------------------------------------- area info: new buildings, dorms, council housing
function areaOf(m) {
  if (areas.has(m.id)) return areas.get(m.id);
  const img = images.get(m.id);
  if (!img?.naturalWidth) return null;
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const cx = c.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, 0, 0);
  const a = detectArea(cx.getImageData(0, 0, c.width, c.height), m.crop);
  areas.set(m.id, a);
  return a;
}

/** Is a place inside the map's drawn working area (and on the screenshot at all)? */
function inCrop(m, lonlat) {
  const [px, py] = applyAffine(invertAffine(m.affine), toMerc(lonlat));
  const [x0, y0, x1, y1] = m.crop;
  return px >= x0 && py >= y0 && px <= x1 && py <= y1;
}

function inMapArea(m, lonlat, inv = invertAffine(m.affine)) {
  const [px, py] = applyAffine(inv, toMerc(lonlat));
  const [x0, y0, x1, y1] = m.crop;
  if (px < x0 || py < y0 || px > x1 || py > y1) return false;
  const a = areaOf(m);
  return a ? a.contains(px, py) : true;
}

function computeExShown() {
  const m = selectedMap();
  const d = ui.extras.data;
  if (!m?.affine || !d || ui.extras.mapId !== m.id) { ui.exShown = null; return; }
  const inv = invertAffine(m.affine);
  const inside = (ll) => inMapArea(m, ll, inv);
  // corrections from the field ("Lift ja/nein") win over the estimate
  const ov = state.settings.liftOverrides || {};
  const lift = (c) => (ov[c.id] === 'ja' ? 'wahrscheinlich' : ov[c.id] === 'nein' ? 'unwahrscheinlich' : c.lift);
  const council = d.councilHousing.map((c) => ({ ...c, lift: lift(c), corrected: !!ov[c.id] }))
    .filter((c) => c.rings.some((r) => r.some((p) => inside(p))));
  ui.exShown = {
    newBuildings: ui.showEx.new ? d.newBuildings.filter((b) => inside([b.lon, b.lat])) : [],
    dorms: ui.showEx.dorm ? d.dorms.filter((x) => inside([x.lon, x.lat])) : [],
    councilHousing: ui.showEx.council
      ? council.filter((c) => c.lift === 'wahrscheinlich' || (ui.showEx.maybe && c.lift === 'möglich'))
      : [],
    councilAll: council, // for clicking and correcting, also the hidden ones
  };
}

function renderInfoCard() {
  const e = ui.extras, sh = ui.exShown;
  const st = $('#infoStatus');
  $('#cntNew').textContent = sh ? sh.newBuildings.length : '';
  $('#cntDorm').textContent = sh ? sh.dorms.length : '';
  $('#cntCouncil').textContent = sh ? sh.councilHousing.filter((c) => c.lift === 'wahrscheinlich').length : '';
  $('#cntMaybe').textContent = sh ? sh.councilHousing.filter((c) => c.lift === 'möglich').length : '';
  st.className = `status ${e.error ? 'warn' : ''}`;
  st.textContent = !selectedMap()?.affine ? 'Erst eine eingepasste Karte wählen.'
    : e.loading ? 'Lade Neubauten, Gemeindebauten und Heime … (beim ersten Mal ca. 20 s)'
      : e.error ? `Teilweise nicht geladen: ${e.error}` : '';
  $('#btnInfoCopy').disabled = !sh;
}

async function loadExtras(force = false) {
  const m = selectedMap();
  if (!m?.affine) { ui.extras = { mapId: null, data: null }; ui.exShown = null; renderInfoCard(); redraw(); return; }
  if (!force && ui.extras.mapId === m.id && (ui.extras.data || ui.extras.loading)) return;
  const [x0, y0, x1, y1] = m.crop;
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => toLonLat(applyAffine(m.affine, p)));
  const lons = corners.map((c) => c[0]), lats = corners.map((c) => c[1]);
  const bbox = [Math.min(...lons) - 0.001, Math.min(...lats) - 0.001, Math.max(...lons) + 0.001, Math.max(...lats) + 0.001];
  ui.extras = { mapId: m.id, data: null, loading: true, error: null };
  ui.exShown = null;
  renderInfoCard();
  try {
    const r = await fm.areaLayers(bbox, { force });
    if (selectedMap()?.id !== m.id) return;
    ui.extras = { mapId: m.id, data: r, loading: false, error: r.errors?.length ? r.errors.join(' · ') : null };
  } catch (err) {
    ui.extras = { mapId: m.id, data: null, loading: false, error: err.message };
  }
  await loadMapImage(m).catch(() => {});
  computeExShown();
  renderInfoCard();
  redraw();
}

for (const [id, key] of [['#exNew', 'new'], ['#exDorm', 'dorm'], ['#exCouncil', 'council'], ['#exMaybe', 'maybe']]) {
  $(id).addEventListener('change', (e) => { ui.showEx[key] = e.target.checked; computeExShown(); renderInfoCard(); redraw(); });
}
$('#btnInfoReload').addEventListener('click', () => loadExtras(true));

function extraLegendRows(sh) {
  if (!sh) return [];
  return [
    sh.newBuildings.length ? { kind: 'new', text: `Neubauten seit 2011 · ${sh.newBuildings.length}` } : null,
    sh.dorms.length ? { kind: 'dorm', text: `Studentenheime · ${sh.dorms.length}` } : null,
    sh.councilHousing.some((c) => c.lift === 'wahrscheinlich') ? { kind: 'council', text: `Gemeindebau mit Lift · ${sh.councilHousing.filter((c) => c.lift === 'wahrscheinlich').length}` } : null,
    sh.councilHousing.some((c) => c.lift === 'möglich') ? { kind: 'councilMaybe', text: `Gemeindebau, Lift möglich · ${sh.councilHousing.filter((c) => c.lift === 'möglich').length}` } : null,
  ].filter(Boolean);
}

/** Picture for the morning reply: the team leader's screenshot with the area info, without visits. */
async function infoCardDataUrl(frame = ui.frame) {
  const m = selectedMap();
  if (!m?.affine || !ui.exShown) throw new Error('Erst eine eingepasste Karte mit geladenen Gebietsinfos wählen.');
  await loadMapImage(m);
  const common = { visits: [], drawings: [], title: `Gebietsinfos · ${fmtDate(m.date)}`, mode: ui.mode, segments: [], unmatched: [], extras: ui.exShown, extraRows: extraLegendRows(ui.exShown) };
  const { canvas } = frame === 'detail'
    ? await renderDetailMap({ ...common, ...detailTiles(), map: shownMaps()[0] })
    : await renderExport({ ...common, tiles: new TileCache(state.assetBase, 'ortho'), maps: shownMaps(), frame: 'screenshot' });
  return canvas.toDataURL('image/jpeg', 0.9);
}
$('#btnInfoCopy').addEventListener('click', async () => {
  const btn = $('#btnInfoCopy');
  btn.disabled = true;
  try {
    await fm.exportClipboard(await infoCardDataUrl());
    toast('Infokarte in der Zwischenablage – in WhatsApp mit Strg+V einfügen.');
  } catch (err) { toast(err.message, true); } finally { btn.disabled = !ui.exShown; }
});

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
  if ('crop' in patch || 'affine' in patch) {
    // the working area depends on crop and placement
    areas.delete(m.id);
    if ('affine' in patch) loadExtras(true); else computeExShown();
    renderInfoCard();
  }
  renderMapList();
  renderMapPanel();
  redraw();
}

$('#mapDate').addEventListener('change', async (e) => {
  if (!e.target.value) return;
  await patchMap({ date: e.target.value });
  followMapDate(selectedMap());
});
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
  const next = [...state.maps].sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1);
  if (next) await selectMap(next.id);
  else {
    ui.selectedMapId = null;
    renderMapList();
    renderMapPanel();
    renderFilter();
    redraw();
  }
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
  st.className = 'pill busy';
  st.textContent = 'Suche, wo der Screenshot liegt …';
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
    st.className = 'pill bad';
    st.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}
$('#btnAuto').addEventListener('click', runAutoGeoref);

// ---------------------------------------------------------------- sidebar: filter, legend, export
function renderFilter() {
  const sel = $('#dayFilter');
  const dates = [...new Set([...state.visits, ...(state.drawings || []), ...state.maps].map((v) => v.date).filter(Boolean))].sort().reverse();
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
      // only keep answers; after a network problem the next refresh asks again
      for (const s of missing) if (got[streetKey(s)]) ui.geometry.set(streetKey(s), got[streetKey(s)]);
    }
  }
  if (job !== segJob) return;
  ui.seg = streetSegments(visits, ui.geometry);
  redraw();
}

async function setMode(mode) {
  ui.mode = mode === 'points' ? 'points' : 'lines';
  $('#displayMode').value = ui.mode;
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === ui.mode));
  renderLegend();
  await refreshSegments();
  state = await fm.setSettings({ displayMode: ui.mode });
}
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('#displayMode').addEventListener('change', (e) => setMode(e.target.value));
$('#exportFrame').addEventListener('change', async (e) => {
  ui.frame = e.target.value;
  state = await fm.setSettings({ exportFrame: ui.frame });
});
$('#showLabels').addEventListener('change', (e) => { ui.labels = e.target.checked; redraw(); });

function renderLegend() {
  const visits = visibleVisits();
  const drawings = visibleDrawings();
  const colors = dayColorMap([...visits, ...drawings].map((v) => v.date));
  const box = $('#legend');
  box.innerHTML = '';
  for (const [date, color] of colors) {
    const n = visits.filter((v) => v.date === date).length;
    const k = drawings.filter((v) => v.date === date).length;
    const dot = el('span', { class: ui.mode === 'lines' || !n ? 'dash' : 'dot' });
    dot.style.background = color;
    box.append(el('div', {}, dot, `${fmtDate(date)} · ${n} Häuser${k ? ` + ${k} von Hand` : ''}`));
  }
  if (!colors.size) box.append(el('div', { class: 'hint' }, 'Keine Besuche im gewählten Zeitraum.'));
}

const detailTiles = () => ({ ortho: new TileCache(state.assetBase, 'ortho'), overlay: new TileCache(state.assetBase, 'overlay') });

async function exportCanvas() {
  const maps = shownMaps();
  const visits = visibleVisits();
  const drawings = visibleDrawings();
  if (!maps.length && !visits.length && !drawings.length) throw new Error('Nichts zum Exportieren.');
  const newest = [...visits, ...drawings].map((v) => v.date).sort().at(-1) || selectedMap()?.date || today();
  // "Only the screenshot" needs a placed screenshot; otherwise fall back to the aerial photo.
  const frame = ui.frame !== 'surroundings' && maps.length ? ui.frame : 'surroundings';
  // On the team leader's section only the visits there count (the legend would list other areas' days).
  const shown = frame === 'surroundings' ? visits : visits.filter((v) => v.date === newest || inCrop(maps[0], [v.lon, v.lat]));
  const common = {
    visits: shown, drawings, labels: ui.labels, title: `Besuchte Häuser · Stand ${fmtDate(newest)}`,
    mode: ui.mode, segments: ui.seg.segments, unmatched: ui.seg.unmatched,
    extras: ui.exShown, extraRows: extraLegendRows(ui.exShown),
  };
  const { canvas, outside } = frame === 'detail'
    ? await renderDetailMap({ ...common, ...detailTiles(), map: maps[0] })
    : await renderExport({ ...common, tiles: new TileCache(state.assetBase, 'ortho'), maps, frame });
  // JPEG keeps the aerial photo at 1–2 MB instead of ~9 MB as PNG.
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.9), name: `Karte-${newest}.jpg`, outside };
}

function exportNote(outside) {
  return outside.length
    ? ` Achtung: ${outside.length} Häuser liegen außerhalb des Screenshots – dafür „Mit Luftbild rundherum“ wählen.`
    : '';
}

$('#btnCopy').addEventListener('click', async () => {
  const btn = $('#btnCopy');
  btn.disabled = true;
  try {
    const { dataUrl, outside } = await exportCanvas();
    await fm.exportClipboard(dataUrl);
    toast(`Bild in der Zwischenablage – in WhatsApp mit Strg+V einfügen.${exportNote(outside)}`, outside.length > 0);
  } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
});
$('#btnSave').addEventListener('click', async () => {
  const btn = $('#btnSave');
  btn.disabled = true;
  try {
    const { dataUrl, name, outside } = await exportCanvas();
    const r = await fm.exportSave(dataUrl, name);
    if (r.ok) toast(`Gespeichert: ${r.filePath}.${exportNote(outside)}`, outside.length > 0);
  } catch (err) { toast(err.message, true); } finally { btn.disabled = false; }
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
  if (!$('#enrichModal').hidden) { if (!enrich.busy) await runEnrich(await readFileAsDataUrl(files[0])); return; }
  if (!$('#manualModal').hidden) return;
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
    const tr = el('tr', { class: `${row.use ? '' : 'off'} ${st.cls === 'ok' ? '' : st.cls}`.trim() },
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
  const lookups = rows.map((r) => (r.street && r.number ? { street: r.street, number: r.number } : null));
  const geo = await fm.geocode(lookups.filter(Boolean), areaCenter());
  let k = 0;
  rows.forEach((r, i) => {
    r.geo = lookups[i] ? geo[k++] : { ok: false, reason: r.street ? 'Hausnummer fehlt – bitte ergänzen' : 'Gasse unbekannt' };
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
    const cost = res.cost ? ` · Kosten: ${formatCost(res.cost)}` : '';
    st.textContent = `${ui.rows.length} Adressen aus ${batches.length} Screenshot(s)${failed ? ` · ${failed} Screenshot(s) fehlgeschlagen` : ''}${cost}`;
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

$('#btnCommit').addEventListener('click', () => commitRows(ui.rows));

/** Enters the chosen rows as visits and shows them on the map. */
async function commitRows(rows) {
  const visits = rows.filter((r) => r.use && r.geo?.ok).map((r) => ({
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
  // show the map of that day, if there is one
  const dayMap = dates.length === 1 ? state.maps.filter((m) => m.date === dates[0] && m.affine).at(-1) : null;
  if (dayMap && dayMap.id !== ui.selectedMapId) await selectMap(dayMap.id, { followDate: false });
  renderFilter();
  showTab('map');
  fitAll();
  toast(`${res.added} Häuser eingetragen${res.skipped ? ` (${res.skipped} waren schon drin)` : ''}.`);
  return res;
}

function renderSaved() {
  const box = $('#savedVisits');
  box.innerHTML = '';
  const byDate = new Map();
  const bucket = (d) => (byDate.has(d) || byDate.set(d, { visits: [], drawings: [] }), byDate.get(d));
  for (const v of state.visits) bucket(v.date).visits.push(v);
  for (const d of state.drawings || []) bucket(d.date).drawings.push(d);
  const dates = [...byDate.keys()].sort().reverse();
  if (!dates.length) box.append(el('p', { class: 'hint' }, 'Noch keine Besuche gespeichert.'));
  for (const d of dates) {
    const { visits, drawings } = byDate.get(d);
    const list = visits.sort((a, b) => (a.label || '').localeCompare(b.label || '', 'de', { numeric: true }));
    const remove = async (visitIds, drawingIds) => {
      if (visitIds.length) await fm.deleteVisits(visitIds);
      if (drawingIds.length) await fm.deleteDrawings(drawingIds);
      await reloadState();
    };
    box.append(el('details', { class: 'day' },
      el('summary', {},
        el('b', {}, fmtDate(d)),
        el('span', { class: 'status' }, `${list.length} Häuser${drawings.length ? ` · ${drawings.length} Linien von Hand` : ''}`),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn ghost small', onclick: async (e) => {
          e.preventDefault();
          if (!confirm(`Alle Einträge vom ${fmtDate(d)} löschen?`)) return;
          await remove(list.map((v) => v.id), drawings.map((x) => x.id));
        } }, 'Tag löschen')),
      el('ul', {},
        list.map((v) => el('li', {},
          el('span', {}, `${v.label}`),
          el('span', { class: 'status' }, v.person || ''),
          el('button', { title: 'Löschen', onclick: () => remove([v.id], []) }, '×'))),
        drawings.map((x) => el('li', {},
          el('span', {}, '✎ Linie von Hand'),
          el('button', { title: 'Löschen', onclick: () => remove([], [x.id]) }, '×')))),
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
    toast(`Importiert: ${r.maps} Karte(n), ${r.visits} Besuche${r.drawings ? `, ${r.drawings} Linien` : ''}.`);
  } catch (err) { toast(err.message, true); }
});

function renderSettings() {
  $('#keyStatus').className = state.hasApiKey ? 'status ok' : 'status warn';
  $('#keyStatus').textContent = state.hasApiKey ? 'Schlüssel ist gespeichert ✓' : 'Kein Schlüssel gespeichert';
  $('#myName').value = state.settings.myName || '';
  const sel = $('#modelSelect');
  sel.innerHTML = '';
  for (const m of state.models || []) sel.append(el('option', { value: m.id, selected: m.id === state.model }, m.label));
}
$('#modelSelect').addEventListener('change', async (e) => {
  state = await fm.setSettings({ model: e.target.value });
  renderSettings();
  toast(`Modell: ${e.target.selectedOptions[0].textContent}`);
});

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
  // name and version in the window title and the header
  document.title = `${state.appName || 'FundraisingKnecht'} ${state.version || ''}`.trim();
  $('#appVersion').textContent = state.version ? `v${state.version}` : '';
  ui.mode = state.settings.displayMode === 'points' ? 'points' : 'lines';
  $('#displayMode').value = ui.mode;
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === ui.mode));
  ui.frame = ['surroundings', 'detail'].includes(state.settings.exportFrame) ? state.settings.exportFrame : 'screenshot';
  $('#exportFrame').value = ui.frame;
  ui.tab = 'map';
  $('#msgDate').value = today();
  const georeffed = state.maps.filter((m) => m.affine).sort((a, b) => (a.date < b.date ? -1 : 1));
  ui.selectedMapId = (georeffed.at(-1) || state.maps.at(-1))?.id || null;
  if (selectedMap()?.date) ui.dayFilter = selectedMap().date;
  renderMapList();
  renderMapPanel();
  renderFilter();
  renderSaved();
  renderSettings();
  resizeMap();
  const m = selectedMap();
  if (m) await loadMapImage(m).catch(() => {});
  loadExtras();
  const ext = sceneExtent(shownMaps(), visibleVisits(), 40, visibleDrawings());
  if (ext) view = viewForExtent(ext, view.w, view.h);
  else {
    const [cx, cy] = toMerc(m?.affine ? mapCenter(m) : [16.3495, 48.2095]); // Josefstadt
    view = { ...view, cx, cy, res: 1.5 };
  }
  viewReady = true;
  redraw();
  // hook for the automated UI test: where a place is on screen
  window.__fmScreenOf = (lon, lat) => toScreen(view, toMerc([lon, lat]));
  if (state.recoveredFile) toast(`Die Datendatei war beschädigt und wurde als Kopie aufbewahrt: ${state.recoveredFile}. Bitte eine Sicherung importieren.`, true);
  window.__fmReady = true;
}

// ---------------------------------------------------------------- WhatsApp automation
const waitFor = async (cond, ms, what) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Zeitüberschreitung: ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
};

/** 16×16 grey thumbnail of the map part of a screenshot, to recognise a map that is already in the app. */
function thumb(img, crop) {
  const [x0, y0, x1, y1] = crop;
  const c = document.createElement('canvas');
  c.width = 16; c.height = 16;
  const cx = c.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, x0, y0, x1 - x0, y1 - y0, 0, 0, 16, 16);
  const d = cx.getImageData(0, 0, 16, 16).data;
  const g = [];
  for (let i = 0; i < d.length; i += 4) g.push((d[i] + d[i + 1] + d[i + 2]) / 3);
  return g;
}

async function knownMap(img, crop) {
  const t = thumb(img, crop);
  const ratio = (crop[2] - crop[0]) / (crop[3] - crop[1]);
  for (const m of state.maps.slice(-15)) {
    const r = (m.crop[2] - m.crop[0]) / (m.crop[3] - m.crop[1]);
    if (Math.abs(r - ratio) > 0.03) continue;
    const other = await loadMapImage(m).catch(() => null);
    if (!other) continue;
    const u = thumb(other, m.crop);
    const diff = t.reduce((sum, v, i) => sum + Math.abs(v - u[i]), 0) / t.length;
    if (diff < 6) return m;
  }
  return null;
}

/** Morning: the team leader's map -> placed, area info loaded -> info picture. */
/**
 * The team leader's map -> placed, area info loaded -> info picture.
 * Used by the morning automation and by the "Anreichern" button.
 *   reuse: a map that is already in the app is used again (button) instead of skipped (automation)
 *   onStep(step, state, message): progress for 'place', 'info', 'image'
 */
async function enrichLeaderMap({ dataUrl, date, frame = ui.frame, reuse = false, onStep = () => {} }) {
  const img = await loadImg(dataUrl);
  const crop = guessCrop(img);
  let m = await knownMap(img, crop);
  if (m && !reuse) return { ok: true, duplicate: true };
  showTab('map');
  if (m) {
    await selectMap(m.id);
    if (!m.affine) {
      onStep('place', 'bad', 'noch nicht eingepasst');
      return { ok: false, error: 'Diese Karte ist schon in der App, aber noch nicht eingepasst. Bitte unter „Ausgewählte Karte → Von Hand“ einpassen und dann erneut anreichern.' };
    }
    onStep('place', 'done', 'schon in der App');
  } else {
    onStep('place', 'busy', 'sucht, wo der Ausschnitt in Wien liegt …');
    m = await fm.addMap({ date, dataUrl, width: img.naturalWidth, height: img.naturalHeight, crop });
    state.maps.push(m);
    await selectMap(m.id);
    await runAutoGeoref();
    if (!selectedMap()?.affine) {
      onStep('place', 'bad', 'nicht gefunden');
      return { ok: false, error: 'Die Karte ließ sich nicht automatisch einpassen. Bitte unter „Ausgewählte Karte → Von Hand“ einpassen (3–4 Kreuzungen anklicken) und dann erneut anreichern – die Karte wird wiedererkannt.' };
    }
    onStep('place', 'done', 'eingepasst');
  }
  onStep('info', 'busy', 'wird geladen …');
  if (ui.extras.mapId !== m.id || (!ui.extras.loading && !ui.extras.data)) loadExtras();
  await waitFor(() => ui.extras.mapId === m.id && !ui.extras.loading, 4 * 60000, 'Gebietsinfos');
  if (!ui.exShown) {
    onStep('info', 'bad', ui.extras.error || 'nicht geladen');
    return { ok: false, error: `Gebietsinfos nicht geladen: ${ui.extras.error || 'unbekannter Fehler'}` };
  }
  const sh = ui.exShown;
  const info = {
    newBuildings: sh.newBuildings.length,
    dorms: sh.dorms.length,
    council: sh.councilHousing.filter((c) => c.lift === 'wahrscheinlich').length,
    councilMaybe: sh.councilHousing.filter((c) => c.lift === 'möglich').length,
  };
  onStep('info', 'done', `${info.newBuildings} Neubauten · ${info.dorms} Heime · ${info.council} + ${info.councilMaybe} Gemeindebauten`);
  onStep('image', 'busy', 'wird gezeichnet …');
  const image = await infoCardDataUrl(frame);
  onStep('image', 'done', 'fertig');
  return { ok: true, image, info, mapId: m.id };
}

/** Morning automation: like the button, but a map that is already in the app is skipped. */
function autoMorning({ dataUrl, date }) {
  return enrichLeaderMap({ dataUrl, date });
}

// ---------------------------------------------------------------- "Anreichern" by hand
const enrich = { busy: false, result: null };

function enrichText(info, date) {
  const parts = [];
  if (info.newBuildings) parts.push(`${info.newBuildings} ${info.newBuildings === 1 ? 'Neubau' : 'Neubauten'} seit 2011`);
  if (info.dorms) parts.push(`${info.dorms} ${info.dorms === 1 ? 'Studentenheim' : 'Studentenheime'}`);
  if (info.council) parts.push(`${info.council} ${info.council === 1 ? 'Gemeindebau' : 'Gemeindebauten'} mit Lift`);
  if (info.councilMaybe) parts.push(`${info.councilMaybe} mit Lift möglich`);
  return `Gebietsinfos für ${fmtDate(date)} 📍\n${parts.length ? `Im Gebiet: ${parts.join(', ')}.` : 'Keine Neubauten, Studentenheime oder Gemeindebauten mit Lift im Gebiet gefunden.'}`;
}

function enrichShow(stage) {
  $('#enrichInput').hidden = stage !== 'input';
  $('#enrichSteps').hidden = stage === 'input';
  $('#enrichResult').hidden = stage !== 'result';
}

function openEnrich() {
  if (!$('#enrichDate').value) $('#enrichDate').value = today();
  if (!enrich.busy) enrichShow(enrich.result ? 'result' : 'input');
  $('#enrichModal').hidden = false;
}

async function runEnrich(dataUrl) {
  if (enrich.busy) return;
  enrich.busy = true;
  enrich.result = null;
  const date = $('#enrichDate').value || today();
  for (const li of document.querySelectorAll('#enrichSteps li')) { li.className = ''; li.querySelector('.msg').textContent = ''; }
  enrichShow('steps');
  const onStep = (step, st, msg) => {
    const li = document.querySelector(`#enrichSteps li[data-step="${step}"]`);
    li.className = st;
    li.querySelector('.msg').textContent = msg || '';
  };
  try {
    const r = await enrichLeaderMap({ dataUrl, date, frame: 'detail', reuse: true, onStep });
    if (!r.ok) { toast(r.error, true); $('#enrichInput').hidden = false; return; } // steps stay visible, a new try is possible
    enrich.result = { ...r, date };
    $('#enrichImg').src = r.image;
    $('#enrichText').value = enrichText(r.info, date);
    enrichShow('result');
  } catch (err) {
    toast(err.message, true);
    enrichShow('input');
  } finally {
    enrich.busy = false;
  }
}

$('#btnEnrich').addEventListener('click', openEnrich);
$('#btnEnrichClose').addEventListener('click', () => { $('#enrichModal').hidden = true; });
$('#btnEnrichAgain').addEventListener('click', () => { enrich.result = null; enrichShow('input'); });
$('#btnEnrichPaste').addEventListener('click', async () => {
  const dataUrl = await fm.readClipboardImage();
  if (!dataUrl) { toast('In der Zwischenablage ist kein Bild. In WhatsApp das Bild öffnen, Rechtsklick → Kopieren.', true); return; }
  await runEnrich(dataUrl);
});
$('#enrichFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) await runEnrich(await readFileAsDataUrl(f));
});
const enrichDrop = $('#enrichInput');
enrichDrop.addEventListener('dragover', (e) => { e.preventDefault(); enrichDrop.classList.add('drag'); });
enrichDrop.addEventListener('dragleave', () => enrichDrop.classList.remove('drag'));
enrichDrop.addEventListener('drop', async (e) => {
  e.preventDefault();
  enrichDrop.classList.remove('drag');
  const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/'));
  if (f) await runEnrich(await readFileAsDataUrl(f));
});
$('#btnEnrichCopyImg').addEventListener('click', async () => {
  await fm.exportClipboard(enrich.result.image);
  toast('Bild in der Zwischenablage – in WhatsApp mit Strg+V einfügen.');
});
$('#btnEnrichCopyText').addEventListener('click', async () => {
  await fm.copyText($('#enrichText').value);
  toast('Text in der Zwischenablage.');
});
$('#btnEnrichSave').addEventListener('click', async () => {
  const r = await fm.exportSave(enrich.result.image, `Gebietsinfos-${enrich.result.date}.jpg`);
  if (r.ok) toast(`Gespeichert: ${r.filePath}`);
});

/** Evening: the day's messages -> houses entered -> day map with house numbers. */
async function autoEvening({ batches, date }) {
  $('#msgDate').value = date;
  const dayMap = state.maps.filter((m) => m.affine && m.date === date).at(-1)
    || state.maps.filter((m) => m.affine).sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1);
  if (dayMap && dayMap.id !== ui.selectedMapId) await selectMap(dayMap.id, { followDate: false });
  const b = (batches || []).filter(Boolean).map((x) => x.map((msg) => ({ ...msg, day: dayFromLabel(msg.date_label, date) })));
  const rows = b.length ? await buildRows(b) : [];
  // no one checks the list: take every address that was found and lies in or near the area
  rows.forEach((r) => { r.use = !!r.geo?.ok && !r.geo.far; });
  const ofDay = rows.filter((r) => r.date === date);
  const unsure = ofDay.filter((r) => r.use && statusOf(r).cls === 'warn').length;
  const notFound = ofDay.filter((r) => !r.use).length;
  if (rows.some((r) => r.use)) await commitRows(rows);
  if (dayMap && dayMap.id !== ui.selectedMapId) await selectMap(dayMap.id, { followDate: false });
  ui.dayFilter = 'all';
  renderFilter();
  await refreshSegments();
  const todayCount = state.visits.filter((v) => v.date === date).length;
  if (!todayCount) return { ok: true, info: { today: 0 } };
  const labels = ui.labels;
  ui.labels = true; // house numbers of the visited houses, as in the evening pictures so far
  try {
    const { dataUrl } = await exportCanvas();
    const total = dayMap ? state.visits.filter((v) => Number.isFinite(v.lon) && inCrop(dayMap, [v.lon, v.lat])).length : 0;
    return { ok: true, image: dataUrl, info: { today: todayCount, total, unsure, notFound, dateLabel: fmtDate(date) } };
  } finally {
    ui.labels = labels;
    redraw();
  }
}

if (fm.onAutoCall) {
  fm.onAutoCall(async (fn, args) => {
    if (fn === 'morning') return autoMorning(args);
    if (fn === 'evening') return autoEvening(args);
    throw new Error(`unbekannter Schritt ${fn}`);
  });
}

const AUTO_FIELDS = {
  enabled: ['#autoEnabled', 'checked'], mode: ['#autoMode', 'value'], group: ['#autoGroup', 'value'], leader: ['#autoLeader', 'value'],
  morning: ['#autoMorning', 'checked'], morningFrom: ['#autoMorningFrom', 'value'], morningTo: ['#autoMorningTo', 'value'],
  interval: ['#autoInterval', 'value'], evening: ['#autoEvening', 'checked'], eveningAt: ['#autoEveningAt', 'value'],
};

function renderAuto(st) {
  if (!st) return;
  for (const [k, [sel, prop]] of Object.entries(AUTO_FIELDS)) if (document.activeElement !== $(sel)) $(sel)[prop] = st.config[k];
  $('#autoStartWin').checked = !!state.settings.startWithWindows;
  const s = $('#autoStatus');
  s.className = `status ${st.running ? '' : st.config.enabled ? 'ok' : ''}`;
  s.textContent = !st.platformOk ? 'Nur unter Windows verfügbar.'
    : st.running ? (st.running === 'morning' ? 'Schaut gerade nach der Karte …' : 'Abendbericht läuft …')
      : st.config.enabled ? (st.config.mode === 'send' ? 'An – sendet selbstständig' : 'An – Probelauf') : 'Aus';
  for (const id of ['#btnAutoTest', '#btnAutoMorning', '#btnAutoEvening']) $(id).disabled = !!st.running || !st.platformOk;
  const log = $('#autoLog');
  log.innerHTML = '';
  for (const e of [...st.log].reverse()) {
    const t = new Date(e.at);
    log.append(el('li', { class: e.level }, el('time', {}, `${fmtDate(t.toLocaleDateString('sv-SE'))} ${t.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}`), e.text));
  }
}

async function saveAuto(extra = {}) {
  const patch = { ...extra };
  for (const [k, [sel, prop]] of Object.entries(AUTO_FIELDS)) patch[k] = $(sel)[prop];
  renderAuto(await fm.autoConfig(patch));
  state = await fm.state();
}

if (fm.autoStatus) {
  fm.onAutoStatus(renderAuto);
  fm.autoStatus().then(renderAuto).catch(() => {});
  for (const [, [sel]] of Object.entries(AUTO_FIELDS)) {
    if (sel === '#autoEnabled' || sel === '#autoMode') continue;
    $(sel).addEventListener('change', () => saveAuto());
  }
  $('#autoEnabled').addEventListener('change', async (e) => {
    if (e.target.checked && $('#autoMode').value === 'send'
      && !window.confirm(`Ab jetzt postet die App selbstständig in „${$('#autoGroup').value}“. Einschalten?`)) { e.target.checked = false; return; }
    await saveAuto();
  });
  $('#autoMode').addEventListener('change', async (e) => {
    if (e.target.value === 'send' && $('#autoEnabled').checked
      && !window.confirm(`Ab jetzt sendet die App Infokarte und Tageskarte selbstständig in „${$('#autoGroup').value}“. Sicher?`)) { e.target.value = 'probe'; return; }
    await saveAuto();
  });
  $('#autoStartWin').addEventListener('change', (e) => saveAuto({ startWithWindows: e.target.checked }));
  const runBtn = (id, call) => $(id).addEventListener('click', async () => {
    try {
      const r = await call();
      if (r?.text) toast(r.text, !r.ok);
      else if (r && r.ok === false) toast(r.error, true);
    } catch (err) { toast(err.message, true); }
  });
  runBtn('#btnAutoTest', () => fm.autoTest());
  runBtn('#btnAutoMorning', () => fm.autoRun('morning'));
  runBtn('#btnAutoEvening', () => fm.autoRun('evening'));
} else {
  $('#autoCard').hidden = true;
}

// ---------------------------------------------------------------- automatic updates
function renderUpdate(u) {
  if (!u) return;
  const banner = $('#updateBanner');
  const status = $('#updateStatus');
  const texts = {
    dev: 'Updates gibt es nur in der installierten App.',
    idle: '',
    checking: 'Suche nach Updates …',
    current: `Du hast die neueste Version (${u.current}).`,
    downloading: `Version ${u.version} wird geladen … ${u.percent || 0} %`,
    ready: `Version ${u.version} ist bereit.`,
    error: `Update-Prüfung fehlgeschlagen: ${u.error || 'unbekannter Fehler'}`,
  };
  status.textContent = texts[u.state] ?? '';
  status.className = `status ${u.state === 'error' ? 'bad' : u.state === 'ready' || u.state === 'current' ? 'ok' : ''}`;
  banner.innerHTML = '';
  banner.hidden = !['downloading', 'ready'].includes(u.state);
  if (u.state === 'downloading') banner.append(`Update ${u.version} wird geladen … ${u.percent || 0} %`);
  if (u.state === 'ready') {
    banner.append(`Version ${u.version} ist bereit`,
      el('button', { class: 'btn small primary', onclick: () => fm.installUpdate() }, 'Jetzt neu starten'));
  }
}
if (fm.onUpdate) {
  fm.onUpdate(renderUpdate);
  fm.updateStatus().then(renderUpdate).catch(() => {});
  $('#btnCheckUpdates').addEventListener('click', async () => renderUpdate(await fm.checkUpdates()));
} else {
  $('#btnCheckUpdates').disabled = true;
}

// Any failed action (e.g. no connection) shows up as a message instead of failing silently.
window.addEventListener('unhandledrejection', (e) => {
  e.preventDefault();
  toast(e.reason?.message || String(e.reason), true);
});

init().catch((err) => toast(`Start fehlgeschlagen: ${err.message}`, true));
