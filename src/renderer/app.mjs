// The app window: map view with the team leader's screenshots and the visits, the messages tab
// (WhatsApp screenshots -> addresses) and the settings.
import { mergeMessages, resolveVisits, dayFromLabel, normalizeText } from '../core/addresses.mjs';
import { toMerc, toLonLat, applyAffine, invertAffine } from '../core/geo.mjs';
import { detectArea, pointInPolygon } from '../core/area.mjs';
import { streetSegments, streetKey, chainLines, snapToStreets, pathAlong } from '../core/streets.mjs';
import { areaSummary } from '../core/summary.mjs';
import { TileCache, drawScene, toScreen, toMap, sceneExtent, viewForExtent, renderExport, renderDetailMap, dayColorMap } from './render.mjs';
import { guessCrop, autoGeoref, mapCenter } from './georef.mjs';
import { $, $$, IS_MAC, PASTE_KEYS, el, icon, setChildren, today, fmtDate, formatCost, toast, confirmDialog, dialogOpen, readFileAsDataUrl, loadImg, imageFiles, dropTarget, onClick } from './dom.mjs';
import { openManualGeoref } from './manual-georef.mjs';
import { setupEnrichDialog, enrichDialogOpen, enrichFromDataUrl } from './enrich-dialog.mjs';
import { setupAutomationSettings } from './automation-settings.mjs';
import { setupUpdates } from './updates.mjs';

const fm = window.fm;

/** Everything saved by the main process: { settings, maps, visits, drawings, hasApiKey, ... } */
let state;
const images = new Map(); // map id -> HTMLImageElement (with .ready promise)
const areas = new Map(); // map id -> working area detected in the screenshot (blue border)
const areaStreets = new Map(); // rounded centre -> [{ name, chains }] for drawing by hand

const ui = {
  tab: 'map',
  selectedMapId: null,
  hiddenDays: new Set(), // days ticked off in the list of days (kept per map, see daysOf)
  areaOnly: true, // show only what lies in the area of the selected map
  labels: false, // house numbers next to the visits
  mode: 'lines', // 'lines' = red lines along the street, 'points'
  frame: 'screenshot', // picture for sharing: 'screenshot' | 'detail' | 'surroundings'
  hoverId: null,
  selected: null, // { kind: 'visit' | 'drawing' | 'council', id }
  draw: null, // { points: [merc], snaps, steps, streets } while drawing a street by hand
  shots: [], // WhatsApp screenshots waiting to be read: { dataUrl, error }
  rows: null, // addresses read from them, for checking
  geometry: new Map(), // streetKey -> centre lines (lon/lat)
  seg: { segments: [], unmatched: [] }, // marked street sections of the shown visits
  extras: { mapId: null, data: null, loading: false, error: null }, // area info of the selected map
  exShown: null, // the part of it inside the drawn border, as shown
  showEx: { new: true, dorm: true, council: true, maybe: true },
};

const byDateAsc = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

// ---------------------------------------------------------------- colour scheme
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
  const choice = ['light', 'dark'].includes(state?.settings.theme) ? state.settings.theme : 'system';
  document.documentElement.dataset.theme = choice === 'system' ? (systemDark.matches ? 'dark' : 'light') : choice;
  for (const b of $$('#themeSelect button')) b.classList.toggle('active', b.dataset.theme === choice);
  redraw();
}
systemDark.addEventListener('change', applyTheme);
for (const b of $$('#themeSelect button')) {
  b.addEventListener('click', async () => {
    state = await fm.setSettings({ theme: b.dataset.theme });
    applyTheme();
  });
}

// ---------------------------------------------------------------- tabs
function showTab(name) {
  for (const b of $$('nav button')) b.classList.toggle('active', b.dataset.tab === name);
  for (const s of $$('.tab')) s.classList.toggle('active', s.id === `tab-${name}`);
  ui.tab = name;
  if (name === 'map') resizeMap();
}
for (const b of $$('nav button')) b.addEventListener('click', () => showTab(b.dataset.tab));

// ---------------------------------------------------------------- data helpers
const mapUrl = (m) => `${state.assetBase}maps/${m.file}`;
const mapById = (id) => state.maps.find((m) => m.id === id) || null;
const selectedMap = () => mapById(ui.selectedMapId);
const placing = new Map(); // map id -> state of its automatic placement shown in the list (see runAutoGeoref)
const newestFirst = (maps) => [...maps].sort((a, b) => ((b.createdAt || b.date) > (a.createdAt || a.date) ? 1 : -1));

function loadMapImage(m) {
  if (images.has(m.id)) return images.get(m.id).ready;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.ready = new Promise((resolve, reject) => {
    img.onload = () => { resolve(img); redraw(); };
    img.onerror = () => { images.delete(m.id); reject(new Error('Der Screenshot dieser Karte konnte nicht geladen werden.')); };
  });
  img.ready.catch(() => {}); // callers that do not wait for it must not cause an "unhandled" message
  img.src = mapUrl(m);
  images.set(m.id, img);
  return img.ready;
}

/** The days ticked off are stored with each map ("hiddenDays"): every map keeps its own choice of
 *  days, and days added later are shown until they are ticked off. */
function loadHiddenDays() {
  ui.hiddenDays = new Set(selectedMap()?.hiddenDays || []);
}

async function saveHiddenDays() {
  const m = selectedMap();
  const hiddenDays = [...ui.hiddenDays].sort();
  if (m) m.hiddenDays = (await fm.updateMap(m.id, { hiddenDays })).hiddenDays;
}

function inDayFilter(date) {
  return !ui.hiddenDays.has(date);
}

/** The single day shown, if exactly one is ticked. */
function singleShownDay() {
  const shown = [...new Set([...areaVisits(), ...areaDrawings()].map((v) => v.date))].filter(inDayFilter);
  return shown.length === 1 ? shown[0] : null;
}

/**
 * The area a placed map stands for: its screenshot plus a margin (houses just outside still belong
 * to the shift). Returns a test for [lon, lat]; without a placed map everything belongs.
 * This keeps the districts apart: the visits of an earlier area never show up on a new map.
 */
function areaTest(m = selectedMap()) {
  if (!ui.areaOnly || !m?.affine) return () => true;
  const [x0, y0, x1, y1] = m.crop;
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => applyAffine(m.affine, p));
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const margin = Math.max(400, 0.2 * Math.max(maxX - minX, maxY - minY)); // mercator units, 400 is about 270 m
  return (lonlat) => {
    const [x, y] = toMerc(lonlat);
    return x >= minX - margin && x <= maxX + margin && y >= minY - margin && y <= maxY + margin;
  };
}
const placedVisits = () => state.visits.filter((v) => Number.isFinite(v.lon));
const areaVisits = (inArea = areaTest()) => placedVisits().filter((v) => inArea([v.lon, v.lat]));
const areaDrawings = (inArea = areaTest()) => state.drawings.filter((d) => d.coords?.length && inArea(d.coords[0]));
const visibleVisits = () => areaVisits().filter((v) => inDayFilter(v.date));
const visibleDrawings = () => areaDrawings().filter((d) => inDayFilter(d.date));

/** The selected map, if it is placed, with its picture (for drawing). */
function shownMaps() {
  const m = selectedMap();
  return m?.affine ? [{ ...m, img: images.get(m.id) }] : [];
}

/** Is a place on the map part of the screenshot? */
function inCrop(m, lonlat, inv = invertAffine(m.affine)) {
  const [px, py] = applyAffine(inv, toMerc(lonlat));
  const [x0, y0, x1, y1] = m.crop;
  return px >= x0 && py >= y0 && px <= x1 && py <= y1;
}

/** Reload everything after a change and refresh all views. */
async function reloadState() {
  state = await fm.state();
  renderSaved();
  renderFilter();
  renderSelCard();
  redraw();
}

