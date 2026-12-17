// Named places on a leader's map (stations, quarters, parks, estates, hotels, restaurants …) as anchors:
// which place in Vienna is meant by a name read from the map, and does a placement agree with them.
// The list is src/data/orte.json: [[name, lon, lat, 'p' | 'a']] ('a' = an area, its label lies somewhere in it).

import { DISTRICTS } from './districts.mjs';

const WORDS_OUT = new Set(['wien', 'vienna', 'u', 's', 'bahn', 'ubahn', 'sbahn', 'station', 'bahnhof', 'bhf', 'haltestelle', 'parkanlage', 'pa', 'restaurant', 'cafe', 'gasthaus', 'hotel', 'the', 'der', 'die', 'das', 'am', 'im', 'und']);

/** Words of a name, lower case, without accents and filler words; sorted. '' if nothing is left. */
export function placeKey(name) {
  const words = String(name || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const kept = words.filter((w) => !WORDS_OUT.has(w));
  return (kept.length ? kept : words).sort().join(' ');
}

/** @param list [[name, lon, lat, kind]] @returns Map key -> [{ name, lon, lat, kind }] */
export function placeIndex(list) {
  const index = new Map();
  for (const [name, lon, lat, kind] of list) {
    const k = placeKey(name);
    if (k.length < 3) continue;
    if (!index.has(k)) index.set(k, []);
    index.get(k).push({ name, lon, lat, kind });
  }
  return index;
}

const DISTRICT_KEYS = new Set(DISTRICTS.map((d) => placeKey(d.name)));
const km = (a, b) => Math.hypot((a.lon - b.lon) * 74.4, (a.lat - b.lat) * 111.2);

/**
 * Finds the places meant by the names read from a map. A name can exist several times in Vienna
 * (two "Wasserpark"): the names on one map lie close together, so the group that fits best wins.
 * @param read [{ name, x, y }]
 * @param near [lon, lat] | null   where the street names put the map: only places within 3 km count
 * @returns {{ places: [{ name, x, y, lon, lat, kind }], center: [lon, lat] | null }}
 *          center only if the places make it sure (one unmistakable place or several that agree)
 */
export function resolvePlaces(read, index, near = null) {
  const cands = [];
  for (const r of read || []) {
    if (!Number.isFinite(r.x) || !Number.isFinite(r.y)) continue;
    if (DISTRICT_KEYS.has(placeKey(r.name))) continue; // "FAVORITEN" across the map is the district, not the station of that name
    let c = index.get(placeKey(r.name)) || [];
    if (near) c = c.filter((p) => km(p, { lon: near[0], lat: near[1] }) <= 3);
    if (c.length && c.length <= 6) cands.push({ r, c }); // a name found all over town says nothing
  }
  if (!cands.length) return { places: [], center: null };
  // every candidate as the middle once: how many names have a candidate within 2.5 km of it
  let best = null;
  for (const { c } of cands) {
    for (const seed of c) {
      const picked = cands.map(({ r, c: cc }) => {
        const p = cc.map((q) => ({ q, d: km(q, seed) })).sort((a, b) => a.d - b.d)[0];
        return p.d <= 2.5 ? { r, p: p.q, sure: cc.length === 1 } : null;
      }).filter(Boolean);
      // the same word twice (station and quarter with one name) is one hint, not two
      const names = new Set(picked.map((x) => placeKey(x.r.name)));
      const score = names.size + picked.filter((x) => x.sure).length * 0.01;
      if (!best || score > best.score) best = { score, picked, names: names.size };
    }
  }
  const places = best.picked.map(({ r, p }) => ({ name: p.name, x: r.x, y: r.y, lon: p.lon, lat: p.lat, kind: p.kind }));
  const sure = near || best.names >= 2 || best.picked.some((x) => x.sure);
  const mid = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  return { places, center: sure ? [mid(places.map((p) => p.lon)), mid(places.map((p) => p.lat))] : null };
}

/** How far (m) a label may lie from its place: a pin sits on it, an area name anywhere in the area. */
const TOLERANCE = { p: 150, a: 450 };

/**
 * Does a placement agree with the places? `project` turns a picture pixel into [lon, lat].
 * @returns {{ n, good, bad }} bad = far off (more than 3 times the tolerance)
 */
export function placeFit(project, places) {
  let good = 0, bad = 0;
  for (const p of places || []) {
    const [lon, lat] = project([p.x, p.y]);
    const m = km({ lon, lat }, p) * 1000;
    const tol = TOLERANCE[p.kind] || 150;
    if (m <= tol) good++;
    else if (m > tol * 3) bad++;
  }
  return { n: (places || []).length, good, bad };
}
