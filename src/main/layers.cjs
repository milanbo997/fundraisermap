// Extra information for the working area:
//   - new residential buildings since 2011 (Statistik Austria, GWR-Neuerrichtungen atlas: WMS map + feature info)
//   - council housing (Gemeindebauten, Stadt Wien OGD; src/data/gemeindebauten.json) with an estimate
//     whether there is a lift
//   - student dorms (list taken over by hand from studium.at, src/data/studentenheime.json)
const { PNG } = require('pngjs');
const DORMS = require('../data/studentenheime.json');

const R = 6378137;
const toMerc = ([lon, lat]) => [(lon * Math.PI * R) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
const toLonLat = ([x, y]) => [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(fetchFn, url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      // a compressed answer is sometimes cut off on the way; later tries ask for it uncompressed
      const res = await fetchFn(url, i > 1 ? { headers: { 'accept-encoding': 'identity' } } : undefined);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (i >= tries) throw err;
      await sleep(400 * i);
    }
  }
}

// ---------------------------------------------------------------- new buildings (Statistik Austria)
const GWR = 'https://www.statistik.at/gs-atlas/ATLAS_GWR/wms';

/** Finds the dots of the rendered WMS map: centres of connected non-transparent pixel groups. */
function dotsInPng(buf) {
  const png = PNG.sync.read(buf);
  const { width: w, height: h, data } = png;
  const seen = new Uint8Array(w * h);
  const dots = [];
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || data[i * 4 + 3] < 60) continue;
    const stack = [i];
    seen[i] = 1;
    let sx = 0, sy = 0, n = 0;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p / w) | 0;
      sx += x; sy += y; n++;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || seen[q] || data[q * 4 + 3] < 60) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        seen[q] = 1;
        stack.push(q);
      }
    }
    dots.push({ x: sx / n, y: sy / n, n });
  }
  return { dots, w, h };
}

async function newBuildings(fetchFn, [minLon, minLat, maxLon, maxLat]) {
  const [x0, y0] = toMerc([minLon, minLat]);
  const [x1, y1] = toMerc([maxLon, maxLat]);
  const res = 1.0; // mercator metres per pixel
  const w = Math.min(2048, Math.ceil((x1 - x0) / res)), h = Math.min(2048, Math.ceil((y1 - y0) / res));
  const bbox = `${x0},${y0},${x1},${y1}`;
  const mapUrl = `${GWR}?${new URLSearchParams({
    service: 'WMS', version: '1.3.0', request: 'GetMap', layers: 'GWR_NEUERRICHTUNGEN', styles: '',
    crs: 'EPSG:3857', bbox, width: String(w), height: String(h), format: 'image/png', transparent: 'true',
  })}`;
  let dots;
  for (let i = 1; ; i++) {
    try {
      const map = await fetchFn(mapUrl);
      if (!map.ok) throw new Error(`Statistik Austria antwortet mit ${map.status}`);
      ({ dots } = dotsInPng(Buffer.from(await map.arrayBuffer())));
      break;
    } catch (err) {
      if (i >= 3) throw err;
      await sleep(600 * i);
    }
  }
  const found = new Map();
  let unanswered = 0;
  // one small feature query per dot (the service allows up to 10 results per query), four at a time
  let next = 0;
  const worker = async () => {
    while (next < dots.length) {
    const d = dots[next++];
    const info = await getJson(fetchFn, `${GWR}?${new URLSearchParams({
      service: 'WMS', version: '1.3.0', request: 'GetFeatureInfo', layers: 'GWR_NEUERRICHTUNGEN', query_layers: 'GWR_NEUERRICHTUNGEN',
      crs: 'EPSG:3857', bbox, width: String(w), height: String(h), i: String(Math.round(d.x)), j: String(Math.round(d.y)),
      info_format: 'application/json', feature_count: '10', buffer: '8',
    })}`).catch(() => { unanswered++; return null; });
    for (const f of info?.features || []) {
      const p = f.properties || {};
      if (found.has(f.id) || !f.geometry?.coordinates) continue;
      const [lon, lat] = toLonLat(f.geometry.coordinates);
      found.set(f.id, {
        id: f.id, lon, lat,
        status: p.BAUSTATUS === 'F' ? 'fertiggestellt' : 'bewilligt',
        approved: p.jahr_bewilligung || null,
        completed: p.jahr_fertigstellung || null,
        type: p.GEBTYP || '',
        floors: p.GESCHOSSE || null,
        apartments: p.ANZWO || null,
      });
    }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, dots.length) }, worker));
  return { found: [...found.values()], unanswered };
}

