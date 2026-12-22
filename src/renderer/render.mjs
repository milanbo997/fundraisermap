// Canvas map rendering shared by the live view and the PNG export.
import { toMerc, applyAffine, invertAffine, TILE_RES0, ORIGIN, groundScale, toLonLat } from '../core/geo.mjs';
import { components } from '../core/area.mjs';
import { fmtDate } from './dom.mjs';

export const TILE_MAX_ZOOM = 19;

/** Loads and caches map tiles (images). */
export class TileCache {
  constructor(assetBase, layer = 'ortho', onLoad = () => {}) {
    this.assetBase = assetBase;
    this.layer = layer;
    this.onLoad = onLoad;
    this.cache = new Map();
    this.tries = new Map(); // tile -> failed loads so far
  }

  url(z, x, y) {
    const ext = this.layer === 'ortho' ? 'jpeg' : 'png';
    return `${this.assetBase}tiles/${this.layer}/${z}/${y}/${x}.${ext}`;
  }

  get(z, x, y) {
    const key = `${this.layer}/${z}/${x}/${y}`;
    let entry = this.cache.get(key);
    // given up after three tries: asked again after a minute (e.g. the PC was offline for a while)
    if (entry?.failed && Date.now() - entry.failedAt > 60000) { this.cache.delete(key); entry = null; }
    if (!entry) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      entry = { img, ready: false, failed: false };
      entry.promise = new Promise((resolve) => {
        img.onload = () => { entry.ready = true; this.tries.delete(key); this.onLoad(); resolve(); };
        img.onerror = () => {
          entry.failed = true;
          entry.failedAt = Date.now();
          resolve();
          // a short gap in the connection must not leave a hole until the app is restarted:
          // forget the tile after a moment, the next drawing asks for it again (three times at most)
          const n = (this.tries.get(key) || 0) + 1;
          this.tries.set(key, n);
          if (n <= 3) setTimeout(() => { if (this.cache.get(key) === entry) { this.cache.delete(key); this.onLoad(); } }, 3000 * n);
        };
      });
      img.src = this.url(z, x, y);
      this.cache.set(key, entry);
      if (this.cache.size > 1500) this.cache.delete(this.cache.keys().next().value);
    }
    return entry;
  }
}

/** A view is { cx, cy, res, w, h }: centre in mercator metres, metres per pixel, size in pixels. */
export function viewBounds(v) {
  return { minX: v.cx - (v.w / 2) * v.res, maxX: v.cx + (v.w / 2) * v.res, minY: v.cy - (v.h / 2) * v.res, maxY: v.cy + (v.h / 2) * v.res };
}

export const toScreen = (v, [x, y]) => [(x - v.cx) / v.res + v.w / 2, (v.cy - y) / v.res + v.h / 2];
export const toMap = (v, [sx, sy]) => [v.cx + (sx - v.w / 2) * v.res, v.cy - (sy - v.h / 2) * v.res];

export function zoomForRes(res) {
  return Math.max(10, Math.min(TILE_MAX_ZOOM, Math.ceil(Math.log2(TILE_RES0 / res) - 0.25)));
}

export function tilesForView(v, z = zoomForRes(v.res)) {
  const tres = TILE_RES0 / 2 ** z;
  const b = viewBounds(v);
  const x0 = Math.floor((b.minX + ORIGIN) / (256 * tres));
  const x1 = Math.floor((b.maxX + ORIGIN) / (256 * tres));
  const y0 = Math.floor((ORIGIN - b.maxY) / (256 * tres));
  const y1 = Math.floor((ORIGIN - b.minY) / (256 * tres));
  const list = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) list.push({ z, x, y, tres });
  return list;
}

/**
 * Two ways to draw what lies on the map (Einstellungen → Karte):
 *   klassisch  red tones by day (newest darkest), dark edge around lines – as the team leader draws
 *   neu        one clearly different colour per day, white edge (readable on the aerial photo and the
 *              street map), area info in colours that do not clash with the days
 */
