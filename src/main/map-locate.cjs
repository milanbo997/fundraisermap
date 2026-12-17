// Where in Vienna a leader's map lies: Claude reads the street names on it and where they are written,
// the address service finds the streets, the Straßengraph gives their course. The app uses this to
// start the search in the right district, to check a placement and as a fallback placement
// (src/core/label-fit.mjs). Claude also reads other names on the map (stations, quarters, parks, shops)
// and a postcode; the app window looks those up in its list of places (src/core/places.mjs).
const { nativeImage } = require('electron');
const { readMapStreets } = require('./claude.cjs');
const { geocodeAll } = require('./geocode.cjs');
const { streetLines } = require('./streets.cjs');

/** Middle of the geocoded streets that lie close together (a misread name elsewhere is left out). */
function locateFromHits(hits, names) {
  if (!hits.length) return null;
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const mid = [median(hits.map((h) => h.lon)), median(hits.map((h) => h.lat))];
  const km = (h) => Math.hypot((h.lon - mid[0]) * 74.4, (h.lat - mid[1]) * 111.2); // km per degree in Vienna
  const close = hits.filter((h) => km(h) <= 1.5);
  if (close.length < Math.min(2, hits.length)) return null;
  return {
    center: [close.reduce((a, h) => a + h.lon, 0) / close.length, close.reduce((a, h) => a + h.lat, 0) / close.length],
    streets: close.length,
    read: names.length,
    district: close[0].district || null,
  };
}

/**
 * @param file path of the map picture
 * @returns {Promise<{ center, streets, read, district, labels?: [{ street, x, y, lines }],
 *                     placesRead: [{ name, x, y }], postcode, districtRead } | null>}
 *          center is null if the streets alone do not tell the place; null if nothing was read at all
 */
async function locateMap({ auth, file, model, fetchFn, geocache = {}, streetcache = {} }) {
  // Claude sees pictures at most 1568 px long anyway; sending that size makes its pixel positions exact.
  let img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return null; // picture file gone or not readable
  const full = img.getSize();
  const f = Math.min(1, 1568 / Math.max(full.width, full.height));
  if (f < 1) img = img.resize({ width: Math.round(full.width * f), height: Math.round(full.height * f), quality: 'best' });
  const size = img.getSize();
  const picture = { mediaType: 'image/jpeg', base64: img.toJPEG(88).toString('base64') };
  const byName = new Map();
  const lookUp = async (streets) => {
    const names = [...new Set(streets.map((s) => s.name))].filter((n) => !byName.has(n));
    const found = await geocodeAll(fetchFn, names.map((n) => ({ street: n, number: streets.find((s) => s.name === n).number || '1' })), geocache);
    names.forEach((n, i) => byName.set(n, found[i]));
  };
  const usable = (streets) => streets.filter((s) => byName.get(s.name)?.ok && Number.isFinite(s.x) && Number.isFinite(s.y));
  const first = await readMapStreets(auth, picture, model, size);
  let streets = first.streets.slice(0, 12);
  // other names on the map and a postcode, in pixels of the full picture
  const extra = {
    placesRead: (first.places || []).filter((p) => p.name && Number.isFinite(p.x) && Number.isFinite(p.y)).slice(0, 12).map((p) => ({ name: p.name, x: p.x / f, y: p.y / f })),
    postcode: first.postcode || null,
    districtRead: first.district || null,
  };
  const known = extra.placesRead.length || extra.postcode || extra.districtRead;
  await lookUp(streets);
  if (usable(streets).length < 4) {
    // few names: read once more, thoroughly and with the most careful model (only for such maps)
    try {
      const more = (await readMapStreets(auth, picture, 'claude-opus-5-5', size, { thorough: true })).streets;
      const same = (a, b) => a.name === b.name && Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0)) < 40;
      streets = [...streets, ...more.filter((b) => !streets.some((a) => same(a, b)))].slice(0, 16);
      await lookUp(streets);
    } catch (err) { console.log('map:locate (2)', err?.message || err); }
  }
  const names = [...new Set(streets.map((s) => s.name))];
  const hits = names.map((n) => byName.get(n)).filter((r) => r?.ok && !r.corrected);
  const where = locateFromHits(hits, names);
  if (!where) return known ? { center: null, streets: 0, read: names.length, district: null, ...extra } : null;
  Object.assign(where, extra);
  // where each label is written + where its street runs: lets the app check a placement
  try {
    const official = [...new Set(names.map((n) => byName.get(n)).filter((h) => h?.ok).map((h) => h.street))];
    const lines = await streetLines(fetchFn, official, streetcache);
    const near = ([lon, lat]) => Math.hypot((lon - where.center[0]) * 74.4, (lat - where.center[1]) * 111.2) < 2.5;
    where.labels = streets.flatMap((s) => {
      const h = byName.get(s.name);
      if (!h?.ok || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return [];
      const parts = (lines[h.street.toLowerCase()] || []).filter((l) => l.some(near));
      return parts.length ? [{ street: h.street, x: s.x / f, y: s.y / f, lines: parts }] : [];
    });
  } catch { /* offline: the hint alone still helps */ }
  return where;
}

module.exports = { locateMap, locateFromHits };
