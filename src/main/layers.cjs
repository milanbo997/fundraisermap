// Extra information for the working area:
//   - new residential buildings since 2011 (Statistik Austria, GWR-Neuerrichtungen atlas: WMS map + feature info)
//   - council housing (Gemeindebauten, Stadt Wien OGD) with an estimate whether there is a lift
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
  // one small feature query per dot (the service allows up to 10 results per query)
  for (const d of dots) {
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
    await sleep(80);
  }
  return [...found.values()];
}

/** Only finished residential buildings are of interest for door-to-door work. */
const isRelevantNewBuilding = (b) => b.status === 'fertiggestellt' && /^Wohngebäude/i.test(b.type);

// ---------------------------------------------------------------- council housing (Stadt Wien)
const WFS = 'https://data.wien.gv.at/daten/geo';
const wfs = (fetchFn, layer, props, [minLon, minLat, maxLon, maxLat]) => getJson(fetchFn, `${WFS}?${new URLSearchParams({
  service: 'WFS', request: 'GetFeature', version: '1.0.0', typeName: `ogdwien:${layer}`, srsName: 'EPSG:4326',
  outputFormat: 'json', propertyName: props, CQL_FILTER: `BBOX(SHAPE,${minLon},${minLat},${maxLon},${maxLat},'EPSG:4326')`,
})}`).then((d) => d.features || []);

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Lift estimate from construction year and floors (the public data contain no lift information).
 *   'wahrscheinlich' – built with a lift as a rule: from 1980 with 4+ floors, 1950–1979 with 6+ floors
 *   'möglich'        – older/medium-height blocks where Wiener Wohnen has often retrofitted lifts:
 *                      1950–1979 with 4–5 floors, before 1950 with 5+ floors
 *   'unwahrscheinlich' – low buildings
 * The user can correct single buildings (overrides), see applyLiftOverrides.
 */
function liftEstimate(year, floors) {
  if (!floors) return !year || year >= 1980 ? 'wahrscheinlich' : year >= 1950 ? 'möglich' : 'unwahrscheinlich';
  if (!year || year >= 1980) return floors >= 4 ? 'wahrscheinlich' : floors === 3 ? 'möglich' : 'unwahrscheinlich';
  if (year >= 1950) return floors >= 6 ? 'wahrscheinlich' : floors >= 4 ? 'möglich' : 'unwahrscheinlich';
  return floors >= 5 ? 'möglich' : 'unwahrscheinlich';
}

async function councilHousing(fetchFn, bbox) {
  const blocks = await wfs(fetchFn, 'GEMBAUTENFLOGD', 'OBJECTID,HOFNAME,ADRESSE,BAUJAHR,WOHNUNGSANZAHL,SHAPE', bbox);
  // Floors only around the council blocks: all buildings of a whole district are too much for one request.
  const infos = [];
  const boxes = blocks.map((f) => {
    const pts = JSON.stringify(f.geometry?.coordinates || []).match(/-?\d+\.\d+,-?\d+\.\d+/g) || [];
    const xy = pts.map((t) => t.split(',').map(Number));
    return xy.length ? [Math.min(...xy.map((q) => q[0])), Math.min(...xy.map((q) => q[1])), Math.max(...xy.map((q) => q[0])), Math.max(...xy.map((q) => q[1]))] : null;
  }).filter(Boolean);
  for (let i = 0; i < boxes.length; i += 4) {
    const parts = await Promise.all(boxes.slice(i, i + 4).map((bb) => wfs(fetchFn, 'GEBAEUDEINFOOGD', 'GESCH_ANZ,SHAPE', bb)));
    infos.push(...parts.flat());
  }
  const points = infos.filter((f) => f.geometry?.type === 'Point' && f.properties.GESCH_ANZ).map((f) => ({ p: f.geometry.coordinates, floors: f.properties.GESCH_ANZ }));
  return blocks.map((f) => {
    const p = f.properties;
    const polys = f.geometry?.type === 'MultiPolygon' ? f.geometry.coordinates : f.geometry?.type === 'Polygon' ? [f.geometry.coordinates] : [];
    const floors = Math.max(0, ...points.filter((pt) => polys.some((poly) => inRing(pt.p, poly[0]))).map((pt) => pt.floors)) || null;
    const year = Number((String(p.BAUJAHR || '').match(/\d{4}/) || [])[0]) || null;
    return {
      id: String(p.OBJECTID),
      name: p.HOFNAME || p.ADRESSE,
      address: p.ADRESSE,
      year,
      apartments: p.WOHNUNGSANZAHL || null,
      floors,
      lift: liftEstimate(year, floors),
      rings: polys.map((poly) => poly[0]),
    };
  });
}

// ---------------------------------------------------------------- student dorms
function dormsIn([minLon, minLat, maxLon, maxLat]) {
  return DORMS.dorms.filter((d) => d.lon >= minLon && d.lon <= maxLon && d.lat >= minLat && d.lat <= maxLat);
}

/**
 * Everything for a bounding box [minLon, minLat, maxLon, maxLat], cached for 30 days per box.
 * @returns {{ newBuildings, councilHousing, dorms, errors }}
 */
// All council housing blocks of Vienna, downloaded once by tools/build-council.cjs (with floors).
let COUNCIL;
function councilBundle() {
  if (COUNCIL === undefined) {
    try { COUNCIL = require('../data/gemeindebauten.json'); } catch { COUNCIL = null; }
  }
  return COUNCIL;
}

/** Council housing from the bundled list (no internet needed), or null if the list is missing. */
function councilFromBundle([minLon, minLat, maxLon, maxLat]) {
  const d = councilBundle();
  if (!d?.blocks?.length) return null;
  return d.blocks
    .filter((c) => c.bbox[0] <= maxLon && c.bbox[2] >= minLon && c.bbox[1] <= maxLat && c.bbox[3] >= minLat)
    .map(({ bbox: _b, ...c }) => ({ ...c, lift: liftEstimate(c.year, c.floors) }));
}

async function areaLayers(fetchFn, bbox, cache = {}, { force = false } = {}) {
  const bundled = councilFromBundle(bbox);
  const key = bbox.map((v) => v.toFixed(3)).join(',');
  const hit = cache[key];
  // the lift estimate is recomputed, so a changed rule also applies to cached areas
  const withLift = (data) => ({ ...data, councilHousing: data.councilHousing.map((c) => ({ ...c, lift: liftEstimate(c.year, c.floors) })) });
  if (!force && hit && Date.now() - hit.at < 30 * 24 * 3600 * 1000) {
    const data = withLift(hit.data);
    return { ...data, councilHousing: bundled || data.councilHousing, dorms: dormsIn(bbox), cached: true };
  }
  const errors = [];
  const [nb, ch] = await Promise.all([
    newBuildings(fetchFn, bbox).catch((e) => { errors.push(`Neubauten: ${e.message}`); return null; }),
    bundled || councilHousing(fetchFn, bbox).catch((e) => { errors.push(`Gemeindebauten: ${e.message}`); return null; }),
  ]);
  const data = { newBuildings: (nb || []).filter(isRelevantNewBuilding), councilHousing: ch || [] };
  if (nb && ch) cache[key] = { at: Date.now(), data };
  return { ...data, dorms: dormsIn(bbox), errors };
}

module.exports = { areaLayers, liftEstimate, dotsInPng, isRelevantNewBuilding, councilFromBundle };
