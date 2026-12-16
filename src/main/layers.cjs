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
  const map = await fetchFn(`${GWR}?${new URLSearchParams({
    service: 'WMS', version: '1.3.0', request: 'GetMap', layers: 'GWR_NEUERRICHTUNGEN', styles: '',
    crs: 'EPSG:3857', bbox, width: String(w), height: String(h), format: 'image/png', transparent: 'true',
  })}`);
  if (!map.ok) throw new Error(`Statistik Austria antwortet mit ${map.status}`);
  const { dots } = dotsInPng(Buffer.from(await map.arrayBuffer()));
  const found = new Map();
  // one small feature query per dot (the service allows up to 10 results per query), four at a time
  let next = 0;
  const worker = async () => {
    while (next < dots.length) {
    const d = dots[next++];
    const info = await getJson(fetchFn, `${GWR}?${new URLSearchParams({
      service: 'WMS', version: '1.3.0', request: 'GetFeatureInfo', layers: 'GWR_NEUERRICHTUNGEN', query_layers: 'GWR_NEUERRICHTUNGEN',
      crs: 'EPSG:3857', bbox, width: String(w), height: String(h), i: String(Math.round(d.x)), j: String(Math.round(d.y)),
      info_format: 'application/json', feature_count: '10', buffer: '8',
    })}`).catch(() => null);
    for (const f of info?.features || []) {
      const p = f.properties || {};
      if (found.has(f.id) || !f.geometry?.coordinates) continue;
      const [lon, lat] = toLonLat(f.geometry.coordinates);
      found.set(f.id, {
        lon, lat,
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
  return [...found.values()];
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

const CACHE_DAYS = 30;

/**
 * Everything for a bounding box [minLon, minLat, maxLon, maxLat]. Council housing and dorms come from
 * the lists shipped with the app; only the new buildings are fetched (and cached per box for 30 days).
 * @returns {Promise<{ newBuildings, councilHousing, dorms, errors, cached? }>}
 */
async function areaLayers(fetchFn, bbox, cache = {}, { force = false } = {}) {
  const local = { councilHousing: councilFromBundle(bbox), dorms: dormsIn(bbox) };
  const key = bbox.map((v) => v.toFixed(3)).join(',');
  const hit = cache[key];
  if (!force && hit?.data?.newBuildings && Date.now() - hit.at < CACHE_DAYS * 24 * 3600 * 1000) {
    return { newBuildings: hit.data.newBuildings, ...local, errors: [], cached: true };
  }
  const errors = [];
  const found = await newBuildings(fetchFn, bbox).catch((e) => { errors.push(`Neubauten: ${e.message}`); return null; });
  const relevant = (found || []).filter(isRelevantNewBuilding);
  if (found) cache[key] = { at: Date.now(), data: { newBuildings: relevant } };
  // offline: better last month's new buildings than none
  return { newBuildings: found ? relevant : hit?.data?.newBuildings || [], ...local, errors };
}

module.exports = { areaLayers, liftEstimate, dotsInPng, isRelevantNewBuilding, councilFromBundle };
