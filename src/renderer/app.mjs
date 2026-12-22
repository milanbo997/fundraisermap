// The app window: map view with the team leader's screenshots and the visits, the messages tab
// (WhatsApp screenshots -> addresses) and the settings.
import { mergeMessages, resolveVisits, dayFromLabel, normalizeText, normTime } from '../core/addresses.mjs';
import { toMerc, toLonLat, applyAffine, invertAffine } from '../core/geo.mjs';
import { detectArea, pointInPolygon } from '../core/area.mjs';
import { streetSegments, streetKey, chainLines, snapToStreets, pathAlong } from '../core/streets.mjs';
import { areaSummary } from '../core/summary.mjs';
import { TileCache, drawScene, toScreen, toMap, sceneExtent, viewForExtent, renderExport, renderDetailMap, renderView, areaMask, dayColorMap, setDrawStyle } from './render.mjs';
import { districtsIn, withBoxes } from '../core/district-borders.mjs';
import { guessCrop, autoGeoref, mapCenter } from './georef.mjs';
import { $, $$, IS_MAC, PASTE_KEYS, el, icon, setChildren, today, fmtDate, formatCost, toast, confirmDialog, dialogOpen, showDialog, hideDialog, readFileAsDataUrl, loadImg, imageFiles, dropTarget, onClick } from './dom.mjs';
import { openManualGeoref } from './manual-georef.mjs';
import { setupEnrichDialog, enrichDialogOpen, enrichFromDataUrl } from './enrich-dialog.mjs';
import { setupAutomationSettings } from './automation-settings.mjs';
import { setupUpdates } from './updates.mjs';
import { DISTRICTS, districtAt, districtFromText } from '../core/districts.mjs';
import { dayFromName, dayOfFile, timeOfFile } from '../core/filedates.mjs';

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
  style: 'neu', // how visits and area info are drawn: 'neu' | 'klassisch'
  base: 'luft', // what lies under them: 'luft' (aerial photo) | 'plan' (street map)
  districts: false, // draw the district borders (also in the pictures for sharing)
  grey: false, // aerial photo and street map in grey
  showShot: true, // the team leader's screenshot on the map; off: only what he drew into it (nothing of Google Maps)
  greyShot: false, // with `grey`: the team leader's screenshot in grey too (his markings stay in colour)
  hoverId: null,
  selected: null, // { kind: 'visit' | 'drawing' | 'council', id }
  draw: null, // { points: [merc], snaps, steps, streets } while drawing a street by hand
  shots: [], // WhatsApp screenshots waiting to be read: { dataUrl, error }
  phoneShot: null, // the screenshot shown on the phone in the messages tab
  selRow: null, // the row of the check list that was clicked
  rows: null, // addresses read from them, for checking
  geometry: new Map(), // streetKey -> centre lines (lon/lat)
  seg: { segments: [], unmatched: [] }, // marked street sections of the shown visits
  extras: { mapId: null, data: null, loading: false, error: null }, // area info of the selected map
  exShown: null, // the part of it inside the drawn border, as shown
  showEx: { new: true, dorm: true, council: true, maybe: true },
};

const houses = (n) => `${n} ${n === 1 ? 'Haus' : 'Häuser'}`;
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
let msgDateSetOn = null; // the day on which the user last chose the "Einsatztag" himself
function showTab(name) {
  // left open over night: the shift day is today again, unless a list is being checked
  if (name === 'msgs' && !ui.rows && msgDateSetOn !== today()) $('#msgDate').value = today();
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
  if (!m) return;
  await fm.updateMap(m.id, { hiddenDays });
  const now = mapById(m.id); // `state` may have been loaded anew meanwhile
  if (now) now.hiddenDays = hiddenDays;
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
/** Visits and drawings in the area of the selected map. Worked out once and kept until the saved
 *  data, the map's placement or the "only this area" switch change (drawing and hovering ask often). */
let areaCache = {};
function areaLists() {
  const m = selectedMap();
  const c = areaCache;
  if (c.visits !== state.visits || c.drawings !== state.drawings || c.affine !== (m?.affine || null) || c.crop !== (m?.crop || null) || c.areaOnly !== ui.areaOnly) {
    const inArea = areaTest(m);
    areaCache = {
      visits: state.visits, drawings: state.drawings, affine: m?.affine || null, crop: m?.crop || null, areaOnly: ui.areaOnly,
      v: placedVisits().filter((v) => inArea([v.lon, v.lat])),
      d: state.drawings.filter((d) => d.coords?.length && inArea(d.coords[0])),
    };
  }
  return areaCache;
}
const areaVisits = () => areaLists().v;
const areaDrawings = () => areaLists().d;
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
const liveTiles = { luft: new TileCache('', 'ortho', () => redraw()), plan: new TileCache('', 'map', () => redraw()), grau: new TileCache('', 'grey', () => redraw()), namen: new TileCache('', 'overlay', () => redraw()) };
/** Which tiles lie under the map: aerial photo, street map, or the grey street map of basemap.at. */
const baseKey = () => (ui.base === 'plan' ? (ui.grey ? 'grau' : 'plan') : 'luft');
let tiles = liveTiles.luft;

/** What the map shows, for the screen and for the picture for sharing alike (`set` = the tiles to
 *  take: those of the screen or those kept for pictures). */
function sceneLayers(set) {
  return {
    tiles: set[baseKey()], maps: shownMaps(), marksOnly: !ui.showShot,
    // without the screenshot the aerial photo would carry no street names
    names: !ui.showShot && ui.base === 'luft' ? set.namen : null,
    mode: ui.mode, segments: ui.seg.segments, unmatched: ui.seg.unmatched,
    extras: ui.exShown, grey: ui.grey, greyShot: ui.grey && ui.greyShot, colourAreas: colourAreas(),
    colourTiles: ui.grey && ui.base === 'plan' ? set.plan : null,
  };
}
/** With "Karten in Grau": the area the team leader marked stays in colour (made once per map). */
const areaMasks = new Map(); // map id -> { key, mask, scale }
function colourAreas(maps = shownMaps()) {
  if (!ui.grey) return null;
  return maps.filter((m) => m.affine && m.img?.naturalWidth).map((m) => {
    const key = `${m.crop}`;
    let a = areaMasks.get(m.id);
    if (a?.key !== key) {
      a = { key, ...areaMask(areaOf(m), m.img.naturalWidth, m.img.naturalHeight, m.crop) };
      areaMasks.set(m.id, a);
    }
    return { affine: m.affine, mask: a.mask, scale: a.scale };
  });
}
/** The pictures with a fixed section (reply to the team leader, automatic posts) follow the same switch. */
const fixedFrame = () => (ui.showShot ? 'screenshot' : 'detail');
/** The row for the district borders in the key, when they are shown. */
const districtRows = () => (ui.districts && districtData.length ? [{ kind: 'district', text: 'Bezirksgrenze' }] : []);

// District borders of Vienna (Stadt Wien, thinned): loaded once, drawn on request.
let districtData = [];
fetch(new URL('../data/bezirksgrenzen.json', import.meta.url)).then((r) => r.json())
  .then((d) => { districtData = withBoxes(d); showDistrictHint(); redraw(); })
  .catch((e) => fm.log?.('bezirke', e.message));
const lonLatBox = (pts) => {
  const ll = pts.map(toLonLat);
  return [Math.min(...ll.map((p) => p[0])), Math.min(...ll.map((p) => p[1])), Math.max(...ll.map((p) => p[0])), Math.max(...ll.map((p) => p[1]))];
};
const viewBox = (v) => lonLatBox([[v.cx - v.res * v.w / 2, v.cy - v.res * v.h / 2], [v.cx + v.res * v.w / 2, v.cy + v.res * v.h / 2]]);
const mapBox = (m) => { const [x0, y0, x1, y1] = m.crop; return lonLatBox([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => applyAffine(m.affine, p))); };
/** The districts to draw for a view (or for the section of a placed map); null when switched off. */
const districtsFor = (v, m) => (ui.districts && districtData.length ? districtsIn(v ? viewBox(v) : mapBox(m), districtData, { minShare: 0.004 }) : null);
/** Says under the switch in which districts the selected area lies (from two on). */
/** "Do, 3. Dezember" */
const dayName = (date) => new Date(`${date}T12:00`).toLocaleDateString('de-AT', { weekday: 'short', day: 'numeric', month: 'long' });

/** Over the map: day and district of the selected map as the headline, the numbers of the day, and
 *  a small key at the foot of the map. Only touched when something in it changed. */
let headFor = null;
function renderHead() {
  const m = selectedMap();
  const visits = visibleVisits();
  const days = [...new Set([...visits, ...visibleDrawings()].map((v) => v.date))].sort().reverse();
  const n = ui.exShown ? exCounts(ui.exShown) : null;
  const key = [ui.districts, m?.id, m?.date, m?.affine, districtData.length, !!(m && areas.get(m.id)), visits.length, days.join(), n && JSON.stringify(n), ui.style, ui.mode, JSON.stringify(ui.showEx)].join('|');
  if (key === headFor) return;
  headFor = key;
  let title = 'Dein Gebiet';
  if (m && !m.affine) title = 'Noch nicht eingepasst';
  if (m?.affine && districtData.length) {
    const found = areaOf(m);
    const inv = found?.found ? invertAffine(m.affine) : null;
    const inside = inv ? (p) => found.contains(...applyAffine(inv, toMerc(p))) : null;
    const list = districtsIn(mapBox(m), districtData, { minShare: 0.12, n: 24, inside });
    if (list.length) title = list.slice(0, 2).map((d) => d.name).join(' · ') + (list.length > 2 ? ` +${list.length - 2}` : '');
  }
  $('#headTitle').textContent = title;
  $('#headDate').textContent = m ? new Date(`${m.date}T12:00`).toLocaleDateString('de-AT', { weekday: 'long', day: 'numeric', month: 'long' }) : 'Heute';
  $('#stHouses').textContent = visits.length || '–';
  $('#stDays').textContent = days.length || '–';
  $('#stNew').textContent = n ? n.newBuildings : '–';
  $('#stLift').textContent = n ? n.council : '–';
  // the key: the shown days in their colours, then the signs of the area info
  const colors = dayColorMap(days);
  const short = (d) => new Date(`${d}T12:00`).toLocaleDateString('de-AT', { weekday: 'short', day: 'numeric', month: 'numeric' });
  const items = days.slice(0, 4).map((d) => { const i = el('i', { class: 'ln' }); i.style.background = colors.get(d); return el('span', {}, i, short(d)); });
  if (days.length > 4) items.push(el('span', { class: 'more' }, `+${days.length - 4}`));
  if (n?.newBuildings && ui.showEx.new) items.push(el('span', {}, el('i', { class: 'sym new' }), 'Neubau'));
  if (n?.dorms && ui.showEx.dorm) items.push(el('span', {}, el('i', { class: 'sym dorm' }, 'S'), 'Heim'));
  if ((n?.council || n?.councilMaybe) && ui.showEx.council) items.push(el('span', {}, el('i', { class: 'sym council' }), 'Lift'));
  if (ui.districts && districtData.length) items.push(el('span', {}, el('i', { class: 'ln district' }), 'Bezirksgrenze'));
  setChildren($('#mapLegend'), items);
  $('#mapLegend').hidden = items.length === 0;
}

let hintFor = null;
function showDistrictHint() {
  const m = state && selectedMap();
  // within the border the team leader drew, if it was found; otherwise within his whole picture
  const found = m?.affine ? areaOf(m) : null;
  const area = found?.found ? found : null;
  const key = `${m?.id}|${m?.affine}|${m?.crop}|${districtData.length}|${!!area}`;
  if (key === hintFor) return;
  hintFor = key;
  const inv = area && m.affine ? invertAffine(m.affine) : null;
  const inside = inv ? (p) => area.contains(...applyAffine(inv, toMerc(p))) : null;
  const list = m?.affine && districtData.length ? districtsIn(mapBox(m), districtData, { minShare: 0.03, n: 24, inside }) : [];
  $('#districtHint').hidden = list.length < 2;
  if (list.length < 2) $('#districtHint').textContent = '';
  if (list.length >= 2) $('#districtHint').textContent = `Dieses Gebiet liegt in ${list.length} Bezirken: ${list.map((d) => `${d.nr}. ${d.name}`).join(', ')}.`;
}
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
      ...sceneLayers(liveTiles), visits: visibleVisits(), drawings: visibleDrawings(), labels: ui.labels,
      highlightId: ui.selected?.id || ui.hoverId, districts: districtsFor(view),
    });
    showDistrictHint();
    renderHead();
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
  // Asked for around the middle of a small square, so that the list fits wherever in it the view is
  // (rounded any coarser, streets at the edge of the view were missing).
  const [lon, lat] = toLonLat([view.cx, view.cy]).map((c) => Math.round(c * 200) / 200);
  const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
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
  // the day shown, else the day chosen here today, else today (not yesterday's after a night left open)
  $('#drawDate').value = singleDay || (drawDateSetOn === today() && $('#drawDate').value) || today();
  updateDrawBar();
  draw.streets = await streetsForDrawing();
}