// ---------------------------------------------------------------- map view
const canvas = $('#map');
const ctx = canvas.getContext('2d');
const tiles = new TileCache('', 'ortho', () => redraw());
/** { cx, cy, res, w, h }: centre in mercator metres, metres per pixel, size in pixels */
let view = { cx: 0, cy: 0, res: 1.2, w: 800, h: 600 };
let viewReady = false;
let raf = 0;
const MIN_RES = 0.12, MAX_RES = 40;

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
    $('#emptyState').hidden = state.maps.length > 0 || state.visits.length > 0 || state.drawings.length > 0;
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
  const ext = sceneExtent(shownMaps(), visibleVisits(), 40, visibleDrawings());
  if (ext) view = viewForExtent(ext, view.w, view.h);
  redraw();
}

/** Zooms by a factor, keeping the spot `p` (screen pixels, default: the centre) where it is. */
function zoomBy(f, p = [view.w / 2, view.h / 2]) {
  const before = toMap(view, p);
  view = { ...view, res: Math.min(MAX_RES, Math.max(MIN_RES, view.res * f)) };
  const after = toMap(view, p);
  view = { ...view, cx: view.cx + before[0] - after[0], cy: view.cy + before[1] - after[1] };
  redraw();
}

const pointerPos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy, moved: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag) { hover(pointerPos(e)); return; }
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
    drag.moved = true;
    canvas.classList.add('drag');
    $('#tooltip').hidden = true;
  }
  if (drag.moved) {
    view = { ...view, cx: drag.cx - (e.clientX - drag.x) * view.res, cy: drag.cy + (e.clientY - drag.y) * view.res };
    redraw();
  }
});
canvas.addEventListener('pointerup', (e) => {
  const click = drag && !drag.moved;
  drag = null;
  canvas.classList.remove('drag');
  if (!click) return;
  const p = pointerPos(e);
  if (ui.draw) addDrawPoint(p);
  else select(hitTest(p) || councilAt(p));
});
canvas.addEventListener('pointercancel', () => { drag = null; canvas.classList.remove('drag'); });
canvas.addEventListener('pointerleave', () => {
  $('#tooltip').hidden = true;
  if (ui.hoverId) { ui.hoverId = null; redraw(); }
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  zoomBy(Math.exp(e.deltaY * 0.0015), pointerPos(e));
}, { passive: false });

$('#btnFit').addEventListener('click', fitAll);
$('#btnZoomIn').addEventListener('click', () => zoomBy(1 / 1.5));
$('#btnZoomOut').addEventListener('click', () => zoomBy(1.5));

function distToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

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

const underMouse = (p) => (c) => c.rings.some((r) => pointInPolygon(p, r.map((q) => toScreen(view, toMerc(q)))));

/** Council housing under the mouse (also hidden ones, so a wrong estimate can be fixed). */
function councilAt(p) {
  const c = (ui.exShown?.councilAll || []).find(underMouse(p));
  return c ? { kind: 'council', id: c.id } : null;
}

const facts = (...parts) => parts.filter(Boolean).join(' · ');
const councilFacts = (c) => facts(c.year && `Baujahr ${c.year}`, c.floors && `${c.floors} Geschosse`, c.apartments && `${c.apartments} Wohnungen`);

/** Tooltip lines for a new building, dorm or council block under the mouse, or null. */
function extraTooltip(p) {
  const sh = ui.exShown;
  if (!sh) return null;
  const near = (x) => { const s = toScreen(view, toMerc([x.lon, x.lat])); return Math.hypot(s[0] - p[0], s[1] - p[1]) < 10; };
  const d = sh.dorms.find(near);
  if (d) return [d.name, d.address, d.places ? `${d.places} Plätze` : null];
  const b = sh.newBuildings.find(near);
  if (b) return [`Neubau ${b.completed || ''}`.trim(), b.type, facts(b.floors && `${b.floors} Geschosse`, b.apartments && `${b.apartments} Wohnungen`)];
  const c = sh.councilHousing.find(underMouse(p));
  if (c) {
    return [`Gemeindebau: ${c.name}`, c.address !== c.name ? c.address : null, councilFacts(c),
      c.corrected ? `Lift: ${c.lift === 'wahrscheinlich' ? 'ja' : 'nein'} (von dir korrigiert)` : `Lift: ${c.lift} (Schätzung) – anklicken zum Korrigieren`];
  }
  return null;
}

function showTooltip(p, ...kids) {
  const tip = $('#tooltip');
  setChildren(tip, kids);
  tip.hidden = false;
  tip.style.left = `${p[0] + 14}px`;
  tip.style.top = `${p[1] + 14}px`;
}

function hover(p) {
  if (ui.draw) return;
  const hit = hitTest(p);
  const visit = hit?.kind === 'visit' ? state.visits.find((v) => v.id === hit.id) : null;
  canvas.style.cursor = hit ? 'pointer' : '';
  if ((visit?.id || null) !== ui.hoverId) { ui.hoverId = visit?.id || null; redraw(); }
  if (visit) {
    showTooltip(p, el('b', {}, visit.label), el('br'), facts(fmtDate(visit.date), visit.time, visit.person),
      visit.note ? el('div', { class: 'status warn' }, visit.note) : null);
    return;
  }
  const lines = extraTooltip(p)?.filter(Boolean);
  if (lines) showTooltip(p, lines.flatMap((l, i) => (i ? [el('br'), l] : [el('b', {}, l)])));
  else $('#tooltip').hidden = true;
}

