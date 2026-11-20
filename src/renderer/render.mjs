// Canvas map rendering shared by the live view and the PNG export.
import { toMerc, applyAffine, TILE_RES0, ORIGIN, groundScale, toLonLat } from '../core/geo.mjs';

export const TILE_MAX_ZOOM = 19;

/** Loads and caches map tiles (images). */
export class TileCache {
  constructor(assetBase, layer = 'ortho', onLoad = () => {}) {
    this.assetBase = assetBase;
    this.layer = layer;
    this.onLoad = onLoad;
    this.cache = new Map();
  }

  url(z, x, y) {
    const ext = this.layer === 'ortho' ? 'jpeg' : 'png';
    return `${this.assetBase}tiles/${this.layer}/${z}/${y}/${x}.${ext}`;
  }

  get(z, x, y) {
    const key = `${this.layer}/${z}/${x}/${y}`;
    let entry = this.cache.get(key);
    if (!entry) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      entry = { img, ready: false, failed: false };
      entry.promise = new Promise((resolve) => {
        img.onload = () => { entry.ready = true; this.onLoad(); resolve(); };
        img.onerror = () => { entry.failed = true; resolve(); };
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

export function tilesForView(v) {
  const z = zoomForRes(v.res);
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

/** Red tones by day: newest day darkest. */
export const DAY_COLORS = ['#d7191c', '#f0603a', '#f79a6e', '#fbc4a4', '#fde0cf'];

export function dayColorMap(dates) {
  const sorted = [...new Set(dates)].sort().reverse();
  const map = new Map();
  sorted.forEach((d, i) => map.set(d, DAY_COLORS[Math.min(i, DAY_COLORS.length - 1)]));
  return map;
}

/**
 * Draws the whole scene.
 * layers: { tiles: TileCache, maps: [{img, affine, crop, opacity}], visits: [{lon, lat, date, number}],
 *           labels: bool, highlightId, outline: bool }
 */
export function drawScene(ctx, v, layers) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#1d2226';
  ctx.fillRect(0, 0, v.w, v.h);

  // 1) basemap tiles
  if (layers.tiles) {
    for (const t of tilesForView(v)) {
      const e = layers.tiles.get(t.z, t.x, t.y);
      if (!e.ready) continue;
      const mx = -ORIGIN + t.x * 256 * t.tres;
      const my = ORIGIN - t.y * 256 * t.tres;
      const [sx, sy] = toScreen(v, [mx, my]);
      const size = (256 * t.tres) / v.res;
      ctx.drawImage(e.img, Math.floor(sx), Math.floor(sy), Math.ceil(size + 0.5), Math.ceil(size + 0.5));
    }
  }

  // 2) Faraz' screenshots, warped into place
  for (const m of layers.maps || []) {
    if (!m.img || !m.affine) continue;
    const [a, b, c, d, e, f] = m.affine;
    // screen = S(merc(px)):  sx = (X - cx)/res + w/2 ; sy = (cy - Y)/res + h/2
    const r = v.res;
    ctx.save();
    ctx.setTransform(a / r, -d / r, b / r, -e / r, (c - v.cx) / r + v.w / 2, (v.cy - f) / r + v.h / 2);
    const [x0, y0, x1, y1] = m.crop || [0, 0, m.img.naturalWidth, m.img.naturalHeight];
    ctx.globalAlpha = m.opacity ?? 1;
    ctx.drawImage(m.img, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    if (layers.outline !== false) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 2 * Math.abs(r / Math.hypot(a, d));
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
    ctx.restore();
  }

  // 3) visited houses: red lines along the street (like the team leader draws them) or points
  const visits = layers.visits || [];
  const colors = dayColorMap(visits.map((p) => p.date));
  const byDate = (p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : 0);
  const radius = layers.pointRadius || Math.max(4, Math.min(9, 7 * Math.sqrt(0.8 / v.res)));
  const lines = layers.mode === 'lines' && layers.segments;

  if (lines) {
    const width = layers.lineWidth || Math.max(4, Math.min(10, 7 * Math.sqrt(0.8 / v.res)));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const seg of [...layers.segments].sort(byDate)) {
      ctx.beginPath();
      seg.coords.forEach((c, i) => {
        const [sx, sy] = toScreen(v, c);
        if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
      });
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = width + 3;
      ctx.stroke();
      ctx.strokeStyle = colors.get(seg.date);
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }

  const dots = lines ? (layers.unmatched || []) : visits;
  for (const p of [...dots].sort(byDate)) {
    const [sx, sy] = toScreen(v, toMerc([p.lon, p.lat]));
    if (sx < -20 || sy < -20 || sx > v.w + 20 || sy > v.h + 20) continue;
    ctx.beginPath();
    ctx.arc(sx, sy, p.id && p.id === layers.highlightId ? radius + 3 : radius, 0, Math.PI * 2);
    ctx.fillStyle = colors.get(p.date);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  if (lines && layers.highlightId) {
    const p = visits.find((x) => x.id === layers.highlightId);
    if (p) {
      const [sx, sy] = toScreen(v, toMerc([p.lon, p.lat]));
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }

  if (layers.labels) {
    ctx.font = `600 ${Math.round(radius * 1.6)}px "Segoe UI", system-ui, sans-serif`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.fillStyle = '#ffffff';
    for (const p of visits) {
      const [sx, sy] = toScreen(v, toMerc([p.lon, p.lat]));
      if (sx < -20 || sy < -20 || sx > v.w + 20 || sy > v.h + 20) continue;
      const dx = lines ? 2 : radius + 2;
      ctx.strokeText(p.number, sx + dx, sy + radius * 0.6);
      ctx.fillText(p.number, sx + dx, sy + radius * 0.6);
    }
  }
  ctx.restore();
  return colors;
}

/** Bounding box (mercator) of maps (cropped) and visits, with a margin in metres. */
export function sceneExtent(maps, visits, marginM = 60) {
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
  if (!xs.length) return null;
  const lat = toLonLat([0, (Math.min(...ys) + Math.max(...ys)) / 2])[1];
  const m = marginM / groundScale(lat);
  return { minX: Math.min(...xs) - m, maxX: Math.max(...xs) + m, minY: Math.min(...ys) - m, maxY: Math.max(...ys) + m };
}

export function viewForExtent(ext, w, h) {
  const res = Math.max((ext.maxX - ext.minX) / w, (ext.maxY - ext.minY) / h);
  return { cx: (ext.minX + ext.maxX) / 2, cy: (ext.minY + ext.maxY) / 2, res, w, h };
}

function fmtDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

/** Renders a PNG for sharing: extent of maps + visits, legend in the corner. Waits for tiles. */
export async function renderExport({ tiles, maps, visits, labels, title, mode, segments, unmatched, maxSide = 2000 }) {
  const ext = sceneExtent(maps, visits);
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
  const colors = drawScene(ctx, v, { tiles, maps, visits, labels, mode, segments, unmatched, pointRadius: 6 * s, lineWidth: 6 * s });

  // legend
  const rows = [...colors.entries()].map(([date, color]) => ({ date, color, n: visits.filter((p) => p.date === date).length }));
  const pad = 14 * s, lh = 28 * s;
  const font = (px, bold) => `${bold ? '600 ' : ''}${Math.round(px * s)}px "Segoe UI", system-ui, sans-serif`;
  ctx.font = font(20, true);
  const titleW = ctx.measureText(title || '').width;
  ctx.font = font(17);
  const rowW = Math.max(0, ...rows.map((r) => ctx.measureText(`${fmtDate(r.date)} · ${r.n} Häuser`).width + 28 * s));
  const boxW = Math.max(titleW, rowW) + pad * 2;
  const boxH = pad * 2 + (title ? lh + 4 * s : 0) + rows.length * lh - 6 * s;
  const bx = 16 * s, by = h - boxH - 16 * s;
  ctx.fillStyle = 'rgba(20,23,26,0.85)';
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 10 * s);
  ctx.fill();
  let y = by + pad + 18 * s;
  if (title) {
    ctx.fillStyle = '#ffffff';
    ctx.font = font(20, true);
    ctx.fillText(title, bx + pad, y);
    y += lh + 4 * s;
  }
  ctx.font = font(17);
  for (const r of rows) {
    ctx.beginPath();
    if (mode === 'lines') {
      ctx.moveTo(bx + pad, y - 6 * s);
      ctx.lineTo(bx + pad + 16 * s, y - 6 * s);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 6 * s;
      ctx.lineCap = 'round';
      ctx.stroke();
    } else {
      ctx.arc(bx + pad + 8 * s, y - 6 * s, 7 * s, 0, Math.PI * 2);
      ctx.fillStyle = r.color;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * s;
      ctx.stroke();
    }
    ctx.fillStyle = '#e8eaed';
    ctx.fillText(`${fmtDate(r.date)} · ${r.n} Häuser`, bx + pad + 24 * s, y);
    y += lh;
  }
  ctx.font = font(12);
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.textAlign = 'right';
  ctx.fillText('Luftbild: basemap.at', w - 8 * s, h - 8 * s);
  return canvas;
}

export { fmtDate };