let drawDateSetOn = null;
$('#drawDate').addEventListener('change', () => { drawDateSetOn = today(); });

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
  if (!d || d.points.length < 2 || d.saving) return;
  d.saving = true; // Enter held down, or Enter and "Fertig" together: still one line
  const date = $('#drawDate').value || today();
  try {
    await fm.addDrawing({ date, coords: d.points.map(toLonLat), note: 'von Hand eingezeichnet' });
  } finally { d.saving = false; }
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
  setChildren($('#mapList'), maps.map((m) => el('li', {
    class: m.id === ui.selectedMapId ? 'sel' : '', title: 'Doppelklick: groß ansehen · Rechtsklick: Menü',
    onclick: () => mapClicked(m.id), oncontextmenu: (e) => { e.preventDefault(); showMapMenu(e, m.id); },
  },
    el('img', { src: mapUrl(m), alt: '', loading: 'lazy', decoding: 'async' }),
    el('div', { class: 'meta' },
      el('span', {}, dayName(m.date)),
      placing.has(m.id)
        ? el('span', { class: 'state busy' }, placing.get(m.id))
        : el('span', { class: `state ${m.affine ? 'ok' : 'warn'}` }, m.affine ? 'Eingepasst' : 'Nicht eingepasst')))));
}

/** A click selects; a second click on the same map right after opens it large. (The list is drawn
 *  anew on the first click, so the browser's own double-click would not arrive.) */
let lastMapClick = { id: null, at: 0 };
function mapClicked(id) {
  const twice = lastMapClick.id === id && Date.now() - lastMapClick.at < 450;
  lastMapClick = { id, at: twice ? 0 : Date.now() };
  if (twice) openMapView(id); else selectMap(id);
}