// ---------------------------------------------------------------- selection: fix or delete one entry
function select(sel) {
  ui.selected = sel;
  renderSelCard();
  redraw();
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

function renderSelCard() {
  const card = $('#selCard');
  const sel = ui.selected;
  const closeBtn = el('button', { class: 'iconbtn close', title: 'Schließen', onclick: () => select(null) }, icon('x'));

  if (sel?.kind === 'council') {
    const c = (ui.exShown?.councilAll || []).find((x) => x.id === sel.id);
    if (c) {
      const ov = (state.settings.liftOverrides || {})[c.id];
      const choice = (value, text) => el('button', { class: `btn small ${ov === value ? 'primary' : ''}`, onclick: () => setLiftOverride(c.id, value) }, text);
      card.hidden = false;
      setChildren(card, closeBtn,
        el('h4', {}, c.name),
        el('div', { class: 'meta' }, councilFacts(c)),
        el('div', { class: 'status' }, ov ? `Lift: ${ov} (von dir festgelegt)` : `Lift laut Schätzung: ${c.lift}`),
        el('div', { class: 'row' }, choice('ja', 'Lift ja'), choice('nein', 'Lift nein'),
          ov ? el('button', { class: 'btn small ghost', onclick: () => setLiftOverride(c.id, null) }, 'Schätzung') : null));
      return;
    }
  }

  const v = sel?.kind === 'visit' ? state.visits.find((x) => x.id === sel.id) : null;
  const d = sel?.kind === 'drawing' ? state.drawings.find((x) => x.id === sel.id) : null;
  if (!v && !d) { card.hidden = true; ui.selected = null; return; }
  card.hidden = false;
  const dateInput = el('input', { type: 'date', value: (v || d).date });
  const move = async () => {
    if (!dateInput.value) return;
    if (v) await fm.updateVisit(v.id, { date: dateInput.value });
    else {
      // a drawing cannot be changed, so it is saved again for the other day
      await fm.addDrawing({ date: dateInput.value, coords: d.coords, note: d.note });
      await fm.deleteDrawings([d.id]);
      ui.selected = null;
    }
    await reloadState();
    toast(`Auf den ${fmtDate(dateInput.value)} verschoben.`);
  };
  setChildren(card, closeBtn,
    el('h4', {}, v ? v.label : 'Von Hand eingezeichnet'),
    el('div', { class: 'meta' }, v ? facts(v.time, v.person) || 'ohne Uhrzeit' : 'Linie für eine Gasse, die nicht im Chat stand'),
    v?.note ? el('div', { class: 'status warn' }, v.note) : null,
    el('label', { class: 'row between' }, 'Tag', dateInput),
    el('div', { class: 'row' },
      el('button', { class: 'btn small grow', onclick: move }, 'Tag ändern'),
      el('button', { class: 'btn small danger-solid grow', onclick: deleteSelected }, icon('trash'), 'Löschen')));
}

async function deleteSelected() {
  const sel = ui.selected;
  if (sel?.kind === 'visit') await fm.deleteVisits([sel.id]);
  else if (sel?.kind === 'drawing') await fm.deleteDrawings([sel.id]);
  else return; // council housing is not an entry of ours
  ui.selected = null;
  await reloadState();
  toast('Gelöscht.');
}

// ---------------------------------------------------------------- drawing a street by hand
async function streetsForDrawing() {
  const [lon, lat] = toLonLat([view.cx, view.cy]);
  const key = `${lon.toFixed(2)},${lat.toFixed(2)}`;
  if (!areaStreets.has(key)) {
    const raw = await fm.streetsAround([lon, lat]).catch(() => []);
    if (!raw.length) return []; // offline: draw freely, and ask again next time
    areaStreets.set(key, raw.map((st) => ({ name: st.name, chains: chainLines(st.lines.map((l) => l.map(toMerc))) })));
  }
  return areaStreets.get(key);
}

function updateDrawBar() {
  const n = ui.draw?.points.length || 0;
  $('#drawInfo').textContent = n === 0 ? 'Anfang der Gasse anklicken, dann das Ende.'
    : n === 1 ? 'Jetzt das Ende anklicken.' : 'Weiter klicken oder „Fertig“ (Enter).';
  $('#btnDrawDone').disabled = n < 2;
}

async function startDrawing() {
  const draw = { points: [], snaps: [], steps: [], streets: [] };
  ui.draw = draw;
  select(null);
  $('#btnDraw').classList.add('on');
  $('#drawBar').hidden = false;
  canvas.classList.add('drawing');
  const singleDay = singleShownDay();
  $('#drawDate').value = singleDay || $('#drawDate').value || today();
  updateDrawBar();
  draw.streets = await streetsForDrawing();
}

function stopDrawing() {
  ui.draw = null;
  $('#btnDraw').classList.remove('on');
  $('#drawBar').hidden = true;
  canvas.classList.remove('drawing');
  redraw();
}

/** A click while drawing: snaps to the street and, on the same street, follows its bends. */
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

function undoDrawPoint() {
  const d = ui.draw;
  if (!d?.steps.length) return;
  d.points.splice(d.points.length - d.steps.pop());
  d.snaps.pop();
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

$('#btnDraw').addEventListener('click', () => (ui.draw ? stopDrawing() : startDrawing()));
$('#btnDrawCancel').addEventListener('click', stopDrawing);
$('#btnDrawUndo').addEventListener('click', undoDrawPoint);
onClick($('#btnDrawDone'), finishDrawing);

// ---------------------------------------------------------------- sidebar: the team leader's maps
function renderMapList() {
  const maps = [...state.maps].sort(byDateAsc).reverse();
  setChildren($('#mapList'), maps.map((m) => el('li', { class: m.id === ui.selectedMapId ? 'sel' : '', onclick: () => selectMap(m.id) },
    el('img', { src: mapUrl(m), alt: '' }),
    el('div', { class: 'meta' },
      el('span', {}, fmtDate(m.date)),
      placing.has(m.id)
        ? el('span', { class: 'chip' }, placing.get(m.id))
        : el('span', { class: `chip ${m.affine ? 'ok' : 'warn'}` }, m.affine ? 'eingepasst' : 'nicht eingepasst')))));
}

function renderMapPanel() {
  const m = selectedMap();
  $('#mapPanel').hidden = !m;
  if (!m) return;
  $('#mapDate').value = m.date;
  const st = $('#georefStatus');
  const job = georefs.get(m.id) || (placing.has(m.id) ? { text: placing.get(m.id) === 'wartet …' ? 'Wartet, bis andere Karten eingepasst sind …' : 'Wird eingepasst …' } : null);
  st.className = `pill ${job ? (job.error ? 'bad' : 'busy') : m.affine ? 'ok' : 'warn'}`;
  st.textContent = job ? job.text
    : !m.affine ? 'Noch nicht eingepasst'
      : m.georefMethod === 'manual' ? `Von Hand eingepasst (± ${m.rmsMeters?.toFixed(1)} m)`
      : m.georefMethod === 'labels' ? 'Ungefähr eingepasst – bitte kurz prüfen' : 'Automatisch eingepasst';
  $('#btnAuto').disabled = placing.has(m.id);
  const [x0, y0, x1, y1] = m.crop;
  const set = (id, max, val) => { const i = $(id); i.max = max; i.value = val; };
  set('#cropTop', m.height / 2, y0);
  set('#cropBottom', m.height / 2, m.height - y1);
  set('#cropLeft', m.width / 2, x0);
  set('#cropRight', m.width / 2, m.width - x1);
  $('#opacity').value = m.opacity ?? 1;
}

/** Selecting a map shows the days ticked for it (at first all days, earlier ones in lighter red). */
function followMapDate(m) {
  if (!m) return;
  renderFilter();
}

async function selectMap(id, { followDate = true } = {}) {
  ui.selectedMapId = id;
  loadHiddenDays();
  renderMapList();
  renderMapPanel();
  const m = selectedMap();
  if (followDate) followMapDate(m);
  if (m) await loadMapImage(m).catch((err) => toast(err.message, true));
  redraw();
  loadExtras();
}

/** Saves a change of a map (by id, so a change of selection meanwhile does no harm). */
async function patchMap(id, patch) {
  const m = mapById(id);
  if (!m) return;
  Object.assign(m, await fm.updateMap(id, patch));
  if ('crop' in patch || 'affine' in patch) {
    areas.delete(id); // the working area depends on crop and placement
    if (id === ui.selectedMapId) {
      if ('affine' in patch) loadExtras(true); else computeExShown();
      renderInfoCard();
    }
  }
  renderMapList();
  renderMapPanel();
  redraw();
}

async function addMapFromDataUrl(dataUrl, date = today(), { select = true } = {}) {
  const img = await loadImg(dataUrl);
  const m = await fm.addMap({ date, dataUrl, width: img.naturalWidth, height: img.naturalHeight, crop: guessCrop(img) });
  state.maps.push(m);
  if (select) await selectMap(m.id); else renderMapList();
  return m;
}

/** A new screenshot from paste, file or the empty state: add it and place it. */
async function addAndPlaceMap(dataUrl, date = today()) {
  const m = await addMapFromDataUrl(dataUrl, date);
  toast('Karte hinzugefügt – wird eingepasst …');
  await runAutoGeoref(m);
}

/** The day a picture file is from: from its name ("WhatsApp Image 2026-11-19 at 08.15.32.jpeg",
 *  "IMG-20261119-WA0003.jpg", "Screenshot 2026-11-19 …"), else from when the file was saved. */
function dateOfFile(f) {
  const n = f.name || '';
  const m = n.match(/(20\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return f.lastModified ? new Date(f.lastModified).toLocaleDateString('sv-SE') : today();
}

/** Several screenshots at once (dragged in or chosen): all go into the list right away, each with the
 *  date of its file, and are then placed one after another in the background. */
async function addMapFiles(files) {
  files = imageFiles(files);
  if (!files.length) return;
  if (files.length === 1) { await addAndPlaceMap(await readFileAsDataUrl(files[0]), dateOfFile(files[0])); return; }
  const added = [];
  for (const [i, f] of files.entries()) {
    toast(`Karten werden hinzugefügt … ${i + 1} von ${files.length}`);
    try {
      added.push(await addMapFromDataUrl(await readFileAsDataUrl(f), dateOfFile(f), { select: false }));
    } catch (err) {
      toast(`${f.name}: ${err.message}`, true);
    }
  }
  if (!added.length) return;
  await selectMap(newestFirst(added)[0].id);
  toast(`${added.length} Karten hinzugefügt – sie werden jetzt nacheinander eingepasst (je bis zu einer Minute). Du kannst inzwischen weiterarbeiten.`);
  for (const m of added) runAutoGeoref(m, { quiet: true });
}

/** Automatic placements running or just failed: map id -> { text, error? } (shown in the map panel). */
const georefs = new Map();
window.__georefs = georefs; // read by the end-to-end test (test/e2e/harness.cjs)

/** Placements wait in a queue; a few run at the same time (each matches in its own worker, i.e. on
 *  its own processor core). `placing`: map id -> what the list shows ("wartet …", "wird eingepasst …"). */
const PARALLEL = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
const georefWaiting = [];
let georefActive = 0;
function runAutoGeoref(m, { quiet = false } = {}) {
  if (placing.has(m.id)) return Promise.resolve(false); // already waiting or running
  placing.set(m.id, 'wartet …');
  renderMapList();
  return new Promise((resolve) => { georefWaiting.push({ m, quiet, resolve }); pumpGeoref(); });
}

function pumpGeoref() {
  while (georefActive < PARALLEL && georefWaiting.length) {
    const { m, quiet, resolve } = georefWaiting.shift();
    georefActive++;
    (async () => {
      if (!mapById(m.id)) return false; // deleted while waiting
      placing.set(m.id, 'wird eingepasst …');
      renderMapList();
      return placeMap(m, { quiet });
    })().catch(() => false).then((ok) => {
      georefActive--;
      placing.delete(m.id);
      renderMapList();
      if (!placing.size && quiet) {
        const open = state.maps.filter((x) => !x.affine).length;
        toast(open ? `Fertig – ${open} Karte(n) konnten nicht eingepasst werden (in der Liste gelb markiert).` : 'Fertig – alle Karten sind eingepasst.', !!open);
      }
      resolve(ok);
      pumpGeoref();
    });
  }
}

/** Finds where the screenshot lies and saves the placement. Resolves to true if it worked. */
async function placeMap(m, { quiet = false } = {}) {
  const progress = (text, error = false) => { georefs.set(m.id, { text, error }); if (ui.selectedMapId === m.id) renderMapPanel(); };
  progress('Suche, wo der Screenshot liegt …');
  try {
    // meanwhile Claude reads the street names on it (tells where in Vienna it is, even far from here)
    const hint = state.claudeReady ? fm.locateMap(m.id).catch(() => null) : null;
    const img = await loadMapImage(m);
    // Earlier placed screenshots look like the new one (same Google Maps style) -> tried first if
    // near; their pictures are only loaded when needed.
    const refs = newestFirst(state.maps.filter((x) => x.id !== m.id && x.affine))
      .map((x) => ({ crop: x.crop, affine: x.affine, load: () => loadMapImage(x) }));
    const res = await autoGeoref({
      img, crop: m.crop, center: toLonLat([view.cx, view.cy]), hint, assetBase: state.assetBase, refs,
      onProgress: progress,
    });
    georefs.delete(m.id);
    await patchMap(m.id, { affine: res.affine, rmsMeters: null, georefMethod: res.approx ? 'labels' : 'auto' });
    if (ui.selectedMapId === m.id) fitAll();
    if (res.approx) toast(`${quiet ? `Karte ${m.date}: ` : ''}ungefähr eingepasst (über ${res.via === 'Straßennamen' ? `${res.labels} Straßennamen` : `${res.via} und Straßennamen`}) – bitte kurz prüfen.`);
    else if (!quiet) toast(`Karte eingepasst (${res.inliers} übereinstimmende Punkte, über ${res.via}${res.confirmed ? ', Straßennamen passen' : ''}).`);
    return true;
  } catch (err) {
    progress(err.message, true); // stays until the next try or a placement by hand
    return false;
  }
}

$('#mapFile').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  await addMapFiles(files);
});
$('#btnEmptyFile').addEventListener('click', () => $('#mapFile').click());
// Leader's screenshots can be dragged from the desktop anywhere onto the map tab; several are added one after another.
dropTarget($('#tab-map'), addMapFiles);
onClick($('#btnEmptyPaste'), async () => {
  const dataUrl = await fm.readClipboardImage();
  if (!dataUrl) throw new Error('In der Zwischenablage ist kein Bild. In WhatsApp das Bild öffnen, Rechtsklick → Kopieren.');
  await addAndPlaceMap(dataUrl);
});
$('#btnAuto').addEventListener('click', () => { const m = selectedMap(); if (m) runAutoGeoref(m); });
$('#btnManual').addEventListener('click', async () => {
  const m = selectedMap();
  if (!m) return;
  openManualGeoref({
    img: await loadMapImage(m), assetBase: state.assetBase, center: [view.cx, view.cy], res: view.res,
    onApply: async ({ affine, rmsMeters }) => {
      georefs.delete(m.id);
      await patchMap(m.id, { affine, rmsMeters, georefMethod: 'manual' });
      fitAll();
      toast(`Eingepasst (Abweichung ± ${rmsMeters.toFixed(1)} m).`);
    },
  });
});
$('#mapDate').addEventListener('change', async (e) => {
  const m = selectedMap();
  if (!m || !e.target.value) return;
  await patchMap(m.id, { date: e.target.value });
  followMapDate(m);
});
$('#opacity').addEventListener('input', (e) => { const m = selectedMap(); if (m) { m.opacity = Number(e.target.value); redraw(); } });
$('#opacity').addEventListener('change', (e) => { const m = selectedMap(); if (m) patchMap(m.id, { opacity: Number(e.target.value) }); });
for (const id of ['#cropTop', '#cropBottom', '#cropLeft', '#cropRight']) {
  const apply = () => {
    const m = selectedMap();
    if (!m) return null;
    m.crop = [Number($('#cropLeft').value), Number($('#cropTop').value), m.width - Number($('#cropRight').value), m.height - Number($('#cropBottom').value)];
    redraw();
    return m;
  };
  $(id).addEventListener('input', apply);
  $(id).addEventListener('change', () => { const m = apply(); if (m) patchMap(m.id, { crop: m.crop }); });
}
onClick($('#btnDeleteMap'), async () => {
  const m = selectedMap();
  if (!m) return;
  const yes = await confirmDialog({ title: `Karte vom ${fmtDate(m.date)} löschen?`, text: 'Die eingetragenen Besuche bleiben erhalten.', ok: 'Löschen', danger: true });
  if (!yes) return;
  await fm.deleteMap(m.id);
  state.maps = state.maps.filter((x) => x.id !== m.id);
  images.delete(m.id);
  areas.delete(m.id);
  const next = [...state.maps].sort(byDateAsc).at(-1);
  await selectMap(next?.id || null);
  renderFilter();
});

// ---------------------------------------------------------------- area info: new buildings, dorms, council housing
/** The working area drawn into the screenshot (blue border), detected once per map. */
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
function inMapArea(m, lonlat, inv) {
  if (!inCrop(m, lonlat, inv)) return false;
  const a = areaOf(m);
  return a ? a.contains(...applyAffine(inv, toMerc(lonlat))) : true;
}

const withLift = (list) => list.filter((c) => c.lift === 'wahrscheinlich');
const maybeLift = (list) => list.filter((c) => c.lift === 'möglich');

/** Filters the loaded area info to the working area and the chosen kinds. */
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
    .filter((c) => c.rings.some((r) => r.some(inside)));
  ui.exShown = {
    newBuildings: ui.showEx.new ? d.newBuildings.filter((b) => inside([b.lon, b.lat])) : [],
    dorms: ui.showEx.dorm ? d.dorms.filter((x) => inside([x.lon, x.lat])) : [],
    councilHousing: ui.showEx.council ? council.filter((c) => c.lift === 'wahrscheinlich' || (ui.showEx.maybe && c.lift === 'möglich')) : [],
    councilAll: council, // for clicking and correcting, also the hidden ones
  };
}

/** Numbers for the legend and the text that goes with the info picture. */
const exCounts = (sh) => ({
  newBuildings: sh.newBuildings.length,
  dorms: sh.dorms.length,
  council: withLift(sh.councilHousing).length,
  councilMaybe: maybeLift(sh.councilHousing).length,
});

function renderInfoCard() {
  const e = ui.extras, sh = ui.exShown;
  const n = sh ? exCounts(sh) : {};
  $('#cntNew').textContent = n.newBuildings ?? '';
  $('#cntDorm').textContent = n.dorms ?? '';
  $('#cntCouncil').textContent = n.council ?? '';
  $('#cntMaybe').textContent = n.councilMaybe ?? '';
  const st = $('#infoStatus');
  st.className = `status ${e.error ? 'warn' : ''}`;
  st.textContent = !selectedMap()?.affine ? 'Erst eine eingepasste Karte wählen.'
    : e.loading ? 'Lade Neubauten … (beim ersten Mal ca. 20 s)'
      : e.error ? `Teilweise nicht geladen: ${e.error}` : '';
  $('#btnInfoCopy').disabled = !sh;
}

async function loadExtras(force = false) {
  const m = selectedMap();
  if (!m?.affine) { ui.extras = { mapId: null, data: null, loading: false, error: null }; ui.exShown = null; renderInfoCard(); redraw(); return; }
  if (!force && ui.extras.mapId === m.id && (ui.extras.data || ui.extras.loading)) return;
  const [x0, y0, x1, y1] = m.crop;
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => toLonLat(applyAffine(m.affine, p)));
  const lons = corners.map((c) => c[0]), lats = corners.map((c) => c[1]);
  const bbox = [Math.min(...lons) - 0.001, Math.min(...lats) - 0.001, Math.max(...lons) + 0.001, Math.max(...lats) + 0.001];
  const job = { mapId: m.id, data: null, loading: true, error: null };
  ui.extras = job;
  ui.exShown = null;
  renderInfoCard();
  let result;
  try {
    const r = await fm.areaLayers(bbox, { force });
    result = { mapId: m.id, data: r, loading: false, error: r.errors?.length ? r.errors.join(' · ') : null };
  } catch (err) {
    result = { mapId: m.id, data: null, loading: false, error: err.message };
  }
  if (ui.extras !== job) return; // another map was selected, or a newer load is running
  ui.extras = result;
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
  const n = exCounts(sh);
  return [
    n.newBuildings ? { kind: 'new', text: `Neubauten seit 2011 · ${n.newBuildings}` } : null,
    n.dorms ? { kind: 'dorm', text: `Studentenheime · ${n.dorms}` } : null,
    n.council ? { kind: 'council', text: `Gemeindebau mit Lift · ${n.council}` } : null,
    n.councilMaybe ? { kind: 'councilMaybe', text: `Gemeindebau, Lift möglich · ${n.councilMaybe}` } : null,
  ].filter(Boolean);
}