/** Only finished residential buildings are of interest for door-to-door work. */
const isRelevantNewBuilding = (b) => b.status === 'fertiggestellt' && /^Wohngebäude/i.test(b.type);

// ---------------------------------------------------------------- council housing (Stadt Wien)
// All council housing blocks of Vienna with year and floors, downloaded once by tools/build-council.cjs.
const COUNCIL = require('../data/gemeindebauten.json');

/**
 * Lift estimate from construction year and floors (the public data contain no lift information).
 *   'wahrscheinlich' – built with a lift as a rule: from 1980 with 4+ floors, 1950–1979 with 6+ floors
 *   'möglich'        – older/medium-height blocks where Wiener Wohnen has often retrofitted lifts:
 *                      1950–1979 with 4–5 floors, before 1950 with 5+ floors
 *   'unwahrscheinlich' – low buildings
 * The user can correct single buildings (settings.liftOverrides, applied in the app window).
 */
function liftEstimate(year, floors) {
  if (!floors) return !year || year >= 1980 ? 'wahrscheinlich' : year >= 1950 ? 'möglich' : 'unwahrscheinlich';
  if (!year || year >= 1980) return floors >= 4 ? 'wahrscheinlich' : floors === 3 ? 'möglich' : 'unwahrscheinlich';
  if (year >= 1950) return floors >= 6 ? 'wahrscheinlich' : floors >= 4 ? 'möglich' : 'unwahrscheinlich';
  return floors >= 5 ? 'möglich' : 'unwahrscheinlich';
}

/** Council housing blocks that touch the bounding box, with the lift estimate. */
function councilFromBundle([minLon, minLat, maxLon, maxLat]) {
  return COUNCIL.blocks
    .filter((c) => c.bbox[0] <= maxLon && c.bbox[2] >= minLon && c.bbox[1] <= maxLat && c.bbox[3] >= minLat)
    .map(({ bbox: _b, ...c }) => ({ ...c, lift: liftEstimate(c.year, c.floors) }));
}

// ---------------------------------------------------------------- student dorms
function dormsIn([minLon, minLat, maxLon, maxLat]) {
  return DORMS.dorms.filter((d) => d.lon >= minLon && d.lon <= maxLon && d.lat >= minLat && d.lat <= maxLat);
}

const FRESH_DAYS = 30;
// New buildings are kept for good, in fixed cells of about 750 m (0.01° x 0.0067°): an area asked
// for once is there at once the next time, also when the next map overlaps it only partly.
const CELL = [0.01, 0.0067];
const cellsOf = ([minLon, minLat, maxLon, maxLat]) => {
  const cells = [];
  for (let i = Math.floor(minLon / CELL[0]); i <= Math.floor(maxLon / CELL[0]); i++) {
    for (let j = Math.floor(minLat / CELL[1]); j <= Math.floor(maxLat / CELL[1]); j++) cells.push([i, j]);
  }
  return cells;
};
const cellBox = ([i, j]) => [i * CELL[0], j * CELL[1], (i + 1) * CELL[0], (j + 1) * CELL[1]];
const cellKey = ([i, j]) => `nb:${i}:${j}`;
const loading = new Map(); // cell key -> running query (asked twice at the same time: one query)

