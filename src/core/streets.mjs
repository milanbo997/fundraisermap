// Turns visited houses into marked street sections ("rote Linien entlang der Gasse").
// Street geometry: Straßengraph Wien (OGD), LineStrings in lon/lat per street name.
import { toMerc, groundScale } from './geo.mjs';

const HOUSE_HALF_WIDTH_M = 14; // marked length on each side of a house
const FILL_GAP_M = 110; // close gaps between visited houses up to about one block (door-to-door walking)
const MAX_SNAP_M = 60; // farther away -> not on this street, draw a point instead

export const streetKey = (name) => String(name || '').trim().toLowerCase();

function projectOnLine(line, p) {
  // line: [[x,y],...] mercator; returns { dist, along, total }
  let best = { dist: Infinity, along: 0 };
  let acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2)) : 0;
    const qx = ax + t * dx, qy = ay + t * dy;
    const d = Math.hypot(p[0] - qx, p[1] - qy);
    if (d < best.dist) best = { dist: d, along: acc + t * len };
    acc += len;
  }
  return { ...best, total: acc };
}

function subLine(line, from, to) {
  const out = [];
  let acc = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const s = acc, e = acc + len;
    if (e >= from && s <= to && len > 0) {
      const t0 = Math.max(0, (from - s) / len), t1 = Math.min(1, (to - s) / len);
      const p0 = [ax + t0 * (bx - ax), ay + t0 * (by - ay)];
      const p1 = [ax + t1 * (bx - ax), ay + t1 * (by - ay)];
      if (!out.length) out.push(p0);
      out.push(p1);
    }
    acc = e;
  }
  return out;
}

/**
 * The street graph comes in pieces from crossing to crossing. Joins pieces that share an end point
 * (where exactly two pieces meet) into continuous lines, so a marked section can run across crossings.
 */
export function chainLines(lines) {
  const key = (p) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;
  const ends = new Map();
  lines.forEach((l, i) => {
    for (const k of [key(l[0]), key(l.at(-1))]) {
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push(i);
    }
  });
  const used = new Set();
  const out = [];
  const extend = (chain, atEnd) => {
    for (;;) {
      const tip = atEnd ? chain.at(-1) : chain[0];
      const nb = (ends.get(key(tip)) || []).filter((j) => !used.has(j));
      if (nb.length !== 1 || ends.get(key(tip)).length !== 2) return;
      const j = nb[0];
      used.add(j);
      let l = lines[j];
      const startsHere = key(l[0]) === key(tip);
      if (atEnd) { if (!startsHere) l = [...l].reverse(); chain.push(...l.slice(1)); }
      else { if (startsHere) l = [...l].reverse(); chain.unshift(...l.slice(0, -1)); }
    }
  };
  lines.forEach((l, i) => {
    if (used.has(i)) return;
    used.add(i);
    const chain = [...l];
    extend(chain, true);
    extend(chain, false);
    out.push(chain);
  });
  return out;
}

/**
 * Snaps a mercator point to the nearest street centre line.
 * @param streets [{ name, chains: [[[x,y],...], ...] }] (mercator, joined with chainLines)
 * @returns {{point, name, chain, along, dist} | null}
 */
export function snapToStreets(p, streets, maxDist) {
  let best = null;
  for (const st of streets) {
    for (const chain of st.chains) {
      const pr = projectOnLine(chain, p);
      if (pr.dist <= maxDist && (!best || pr.dist < best.dist)) best = { ...pr, name: st.name, chain };
    }
  }
  if (!best) return null;
  const [pt] = subLine(best.chain, best.along, best.along + 1e-6);
  return { point: pt || p, name: best.name, chain: best.chain, along: best.along, dist: best.dist };
}

/** The piece of a street between two snapped points (following its bends), from a to b. */
export function pathAlong(a, b) {
  if (!a || !b || a.chain !== b.chain) return null;
  const path = subLine(a.chain, Math.min(a.along, b.along), Math.max(a.along, b.along));
  return a.along <= b.along ? path : path.reverse();
}

/**
 * @param visits [{date, street, lon, lat, ...}]
 * @param geometry Map(streetKey -> [ [[lon,lat],...], ... ])
 * @returns { segments: [{date, street, coords:[[x,y] mercator]}], unmatched: [visit] }
 */
export function streetSegments(visits, geometry) {
  const lines = new Map(); // streetKey -> mercator lines
  const groups = new Map(); // `${date}|${street}|${lineIdx}` -> {date, street, line, intervals:[]}
  const unmatched = [];

  for (const v of visits) {
    const key = streetKey(v.street);
    const raw = geometry.get(key);
    if (!raw?.length || !Number.isFinite(v.lon)) { unmatched.push(v); continue; }
    if (!lines.has(key)) lines.set(key, chainLines(raw.map((l) => l.map(toMerc))));
    const scale = 1 / groundScale(v.lat); // ground metres -> mercator metres
    const p = toMerc([v.lon, v.lat]);
    let best = null;
    lines.get(key).forEach((line, idx) => {
      const pr = projectOnLine(line, p);
      if (!best || pr.dist < best.dist) best = { ...pr, idx, line };
    });
    if (!best || best.dist > MAX_SNAP_M * scale) { unmatched.push(v); continue; }
    const g = `${v.date}|${key}|${best.idx}`;
    if (!groups.has(g)) groups.set(g, { date: v.date, street: v.street, line: best.line, total: best.total, scale, intervals: [] });
    const h = HOUSE_HALF_WIDTH_M * scale;
    groups.get(g).intervals.push([Math.max(0, best.along - h), Math.min(best.total, best.along + h)]);
  }

  const segments = [];
  for (const g of groups.values()) {
    const iv = g.intervals.sort((a, b) => a[0] - b[0]);
    const merged = [iv[0].slice()];
    for (const [s, e] of iv.slice(1)) {
      const last = merged.at(-1);
      if (s - last[1] <= FILL_GAP_M * g.scale) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    for (const [s, e] of merged) {
      const coords = subLine(g.line, s, e);
      if (coords.length >= 2) segments.push({ date: g.date, street: g.street, coords });
    }
  }
  return { segments, unmatched };
}