const detailTiles = () => ({ ortho: new TileCache(state.assetBase, 'ortho'), overlay: new TileCache(state.assetBase, 'overlay') });
// JPEG keeps the aerial photo at 1–2 MB instead of ~9 MB as PNG.
const toJpeg = (cv) => cv.toDataURL('image/jpeg', 0.9);

/** Picture for the reply to the team leader: his section with the area info, without visits. */
async function infoCardDataUrl(frame = ui.frame) {
  const m = selectedMap();
  if (!m?.affine || !ui.exShown) throw new Error('Erst eine eingepasste Karte mit geladenen Gebietsinfos wählen.');
  await loadMapImage(m);
  const common = { visits: [], drawings: [], title: `Gebietsinfos · ${fmtDate(m.date)}`, mode: ui.mode, segments: [], unmatched: [], extras: ui.exShown, extraRows: extraLegendRows(ui.exShown) };
  const { canvas: cv } = frame === 'detail'
    ? await renderDetailMap({ ...common, ...detailTiles(), map: shownMaps()[0] })
    : await renderExport({ ...common, tiles: new TileCache(state.assetBase, 'ortho'), maps: shownMaps(), frame: 'screenshot' });
  return toJpeg(cv);
}
onClick($('#btnInfoCopy'), async () => {
  await fm.exportClipboard(await infoCardDataUrl());
  toast(`Infokarte in der Zwischenablage – in WhatsApp mit ${PASTE_KEYS} einfügen.`);
});