export const DRAW_STYLES = {
  klassisch: {
    days: ['#d7191c', '#f0603a', '#f79a6e', '#fbc4a4', '#fde0cf'],
    edge: 'rgba(0,0,0,0.35)', edgeExtra: 3,
    council: { fill: 'rgba(255, 193, 7, 0.5)', stroke: '#ffa000' },
    councilMaybe: { fill: 'rgba(255, 193, 7, 0.2)', stroke: '#ffa000' },
    newBuilding: { fill: '#c13cff', square: false },
    dorm: { fill: '#1e88e5' },
  },
  neu: {
    days: ['#e2574c', '#1f6fd6', '#1f9e97', '#d99a00', '#8e5bd0', '#6b7280'],
    edge: '#ffffff', edgeExtra: 4,
    council: { fill: 'rgba(86, 180, 233, 0.42)', stroke: '#1d7fb8' },
    councilMaybe: { fill: 'rgba(86, 180, 233, 0.26)', stroke: '#1d7fb8' },
    newBuilding: { fill: '#e9a100', square: true },
    dorm: { fill: '#d6409f' },
  },
};
let drawStyle = DRAW_STYLES.neu;
export function setDrawStyle(name) { drawStyle = DRAW_STYLES[name] || DRAW_STYLES.neu; }
/** The colours of the days in the style in use (for the lists beside the map). */
export const DAY_COLORS = DRAW_STYLES.klassisch.days;

/** A colour per day: newest day first in the list of the style. */
export function dayColorMap(dates) {
  const sorted = [...new Set(dates)].sort().reverse();
  const map = new Map();
  sorted.forEach((d, i) => map.set(d, drawStyle.days[Math.min(i, drawStyle.days.length - 1)]));
  return map;
}

/**
 * Draws the whole scene.
 * layers: { tiles: TileCache, maps: [{img, affine, crop, opacity}], visits: [{lon, lat, date, number}],
 *           labels: bool, highlightId, outline: bool }
 */
