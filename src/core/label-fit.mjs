// Placing a map screenshot by its street labels: Claude says where each street name is written on the
// picture, the Straßengraph Wien says where the street runs. A placement is right when the labels lie
// on their streets. Used to check a placement found by image matching, and as a fallback when image
// matching finds nothing.
import { toMerc, applyAffine, groundScale, toLonLat } from './geo.mjs';

/**
 * @param labels [{ x, y, lines: [[[lon, lat], ...], ...] }] – x/y in pixels of the screenshot
 * @returns [{ x, y, segs: [[ax, ay, bx, by], ...] }] with segments in mercator metres
 */
export function prepareLabels(labels = []) {
  const out = [];
  for (const l of labels) {
    const segs = [];
    for (const line of l.lines || []) {
      const pts = line.map(toMerc);
      for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]]);
    }
    if (segs.length && Number.isFinite(l.x) && Number.isFinite(l.y)) out.push({ x: l.x, y: l.y, segs });
  }
  return out;
}

/** Distance (mercator units) from point p to the nearest of the segments. */
function distToSegs([px, py], segs) {
  let best = Infinity;
  for (const [ax, ay, bx, by] of segs) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}

/** Nearest point on the segments. */
function nearestOnSegs([px, py], segs) {
  let best = null, bestD = Infinity;
  for (const [ax, ay, bx, by] of segs) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const q = [ax + t * dx, ay + t * dy];
    const d = Math.hypot(px - q[0], py - q[1]);
    if (d < bestD) { bestD = d; best = q; }
  }
  return best;
}

/** Metres a label may lie off its street: the label's own size (~25 px) plus a margin. */
function tolerance(affine, lat) {
  const metresPerPx = Math.hypot(affine[0], affine[3]) * groundScale(lat);
  return Math.max(35, 30 * metresPerPx);
}

/**
 * How well a placement fits the labels.
 * @returns {{ n, good, median, tol }} good = labels within tolerance of their street (metres)
 */
export function labelFit(affine, labels) {
  if (!labels.length) return { n: 0, good: 0, median: null, tol: null };
  const lat = toLonLat(applyAffine(affine, [labels[0].x, labels[0].y]))[1];
  const k = groundScale(lat);
  const tol = tolerance(affine, lat);
  const d = labels.map((l) => distToSegs(applyAffine(affine, [l.x, l.y]), l.segs) * k).sort((a, b) => a - b);
  return { n: d.length, good: d.filter((x) => x <= tol).length, median: d[Math.floor(d.length / 2)], tol };
}

/** Does a placement clearly contradict the labels (most of them far off their streets)? */
export function contradicts(affine, labels) {
  const f = labelFit(affine, labels);
  return f.n >= 3 && f.good / f.n < 0.4 && f.median > 4 * f.tol;
}

/**
 * Placement from the labels alone (north-up, as Google Maps shows it): for a range of scales every
 * label votes for the positions along its street; the scale and position most labels agree on wins,
 * then it is refined. null if fewer than 3 labels (and 60 %) agree.
 * @returns {{ affine, good, n } | null}
 */
export function fitFromLabels(labels) {
  if (labels.length < 3) return null;
  const lat = toLonLat([labels[0].segs[0][0], labels[0].segs[0][1]])[1];
  const k = groundScale(lat); // metres per mercator unit
  // points along each street every ~12 m
  const samples = labels.map((l) => {
    const pts = [];
    for (const [ax, ay, bx, by] of l.segs) {
      const n = Math.max(1, Math.ceil((Math.hypot(bx - ax, by - ay) * k) / 12));
      for (let i = 0; i < n; i++) pts.push([ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n]);
    }
    return pts;
  });
  const CELL = 30 / k; // vote cells of ~30 m
  let best = null;
  // screenshots show roughly 0.4 – 6 metres per pixel
  for (let s = 0.4 / k; s <= 6 / k; s *= 1.06) {
    const votes = new Map();
    labels.forEach((l, i) => {
      const seen = new Set();
      for (const [px, py] of samples[i]) {
        // north-up: X = tx + s*x, Y = ty - s*y
        const tx = px - s * l.x, ty = py + s * l.y;
        const key = `${Math.round(tx / CELL)},${Math.round(ty / CELL)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const v = votes.get(key) || { n: 0, tx: 0, ty: 0 };
        v.n++; v.tx += tx; v.ty += ty;
        votes.set(key, v);
      }
    });
    for (const v of votes.values()) {
      if (!best || v.n > best.n) best = { n: v.n, s, tx: v.tx / v.n, ty: v.ty / v.n };
    }
  }
  if (!best || best.n < 3) return null;
  // refine: least squares of scale and shift against the nearest street points of the agreeing labels
  let A = [best.s, 0, best.tx, 0, -best.s, best.ty];
  for (let it = 0; it < 8; it++) {
    const tol = tolerance(A, lat) / k;
    const pairs = [];
    for (const l of labels) {
      const p = applyAffine(A, [l.x, l.y]);
      const q = nearestOnSegs(p, l.segs);
      if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= 2 * tol) pairs.push([l.x, l.y, q[0], q[1]]);
    }
    if (pairs.length < 3) break;
    // X = tx + s x, Y = ty - s y  ->  linear least squares in (s, tx, ty)
    const m = pairs.length;
    const mx = pairs.reduce((a, p) => a + p[0], 0) / m, my = pairs.reduce((a, p) => a + p[1], 0) / m;
    const mX = pairs.reduce((a, p) => a + p[2], 0) / m, mY = pairs.reduce((a, p) => a + p[3], 0) / m;
    let num = 0, den = 0;
    for (const [x, y, X, Y] of pairs) { num += (x - mx) * (X - mX) - (y - my) * (Y - mY); den += (x - mx) ** 2 + (y - my) ** 2; }
    if (!den) break;
    const s = num / den;
    if (!(s > 0)) break;
    A = [s, 0, mX - s * mx, 0, -s, mY + s * my];
  }
  const f = labelFit(A, labels);
  if (f.good < 3 || f.good / f.n < 0.6) return null;
  return { affine: A, good: f.good, n: f.n };
}