// ---------------------------------------------------------------- sidebar: visits (filter, legend) and sharing
/** All days with visits or drawings in the area, newest first. */
function areaDays() {
  return [...new Set([...areaVisits(), ...areaDrawings()].map((v) => v.date).filter(Boolean))].sort().reverse();
}

function renderFilter() {
  renderLegend();
  refreshSegments();
}

/** The list of days: tick the days this map shows (also in the pictures for sharing). */
function renderLegend() {
  const days = areaDays();
  const colors = dayColorMap(days.filter(inDayFilter));
  const rows = days.map((date) => {
    const n = areaVisits().filter((v) => v.date === date).length;
    const k = areaDrawings().filter((v) => v.date === date).length;
    const shown = inDayFilter(date);
    const mark = el('span', { class: ui.mode === 'lines' || !n ? 'dash' : 'dot' });
    mark.style.background = shown ? colors.get(date) : 'var(--line-strong)';
    const box = el('input', { type: 'checkbox', checked: shown });
    box.addEventListener('change', () => setDayShown(date, box.checked));
    return el('label', { class: `check day${shown ? '' : ' off'}` }, box, mark, el('span', {}, fmtDate(date)), el('span', { class: 'count' }, `${n} Häuser${k ? ` + ${k} von Hand` : ''}`));
  });
  const m = selectedMap();
  const elsewhere = placedVisits().length - areaVisits().length;
  $('#areaOnlyRow').hidden = !m?.affine || (ui.areaOnly && !elsewhere);
  const hidden = days.filter((d) => !inDayFilter(d)).length;
  $('#dayTools').hidden = days.length < 2;
  $('#daysAll').disabled = !hidden;
  $('#daysNone').disabled = hidden === days.length;
  setChildren($('#legend'),
    rows.length ? rows : el('div', { class: 'none' }, m?.affine && ui.areaOnly ? 'Noch keine Besuche in diesem Gebiet.' : 'Noch keine Besuche.'),
    rows.length && hidden === days.length ? el('div', { class: 'none' }, 'Kein Tag angehakt – auf der Karte ist nichts eingezeichnet.') : null,
    elsewhere > 0 && ui.areaOnly && m?.affine ? el('div', { class: 'none' }, `${elsewhere} Häuser aus anderen Gebieten sind ausgeblendet.`) : null);
}

async function setDayShown(date, shown) {
  if (shown) ui.hiddenDays.delete(date); else ui.hiddenDays.add(date);
  renderFilter();
  await saveHiddenDays();
}

async function setAllDaysShown(shown) {
  ui.hiddenDays = new Set(shown ? [] : areaDays());
  renderFilter();
  await saveHiddenDays();
}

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

function showMode() {
  for (const b of $$('.seg button[data-mode]')) b.classList.toggle('active', b.dataset.mode === ui.mode);
}

async function setMode(mode) {
  ui.mode = mode === 'points' ? 'points' : 'lines';
  showMode();
  renderLegend();
  await refreshSegments();
  state = await fm.setSettings({ displayMode: ui.mode });
}