export function drawScene(ctx, v, layers) {
  ctx.save();
  // `project` (mercator -> pixel) draws onto another picture (the team leader's screenshot) instead of the map view.
  const project = layers.project || ((c) => toScreen(v, c));
  if (!layers.project && !layers.labelsOnly) {
    ctx.fillStyle = layers.tiles && layers.tiles.layer !== 'ortho' ? '#e9e7e2' : '#1d2226';
    ctx.fillRect(0, 0, v.w, v.h);
  }

  // 1) basemap tiles, 1b) street names over the aerial photo (one zoom level lower: names, but no house numbers)
  const ground = (c, grey) => {
    // the grey street map is a map of its own; its coloured twin is `colourTiles`
    const base = grey ? layers.tiles : layers.colourTiles || layers.tiles;
    if (base) drawTiles(c, v, base, layers.tileZoom, grey);
    if (layers.names) drawTiles(c, v, layers.names, Math.max(10, zoomForRes(v.res) - 1), grey);
  };
  if (!layers.project) {
    // the option "Karten in Grau": the ground steps back, the lines stand out
    ground(ctx, !!layers.grey);
    // ... but the area the team leader marked keeps its colours; only what lies outside is grey
    const areas = layers.grey ? (layers.colourAreas || []).filter((a) => a?.mask && a.affine) : [];
    if (areas.length) {
      // as many pixels as the screen has (Windows at 150 %, Retina), else this part would be blurred
      const k = ctx.getTransform().a || 1;
      const [col, cut] = scratchPair(Math.ceil(v.w * k), Math.ceil(v.h * k));
      const cc = col.getContext('2d'), mc = cut.getContext('2d');
      for (const c of [cc, mc]) c.setTransform(k, 0, 0, k, 0, 0);
      cc.globalCompositeOperation = 'source-over';
      cc.clearRect(0, 0, v.w, v.h);
      ground(cc, false);
      mc.clearRect(0, 0, v.w, v.h);
      for (const a of areas) {
        const [p, q, c0, d, e, f] = a.affine;
        mc.save();
        mc.transform(p / v.res, -d / v.res, q / v.res, -e / v.res, (c0 - v.cx) / v.res + v.w / 2, (v.cy - f) / v.res + v.h / 2);
        mc.scale(1 / a.scale, 1 / a.scale); // the mask is smaller than the screenshot
        mc.imageSmoothingQuality = 'high';
        mc.drawImage(a.mask, 0, 0);
        mc.restore();
      }
      cc.globalCompositeOperation = 'destination-in';
      cc.drawImage(cut, 0, 0, cut.width / k, cut.height / k);
      cc.globalCompositeOperation = 'source-over';
      ctx.drawImage(col, 0, 0, col.width / k, col.height / k);
    }
  }

  // 2) the team leader's screenshots, warped into place
  for (const m of layers.project ? [] : layers.maps || []) {
    if (!m.img?.naturalWidth || !m.affine) continue; // not loaded yet: it is drawn as soon as it is
    const [a, b, c, d, e, f] = m.affine;
    // screen = S(merc(px)):  sx = (X - cx)/res + w/2 ; sy = (cy - Y)/res + h/2
    const r = v.res;
    ctx.save();
    ctx.transform(a / r, -d / r, b / r, -e / r, (c - v.cx) / r + v.w / 2, (v.cy - f) / r + v.h / 2);
    const [x0, y0, x1, y1] = m.crop || [0, 0, m.img.naturalWidth, m.img.naturalHeight];
    if (layers.marksOnly) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(marksOf(m.img, [x0, y0, x1, y1]), 0, 0);
      ctx.restore();
      continue;
    }
    ctx.globalAlpha = m.opacity ?? 1;
    ctx.drawImage(layers.greyShot ? greyOf(m.img) : m.img, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    // his drawn border and lines stay in colour on the grey picture
    if (layers.greyShot) ctx.drawImage(marksOf(m.img, [x0, y0, x1, y1]), 0, 0);
    if (layers.outline !== false) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 2 * Math.abs(r / Math.hypot(a, d));
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
    ctx.restore();
  }

  // 2a) district borders (when the area lies in more than one district)
  if (layers.districts?.length) drawDistricts(ctx, project, layers.districts, layers.districtScale || 1);

  // 2b) extra information for the area: council housing with lift, new buildings, student dorms
  if (layers.extras) drawExtras(ctx, project, layers.extras, layers.extraScale || 1);

  // 3) visited houses: red lines along the street (like the team leader draws them) or points,
  //    plus lines drawn by hand (for streets nobody reported)
  const visits = layers.visits || [];
  const drawings = layers.drawings || [];
  const colors = dayColorMap([...visits.map((p) => p.date), ...drawings.map((d) => d.date)]);
  const byDate = (p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : 0);
  const radius = layers.pointRadius || Math.max(4, Math.min(9, 7 * Math.sqrt(0.8 / v.res)));
  const lines = layers.mode === 'lines' && layers.segments;
  const inView = ([sx, sy]) => sx > -20 && sy > -20 && sx < v.w + 20 && sy < v.h + 20;

  const width = layers.lineWidth || Math.max(4, Math.min(10, 7 * Math.sqrt(0.8 / v.res)));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const lineSegs = [...(lines ? layers.segments : []), ...drawings.map((d) => ({ ...d, coords: d.coords.map(toMerc), drawn: true }))];
  for (const seg of lineSegs.sort(byDate)) {
    ctx.beginPath();
    seg.coords.forEach((c, i) => {
      const [sx, sy] = project(c);
      if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
    });
    const selected = seg.drawn && seg.id && seg.id === layers.highlightId;
    ctx.strokeStyle = selected ? (drawStyle === DRAW_STYLES.neu ? '#111111' : '#ffffff') : drawStyle.edge;
    ctx.lineWidth = width + (selected ? 6 : drawStyle.edgeExtra);
    ctx.stroke();
    ctx.strokeStyle = colors.get(seg.date);
    ctx.lineWidth = width;
    ctx.stroke();
  }

  const dots = lines ? (layers.unmatched || []) : visits;
  for (const p of [...dots].sort(byDate)) {
    const sp = project(toMerc([p.lon, p.lat]));
    if (!inView(sp)) continue;
    ctx.beginPath();
    ctx.arc(sp[0], sp[1], p.id && p.id === layers.highlightId ? radius + 3 : radius, 0, Math.PI * 2);
    ctx.fillStyle = colors.get(p.date);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  if (lines && layers.highlightId) {
    const p = visits.find((x) => x.id === layers.highlightId);
    if (p) {
      const [sx, sy] = project(toMerc([p.lon, p.lat]));
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }

  if (layers.labels) drawVisitLabels(ctx, project, visits.filter((p) => inView(project(toMerc([p.lon, p.lat])))), colors, { size: radius * 1.6, dx: lines ? 2 : radius + 2 });
  ctx.restore();
  return colors;
}

/** Is a colour light (then dark text on it)? */
function isLight(color) {
  const c = document.createElement('canvas').getContext('2d');
  c.fillStyle = color;
  const hex = c.fillStyle; // normalised to #rrggbb
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 165;
}

/**
 * House numbers of the visited houses.
 *   plain: white text with dark outline next to the point (on the team leader's screenshot);
 *   pill:  number in a box in the colour of the day, centred on the house – on the detailed map,
 *          where every house number is printed anyway, this shows which ones were visited.
 */
export function drawVisitLabels(ctx, project, visits, colors, { size, dx = 2, pill = false }) {
  ctx.save();
  ctx.font = `${pill ? 700 : 600} ${Math.round(size)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  for (const p of [...visits].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (!p.number) continue;
    const [x, y] = project(toMerc([p.lon, p.lat]));
    const text = String(p.number);
    if (pill) {
      const w = ctx.measureText(text).width + size * 0.6, h = size * 1.3;
      const color = colors.get(p.date) || '#d7191c';
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, h * 0.3);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, size * 0.12);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = isLight(color) ? '#3a1010' : '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(text, x, y + size * 0.04);
    } else {
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.strokeText(text, x + dx, y);
      ctx.fillText(text, x + dx, y);
    }
  }
  ctx.restore();
}

/** Borders and names of the districts in view (`list` from districtsIn). */
export function drawDistricts(ctx, project, list, s = 1) {
  ctx.save();
  ctx.lineJoin = 'round';
  // long dashes on a white band: not to be mixed up with the solid border the team leader drew
  for (const [color, width, dash] of [['rgba(255,255,255,0.92)', 7 * s, []], ['#6d28d9', 3.4 * s, [14 * s, 7 * s]]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.beginPath();
    for (const d of list) {
      for (const ring of d.rings) ring.forEach((p, i) => { const [x, y] = project(toMerc(p)); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    }
    ctx.stroke();
  }
  ctx.font = `600 ${Math.round(13 * s)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const d of list) {
    const text = `${d.nr}. ${d.name}`;
    const [x, y] = project(toMerc(d.label));
    const w = ctx.measureText(text).width + 16 * s, h = 22 * s;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    ctx.fillStyle = '#6d28d9';
    ctx.fill();
    ctx.lineWidth = 1.5 * s;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, x, y + 0.5 * s);
  }
  ctx.restore();
}


export function drawExtras(ctx, project, ex, s = 1) {
  ctx.save();
  for (const c of ex.councilHousing || []) {
    const st = c.lift === 'möglich' ? drawStyle.councilMaybe : drawStyle.council;
    ctx.beginPath();
    for (const ring of c.rings) ring.forEach((p, i) => { const [x, y] = project(toMerc(p)); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.closePath();
    ctx.fillStyle = st.fill;
    ctx.fill('evenodd');
    ctx.lineWidth = 2.5 * s;
    ctx.strokeStyle = st.stroke;
    ctx.setLineDash(c.lift === 'möglich' ? [5 * s, 4 * s] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const b of ex.newBuildings || []) {
    const [x, y] = project(toMerc([b.lon, b.lat]));
    ctx.beginPath();
    if (drawStyle.newBuilding.square) ctx.roundRect(x - 4 * s, y - 4 * s, 8 * s, 8 * s, 1.6 * s);
    else ctx.arc(x, y, 3.6 * s, 0, Math.PI * 2);
    ctx.fillStyle = drawStyle.newBuilding.fill;
    ctx.fill();
    ctx.lineWidth = 1.3 * s;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  for (const d of ex.dorms || []) {
    const [x, y] = project(toMerc([d.lon, d.lat]));
    const r = 7.5 * s;
    ctx.beginPath();
    ctx.roundRect(x - r, y - r, 2 * r, 2 * r, 3 * s);
    ctx.fillStyle = drawStyle.dorm.fill;
    ctx.fill();
    ctx.lineWidth = 1.5 * s;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(10 * s)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('S', x, y + 0.5 * s);
  }
  ctx.restore();
}

/** Bounding box (mercator) of maps (cropped) and visits, with a margin in metres. */
export function sceneExtent(maps, visits, marginM = 60, drawings = []) {
  const xs = [], ys = [];
  for (const m of maps) {
    if (!m.affine) continue;
    const [x0, y0, x1, y1] = m.crop;
    for (const p of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
      const q = applyAffine(m.affine, p);
      xs.push(q[0]); ys.push(q[1]);
    }
  }
  for (const p of visits) {
    const q = toMerc([p.lon, p.lat]);
    xs.push(q[0]); ys.push(q[1]);
  }
  for (const d of drawings) {
    for (const c of d.coords) {
      const q = toMerc(c);
      xs.push(q[0]); ys.push(q[1]);
    }
  }
  if (!xs.length) return null;
  const lat = toLonLat([0, (Math.min(...ys) + Math.max(...ys)) / 2])[1];
  const m = marginM / groundScale(lat);
  return { minX: Math.min(...xs) - m, maxX: Math.max(...xs) + m, minY: Math.min(...ys) - m, maxY: Math.max(...ys) + m };
}

export function viewForExtent(ext, w, h) {
  const res = Math.max((ext.maxX - ext.minX) / w, (ext.maxY - ext.minY) / h);
  return { cx: (ext.minX + ext.maxX) / 2, cy: (ext.minY + ext.maxY) / 2, res, w, h };
}

/**
 * Copies the team leader's own markings (blue/violet border, red/pink lines) out of his screenshot:
 * a picture of the same size that is transparent everywhere else.
 */
/** Draws the tiles of one layer for the view (in grey on request). */
function drawTiles(ctx, v, cache, zoom, grey) {
  ctx.imageSmoothingQuality = 'high';
  for (const t of tilesForView(v, zoom)) {
    const e = cache.get(t.z, t.x, t.y);
    if (!e.ready) continue;
    const [sx, sy] = toScreen(v, [-ORIGIN + t.x * 256 * t.tres, ORIGIN - t.y * 256 * t.tres]);
    const size = (256 * t.tres) / v.res;
    ctx.drawImage(grey ? greyOf(e.img) : e.img, Math.floor(sx), Math.floor(sy), Math.ceil(size + 0.5), Math.ceil(size + 0.5));
  }
}

/** Two work canvases of the view's size, kept between frames. */
let scratch = null;
function scratchPair(w, h) {
  scratch ||= [document.createElement('canvas'), document.createElement('canvas')];
  for (const c of scratch) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return scratch;
}

/**
 * The area the team leader marked, as a picture: opaque inside, transparent outside. `area` comes from
 * detectArea (core/area.mjs); without a drawn border the whole map part of the screenshot counts.
 * @returns {{ mask: HTMLCanvasElement, scale: number }} mask pixel = screenshot pixel * scale
 */
export function areaMask(area, width, height, crop) {
  const scale = Math.min(1, 900 / Math.max(width, height));
  const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cx = c.getContext('2d');
  const [x0, y0, x1, y1] = crop || [0, 0, width, height];
  if (!area?.found) {
    cx.fillRect(x0 * scale, y0 * scale, (x1 - x0) * scale, (y1 - y0) * scale);
    return { mask: c, scale };
  }
  const img = cx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const X = Math.min(width - 1, (x + 0.5) / scale), Y = Math.min(height - 1, (y + 0.5) / scale);
      if (X >= x0 && X < x1 && Y >= y0 && Y < y1 && area.contains(X, Y)) img.data[(y * w + x) * 4 + 3] = 255;
    }
  }
  cx.putImageData(img, 0, 0);
  return { mask: c, scale };
}

/** A picture in grey, made once and kept with it (a filter on every frame makes moving the map slow). */
function greyOf(img) {
  if (!img.fmGrey) {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const cx = c.getContext('2d');
    cx.filter = 'grayscale(1)';
    cx.drawImage(img, 0, 0);
    img.fmGrey = c;
  }
  return img.fmGrey;
}

/** The markings of a screenshot, worked out once per picture and crop. */
function marksOf(img, crop) {
  const key = crop.join(',');
  if (img.fmMarks?.key !== key) img.fmMarks = { key, canvas: markingsLayer(img, crop) };
  return img.fmMarks.canvas;
}

export function markingsLayer(img, crop) {
  const w = img.naturalWidth, h = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cx = c.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, 0, 0);
  const id = cx.getImageData(0, 0, w, h);
  const d = id.data;
  const [x0, y0, x1, y1] = crop.map(Math.round);
  const mark = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max - min < 90 || max < 120) continue;
      const blue = b === max && b - g > 70 && b - r > 25;
      const red = r === max && r - g > 90 && r - b > 20 && g < 0.4 * r; // not the orange pins
      if (blue || red) mark[y * w + x] = 1;
    }
  }
  // drop small pieces (Google's dashed district border, icons): keep only long strokes
  const { label, comps } = components(mark, w, h);
  const long = new Set(comps.filter((c) => Math.max(c.maxX - c.minX, c.maxY - c.minY) > 0.06 * (x1 - x0)).map((c) => c.id));
  for (let i = 0; i < w * h; i++) d[i * 4 + 3] = long.has(label[i]) ? 255 : 0;
  cx.putImageData(id, 0, 0);
  return c;
}