/** Loads one cell from Statistik Austria and stores it. Only buildings inside the cell: none twice. */
function loadCell(fetchFn, cell, cache) {
  const key = cellKey(cell);
  if (!loading.has(key)) {
    const box = cellBox(cell);
    const run = newBuildings(fetchFn, box).then(({ found, unanswered }) => {
      // Some buildings could not be asked for: what was found is shown, but the cell counts as old, so
      // it is asked for again (kept as complete, they would be missing for a month). A complete older
      // answer is better than half a new one.
      if (unanswered && cache[key]?.data?.newBuildings) throw new Error(`${unanswered} Gebäude konnten nicht abgefragt werden`);
      const inside = found.filter((b) => b.lon >= box[0] && b.lon < box[2] && b.lat >= box[1] && b.lat < box[3]);
      cache[key] = { at: unanswered ? 0 : Date.now(), data: { newBuildings: inside.filter(isRelevantNewBuilding).map(({ id: _id, ...b }) => b) } };
      if (unanswered) throw new Error(`${unanswered} Gebäude konnten nicht abgefragt werden`);
      return cache[key];
    }).finally(() => loading.delete(key));
    loading.set(key, run);
  }
  return loading.get(key);
}

/** Runs `job` for every item, at most `n` at a time. */
async function inParallel(items, n, job) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) await job(items[next++]); }));
}

/**
 * Everything for a bounding box [minLon, minLat, maxLon, maxLat]. Council housing and dorms come from
 * the lists shipped with the app. New buildings: cells already stored are used at once; only missing
 * cells are fetched. Cells older than 30 days are used too and fetched anew in the background
 * (`onRefreshed` is called when that is done), so the wait happens once per area, not every month.
 * @param opts.force     fetch every cell anew and wait for it
 * @param opts.prefetch  only make sure the cells get loaded (returns nothing of use)
 * @returns {Promise<{ newBuildings, councilHousing, dorms, errors, cached? }>}
 */
async function areaLayers(fetchFn, bbox, cache = {}, { force = false, onRefreshed = null } = {}) {
  const local = { councilHousing: councilFromBundle(bbox), dorms: dormsIn(bbox) };
  // outside Vienna and its surroundings, or a box far too large: nothing to ask for
  const cells = cellsOf(bbox);
  if (cells.length > 400) return { newBuildings: [], ...local, errors: ['Neubauten: Gebiet zu groß'] };
  const old = (c) => Date.now() - (cache[cellKey(c)]?.at || 0) > FRESH_DAYS * 24 * 3600 * 1000;
  const missing = cells.filter((c) => force || !cache[cellKey(c)]?.data?.newBuildings);
  const stale = force ? [] : cells.filter((c) => cache[cellKey(c)]?.data?.newBuildings && old(c));
  const errors = [];
  let failed = 0;
  await inParallel(missing, 2, (c) => loadCell(fetchFn, c, cache).catch((e) => { failed++; if (!errors.length) errors.push(`Neubauten: ${e.message}`); }));
  if (failed && failed < missing.length) errors[0] = `Neubauten: ${failed} von ${cells.length} Teilgebieten konnten nicht vollständig geladen werden`;
  if (stale.length) {
    // last month's buildings now, this month's from the next time on
    inParallel(stale, 1, (c) => loadCell(fetchFn, c, cache).catch(() => {})).then(() => onRefreshed?.());
  }
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const newB = cells.flatMap((c) => cache[cellKey(c)]?.data?.newBuildings || [])
    .filter((b) => b.lon >= minLon && b.lon <= maxLon && b.lat >= minLat && b.lat <= maxLat);
  return { newBuildings: newB, ...local, errors, cached: !missing.length };
}

module.exports = { areaLayers, cellsOf, liftEstimate, dotsInPng, isRelevantNewBuilding, councilFromBundle };