$('#daysAll').addEventListener('click', () => setAllDaysShown(true));
$('#daysNone').addEventListener('click', () => setAllDaysShown(false));
for (const b of $$('.seg button[data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));
$('#showLabels').addEventListener('change', (e) => { ui.labels = e.target.checked; redraw(); });
$('#areaOnly').addEventListener('change', (e) => { ui.areaOnly = e.target.checked; renderFilter(); fitAll(); });
$('#exportFrame').addEventListener('change', async (e) => {
  ui.frame = e.target.value;
  state = await fm.setSettings({ exportFrame: ui.frame });
});

/** The picture for sharing: { dataUrl, name, outside } (outside = visits that do not fit on it). */
async function exportPicture({ labels = ui.labels } = {}) {
  const maps = shownMaps();
  const visits = visibleVisits();
  const drawings = visibleDrawings();
  if (!maps.length && !visits.length && !drawings.length) throw new Error('Nichts zum Exportieren.');
  const newest = [...visits, ...drawings].map((v) => v.date).sort().at(-1) || selectedMap()?.date || today();
  // The team leader's section needs a placed screenshot; otherwise fall back to the aerial photo.
  const frame = ui.frame !== 'surroundings' && maps.length ? ui.frame : 'surroundings';
  // On his section only the visits there count (the legend would list other areas' days).
  const inv = maps.length ? invertAffine(maps[0].affine) : null;
  const shown = frame === 'surroundings' ? visits : visits.filter((v) => v.date === newest || inCrop(maps[0], [v.lon, v.lat], inv));
  const common = {
    visits: shown, drawings, labels, title: `Besuchte Häuser · Stand ${fmtDate(newest)}`,
    mode: ui.mode, segments: ui.seg.segments, unmatched: ui.seg.unmatched,
    extras: ui.exShown, extraRows: extraLegendRows(ui.exShown),
  };
  const { canvas: cv, outside } = frame === 'detail'
    ? await renderDetailMap({ ...common, ...detailTiles(), map: maps[0] })
    : await renderExport({ ...common, tiles: new TileCache(state.assetBase, 'ortho'), maps, frame });
  return { dataUrl: toJpeg(cv), name: `Karte-${newest}.jpg`, outside };
}

const outsideNote = (outside) => (outside.length
  ? ` Achtung: ${outside.length} Häuser liegen außerhalb des Ausschnitts – dafür „Luftbild mit Umgebung“ wählen.` : '');

onClick($('#btnCopy'), async () => {
  const { dataUrl, outside } = await exportPicture();
  await fm.exportClipboard(dataUrl);
  toast(`Bild in der Zwischenablage – in WhatsApp mit ${PASTE_KEYS} einfügen.${outsideNote(outside)}`, outside.length > 0);
});
onClick($('#btnSave'), async () => {
  const { dataUrl, name, outside } = await exportPicture();
  const r = await fm.exportSave(dataUrl, name);
  if (r.ok) toast(`Gespeichert: ${r.filePath}.${outsideNote(outside)}`, outside.length > 0);
});

// ---------------------------------------------------------------- messages tab: screenshots
function renderShots() {
  $('#dropzone').classList.toggle('filled', ui.shots.length > 0);
  setChildren($('#shots'), ui.shots.map((s, i) => el('div', { class: 'shot' },
    el('img', { src: s.dataUrl, alt: `Screenshot ${i + 1}` }),
    el('button', { title: 'Entfernen', onclick: () => { ui.shots.splice(i, 1); renderShots(); } }, icon('x')),
    s.error ? el('div', { class: 'err' }, s.error) : null)));
  $('#btnClearShots').hidden = !ui.shots.length;
}

async function addShotFiles(files) {
  for (const f of imageFiles(files)) ui.shots.push({ dataUrl: await readFileAsDataUrl(f), error: null });
  renderShots();
}
$('#shotFiles').addEventListener('change', async (e) => { await addShotFiles(e.target.files); e.target.value = ''; });
$('#btnClearShots').addEventListener('click', () => { ui.shots = []; renderShots(); });
dropTarget($('#dropzone'), addShotFiles);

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

// ---------------------------------------------------------------- messages tab: checking the addresses
/** A row of the check list: { ...visit from resolveVisits, date, dateFromChat, quote, geo, use, before } */
function statusOf(row) {
  if (!row.geo?.ok) return { cls: 'bad', text: row.street ? 'nicht gefunden' : 'Gasse unbekannt' };
  if (row.status === 'unsicher' || !row.geo.exact || row.geo.far) return { cls: 'warn', text: 'prüfen' };
  return { cls: 'ok', text: 'passt' };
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
  const label = row.geo.label.toLowerCase();
  return state.visits.filter((v) => v.date !== row.date && String(v.label).toLowerCase() === label);
}

/** Centre of the working area: the current map, else the map view. */
function areaCenter() {
  const m = selectedMap();
  return m?.affine ? mapCenter(m) : toLonLat([view.cx, view.cy]);
}

const ADDRESS_INPUT = /^(.*?)\s*(\d+\s*[a-zA-Z]?(?:\s*-\s*\d+\s*[a-zA-Z]?)?)$/;

/** The user typed another address into a row: look it up again. */
async function correctRow(row, text) {
  const m = text.trim().match(ADDRESS_INPUT);
  if (!m || !m[1]) { toast('Bitte „Gasse Nummer“ eingeben.', true); return; }
  row.street = m[1];
  row.number = m[2].replace(/\s+/g, '');
  [row.geo] = await fm.geocode([{ street: row.street, number: row.number }], areaCenter());
  row.before = earlierVisits(row);
  row.status = 'ok';
  row.note = 'von Hand korrigiert';
  row.use = !!row.geo?.ok;
  renderResults();
}

function renderResults() {
  $('#resultBlock').hidden = !ui.rows;
  if (!ui.rows) return;
  setChildren($('#resultTable tbody'), ui.rows.map((row) => {
    const st = statusOf(row);
    const input = el('input', { type: 'text', value: row.geo?.ok ? row.geo.label : `${row.street || ''} ${row.number}`.trim() });
    input.addEventListener('change', () => correctRow(row, input.value));
    const dateInput = el('input', { type: 'date', value: row.date, title: row.dateFromChat ? 'Datum aus dem Chat' : 'Einsatztag' });
    dateInput.addEventListener('change', () => {
      // late reports ("Nachträge") can be moved to the day they belong to
      row.date = dateInput.value || row.date;
      row.dateFromChat = true;
      row.before = earlierVisits(row);
      renderResults();
    });
    return el('tr', { class: `${row.use ? '' : 'off'} ${st.cls === 'ok' ? '' : st.cls}`.trim() },
      el('td', {}, el('input', { type: 'checkbox', checked: row.use, disabled: !row.geo?.ok, onchange: (e) => { row.use = e.target.checked; renderResults(); } })),
      el('td', {}, dateInput),
      el('td', { class: 'num' }, row.time || ''),
      el('td', {}, row.person || ''),
      el('td', {}, row.quote ? el('span', { class: 'quote' }, row.quote) : null, row.text || ''),
      el('td', {}, input),
      el('td', {}, el('span', { class: `badge ${st.cls}` }, st.text), el('span', { class: 'note' }, rowNote(row))));
  }));
  const n = ui.rows.filter((r) => r.use).length;
  const warn = ui.rows.filter((r) => r.use && statusOf(r).cls === 'warn').length;
  const bad = ui.rows.filter((r) => statusOf(r).cls === 'bad').length;
  $('#resultSummary').textContent = facts(`${n} zum Eintragen`, warn && `${warn} bitte prüfen`, bad && `${bad} nicht gefunden`);
  $('#btnCommit').disabled = n === 0;
}

/** Transcribed messages (per screenshot) -> rows with looked-up addresses. */
async function buildRows(batches, fallbackDay = $('#msgDate').value || today()) {
  const merged = mergeMessages(batches);
  const visits = resolveVisits(merged, { myName: state.settings.myName });
  const qk = (day, time, text) => `${day || ''}|${time}|${text}`;
  const quoteOf = new Map(merged.map((m) => [qk(m.day, m.time, normalizeText(m.text)), m.quote ? `${m.quote.is_me ? 'Du' : m.quote.sender}: ${m.quote.text}` : null]));
  const rows = visits.map((v) => ({
    ...v,
    quote: quoteOf.get(qk(v.day, v.time, v.text)) || null,
    date: v.day || fallbackDay,
    dateFromChat: !!v.day,
  }));
  const known = rows.filter((r) => r.street && r.number);
  const geo = await fm.geocode(known.map((r) => ({ street: r.street, number: r.number })), areaCenter());
  known.forEach((r, i) => { r.geo = geo[i]; });
  for (const r of rows) {
    r.geo ||= { ok: false, reason: r.street ? 'Hausnummer fehlt – bitte ergänzen' : 'Gasse unbekannt' };
    r.use = !!r.geo.ok;
    r.before = earlierVisits(r);
  }
  return rows;
}

/** Dates from WhatsApp's date separators ("12.11.2026", "Gestern", "Montag"), relative to `day`. */
const withDays = (batches, day) => batches.filter(Boolean).map((b) => b.map((m) => ({ ...m, day: dayFromLabel(m.date_label, day) })));

async function readShots() {
  if (!ui.shots.length) { toast('Bitte zuerst WhatsApp-Screenshots einfügen.', true); return; }
  if (!state.claudeReady) { toast('Bitte zuerst in den Einstellungen „Über Claude Code“ wählen oder einen API-Schlüssel eintragen.', true); showTab('settings'); return; }
  const st = $('#readStatus');
  st.className = 'status';
  st.textContent = `${ui.shots.length} Screenshot(s) werden gelesen …`;
  try {
    const res = await fm.transcribe(await Promise.all(ui.shots.map((s) => shrinkForApi(s.dataUrl))));
    if (!res.ok) throw new Error(res.error);
    ui.shots.forEach((s, i) => { s.error = res.errors[i]; });
    renderShots();
    const batches = withDays(res.batches, today());
    if (!batches.length) throw new Error(res.errors.find(Boolean) || 'Nichts erkannt.');
    st.textContent = 'Adressen werden geprüft …';
    ui.rows = await buildRows(batches);
    const failed = res.errors.filter(Boolean).length;
    st.className = failed ? 'status warn' : 'status ok';
    st.textContent = facts(`${ui.rows.length} Adressen aus ${batches.length} Screenshot(s)`, failed && `${failed} Screenshot(s) fehlgeschlagen`, res.cost && state.claudeVia === 'api' && `Kosten: ${formatCost(res.cost)}`);
    renderResults();
  } catch (err) {
    st.className = 'status bad';
    st.textContent = err.message;
  }
}

async function addAddressByHand() {
  const text = $('#manualAddr').value.trim();
  if (!text) return;
  const rows = await buildRows([[{ time: '', sender: state.settings.myName, is_me: true, text, quote: null }]]);
  if (!rows.length) { toast('Bitte „Gasse Nummer“ eingeben.', true); return; }
  for (const r of rows) r.note = 'von Hand ergänzt';
  ui.rows = [...(ui.rows || []), ...rows];
  $('#manualAddr').value = '';
  renderResults();
}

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
  if (dates.some((d) => ui.hiddenDays.delete(d))) await saveHiddenDays(); // what was just added is shown
  // show the map of that day, if there is one
  const dayMap = dates.length === 1 ? state.maps.filter((m) => m.date === dates[0] && m.affine).at(-1) : null;
  if (dayMap && dayMap.id !== ui.selectedMapId) await selectMap(dayMap.id, { followDate: false });
  renderFilter();
  showTab('map');
  fitAll();
  toast(`${res.added} Häuser eingetragen${res.skipped ? ` (${res.skipped} waren schon drin)` : ''}.`);
  return res;
}

onClick($('#btnRead'), readShots);
onClick($('#btnManualAdd'), addAddressByHand);
$('#manualAddr').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnManualAdd').click(); });
onClick($('#btnCommit'), () => commitRows(ui.rows));
$('#msgDate').addEventListener('change', () => {
  // rows without a date from the chat follow the shift day
  for (const r of ui.rows || []) if (!r.dateFromChat) { r.date = $('#msgDate').value || today(); r.before = earlierVisits(r); }
  renderResults();
});
$('#btnKeyNotice').addEventListener('click', () => showTab('settings'));

// ---------------------------------------------------------------- messages tab: saved visits
function renderSaved() {
  const byDate = new Map();
  const bucket = (d) => (byDate.has(d) || byDate.set(d, { visits: [], drawings: [] }), byDate.get(d));
  for (const v of state.visits) bucket(v.date).visits.push(v);
  for (const d of state.drawings) bucket(d.date).drawings.push(d);
  const remove = async (visitIds, drawingIds) => {
    if (visitIds.length) await fm.deleteVisits(visitIds);
    if (drawingIds.length) await fm.deleteDrawings(drawingIds);
    await reloadState();
  };
  const days = [...byDate.keys()].sort().reverse().map((d) => {
    const { visits, drawings } = byDate.get(d);
    visits.sort((a, b) => (a.label || '').localeCompare(b.label || '', 'de', { numeric: true }));
    const removeDay = async (e) => {
      e.preventDefault(); // do not open or close the day
      const yes = await confirmDialog({ title: `Alle Einträge vom ${fmtDate(d)} löschen?`, text: `${visits.length} Häuser${drawings.length ? ` und ${drawings.length} Linien von Hand` : ''} werden entfernt.`, ok: 'Löschen', danger: true });
      if (yes) await remove(visits.map((v) => v.id), drawings.map((x) => x.id));
    };
    return el('details', { class: 'day' },
      el('summary', {},
        el('b', {}, fmtDate(d)),
        el('span', { class: 'status' }, facts(`${visits.length} Häuser`, drawings.length && `${drawings.length} Linien von Hand`)),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn ghost small', onclick: removeDay }, 'Tag löschen')),
      el('ul', {},
        visits.map((v) => el('li', {},
          el('span', {}, v.label),
          el('span', { class: 'status' }, v.person || ''),
          el('button', { title: 'Löschen', onclick: () => remove([v.id], []) }, icon('x')))),
        drawings.map((x) => el('li', {},
          el('span', {}, 'Linie von Hand'),
          el('button', { title: 'Löschen', onclick: () => remove([], [x.id]) }, icon('x'))))));
  });
  setChildren($('#savedVisits'), days.length ? days : el('p', { class: 'hint' }, 'Noch keine Besuche gespeichert.'));
}

// ---------------------------------------------------------------- settings
function renderSettings() {
  const code = state.claudeVia === 'code';
  for (const b of $$('.seg button[data-via]')) b.classList.toggle('active', b.dataset.via === state.claudeVia);
  $('#viaCode').hidden = !code;
  $('#viaApi').hidden = code;
  $('#keyStatus').className = `badge ${code || state.hasApiKey ? 'ok' : 'warn'}`;
  $('#keyStatus').textContent = code ? 'Claude Code' : state.hasApiKey ? 'Schlüssel gespeichert' : 'Kein Schlüssel';
  $('#keyNotice').hidden = state.claudeReady;
  $('#myName').value = state.settings.myName || '';
  setChildren($('#modelSelect'), (state.models || []).map((m) => el('option', { value: m.id, selected: m.id === state.model }, m.label)));
}

/** Looks whether Claude Code is installed on this computer and shows it. */
async function checkClaudeCode() {
  const pill = $('#ccStatus');
  pill.className = 'pill grow';
  pill.textContent = 'Suche Claude Code …';
  const st = await fm.claudeCodeStatus();
  pill.className = `pill grow ${st.ok ? 'ok' : 'bad'}`;
  pill.textContent = st.ok ? `Gefunden: Claude Code ${st.version}` : st.error;
  return st;
}
for (const b of $$('.seg button[data-via]')) {
  b.addEventListener('click', async () => {
    state = await fm.setSettings({ claudeVia: b.dataset.via });
    renderSettings();
    if (state.claudeVia === 'code') await checkClaudeCode();
  });
}
onClick($('#btnCcCheck'), checkClaudeCode);

onClick($('#btnSaveKey'), async () => {
  state = await fm.setApiKey($('#apiKey').value);
  $('#apiKey').value = '';
  renderSettings();
  toast(state.hasApiKey ? 'API-Schlüssel gespeichert.' : 'API-Schlüssel entfernt.');
});
onClick($('#btnSaveName'), async () => {
  state = await fm.setSettings({ myName: $('#myName').value });
  renderSettings();
  toast('Gespeichert.');
});
$('#modelSelect').addEventListener('change', async (e) => {
  state = await fm.setSettings({ model: e.target.value });
  renderSettings();
  toast(`Modell: ${e.target.selectedOptions[0].textContent}`);
});
onClick($('#btnBackupExport'), async () => {
  const r = await fm.exportBackup();
  if (r.ok) toast(`Sicherung gespeichert: ${r.filePath}`);
});
onClick($('#btnBackupImport'), async () => {
  const r = await fm.importBackup();
  if (!r.ok) return;
  state = r.state;
  if (!selectedMap()) ui.selectedMapId = state.maps.at(-1)?.id || null;
  renderFilter();
  renderSaved();
  await selectMap(ui.selectedMapId, { followDate: false });
  fitAll();
  toast(`Importiert: ${r.maps} Karte(n), ${r.visits} Besuche${r.drawings ? `, ${r.drawings} Linien` : ''}.`);
});

// ---------------------------------------------------------------- the team leader's map -> info picture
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
  const grey = [];
  for (let i = 0; i < d.length; i += 4) grey.push((d[i] + d[i + 1] + d[i + 2]) / 3);
  return grey;
}

/** The map in the app that shows the same picture, or null. */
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

/**
 * The team leader's map -> placed, area info loaded -> info picture.
 * Used by the "Anreichern" dialog and by the morning automation.
 *   reuse: a map that is already in the app is used again (dialog) instead of skipped (automation)
 *   onStep(step, state, message): progress for 'place', 'info', 'image'
 * @returns { ok: true, image, info } | { ok: true, duplicate: true } | { ok: false, error }
 */
async function enrichLeaderMap({ dataUrl, date, frame = ui.frame, reuse = false, onStep = () => {} }) {
  const img = await loadImg(dataUrl);
  let m = await knownMap(img, guessCrop(img));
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
    m = await addMapFromDataUrl(dataUrl, date);
    if (!(await runAutoGeoref(m))) {
      onStep('place', 'bad', 'nicht gefunden');
      return { ok: false, error: 'Die Karte ließ sich nicht automatisch einpassen. Bitte unter „Ausgewählte Karte → Von Hand“ einpassen (3–4 Kreuzungen anklicken) und dann erneut anreichern – die Karte wird wiedererkannt.' };
    }
    onStep('place', 'done', 'eingepasst');
  }
  onStep('info', 'busy', 'wird geladen …');
  if (ui.selectedMapId !== m.id) await selectMap(m.id);
  if (ui.extras.mapId !== m.id || (!ui.extras.loading && !ui.extras.data)) loadExtras();
  await waitFor(() => ui.extras.mapId === m.id && !ui.extras.loading, 4 * 60000, 'Gebietsinfos');
  if (!ui.exShown) {
    onStep('info', 'bad', ui.extras.error || 'nicht geladen');
    return { ok: false, error: `Gebietsinfos nicht geladen: ${ui.extras.error || 'unbekannter Fehler'}` };
  }
  const info = exCounts(ui.exShown);
  info.summary = areaSummary(info);
  onStep('info', 'done', `${info.newBuildings} Neubauten · ${info.dorms} Heime · ${info.council} + ${info.councilMaybe} Gemeindebauten`);
  onStep('image', 'busy', 'wird gezeichnet …');
  const image = await infoCardDataUrl(frame);
  onStep('image', 'done', 'fertig');
  return { ok: true, image, info };
}