/**
 * The picture for sharing, exactly as the map shows it: the same section, ground, grey or not, the
 * screenshot or only its markings, lines, signs and district borders – drawn sharper than on the
 * screen (about `maxSide` pixels on the long side) and with the key.
 * `view` is the map view { cx, cy, res, w, h }; `scene` are the layers as given to drawScene.
 */
export async function renderView({ view, scene, visits = [], drawings = [], labels, title, mode, extraRows = [], maxSide = 2600, credit = 'Karte: basemap.at' }) {
  const k = Math.max(1, Math.min(4, maxSide / Math.max(view.w, view.h)));
  const w = Math.round(view.w * k), h = Math.round(view.h * k);
  const v = { cx: view.cx, cy: view.cy, res: view.res / k, w, h };
  await Promise.all([
    ...tilesForView(v).map((t) => scene.tiles.get(t.z, t.x, t.y).promise),
    ...(scene.colourTiles ? tilesForView(v).map((t) => scene.colourTiles.get(t.z, t.x, t.y).promise) : []),
    ...(scene.names ? tilesForView(v, Math.max(10, zoomForRes(v.res) - 1)).map((t) => scene.names.get(t.z, t.x, t.y).promise) : []),
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  // sizes follow the picture, so that lines and the key stay readable on a phone
  const s = Math.max(1, Math.max(w, h) / 1300);
  const colors = drawScene(ctx, v, { ...scene, visits, drawings, labels: false, mode, pointRadius: 6 * s, lineWidth: 6 * s, extraScale: s, districts: scene.districts?.(v), districtScale: s * 1.2, highlightId: null });
  if (labels) drawVisitLabels(ctx, (q) => toScreen(v, q), visits, colors, { size: 11 * s, pill: true });
  drawLegend(ctx, { rows: legendRows(colors, visits, drawings), extraRows, title, mode, s: s * 0.85, x: 14 * s, bottom: h - 14 * s });
  const light = scene.tiles.layer !== 'ortho';
  ctx.font = `${Math.round(11 * s)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'right';
  ctx.lineWidth = 3 * s;
  ctx.strokeStyle = light ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.55)';
  ctx.fillStyle = light ? '#231f1e' : 'rgba(255,255,255,0.9)';
  ctx.strokeText(credit, w - 8 * s, h - 8 * s);
  ctx.fillText(credit, w - 8 * s, h - 8 * s);
  const b = viewBounds(v);
  const outside = visits.filter((p) => { const [x, y] = toMerc([p.lon, p.lat]); return x < b.minX || x > b.maxX || y < b.minY || y > b.maxY; });
  return { canvas, outside };
}

/**
 * Detailed map of exactly the area of the team leader's screenshot: aerial photo, all street names
 * (basemap.at), his own markings copied over, plus optional visits and area info. No phone buttons.
 * The scale is chosen so that the street names are drawn at their natural size (zoom 17).
 */
export async function renderDetailMap({ ortho, overlay, map, visits = [], drawings = [], labels, mode, segments, unmatched, extras = null, extraRows = [], title, maxSide = 4000, districts = null, grey = false, colourAreas = null, colourTiles = null }) {
  const plan = ortho.layer !== 'ortho'; // the street map carries its own names
  const [x0, y0, x1, y1] = map.crop;
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => applyAffine(map.affine, p));
  const ext = { minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])), minY: Math.min(...pts.map((p) => p[1])), maxY: Math.max(...pts.map((p) => p[1])) };
  const res = Math.max(TILE_RES0 / 2 ** 17, (ext.maxX - ext.minX) / maxSide, (ext.maxY - ext.minY) / maxSide);
  const w = Math.round((ext.maxX - ext.minX) / res), h = Math.round((ext.maxY - ext.minY) / res);
  const v = viewForExtent(ext, w, h);
  // Names from one zoom level lower: basemap.at shows street names there but no house numbers
  // (all numbers would make the map hard to read; only visited ones are labelled, see below).
  const labelZoom = Math.max(10, zoomForRes(res) - 1);
  await Promise.all([
    ...tilesForView(v).map((t) => ortho.get(t.z, t.x, t.y).promise),
    ...(colourTiles && colourAreas?.length ? tilesForView(v).map((t) => colourTiles.get(t.z, t.x, t.y).promise) : []),
    ...(plan ? [] : tilesForView(v, labelZoom).map((t) => overlay.get(t.z, t.x, t.y).promise)),
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  drawScene(ctx, v, { tiles: ortho, maps: [], grey, colourAreas, colourTiles });
  // street and lane names
  if (!plan) drawScene(ctx, v, { tiles: overlay, labelsOnly: true, tileZoom: labelZoom, grey, colourAreas });
  // his markings (area border, earlier days), warped into place
  const marks = marksOf(map.img, map.crop);
  const [a, b, c, d, e, f] = map.affine;
  ctx.save();
  ctx.setTransform(a / res, -d / res, b / res, -e / res, (c - v.cx) / res + w / 2, (v.cy - f) / res + h / 2);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(marks, 0, 0);
  ctx.restore();
  const s = Math.max(1, Math.max(w, h) / 1600);
  const project = (q) => toScreen(v, q);
  const colors = drawScene(ctx, v, { visits, drawings, mode, segments, unmatched, project, pointRadius: 5 * s, lineWidth: 5 * s, extras, extraScale: s * 1.2, districts: districts?.(v), districtScale: s * 1.3 });
  // house numbers only of the visited houses, as boxes in the colour of the day
  if (labels) drawVisitLabels(ctx, project, visits, colors, { size: 11 * s, pill: true });
  drawLegend(ctx, { rows: legendRows(colors, visits, drawings), extraRows, title, mode, s, x: 16 * s, bottom: h - 16 * s });
  ctx.save();
  ctx.font = `${Math.round(11 * s)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'right';
  ctx.lineWidth = 3 * s;
  ctx.strokeStyle = plan ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.55)';
  ctx.fillStyle = plan ? '#231f1e' : 'rgba(255,255,255,0.9)';
  ctx.strokeText('Karte: basemap.at · Gebietsgrenze: Teamleiter', w - 8 * s, h - 8 * s);
  ctx.fillText('Karte: basemap.at · Gebietsgrenze: Teamleiter', w - 8 * s, h - 8 * s);
  ctx.restore();
  const outside = visits.filter((p) => {
    const [px, py] = project(toMerc([p.lon, p.lat]));
    return px < 0 || py < 0 || px > w || py > h;
  });
  return { canvas, outside };
}

function drawLegend(ctx, { rows, title, mode, s, x, bottom, extraRows = [] }) {
  const pad = 14 * s, lh = 28 * s;
  const font = (px, bold) => `${bold ? '600 ' : ''}${Math.round(px * s)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
  const label = (r) => `${fmtDate(r.date)} · ${r.n} ${r.n === 1 ? 'Haus' : 'Häuser'}${r.drawn ? ` + ${r.drawn} von Hand` : ''}`;
  ctx.save();
  ctx.font = font(20, true);
  const titleW = ctx.measureText(title || '').width;
  ctx.font = font(17);
  const rowW = Math.max(0, ...rows.map((r) => ctx.measureText(label(r)).width + 28 * s), ...extraRows.map((r) => ctx.measureText(r.text).width + 28 * s));
  const boxW = Math.max(titleW, rowW) + pad * 2;
  const boxH = pad * 2 + (title ? lh + 4 * s : 0) + (rows.length + extraRows.length) * lh - 6 * s;
  const by = bottom - boxH;
  ctx.fillStyle = 'rgba(20,23,26,0.85)';
  ctx.beginPath();
  ctx.roundRect(x, by, boxW, boxH, 10 * s);
  ctx.fill();
  let y = by + pad + 18 * s;
  if (title) {
    ctx.fillStyle = '#ffffff';
    ctx.font = font(20, true);
    ctx.fillText(title, x + pad, y);
    y += lh + 4 * s;
  }
  ctx.font = font(17);
  for (const r of rows) {
    ctx.beginPath();
    if (mode === 'lines' || (r.n === 0 && r.drawn)) {
      ctx.moveTo(x + pad, y - 6 * s);
      ctx.lineTo(x + pad + 16 * s, y - 6 * s);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 6 * s;
      ctx.lineCap = 'round';
      ctx.stroke();
    } else {
      ctx.arc(x + pad + 8 * s, y - 6 * s, 7 * s, 0, Math.PI * 2);
      ctx.fillStyle = r.color;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * s;
      ctx.stroke();
    }
    ctx.fillStyle = '#e8eaed';
    ctx.fillText(label(r), x + pad + 24 * s, y);
    y += lh;
  }
  for (const r of extraRows) {
    // the symbol as on the map, at the start of the row
    const at = [x + pad + 8 * s, y - 6 * s];
    if (r.kind === 'district') {
      for (const [color, width, dash] of [['rgba(255,255,255,0.92)', 6 * s, []], ['#6d28d9', 3 * s, [7 * s, 4 * s]]]) {
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
        ctx.beginPath(); ctx.moveTo(at[0] - 9 * s, at[1]); ctx.lineTo(at[0] + 9 * s, at[1]); ctx.stroke();
      }
      ctx.setLineDash([]);
    } else if (r.kind === 'council' || r.kind === 'councilMaybe') {
      const st = drawStyle[r.kind];
      ctx.fillStyle = st.fill; ctx.strokeStyle = st.stroke; ctx.lineWidth = 2 * s;
      ctx.setLineDash(r.kind === 'councilMaybe' ? [4 * s, 3 * s] : []);
      ctx.fillRect(at[0] - 8 * s, at[1] - 6 * s, 16 * s, 12 * s); ctx.strokeRect(at[0] - 8 * s, at[1] - 6 * s, 16 * s, 12 * s);
      ctx.setLineDash([]);
    } else {
      drawExtras(ctx, () => at, { [r.kind === 'new' ? 'newBuildings' : 'dorms']: [{ lon: 0, lat: 0 }] }, s);
    }
    ctx.fillStyle = '#e8eaed';
    ctx.font = `${Math.round(17 * s)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(r.text, x + pad + 24 * s, y);
    y += lh;
  }
  ctx.restore();
}

const legendRows = (colors, visits, drawings) => [...colors.entries()].map(([date, color]) => ({
  date, color, n: visits.filter((p) => p.date === date).length, drawn: drawings.filter((d) => d.date === date).length,
}));

/**
 * Renders the picture for sharing, waiting for tiles.
 *   frame 'surroundings': aerial photo around the screenshot and all visits;
 *   frame 'screenshot':   only the team leader's screenshot with the lines drawn on it (like he does by hand).
 * @returns {Promise<{canvas, outside}>} outside = visits that do not fit on the screenshot
 */
export async function renderExport({ tiles, maps, visits, drawings = [], labels, title, mode, segments, unmatched, frame = 'surroundings', maxSide = 2000, extras = null, extraRows = [], districts = null, grey = false, greyShot = false }) {
  if (frame === 'screenshot') {
    const m = maps[0];
    if (!m?.affine || !m.img) throw new Error('Für „nur Screenshot“ zuerst eine eingepasste Karte wählen.');
    const W = m.img.naturalWidth, H = m.img.naturalHeight;
    const k = Math.max(1, Math.min(3, 1800 / H)); // small WhatsApp images are enlarged so lines stay sharp
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(W * k);
    canvas.height = Math.round(H * k);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(greyShot ? greyOf(m.img) : m.img, 0, 0, canvas.width, canvas.height);
    if (greyShot) ctx.drawImage(marksOf(m.img, m.crop), 0, 0, canvas.width, canvas.height);
    const inv = invertAffine(m.affine);
    const project = (c) => { const q = applyAffine(inv, c); return [q[0] * k, q[1] * k]; };
    const [x0, y0, x1, y1] = m.crop;
    const s = Math.max(1, canvas.height / 1400);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 * k, y0 * k, (x1 - x0) * k, (y1 - y0) * k);
    ctx.clip();
    const v = { cx: 0, cy: 0, res: 1, w: canvas.width, h: canvas.height };
    // symbols a bit larger than on screen: the picture is looked at on a phone
    const colors = drawScene(ctx, v, { visits, drawings, labels, mode, segments, unmatched, project, pointRadius: 5 * s, lineWidth: 5 * s, extras, extraScale: s * 1.4, districts: districts?.(null, m), districtScale: s * 1.3 });
    ctx.restore();
    const outside = visits.filter((p) => {
      const [px, py] = project(toMerc([p.lon, p.lat]));
      return px < x0 * k || py < y0 * k || px > x1 * k || py > y1 * k;
    });
    drawLegend(ctx, { rows: legendRows(colors, visits, drawings), extraRows, title, mode, s: s * 0.8, x: x0 * k + 10 * s, bottom: y1 * k - 10 * s });
    return { canvas, outside };
  }

  const ext = sceneExtent(maps, visits, 60, drawings);
  if (!ext) throw new Error('Nichts zu exportieren');
  const lat = toLonLat([0, (ext.minY + ext.maxY) / 2])[1];
  // About 0.6 m per pixel on the ground, capped at maxSide.
  const targetRes = 0.6 / groundScale(lat);
  const wM = ext.maxX - ext.minX, hM = ext.maxY - ext.minY;
  const scale = Math.min(1, maxSide / Math.max(wM / targetRes, hM / targetRes));
  const w = Math.round((wM / targetRes) * scale), h = Math.round((hM / targetRes) * scale);
  const v = viewForExtent(ext, w, h);

  await Promise.all(tilesForView(v).map((t) => tiles.get(t.z, t.x, t.y).promise));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  // Sizes relative to the image so that points and legend stay readable after WhatsApp shrinks it.
  const s = Math.max(1, Math.max(w, h) / 1000);
  const colors = drawScene(ctx, v, { tiles, maps, grey, greyShot, visits, drawings, labels, mode, segments, unmatched, pointRadius: 6 * s, lineWidth: 6 * s, extras, extraScale: s, districts: districts?.(v), districtScale: s * 1.3 });
  drawLegend(ctx, { rows: legendRows(colors, visits, drawings), extraRows, title, mode, s, x: 16 * s, bottom: h - 16 * s });
  ctx.save();
  ctx.font = `${Math.round(12 * s)}px "Inter Tight", "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'right';
  ctx.lineWidth = 3 * s;
  ctx.strokeStyle = tiles.layer !== 'ortho' ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.55)';
  ctx.fillStyle = tiles.layer !== 'ortho' ? '#231f1e' : 'rgba(255,255,255,0.9)';
  ctx.strokeText('Karte: basemap.at', w - 8 * s, h - 8 * s);
  ctx.fillText('Karte: basemap.at', w - 8 * s, h - 8 * s);
  ctx.restore();
  return { canvas, outside: [] };
}