// ---- right-click menu of a map in the list
function hideMenu() { $('#ctxMenu').hidden = true; }
function showMapMenu(e, id) {
  const m = mapById(id);
  if (!m) return;
  const item = (ic, text, fn, cls = '') => el('button', { class: cls, onclick: () => { hideMenu(); fn(); } }, icon(ic), text);
  const menu = $('#ctxMenu');
  setChildren(menu,
    item('image', 'Groß ansehen', () => openMapView(id)),
    el('hr', {}),
    item('magic', m.affine ? 'Neu automatisch einpassen' : 'Automatisch einpassen', async () => { await selectMap(id); runAutoGeoref(mapById(id)); }),
    item('pin', 'In einem Bezirk suchen …', () => openMapView(id)),
    item('target', 'Von Hand einpassen', async () => { await selectMap(id); $('#btnManual').click(); }),
    el('hr', {}),
    item('trash', 'Karte löschen', async () => { await selectMap(id); $('#btnDeleteMap').click(); }, 'danger'));
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(e.clientX, window.innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(e.clientY, window.innerHeight - r.height - 8)}px`;
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#ctxMenu')) hideMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });
window.addEventListener('blur', hideMenu);

// ---- a map in large, with the choice of a district to search in
let viewId = null;
let viewDistrictChosen = false;
setChildren($('#viewDistrict'), el('option', { value: '' }, '– wählen –'), DISTRICTS.map((d) => el('option', { value: d.nr }, `${d.nr}. ${d.name}`)));
const viewDistrict = () => DISTRICTS.find((d) => String(d.nr) === $('#viewDistrict').value) || null;
function showViewButtons() {
  const d = viewDistrict();
  for (const id of ['#btnViewSearch', '#btnViewManual', '#btnViewJump']) $(id).disabled = !d;
}
$('#viewDistrict').addEventListener('change', () => { viewDistrictChosen = true; showViewButtons(); });

async function openMapView(id) {
  const m = mapById(id);
  if (!m) return;
  if (ui.selectedMapId !== id) await selectMap(id);
  viewId = id;
  viewDistrictChosen = false;
  $('#viewTitle').textContent = `Karte vom ${fmtDate(m.date)}`;
  $('#viewSub').textContent = m.affine
    ? 'Diese Karte ist eingepasst. Liegt sie falsch: den Bezirk wählen und dort neu suchen oder von Hand einpassen.'
    : 'Nicht eingepasst. Den Bezirk ablesen (oben im Suchfeld der Karte steht oft „1210 Wien“ = 21. Bezirk), hier wählen und dort suchen lassen.';
  $('#viewImg').src = mapUrl(m);
  $('#viewScroll').classList.remove('zoom');
  // the district of the map's place if it is placed, else where Claude read the street names
  $('#viewDistrict').value = m.affine ? String(districtAt(mapCenter(m))?.nr || '') : '';
  showViewButtons();
  showDialog($('#viewModal'));
  if (!m.affine && state.claudeReady) {
    fm.locateMap(id).then((where) => {
      if (viewId !== id || viewDistrictChosen || !where) return;
      const read = districtFromText({ postcode: where.postcode, district: where.districtRead });
      const d = (where.center && districtAt(where.center)) || read;
      if (d) { $('#viewDistrict').value = String(d.nr); showViewButtons(); $('#viewSub').textContent += ` Vorschlag nach ${where.center ? 'den Straßennamen' : 'der Karte'}: ${d.nr}. ${d.name}.`; }
    }).catch(() => {});
  }
}
$('#viewScroll').addEventListener('click', () => $('#viewScroll').classList.toggle('zoom'));
$('#btnViewClose').addEventListener('click', () => hideDialog($('#viewModal')));

/** Moves the map view to a district. */
function jumpToDistrict(d) {
  const [cx, cy] = toMerc(d.center);
  view = { ...view, cx, cy, res: Math.max(1, (2.2 * d.radiusM / Math.cos((d.center[1] * Math.PI) / 180)) / Math.max(200, Math.min(view.w, view.h))) };
  redraw();
}
$('#btnViewJump').addEventListener('click', () => {
  const d = viewDistrict();
  if (!d) return;
  hideDialog($('#viewModal'));
  showTab('map');
  jumpToDistrict(d);
  toast(`Kartenansicht zeigt jetzt den ${d.nr}. Bezirk (${d.name}).`);
});
$('#btnViewSearch').addEventListener('click', () => {
  const d = viewDistrict();
  const m = mapById(viewId);
  if (!d || !m) return;
  hideDialog($('#viewModal'));
  showTab('map');
  if (placing.has(m.id)) { toast('Diese Karte wird gerade eingepasst – bitte kurz warten und dann noch einmal suchen.', true); return; }
  toast(`Suche die Karte im ${d.nr}. Bezirk (${d.name}) … das kann ein paar Minuten dauern.`);
  runAutoGeoref(m, { area: { center: d.center, radiusM: d.radiusM + 800, name: `${d.nr}. Bezirk` } });
});
$('#btnViewManual').addEventListener('click', () => {
  const d = viewDistrict();
  if (!d) return;
  hideDialog($('#viewModal'));
  showTab('map');
  jumpToDistrict(d);
  $('#btnManual').click();
});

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
  if (!mapById(id)) return;
  const saved = await fm.updateMap(id, patch);
  const m = mapById(id); // looked up again: `state` may have been loaded anew meanwhile
  if (!m) return;
  Object.assign(m, saved);
  if ('crop' in patch || 'affine' in patch) {
    areas.delete(id); // the working area depends on crop and placement
    areaMasks.delete(id);
    if (id === ui.selectedMapId) {
      loadExtras({ again: true }); // the section may reach further now
    }
  }
  renderMapList();
  renderMapPanel();
  redraw();
}

async function addMapFromDataUrl(dataUrl, date = today(), { select = true, known = null } = {}) {
  const img = await loadImg(dataUrl);
  // the same screenshot again (pasted twice, dragged in again): no second map, no second placement
  const twin = known === false ? null : await knownMap(img, guessCrop(img), { strict: true });
  if (twin) {
    if (select) await selectMap(twin.id);
    return { ...twin, duplicate: true };
  }
  const m = await fm.addMap({ date, dataUrl, width: img.naturalWidth, height: img.naturalHeight, crop: guessCrop(img) });
  state.maps.push(m);
  if (select) await selectMap(m.id); else renderMapList();
  return m;
}

/** A new screenshot from paste, file or the empty state: add it and place it. */
async function addAndPlaceMap(dataUrl, date = today()) {
  const m = await addMapFromDataUrl(dataUrl, date);
  if (m.duplicate) {
    toast(`Diese Karte ist schon in der App (${fmtDate(m.date)}) – sie ist jetzt ausgewählt.`);
    if (!m.affine) await runAutoGeoref(mapById(m.id));
    return;
  }
  toast('Karte hinzugefügt – wird eingepasst …');
  await runAutoGeoref(m);
}

const dateOfFile = (f) => dayOfFile(f) || today();
const nowTime = () => new Date().toTimeString().slice(0, 5);

/** Several screenshots at once (dragged in or chosen): all go into the list right away, each with the
 *  date of its file, and are then placed one after another in the background. */
async function addMapFiles(files) {
  files = imageFiles(files);
  if (!files.length) return;
  if (files.length === 1) { await addAndPlaceMap(await readFileAsDataUrl(files[0]), dateOfFile(files[0])); return; }
  const added = [];
  let twice = 0;
  for (const [i, f] of files.entries()) {
    toast(`Karten werden hinzugefügt … ${i + 1} von ${files.length}`);
    try {
      const m = await addMapFromDataUrl(await readFileAsDataUrl(f), dateOfFile(f), { select: false });
      if (m.duplicate) twice++; else added.push(m);
    } catch (err) {
      toast(`${f.name}: ${err.message}`, true);
    }
  }
  if (!added.length) { if (twice) toast(`${twice === 1 ? 'Diese Karte ist' : `Alle ${twice} Karten sind`} schon in der App.`); return; }
  await selectMap(newestFirst(added)[0].id);
  toast(`${added.length} Karten hinzugefügt${twice ? ` (${twice} waren schon in der App)` : ''} – sie werden jetzt eingepasst (je bis zu einer Minute). Du kannst inzwischen weiterarbeiten.`);
  for (const m of added) { batch.add(m.id); runAutoGeoref(m, { quiet: true }); }
}

/** Automatic placements running or just failed: map id -> { text, error? } (shown in the map panel). */
const georefs = new Map();
window.__georefs = georefs; // read by the end-to-end test (test/e2e/harness.cjs)

/** Placements wait in a queue; a few run at the same time (each matches in its own worker, i.e. on
 *  its own processor core). `placing`: map id -> what the list shows ("wartet …", "wird eingepasst …"). */
const PARALLEL = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
const georefWaiting = [];
let georefActive = 0;
const batch = new Set(); // maps of the running bulk add
const batchFailed = new Set(); // ... that could not be placed (for the closing message)
const handPlaced = new Set(); // placed by hand while their automatic placement was waiting or running
function runAutoGeoref(m, { quiet = false, area = null } = {}) {
  if (placing.has(m.id)) return Promise.resolve(false); // already waiting or running
  placing.set(m.id, 'wartet …');
  renderMapList();
  return new Promise((resolve) => { georefWaiting.push({ m, quiet, area, resolve }); pumpGeoref(); });
}

function pumpGeoref() {
  while (georefActive < PARALLEL && georefWaiting.length) {
    const { m, quiet, area, resolve } = georefWaiting.shift();
    georefActive++;
    (async () => {
      if (!mapById(m.id)) return false; // deleted while waiting
      placing.set(m.id, 'wird eingepasst …');
      renderMapList();
      return placeMap(m, { quiet, area });
    })().catch(() => false).then((ok) => {
      if (!ok && quiet && mapById(m.id) && !mapById(m.id).affine) batchFailed.add(m.id);
      georefActive--;
      placing.delete(m.id);
      handPlaced.delete(m.id);
      renderMapList();
      if (m.id === ui.selectedMapId) renderMapPanel(); // "Automatisch" is free again
      batch.delete(m.id);
      if (!placing.size && quiet) {
        const open = batchFailed.size;
        batchFailed.clear();
        toast(open ? `Fertig – ${open} Karte(n) konnten nicht eingepasst werden (in der Liste gelb markiert).` : 'Fertig – alle neuen Karten sind eingepasst.', !!open);
      }
      resolve(ok);
      pumpGeoref();
    });
  }
}

/** Finds where the screenshot lies and saves the placement. Resolves to true if it worked. */
async function placeMap(m, { quiet = false, area = null } = {}) {
  const progress = (text, error = false) => { georefs.set(m.id, { text, error }); if (ui.selectedMapId === m.id) renderMapPanel(); };
  const gone = () => !mapById(m.id) || handPlaced.has(m.id); // deleted, or placed by hand meanwhile
  m = mapById(m.id) || m; // the saved data may have been loaded anew while this map was waiting
  progress('Suche, wo der Screenshot liegt …');
  const began = performance.now();
  const took = () => `${((performance.now() - began) / 1000).toFixed(1)} s`;
  try {
    // meanwhile Claude reads the street names on it (tells where in Vienna it is, even far from here)
    const hint = state.claudeReady ? fm.locateMap(m.id).catch(() => null) : null;
    const img = await loadMapImage(m);
    // Earlier placed screenshots look like the new one (same Google Maps style) -> tried first if
    // near; their pictures are only loaded when needed.
    const refs = newestFirst(state.maps.filter((x) => x.id !== m.id && x.affine))
      .map((x) => ({ crop: x.crop, affine: x.affine, load: () => loadMapImage(x) }));
    const res = await autoGeoref({
      img, crop: m.crop, center: toLonLat([view.cx, view.cy]), hint, area, assetBase: state.assetBase, refs,
      hintMore: state.claudeReady ? () => fm.locateMap(m.id, { thorough: true }).catch(() => null) : null,
      // the place is roughly known: the area info (new buildings) is fetched while the map is being placed
      onRough: ([lon, lat]) => { fm.areaLayers([lon - 0.016, lat - 0.011, lon + 0.016, lat + 0.011]).catch(() => {}); },
      onProgress: progress,
    });
    georefs.delete(m.id);
    fm.log?.('einpassen', `${m.date} ${took()} über ${res.via}${res.approx ? ' (ungefähr)' : ''}${res.score ? ` ${Math.round(res.score * 100)} %` : ''}`);
    if (gone()) return !!mapById(m.id); // what was done by hand stays
    await patchMap(m.id, { affine: res.affine, rmsMeters: null, georefMethod: res.approx ? 'labels' : 'auto' });
    if (ui.selectedMapId === m.id) fitAll();
    const how = res.via === 'Gesamtbild' ? `Vergleich des ganzen Bildes mit dem Luftbild, ${Math.round(res.score * 100)} % Übereinstimmung` : null;
    if (res.approx) toast(`${quiet ? `Karte ${fmtDate(m.date)}: ` : ''}ungefähr eingepasst (${how || `über ${res.via === 'Straßennamen' ? `${res.labels} Straßennamen` : `${res.via} und Straßennamen`}`}) – bitte kurz prüfen.`);
    else if (!quiet) toast(`Karte eingepasst (${how || `${res.inliers} übereinstimmende Punkte, über ${res.via}`}${res.confirmed ? ', Straßennamen passen' : ''}).`);
    return true;
  } catch (err) {
    if (gone()) { georefs.delete(m.id); return false; }
    fm.log?.('einpassen', `${m.date} ${took()} nicht eingepasst: ${err.message}`);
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
$('#btnPasteMap').addEventListener('click', () => $('#btnEmptyPaste').click());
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
      // an automatic placement of this map still waiting or running must not replace this one
      const w = georefWaiting.findIndex((x) => x.m.id === m.id);
      if (w >= 0) { georefWaiting.splice(w, 1)[0].resolve(true); placing.delete(m.id); }
      else if (placing.has(m.id)) handPlaced.add(m.id);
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
  areaMasks.delete(m.id);
  georefs.delete(m.id);
  mapThumbs.delete(m.id);
  const w = georefWaiting.findIndex((x) => x.m.id === m.id);
  if (w >= 0) { georefWaiting.splice(w, 1)[0].resolve(false); placing.delete(m.id); }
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

/** Loads the area info of the selected map. `again`: also if it is there already (the map was placed
 *  anew); `force`: fetch everything anew from Statistik Austria instead of using what is stored. */
async function loadExtras({ again = false, force = false } = {}) {
  const m = selectedMap();
  if (!m?.affine) { ui.extras = { mapId: null, data: null, loading: false, error: null }; ui.exShown = null; renderInfoCard(); redraw(); return; }
  if (!again && !force && ui.extras.mapId === m.id && (ui.extras.data || ui.extras.loading)) return;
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
$('#btnInfoReload').addEventListener('click', () => loadExtras({ force: true }));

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

// the tiles of the last pictures stay loaded: a second copy of the same area is ready at once
let exTiles = null;
const exportTiles = () => {
  exTiles ||= { luft: new TileCache(state.assetBase, 'ortho'), plan: new TileCache(state.assetBase, 'map'), grau: new TileCache(state.assetBase, 'grey'), overlay: new TileCache(state.assetBase, 'overlay') };
  exTiles.namen = exTiles.overlay;
  return { ortho: exTiles[baseKey()], overlay: exTiles.overlay, colourTiles: ui.grey && ui.base === 'plan' ? exTiles.plan : null }; // `ortho` = the ground in use (aerial photo or street map)
};
const detailTiles = () => exportTiles();
// JPEG keeps the aerial photo at 1–2 MB instead of ~9 MB as PNG.
const toJpeg = (cv) => cv.toDataURL('image/jpeg', 0.9);

/** Picture for the reply to the team leader: his section with the area info, without visits. */
async function infoCardDataUrl(frame = fixedFrame()) {
  const m = selectedMap();
  if (!m?.affine || !ui.exShown) throw new Error('Erst eine eingepasste Karte mit geladenen Gebietsinfos wählen.');
  await loadMapImage(m);
  const common = { visits: [], drawings: [], title: `Gebietsinfos · ${fmtDate(m.date)}`, mode: ui.mode, segments: [], unmatched: [], extras: ui.exShown, extraRows: [...extraLegendRows(ui.exShown), ...districtRows()], districts: districtsFor, grey: ui.grey, greyShot: ui.grey && ui.greyShot, colourAreas: colourAreas() };
  const { canvas: cv } = frame === 'detail'
    ? await renderDetailMap({ ...common, ...detailTiles(), map: shownMaps()[0] })
    : await renderExport({ ...common, tiles: exportTiles().ortho, maps: shownMaps(), frame: 'screenshot' });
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

const dayCounts = new WeakMap(); // list -> Map(date -> how many)
function perDay(list) {
  if (!dayCounts.has(list)) {
    const n = new Map();
    for (const v of list) n.set(v.date, (n.get(v.date) || 0) + 1);
    dayCounts.set(list, n);
  }
  return dayCounts.get(list);
}

/** The list of days: tick the days this map shows (also in the pictures for sharing). */
function renderLegend() {
  const days = areaDays();
  const colors = dayColorMap(days.filter(inDayFilter));
  const rows = days.map((date) => {
    const n = perDay(areaVisits()).get(date) || 0;
    const k = perDay(areaDrawings()).get(date) || 0;
    const shown = inDayFilter(date);
    const mark = el('span', { class: ui.mode === 'lines' || !n ? 'dash' : 'dot' });
    mark.style.background = shown ? colors.get(date) : 'var(--line-strong)';
    const box = el('input', { type: 'checkbox', checked: shown });
    box.addEventListener('change', () => setDayShown(date, box.checked));
    return el('label', { class: `check day${shown ? '' : ' off'}` }, box, mark, el('span', {}, fmtDate(date)), el('span', { class: 'count' }, `${houses(n)}${k ? ` + ${k} von Hand` : ''}`));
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
    elsewhere > 0 && ui.areaOnly && m?.affine ? el('div', { class: 'none' }, `${houses(elsewhere)} aus anderen Gebieten ${elsewhere === 1 ? 'ist' : 'sind'} ausgeblendet.`) : null);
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
let segReady = Promise.resolve();
function refreshSegments() {
  segReady = loadSegments().catch(() => {});
  return segReady;
}
async function loadSegments() {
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

/** Shows the three map options as chosen (buttons, symbols beside the map, the map itself). */
function showMapOptions() {
  setDrawStyle(ui.style);
  document.documentElement.dataset.draw = ui.style;
  tiles = liveTiles[baseKey()];
  $('.mapwrap').dataset.base = ui.base;
  $('#greyMap').checked = ui.grey;
  $('#btnGrey').classList.toggle('active', ui.grey);
  $('#btnGrey').setAttribute('aria-pressed', ui.grey);
  $('#greyShot').checked = ui.greyShot;
  $('#greyShot').disabled = !ui.grey;
  for (const b of $$('#drawStyle button')) b.classList.toggle('active', b.dataset.draw === ui.style);
  for (const b of $$('#baseMap button')) b.classList.toggle('active', b.dataset.base === ui.base);
  $('#showDistricts').checked = ui.districts;
  renderLegend();
  redraw();
}
for (const b of $$('#drawStyle button')) {
  b.addEventListener('click', async () => {
    ui.style = b.dataset.draw;
    showMapOptions();
    state = await fm.setSettings({ drawStyle: ui.style });
  });
}
for (const b of $$('#baseMap button')) {
  b.addEventListener('click', async () => {
    ui.base = b.dataset.base;
    showMapOptions();
    state = await fm.setSettings({ baseMap: ui.base });
  });
}
async function setGrey(on) {
  ui.grey = on;
  showMapOptions();
  state = await fm.setSettings({ greyMap: ui.grey });
}
$('#btnGrey').addEventListener('click', () => setGrey(!ui.grey));
$('#greyMap').addEventListener('change', (e) => setGrey(e.target.checked));
$('#greyShot').addEventListener('change', async (e) => {
  ui.greyShot = e.target.checked;
  showMapOptions();
  state = await fm.setSettings({ greyShot: ui.greyShot });
});
$('#showDistricts').addEventListener('change', async (e) => {
  ui.districts = e.target.checked;
  redraw();
  state = await fm.setSettings({ showDistricts: ui.districts });
});
$('#areaOnly').addEventListener('change', (e) => { ui.areaOnly = e.target.checked; renderFilter(); fitAll(); });
$('#showShot').addEventListener('change', async (e) => {
  ui.showShot = e.target.checked;
  redraw();
  // `exportFrame` is kept for the pictures with a fixed section (automatic posts)
  state = await fm.setSettings({ showShot: ui.showShot, exportFrame: fixedFrame() });
});

/** The picture for sharing: { dataUrl, name, outside } (outside = visits that do not fit on it). */
async function exportPicture({ labels = ui.labels, fixed = false } = {}) {
  // what was just entered or ticked must be on the picture: wait for its street lines and the screenshot
  await segReady;
  const sel = selectedMap();
  if (sel?.affine) await loadMapImage(sel).catch(() => {});
  const maps = shownMaps();
  const visits = visibleVisits();
  const drawings = visibleDrawings();
  if (!maps.length && !visits.length && !drawings.length) throw new Error('Nichts zum Exportieren.');
  const newest = [...visits, ...drawings].map((v) => v.date).sort().at(-1) || selectedMap()?.date || today();
  const title = `Besuchte Häuser · Stand ${fmtDate(newest)}`;
  const extraRows = [...extraLegendRows(ui.exShown), ...districtRows()];
  // `fixed`: the team leader's own section, whatever the map shows (automatic posts have no view)
  if (fixed && maps.length) {
    const inv = invertAffine(maps[0].affine);
    // on his section only the visits there count (the legend would list other areas' days)
    const shown = visits.filter((v) => v.date === newest || inCrop(maps[0], [v.lon, v.lat], inv));
    const common = {
      visits: shown, drawings, labels, title, mode: ui.mode, segments: ui.seg.segments, unmatched: ui.seg.unmatched,
      extras: ui.exShown, extraRows, districts: districtsFor, grey: ui.grey, greyShot: ui.grey && ui.greyShot, colourAreas: colourAreas(),
    };
    const { canvas: cv, outside } = fixedFrame() === 'detail'
      ? await renderDetailMap({ ...common, ...detailTiles(), map: maps[0] })
      : await renderExport({ ...common, tiles: exportTiles().ortho, maps, frame: 'screenshot' });
    return { dataUrl: toJpeg(cv), name: `Karte-${newest}.jpg`, outside };
  }
  // otherwise: exactly what the map shows, only sharper and with the key
  exportTiles();
  // an automatic post without a map of the team leader has no view to go by: all visits with some room around
  const ext = fixed ? sceneExtent([], visits, 60, drawings) : null;
  const { canvas: cv, outside } = await renderView({
    view: ext ? viewForExtent(ext, 1400, 1000) : view, scene: { ...sceneLayers(exTiles), districts: districtsFor }, visits, drawings, labels, title, mode: ui.mode, extraRows,
    credit: maps.length ? 'Karte: basemap.at · Gebietsgrenze: Teamleiter' : 'Karte: basemap.at',
  });
  return { dataUrl: toJpeg(cv), name: `Karte-${newest}.jpg`, outside };
}

const outsideNote = (outside) => (outside.length
  ? ` Achtung: ${outside.length} ${outside.length === 1 ? 'Haus liegt' : 'Häuser liegen'} außerhalb des Bildes – die Karte dafür kleiner zoomen (Knopf „Alles anzeigen“).` : '');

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
  if (!ui.shots.includes(ui.phoneShot)) ui.phoneShot = ui.shots[0] || null;
  setChildren($('#shots'), ui.shots.map((s, i) => el('div', { class: `shot${s.batches ? ' read' : ''}${s.busy ? ' busy' : ''}${s === ui.phoneShot ? ' shown' : ''}`, title: 'Am Handy links ansehen', onclick: () => showOnPhone(s) },
    el('img', { src: s.dataUrl, alt: `Screenshot ${i + 1}`, decoding: 'async' }),
    el('button', { title: 'Entfernen', onclick: (e) => { e.stopPropagation(); ui.shots = ui.shots.filter((x) => x !== s); renderShots(); } }, icon('x')),
    s.error ? el('div', { class: 'err' }, s.error) : s.busy ? el('div', { class: 'state' }, 'wird gelesen …') : s.batches ? el('div', { class: 'state ok' }, 'gelesen') : null)));
  $('#btnClearShots').hidden = !ui.shots.length;
  renderPhone();
}

// The phone on the left: all pasted screenshots one below the other, to scroll through. The line below
// says which one is in view ("Screenshot 2 von 5"); a click on a row of the check list jumps to its screenshot.
let phoneShown = []; // the screenshots the phone holds right now
let phoneJump = 0; // until then the phone was moved by the app, not by the user's scrolling
function renderPhone({ jump = false } = {}) {
  const list = $('#phoneList');
  const key = (s) => (s.batches ? 'chat' : 'bild');
  if (phoneShown.length !== ui.shots.length || phoneShown.some((x, i) => x.shot !== ui.shots[i] || x.as !== key(ui.shots[i]))) {
    phoneShown = ui.shots.map((s) => ({ shot: s, as: key(s) }));
    setChildren(list, ui.shots.map((s, i) => {
      // once read, the messages are shown as speech bubbles written by the app - not the picture itself
      if (s.batches) return chatOf(s, i);
      const img = el('img', { src: s.dataUrl, alt: `Screenshot ${i + 1}`, decoding: 'async' });
      img.addEventListener('load', () => {
        // a wide cut-out (made on the PC) fills the phone's height and scrolls sideways, so the text stays readable
        img.classList.toggle('wide', img.naturalWidth > 0.8 * img.naturalHeight);
        if (Date.now() < phoneJump) scrollPhone();
      });
      return img;
    }));
    jump = true;
    phoneJump = Date.now() + 1500; // the pictures are still loading: stay at the chosen one
  }
  markBubble();
  if (jump) scrollPhone();
  $('#phoneEmpty').hidden = ui.shots.length > 0;
  phoneCaption();
  const row = ui.selRow && ui.rows?.includes(ui.selRow) ? ui.selRow : null;
  const own = row && shotOfRow(row);
  const msg = $('#phoneMsg');
  msg.hidden = !row;
  if (row) {
    setChildren(msg, [
      el('b', {}, own ? `Nachricht in Screenshot ${ui.shots.indexOf(own) + 1}` : row.byHand ? 'Von Hand ergänzt' : 'Nachricht'),
      facts(row.time, row.person) ? `${facts(row.time, row.person)}: ` : '', row.text || `${row.street || ''} ${row.number || ''}`.trim(),
    ]);
  }
}
/** Who wrote a message, as the check list names the person. */
const senderOf = (m) => (m.is_me ? state.settings.myName || 'Ich' : String(m.sender ?? '').replace(/^~\s*/, '').trim());
/** One read screenshot as a chat: date lines and speech bubbles (name, quoted message, text, time). */
function chatOf(shot, i) {
  const seen = new Set(); // the pieces of a long screenshot overlap
  const items = [];
  let lastDate = null;
  for (const m of shot.batches.flat()) {
    const k = `${normTime(m.time)}|${normalizeText(m.text || '')}`;
    const once = `${k}|${senderOf(m)}|${normalizeText(m.quote?.text || '')}`; // two people may write the same in one minute
    if (seen.has(once)) continue;
    seen.add(once);
    if (m.date_label && m.date_label !== lastDate) { lastDate = m.date_label; items.push(el('div', { class: 'bub-date' }, m.date_label)); }
    const bub = el('div', { class: `bub${m.is_me ? ' me' : ''}` },
      !m.is_me && m.sender ? el('b', {}, m.sender) : null,
      m.quote?.text ? el('q', {}, el('i', {}, m.quote.is_me ? 'Du' : m.quote.sender || ''), m.quote.text) : null,
      m.from_photo ? el('small', { class: 'bub-photo' }, icon('image'), m.street_unreadable ? 'Foto · nur Nummer lesbar' : 'Foto vom Hausnummernschild') : null,
      el('span', {}, m.text || ''),
      m.time ? el('time', {}, m.time) : null);
    bub.dataset.k = k;
    bub.dataset.p = senderOf(m);
    bub.dataset.t = normalizeText(m.text || '');
    items.push(bub);
  }
  return el('div', { class: 'chat' }, el('div', { class: 'chat-head' }, `Screenshot ${i + 1}`), ...items);
}
/** Marks the speech bubble of the clicked row; returns it (or null). */
function markBubble() {
  const row = ui.selRow && ui.rows?.includes(ui.selRow) ? ui.selRow : null;
  const text = row ? normalizeText(row.text || '') : null;
  const k = row ? `${normTime(row.time)}|${text}` : null;
  const all = [...$('#phoneList').querySelectorAll('.bub')];
  const hit = row ? all.find((b) => b.dataset.k === k && b.dataset.p === row.person) || all.find((b) => b.dataset.k === k) || all.find((b) => b.dataset.t === text) || null : null;
  for (const b of all) b.classList.toggle('hi', b === hit);
  return hit;
}
function phoneCaption() {
  const i = ui.shots.indexOf(ui.phoneShot);
  $('#phoneCap').textContent = i < 0 ? 'Noch kein Screenshot' : `Screenshot ${i + 1} von ${ui.shots.length}`;
  $('#phonePrev').disabled = i <= 0;
  $('#phoneNext').disabled = i < 0 || i >= ui.shots.length - 1;
  [...$('#shots').children].forEach((t, k) => t.classList.toggle('shown', k === i));
}
function scrollPhone() {
  const img = $('#phoneList').children[ui.shots.indexOf(ui.phoneShot)];
  if (!img) return;
  phoneJump = Math.max(phoneJump, Date.now() + 350);
  // the marked speech bubble of that screenshot goes to the upper third, else the screenshot's start
  const hi = img.querySelector?.('.bub.hi');
  const sc = $('#phoneScreen');
  sc.scrollTo({ top: hi ? Math.max(img.offsetTop, hi.offsetTop - sc.clientHeight * 0.3) : img.offsetTop, left: 0 });
}
function showOnPhone(shot) {
  ui.phoneShot = shot;
  renderPhone({ jump: true });
}
// scrolling by hand: the screenshot that fills the upper part of the phone is the current one
$('#phoneScreen').addEventListener('scroll', () => {
  if (Date.now() < phoneJump) return;
  const sc = $('#phoneScreen');
  const imgs = [...$('#phoneList').children];
  let i = 0;
  imgs.forEach((img, k) => { if (img.offsetTop <= sc.scrollTop + sc.clientHeight * 0.4) i = k; });
  if (imgs.length && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) i = imgs.length - 1;
  if (ui.shots[i] && ui.shots[i] !== ui.phoneShot) { ui.phoneShot = ui.shots[i]; phoneCaption(); }
}, { passive: true });
/** The screenshot a row was read from (same time and text), or null (added by hand, screenshot removed). */
function shotOfRow(row) {
  const text = normalizeText(row.text || '');
  const time = normTime(row.time);
  const has = (s, same) => (s.batches || []).some((b) => b.some((m) => normalizeText(m.text || '') === text && same(m)));
  const atTime = (m) => normTime(m.time) === time;
  return ui.shots.find((s) => has(s, (m) => atTime(m) && senderOf(m) === row.person))
    || ui.shots.find((s) => has(s, atTime)) || ui.shots.find((s) => has(s, () => true)) || null;
}
function selectRow(row, tr) {
  ui.selRow = row;
  for (const x of $('#resultTable tbody').children) x.classList.toggle('sel', x === tr);
  const s = shotOfRow(row);
  if (s) ui.phoneShot = s;
  renderPhone({ jump: !!s });
}
$('#phoneScreen').addEventListener('click', () => {
  if (!ui.phoneShot) return;
  $('#shotView img').src = ui.phoneShot.dataUrl;
  $('#shotView').hidden = false;
});
$('#shotView').addEventListener('click', () => { $('#shotView').hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#shotView').hidden) { $('#shotView').hidden = true; e.stopPropagation(); } }, true);
$('#phonePrev').addEventListener('click', () => showOnPhone(ui.shots[ui.shots.indexOf(ui.phoneShot) - 1] || ui.phoneShot));
$('#phoneNext').addEventListener('click', () => showOnPhone(ui.shots[ui.shots.indexOf(ui.phoneShot) + 1] || ui.phoneShot));

/** A screenshot waiting to be read: { dataUrl, day, error, busy, batches, cost }.
 *  `day`: the day it was taken ("Heute" and "Gestern" in it count from there); `batches`: what Claude read. */
async function addShotFiles(files) {
  let twice = 0;
  for (const f of imageFiles(files)) {
    const dataUrl = await readFileAsDataUrl(f);
    if (ui.shots.some((s) => s.dataUrl === dataUrl)) { twice++; continue; } // the same file again
    // a file from the desktop tells its day (name or date saved); a picture pasted just now is from today
    const fromDisk = f.name && !/^image\.(png|jpe?g)$/i.test(f.name);
    ui.shots.push({ dataUrl, day: fromDisk ? dateOfFile(f) : today(), dayInName: fromDisk ? dayFromName(f.name) : null, time: fromDisk ? timeOfFile(f) : nowTime(), error: null, busy: false, batches: null, cost: 0 });
  }
  renderShots();
  if (twice) toast(`${twice} Screenshot(s) waren schon in der Liste.`);
}
$('#shotFiles').addEventListener('change', async (e) => { await addShotFiles(e.target.files); e.target.value = ''; });
$('#btnClearShots').addEventListener('click', () => { ui.shots = []; renderShots(); });
dropTarget($('#dropzone'), addShotFiles);

/**
 * The picture(s) sent to Claude for one screenshot: reduced to 2000 px on the long edge. A long
 * scrolled screenshot would become unreadable that way: it is cut into overlapping pieces instead
 * (messages in the overlap are recognised as the same later).
 */
async function partsForApi(dataUrl) {
  const img = await loadImg(dataUrl);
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
  if (row.saved) notes.push('für diesen Tag schon eingetragen');
  if (row.geo && !row.geo.ok) notes.push(row.geo.reason);
  if (row.before?.length) notes.push(`schon besucht: ${row.before.map((b) => `${fmtDate(b.date)}${b.person ? ` (${b.person})` : ''}`).join(', ')}`);
  return notes.join(' · ');
}

/** Earlier visits of the same house (other days). */
function earlierVisits(row) {
  if (!row.geo?.ok) return [];
  const labels = savedLabels(row);
  return state.visits.filter((v) => v.date !== row.date && labels.includes(String(v.label).toLowerCase()));
}
/** The names this row's house may be saved under (register name, or street + reported number). */
const savedLabels = (row) => [row.geo.label, `${row.geo.street} ${row.number}`].map((x) => String(x).toLowerCase());
/** Already entered for the same day: nothing to do, the row starts unticked. */
function alreadySaved(row) {
  if (!row.geo?.ok) return false;
  const labels = savedLabels(row);
  return state.visits.some((v) => v.date === row.date && labels.includes(String(v.label).toLowerCase()));
}
/** Looked-up address -> ticked or not, earlier visits (after reading, a correction or a change of day). */
function judgeRow(row, { keepUse = false } = {}) {
  row.before = earlierVisits(row);
  row.saved = alreadySaved(row);
  // not ticked by itself: not found, far outside the area (probably another street of that name), already
  // entered, or the street was not readable on a photo and is only assumed
  if (!keepUse) row.use = !!row.geo?.ok && !row.geo.far && !row.saved && !row.guessed;
  else if (!row.geo?.ok) row.use = false;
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
  const street = m[1], number = m[2].replace(/\s+/g, '');
  Object.assign(row, { street, number, guessed: false, corrected: true });
  let geo;
  try {
    [geo] = await fm.geocode([{ street, number }], areaCenter());
  } catch (err) {
    // e.g. offline: the row must not keep the place of the address it had before
    geo = { ok: false, reason: `Adresse konnte nicht nachgeschlagen werden (${String(err.message).split(':').pop().trim()})` };
  }
  if (row.street !== street || row.number !== number) return; // corrected once more meanwhile: that answer counts
  row.geo = geo;
  row.status = 'ok';
  row.note = 'von Hand korrigiert';
  judgeRow(row);
  repaintRow(row);
}
/** Corrections still being looked up: entering the addresses waits for them. */
const correcting = new Set();
function correct(row, text) {
  const job = correctRow(row, text).finally(() => correcting.delete(job));
  correcting.add(job);
  return job;
}

/** One line of the check list. `paint()` brings it up to date without building it anew: whoever is
 *  typing in this or another line must not lose what he has typed. */
const rowViews = new Map(); // row -> { tr, paint }
function rowView(row) {
  const check = el('input', { type: 'checkbox' });
  check.addEventListener('change', () => { row.use = check.checked; row.ticked = true; repaintRow(row); });
  const input = el('input', { type: 'text' });
  input.addEventListener('change', () => correct(row, input.value));
  const dateInput = el('input', { type: 'date' });
  dateInput.addEventListener('change', () => {
    // late reports ("Nachträge") can be moved to the day they belong to
    if (!dateInput.value) return;
    row.date = dateInput.value;
    row.dateFromChat = true;
    row.moved = true;
    judgeRow(row, { keepUse: true });
    repaintRow(row);
  });
  dateInput.addEventListener('blur', () => { dateInput.value = row.date; });
  const verdict = el('td', {});
  const tr = el('tr', {},
    el('td', {}, check),
    el('td', {}, dateInput),
    el('td', { class: 'num' }, row.time || ''),
    el('td', {}, row.person || ''),
    el('td', {}, row.quote ? el('span', { class: 'quote' }, row.quote) : null, row.text || ''),
    el('td', {}, input),
    verdict);
  tr.addEventListener('click', () => selectRow(row, tr));
  tr.addEventListener('focusin', () => { if (ui.selRow !== row) selectRow(row, tr); });
  const setValue = (field, value) => { if (field !== document.activeElement && field.value !== value) field.value = value; };
  const paint = () => {
    const st = statusOf(row);
    tr.className = `${row.use ? '' : 'off'} ${st.cls === 'ok' ? '' : st.cls} ${row === ui.selRow ? 'sel' : ''}`.trim();
    check.checked = row.use;
    check.disabled = !row.geo?.ok;
    setValue(dateInput, row.date);
    dateInput.title = row.dateFromChat ? 'Datum aus dem Chat' : 'Einsatztag';
    setValue(input, row.geo?.ok ? row.geo.label : `${row.street || ''} ${row.number}`.trim());
    setChildren(verdict, el('span', { class: `badge ${st.cls}` }, st.text), el('span', { class: 'note' }, rowNote(row)));
  };
  paint();
  return { tr, paint };
}
function repaintRow(row) {
  rowViews.get(row)?.paint();
  renderSummary();
}

function renderResults() {
  $('#resultBlock').hidden = !ui.rows;
  if (!ui.rows?.includes(ui.selRow)) ui.selRow = null;
  rowViews.clear();
  if (!ui.rows) { renderPhone(); return; }
  for (const row of ui.rows) rowViews.set(row, rowView(row));
  setChildren($('#resultTable tbody'), [...rowViews.values()].map((v) => v.tr));
  renderPhone();
  renderSummary();
}

function renderSummary() {
  if (!ui.rows) return;
  const n = ui.rows.filter((r) => r.use).length;
  const warn = ui.rows.filter((r) => r.use && statusOf(r).cls === 'warn').length;
  const bad = ui.rows.filter((r) => statusOf(r).cls === 'bad').length;
  $('#resultSummary').textContent = facts(`${n} zum Eintragen`, warn && `${warn} bitte prüfen`, bad && `${bad} nicht gefunden`);
  $('#btnCommit').disabled = n === 0;
  $('#msgsTitle').textContent = `${n} ${n === 1 ? 'Adresse' : 'Adressen'} für die Karte.${warn + bad ? ` ${warn + bad} bitte prüfen.` : ''}`;
}

/** Transcribed messages (per screenshot) -> rows with looked-up addresses. */
async function buildRows(batches, fallbackDay = $('#msgDate').value || today()) {
  const merged = mergeMessages(batches);
  const visits = resolveVisits(merged, { myName: state.settings.myName });
  // with the person: two people may write the same number in the same minute
  const qk = (day, time, person, text) => `${day || ''}|${normTime(time)}|${person}|${text}`;
  const keyOf = (m) => qk(m.day, m.time, senderOf(m), normalizeText(m.text));
  const quoteOf = new Map(merged.map((m) => [keyOf(m), m.quote ? `${m.quote.is_me ? 'Du' : m.quote.sender}: ${m.quote.text}` : null]));
  const photoOf = new Map(merged.filter((m) => m.from_photo).map((m) => [keyOf(m), m]));
  const rows = visits.map((v) => ({
    ...v,
    ...fromPhoto(v, photoOf.get(qk(v.day, v.time, v.person, v.text))),
    quote: quoteOf.get(qk(v.day, v.time, v.person, v.text)) || null,
    read: v.number, // the number as read, also after a correction (see keepEdits)
    date: v.day || fallbackDay,
    dateFromChat: !!v.day,
  }));
  const known = rows.filter((r) => r.street && r.number);
  const geo = await fm.geocode(known.map((r) => ({ street: r.street, number: r.number })), areaCenter());
  known.forEach((r, i) => { r.geo = geo[i]; });
  for (const r of rows) {
    r.geo ||= { ok: false, reason: r.street ? 'Hausnummer fehlt – bitte ergänzen' : 'Gasse unbekannt' };
    judgeRow(r);
  }
  return rows;
}

/** Reading once more (a screenshot was added): what the user corrected, moved to another day or
 *  (un)ticked stays as he left it. Lines are matched by what was read from the chat. */
function keepEdits(fresh, before) {
  const keyOf = (r) => [r.time, r.person, r.text, r.read].join('|');
  const edited = new Map();
  for (const r of before) if (!r.byHand && (r.corrected || r.moved || r.ticked)) edited.set(keyOf(r), [...(edited.get(keyOf(r)) || []), r]);
  return fresh.map((r) => {
    const old = edited.get(keyOf(r))?.shift();
    if (!old) return r;
    if (old.corrected) return old;
    if (old.moved) { Object.assign(r, { date: old.date, dateFromChat: true, moved: true }); judgeRow(r); }
    // the tick counts for the address it was set at; the new screenshot may have told another street
    if (old.ticked && old.street === r.street && r.geo?.ok) Object.assign(r, { use: old.use, ticked: true });
    return r;
  });
}

/** A visit read off a photo of a house number plate: said so in the list. If only the number was
 *  readable, the street is a guess from the chat - never ticked as sure. */
function fromPhoto(v, msg) {
  if (!msg) return {};
  if (!msg.street_unreadable) return { photo: true, note: ['Vom Foto des Hausnummernschilds abgelesen', v.note].filter(Boolean).join(' · ') };
  return {
    photo: true,
    guessed: !!v.street,
    status: v.street ? 'unsicher' : v.status,
    note: v.street ? `Auf dem Foto war nur die Nummer lesbar – Gasse „${v.street}“ aus dem Chat angenommen, bitte prüfen` : 'Auf dem Foto war nur die Nummer lesbar – bitte Gasse eintragen',
  };
}

/** Dates from WhatsApp's date separators ("12.11.2026", "Gestern", "Montag"), relative to `day`. */
const withDays = (batches, day) => batches.filter(Boolean).map((b) => b.map((m) => ({ ...m, day: dayFromLabel(m.date_label, day) })));

/** Reads one screenshot (all its pieces). Fills shot.batches or shot.error. */
async function readShot(shot) {
  shot.busy = true;
  shot.error = null;
  renderShots();
  try {
    const res = await fm.transcribe(await partsForApi(shot.dataUrl));
    if (!res.ok) throw new Error(res.error);
    const got = res.batches.filter(Boolean);
    // a long screenshot counts as read if at least one piece was; a single one must have worked
    if (!got.length) throw new Error(res.errors.find(Boolean) || 'Nichts erkannt.');
    // a photo of a house number plate has no chat time: the time it was taken (file) stands in, and the
    // day too if the file name tells it
    const day = shot.dayInName && fmtDate(shot.dayInName);
    shot.batches = got.map((b) => b.map((m) => (m.from_photo && !m.time
      ? { ...m, time: shot.time || '', date_label: m.date_label || day || null } : m)));
    shot.cost = res.cost || 0;
    shot.error = res.errors.some(Boolean) ? 'ein Teil des langen Screenshots wurde nicht gelesen' : null;
  } catch (err) {
    shot.error = String(err.message || err).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  } finally {
    shot.busy = false;
    renderShots();
  }
}

let reading = false;
async function readShots() {
  if (reading) return;
  if (!ui.shots.length) { toast('Bitte zuerst WhatsApp-Screenshots einfügen.', true); return; }
  if (!state.claudeReady) { toast('Bitte zuerst in den Einstellungen „Über Claude Code“ wählen oder einen API-Schlüssel eintragen.', true); showTab('settings'); return; }
  const st = $('#readStatus');
  reading = true;
  try {
    // only what is new or failed last time goes to Claude; what was read stays read
    const shots = [...ui.shots];
    const todo = shots.filter((s) => !s.batches);
    let done = 0;
    const show = () => { st.className = 'status'; st.textContent = `${done} von ${todo.length} Screenshot(s) gelesen …`; };
    if (todo.length) show();
    // all are handed over at once; the app's main part lets only a few run at a time
    await Promise.all(todo.map((s) => readShot(s).then(() => { done++; show(); })));
    const read = shots.filter((s) => s.batches && ui.shots.includes(s));
    const failed = ui.shots.filter((s) => !s.batches).length;
    if (!read.length) throw new Error(ui.shots.find((s) => s.error)?.error || 'Nichts erkannt.');
    st.textContent = 'Adressen werden geprüft …';
    const batches = read.flatMap((s) => withDays(s.batches, s.day || today()));
    const fresh = await buildRows(batches);
    while (correcting.size) await Promise.all(correcting);
    const byHand = (ui.rows || []).filter((r) => r.byHand); // what was added by hand stays in the list
    ui.rows = [...keepEdits(fresh, ui.rows || []), ...byHand];
    const cost = todo.reduce((sum, s) => sum + (s.cost || 0), 0);
    st.className = failed ? 'status warn' : 'status ok';
    st.textContent = facts(`${ui.rows.length} Adressen aus ${read.length} Screenshot(s)`,
      failed && `${failed} nicht gelesen – „Mit Claude auslesen“ versucht nur diese noch einmal`,
      cost && state.claudeVia === 'api' && `Kosten: ${formatCost(cost)}`);
    renderResults();
  } catch (err) {
    st.className = 'status bad';
    st.textContent = err.message;
  } finally {
    reading = false;
  }
}

async function addAddressByHand() {
  const text = $('#manualAddr').value.trim();
  if (!text) return;
  const rows = await buildRows([[{ time: '', sender: state.settings.myName, is_me: true, text, quote: null }]]);
  if (!rows.length) { toast('Bitte „Gasse Nummer“ eingeben.', true); return; }
  for (const r of rows) { r.note = 'von Hand ergänzt'; r.byHand = true; }
  ui.rows = [...(ui.rows || []), ...rows];
  $('#manualAddr').value = '';
  renderResults();
}

/** Enters the chosen rows as visits and shows them on the map.
 *  `auto`: called by the evening automation - what the user is checking by hand in the list stays. */
async function commitRows(rows, { auto = false } = {}) {
  const visits = rows.filter((r) => r.use && r.geo?.ok).map((r) => ({
    // If the register lacks the house number, keep the reported number; the position is the nearest house.
    date: r.date, time: r.time, person: r.person,
    label: r.geo.exact ? r.geo.label : `${r.geo.street} ${r.number}`,
    street: r.geo.street, number: r.geo.exact ? r.geo.number : r.number,
    lon: r.geo.lon, lat: r.geo.lat, status: statusOf(r).cls === 'warn' ? 'unsicher' : 'ok', note: rowNote(r), text: r.text,
  }));
  const res = await fm.addVisits(visits);
  state = await fm.state();
  if (!auto || rows === ui.rows) {
    ui.rows = null;
    ui.shots = ui.shots.filter((s) => !s.batches); // a screenshot that could not be read stays for another try
    renderShots();
    $('#readStatus').textContent = ui.shots.length ? `${ui.shots.length} Screenshot(s) wurden nicht gelesen und sind noch da.` : '';
    $('#readStatus').className = ui.shots.length ? 'status warn' : 'status';
  }
  renderResults();
  renderSaved();
  const dates = [...new Set(visits.map((v) => v.date))];
  // Show the placed map most of the new houses lie on (the map of that day first, if there are several).
  let best = null;
  for (const m of state.maps.filter((x) => x.affine)) {
    const inv = invertAffine(m.affine);
    const n = visits.filter((v) => inCrop(m, [v.lon, v.lat], inv)).length;
    const score = n * 10 + (dates.includes(m.date) ? 5 : 0) + (m.id === ui.selectedMapId ? 1 : 0);
    if (n && (!best || score > best.score)) best = { m, score, n };
  }
  if (best && best.m.id !== ui.selectedMapId) await selectMap(best.m.id, { followDate: false });
  // what was just added is shown: its days are ticked on the map now selected
  let changed = false;
  for (const d of dates) changed = ui.hiddenDays.delete(d) || changed;
  if (changed) await saveHiddenDays();
  renderFilter();
  showTab('map');
  fitAll();
  const off = best ? visits.length - best.n : 0;
  const elsewhere = !best && visits.length && selectedMap()?.affine && ui.areaOnly
    ? ' Sie liegen nicht auf der gewählten Karte – „Nur dieses Gebiet“ ausschalten, um sie zu sehen.'
    : off > 0 && ui.areaOnly ? ` ${off} davon liegen außerhalb dieser Karte.` : '';
  toast(`${houses(res.added)} eingetragen${res.skipped ? ` (${res.skipped} waren schon drin)` : ''}.${elsewhere}`, !!elsewhere && !best);
  return res;
}

onClick($('#btnRead'), readShots);
onClick($('#btnManualAdd'), addAddressByHand);
$('#manualAddr').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnManualAdd').click(); });
onClick($('#btnCommit'), async () => {
  // a correction typed just before the click is still being looked up
  const waited = correcting.size > 0;
  while (correcting.size) await Promise.all(correcting);
  if (!ui.rows) return;
  // not found: the list stays open instead of leaving that address out unnoticed
  if (waited && ui.rows.some((r) => r.corrected && !r.geo?.ok)) throw new Error('Die korrigierte Adresse wurde nicht gefunden – bitte noch einmal prüfen.');
  await commitRows(ui.rows);
});
$('#msgDate').addEventListener('change', () => {
  // rows without a date from the chat follow the shift day
  msgDateSetOn = today();
  for (const r of ui.rows || []) if (!r.dateFromChat) { r.date = $('#msgDate').value || today(); judgeRow(r, { keepUse: true }); }
  renderResults();
});
$('#btnKeyNotice').addEventListener('click', () => showTab('settings'));

// ---------------------------------------------------------------- messages tab: saved visits
const openDays = new Set(); // days unfolded in the list of saved visits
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
  for (const d of openDays) if (!byDate.has(d)) openDays.delete(d);
  const days = [...byDate.keys()].sort().reverse().map((d) => {
    const { visits, drawings } = byDate.get(d);
    const removeDay = async (e) => {
      e.preventDefault(); // do not open or close the day
      const yes = await confirmDialog({ title: `Alle Einträge vom ${fmtDate(d)} löschen?`, text: `${houses(visits.length)}${drawings.length ? ` und ${drawings.length} Linien von Hand` : ''} werden entfernt.`, ok: 'Löschen', danger: true });
      if (yes) await remove(visits.map((v) => v.id), drawings.map((x) => x.id));
    };
    const list = el('ul', {});
    const fill = () => {
      if (list.childElementCount) return;
      visits.sort((a, b) => (a.label || '').localeCompare(b.label || '', 'de', { numeric: true }));
      setChildren(list,
        visits.map((v) => el('li', {},
          el('span', {}, v.label),
          el('span', { class: 'status' }, v.person || ''),
          el('button', { title: 'Löschen', onclick: () => remove([v.id], []) }, icon('x')))),
        drawings.map((x) => el('li', {},
          el('span', {}, 'Linie von Hand'),
          el('button', { title: 'Löschen', onclick: () => remove([], [x.id]) }, icon('x')))));
    };
    const box = el('details', { class: 'day' },
      el('summary', {},
        el('b', {}, fmtDate(d)),
        el('span', { class: 'status' }, facts(houses(visits.length), drawings.length && `${drawings.length} Linien von Hand`)),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn ghost small', onclick: removeDay }, 'Tag löschen')),
      list);
    if (openDays.has(d)) { box.open = true; fill(); }
    box.addEventListener('toggle', () => { if (box.open) { openDays.add(d); fill(); } else openDays.delete(d); });
    return box;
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
onClick($('#btnDiagnose'), async () => {
  const r = await fm.exportDiagnose();
  if (r.ok) toast(`Diagnose gespeichert: ${r.filePath}`);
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
const mapThumbs = new Map(); // map id -> { crop, grey }
async function knownMap(img, crop, { strict = false } = {}) {
  const t = thumb(img, crop);
  const ratio = (crop[2] - crop[0]) / (crop[3] - crop[1]);
  for (const m of state.maps.slice(-40)) {
    const r = (m.crop[2] - m.crop[0]) / (m.crop[3] - m.crop[1]);
    if (Math.abs(r - ratio) > 0.03) continue;
    // strict: only the very same picture (a new map of the same area, e.g. with another border, is a new map)
    if (strict && (m.width !== img.naturalWidth || m.height !== img.naturalHeight)) continue;
    let u = mapThumbs.get(m.id);
    if (u?.crop !== m.crop) {
      const other = await loadMapImage(m).catch(() => null);
      if (!other) continue;
      u = { crop: m.crop, grey: thumb(other, m.crop) };
      mapThumbs.set(m.id, u);
    }
    u = u.grey;
    const diff = t.reduce((sum, v, i) => sum + Math.abs(v - u[i]), 0) / t.length;
    if (diff < (strict ? 1.5 : 6)) return m;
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
async function enrichLeaderMap({ dataUrl, date, frame = fixedFrame(), reuse = false, onStep = () => {} }) {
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
    m = await addMapFromDataUrl(dataUrl, date, { known: false });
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
  if (rows.some((r) => r.use)) await commitRows(rows, { auto: true });
  await showDayMap();
  if (ui.hiddenDays.delete(date)) await saveHiddenDays();
  renderFilter();
  await refreshSegments();
  const todayCount = state.visits.filter((v) => v.date === date).length;
  if (!todayCount) return { ok: true, info: { today: 0 } };
  // with the house numbers of the visited houses
  const { dataUrl } = await exportPicture({ labels: true, fixed: true });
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
  else toast('Hier kann kein Bild eingefügt werden. Karten unter „Karte“, WhatsApp-Screenshots unter „Nachrichten“ einfügen.', true);
});

document.addEventListener('keydown', (e) => {
  if (dialogOpen() || ui.tab !== 'map' || e.target.closest?.('input, select, textarea')) return;
  if (e.key === 'Escape') { if (ui.draw) stopDrawing(); else select(null); }
  if (e.key === 'Delete' && ui.selected) deleteSelected();
  if (e.key === 'Enter' && ui.draw && !e.repeat) finishDrawing();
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
  $('#shotHowto').innerHTML = '<kbd>⌘</kbd>+<kbd>ctrl</kbd>+<kbd>⇧</kbd>+<kbd>4</kbd> → Ausschnitt aus WhatsApp → hier <kbd>⌘</kbd>+<kbd>V</kbd><br /> oder Bilder hineinziehen<br /><span class="faint">auch Fotos von Hausnummernschildern</span>';
  $('#themeSystem').textContent = 'Wie macOS';
  if (state.platform === 'darwin') $('#autoCard').hidden = true;
}

async function init() {
  state = await fm.state();
  for (const t of Object.values(liveTiles)) t.assetBase = state.assetBase;
  document.title = `${state.appName || 'Dorvomap'} ${state.version || ''}`.trim();
  // window buttons sit in the header: Windows on the right, macOS on the left
  document.body.classList.toggle('overlay-controls', state.platform === 'win32');
  document.body.classList.toggle('mac-controls', state.platform === 'darwin');
  if (IS_MAC) adaptTextsForMac();
  $('#appVersion').textContent = state.version ? `v${state.version}` : '';
  ui.mode = state.settings.displayMode === 'points' ? 'points' : 'lines';
  // the detailed map is the default: what goes out contains nothing of the leader's Google Maps picture
  // earlier versions had a choice of pictures: "Detailkarte" meant the picture without the screenshot
  ui.showShot = 'showShot' in state.settings ? state.settings.showShot !== false : state.settings.exportFrame !== 'detail' && 'exportFrame' in state.settings;
  $('#showShot').checked = ui.showShot;
  ui.style = state.settings.drawStyle === 'klassisch' ? 'klassisch' : 'neu';
  ui.base = state.settings.baseMap === 'plan' ? 'plan' : 'luft';
  ui.districts = state.settings.showDistricts === true;
  ui.grey = state.settings.greyMap === true;
  ui.greyShot = state.settings.greyShot === true;
  $('#msgDate').value = today();
  showMode();
  showMapOptions();
  applyTheme();

  const placed = state.maps.filter((m) => m.affine).sort(byDateAsc);
  ui.selectedMapId = (placed.at(-1) || state.maps.at(-1))?.id || null;
  loadHiddenDays(); // the days ticked off for this map (without this the first click would overwrite them)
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

  if (state.recoveredFile && state.restoredFrom) toast(`Die Datendatei war beschädigt. Die App hat den Stand vom ${state.restoredFrom.split('-').reverse().join('.')} aus der automatischen Tagessicherung geladen. Die beschädigte Datei liegt hier: ${state.recoveredFile}`, true);
  else if (state.recoveredFile) toast(`Die Datendatei war beschädigt und wurde als Kopie aufbewahrt: ${state.recoveredFile}. Bitte eine Sicherung importieren.`, true);
  // hooks for the automated tests: where a place is on screen; the app is ready
  window.__fmScreenOf = (lon, lat) => toScreen(view, toMerc([lon, lat]));
  window.__fmReady = true;
}

init().catch((err) => toast(`Start fehlgeschlagen: ${err.message}`, true));