/** Evening automation: the day's messages -> houses entered -> day map with house numbers. */
async function eveningReport({ batches, date }) {
  $('#msgDate').value = date;
  const placed = state.maps.filter((m) => m.affine);
  const dayMap = placed.filter((m) => m.date === date).at(-1) || [...placed].sort(byDateAsc).at(-1);
  const showDayMap = async () => { if (dayMap && dayMap.id !== ui.selectedMapId) await selectMap(dayMap.id, { followDate: false }); };
  await showDayMap();
  const withDay = withDays(batches || [], date);
  const rows = withDay.length ? await buildRows(withDay, date) : [];
  // no one checks the list: take every address that was found and lies in or near the area
  for (const r of rows) r.use = !!r.geo?.ok && !r.geo.far;
  const ofDay = rows.filter((r) => r.date === date);
  const unsure = ofDay.filter((r) => r.use && statusOf(r).cls === 'warn').length;
  const notFound = ofDay.filter((r) => !r.use).length;
  if (rows.some((r) => r.use)) await commitRows(rows);
  await showDayMap();
  if (ui.hiddenDays.delete(date)) await saveHiddenDays();
  renderFilter();
  await refreshSegments();
  const todayCount = state.visits.filter((v) => v.date === date).length;
  if (!todayCount) return { ok: true, info: { today: 0 } };
  // with the house numbers of the visited houses
  const { dataUrl } = await exportPicture({ labels: true });
  const inv = dayMap ? invertAffine(dayMap.affine) : null;
  const total = dayMap ? state.visits.filter((v) => Number.isFinite(v.lon) && inCrop(dayMap, [v.lon, v.lat], inv)).length : 0;
  return { ok: true, image: dataUrl, info: { today: todayCount, total, unsure, notFound, dateLabel: fmtDate(date) } };
}

