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
 * Placement from the labels alone. Google Maps is usually north-up, but the leader may have turned the
 * map: first north-up is tried, then all directions. For each direction and scale every label votes
 * for the positions along its street; the combination most labels agree on wins, then it is refined.
 * null unless 4 labels (north-up) or 5 (turned) and 60 % of them agree.
 * @returns {{ affine, good, n, angle } | null}  angle in degrees the map is turned
 */
export function fitFromLabels(labels) {
  if (labels.length < 4) return null;
  const northUp = fitAt(labels, [0]);
  if (northUp && northUp.good === northUp.n) return northUp; // all labels on their streets: done
  const angles = [];
  for (let a = 0; a < 360; a += 5) angles.push(a);
  const any = fitAt(labels, angles);
  // north-up wins unless a turned placement puts clearly more labels on their streets
  if (!any) return northUp;
  if (!northUp) return any;
  return any.good > northUp.good ? any : northUp;
}

function fitAt(labels, angles) {
  const lat = toLonLat([labels[0].segs[0][0], labels[0].segs[0][1]])[1];
  const k = groundScale(lat); // metres per mercator unit
  // points along each street every ~15 m
  const samples = labels.map((l) => {
    const pts = [];
    for (const [ax, ay, bx, by] of l.segs) {
      const n = Math.max(1, Math.ceil((Math.hypot(bx - ax, by - ay) * k) / 15));
      for (let i = 0; i < n; i++) pts.push([ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n]);
    }
    return pts;
  });
  const CELL = 35 / k; // vote cells of ~35 m
  // the best few vote winners (different places, scales, directions) are refined and compared:
  // a single winner can be pulled off by a few wrongly read names (e.g. station names)
  const TOP = 30;
  let top = [];
  const offer = (c) => {
    if (top.length >= TOP && c.n <= top[top.length - 1].n) return;
    top.push(c);
    top.sort((a, b) => b.n - a.n);
    if (top.length > TOP) top.length = TOP;
  };
  for (const deg of angles) {
    const c = Math.cos((deg * Math.PI) / 180), sn = Math.sin((deg * Math.PI) / 180);
    // screenshots show roughly 0.4 – 6 metres per pixel
    for (let s = 0.4 / k; s <= 6 / k; s *= 1.07) {
      const p = s * c, q = s * sn;
      const votes = new Map();
      labels.forEach((l, i) => {
        const seen = new Set();
        // X = tx + p x + q y,  Y = ty + q x - p y   (y of the picture points down)
        const ox = p * l.x + q * l.y, oy = q * l.x - p * l.y;
        for (const [px, py] of samples[i]) {
          const tx = px - ox, ty = py - oy;
          const key = `${Math.round(tx / CELL)},${Math.round(ty / CELL)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const v = votes.get(key);
          if (v) { v.n++; v.tx += tx; v.ty += ty; } else votes.set(key, { n: 1, tx, ty });
        }
      });
      let local = null;
      for (const v of votes.values()) if (!local || v.n > local.n) local = v;
      if (local && local.n >= 3) offer({ n: local.n, p, q, tx: local.tx / local.n, ty: local.ty / local.n });
    }
  }
  const fixedTurn = angles.length === 1 && angles[0] === 0;
  let result = null;
  for (const cand of top) {
    const A = refine([cand.p, cand.q, cand.tx, cand.q, -cand.p, cand.ty], labels, lat, k, fixedTurn);
    const f = labelFit(A, labels);
    if (!result || f.good > result.f.good || (f.good === result.f.good && f.median < result.f.median)) result = { A, f };
  }
  if (!result) return null;
  const { A, f } = result;
  // north-up has 3 unknowns (scale, shift), turned 4: enough labels must agree beyond that,
  // otherwise some placement always "fits"
  if (f.good < (fixedTurn ? 4 : 5) || f.good / f.n < 0.6) return null;
  const angle = Math.round(((Math.atan2(A[1], A[0]) * 180) / Math.PI + 360) % 360);
  return { affine: A, good: f.good, n: f.n, median: f.median, angle };
}

/** Least squares of turn, scale and shift against the nearest street points of the agreeing labels. */
function refine(A, labels, lat, k, fixedTurn) {
  for (let it = 0; it < 8; it++) {
    const tol = tolerance(A, lat) / k;
    const pairs = [];
    for (const l of labels) {
      const pt = applyAffine(A, [l.x, l.y]);
      const qq = nearestOnSegs(pt, l.segs);
      if (qq && Math.hypot(pt[0] - qq[0], pt[1] - qq[1]) <= 2 * tol) pairs.push([l.x, l.y, qq[0], qq[1]]);
    }
    if (pairs.length < 3) break;
    const m = pairs.length;
    const mx = pairs.reduce((a, r) => a + r[0], 0) / m, my = pairs.reduce((a, r) => a + r[1], 0) / m;
    const mX = pairs.reduce((a, r) => a + r[2], 0) / m, mY = pairs.reduce((a, r) => a + r[3], 0) / m;
    let sp = 0, sq = 0, rr = 0;
    for (const [x, y, X, Y] of pairs) {
      const u = x - mx, w = y - my, U = X - mX, W = Y - mY;
      sp += U * u - W * w; sq += U * w + W * u; rr += u * u + w * w;
    }
    if (!rr) break;
    const p = sp / rr, q = fixedTurn ? 0 : sq / rr;
    if (!(Math.hypot(p, q) > 0)) break;
    A = [p, q, mX - p * mx - q * my, q, -p, mY - q * mx + p * my];
  }
  return A;
}