// ---------------------------------------------------------------- paste and keyboard
document.addEventListener('paste', async (e) => {
  const files = imageFiles(e.clipboardData?.files);
  if (!files.length) return;
  e.preventDefault();
  if (enrichDialogOpen()) await enrichFromDataUrl(await readFileAsDataUrl(files[0]));
  else if (dialogOpen()) return;
  else if (ui.tab === 'msgs') await addShotFiles(files);
  else if (ui.tab === 'map') await addAndPlaceMap(await readFileAsDataUrl(files[0]));
});

document.addEventListener('keydown', (e) => {
  if (dialogOpen() || ui.tab !== 'map' || e.target.closest?.('input, select, textarea')) return;
  if (e.key === 'Escape') { if (ui.draw) stopDrawing(); else select(null); }
  if (e.key === 'Delete' && ui.selected) deleteSelected();
  if (e.key === 'Enter' && ui.draw) finishDrawing();
});

// Any failed action (e.g. no connection) shows up as a message instead of failing silently.
window.addEventListener('unhandledrejection', (e) => {
  e.preventDefault();
  toast(e.reason?.message || String(e.reason), true);
});

// ---------------------------------------------------------------- start
/** Mac: ⌘ instead of Strg, the Mac's screenshot keys; the WhatsApp automation only works on Windows. */
function adaptTextsForMac() {
  for (const k of $$('kbd')) if (k.textContent === 'Strg') k.textContent = '⌘';
  $('#shotHowto').innerHTML = '<kbd>⌘</kbd>+<kbd>ctrl</kbd>+<kbd>⇧</kbd>+<kbd>4</kbd> → Ausschnitt aus WhatsApp → hier <kbd>⌘</kbd>+<kbd>V</kbd><br />oder Bilder hineinziehen';
  $('#themeSystem').textContent = 'Wie macOS';
  if (state.platform === 'darwin') $('#autoCard').hidden = true;
}

async function init() {
  state = await fm.state();
  tiles.assetBase = state.assetBase;
  document.title = `${state.appName || 'FundraisingKnecht'} ${state.version || ''}`.trim();
  // window buttons sit in the header: Windows on the right, macOS on the left
  document.body.classList.toggle('overlay-controls', state.platform === 'win32');
  document.body.classList.toggle('mac-controls', state.platform === 'darwin');
  if (IS_MAC) adaptTextsForMac();
  $('#appVersion').textContent = state.version ? `v${state.version}` : '';
  ui.mode = state.settings.displayMode === 'points' ? 'points' : 'lines';
  ui.frame = ['surroundings', 'detail'].includes(state.settings.exportFrame) ? state.settings.exportFrame : 'screenshot';
  $('#exportFrame').value = ui.frame;
  $('#msgDate').value = today();
  showMode();
  applyTheme();

  const placed = state.maps.filter((m) => m.affine).sort(byDateAsc);
  ui.selectedMapId = (placed.at(-1) || state.maps.at(-1))?.id || null;
  const m = selectedMap();
  renderMapList();
  renderMapPanel();
  renderFilter();
  renderSaved();
  renderSettings();
  renderShots();
  renderInfoCard();
  resizeMap();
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

  setupEnrichDialog(fm, enrichLeaderMap);
  setupAutomationSettings(fm);
  setupUpdates(fm);
  // the WhatsApp automation asks the window to do these steps
  fm.onAutoCall(async (fn, args) => {
    if (fn === 'morning') return enrichLeaderMap(args);
    if (fn === 'evening') return eveningReport(args);
    throw new Error(`unbekannter Schritt ${fn}`);
  });

  if (state.recoveredFile) toast(`Die Datendatei war beschädigt und wurde als Kopie aufbewahrt: ${state.recoveredFile}. Bitte eine Sicherung importieren.`, true);
  // hooks for the automated tests: where a place is on screen; the app is ready
  window.__fmScreenOf = (lon, lat) => toScreen(view, toMerc([lon, lat]));
  window.__fmReady = true;
}

init().catch((err) => toast(`Start fehlgeschlagen: ${err.message}`, true));
