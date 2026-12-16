// Street geometry and street names from the Straßengraph Wien (OGD WFS of Stadt Wien).
const WFS = 'https://data.wien.gv.at/daten/geo';

async function wfs(fetchFn, cql) {
  const params = new URLSearchParams({
    service: 'WFS', request: 'GetFeature', version: '1.0.0', typeName: 'ogdwien:STRASSENGRAPHOGD',
    srsName: 'EPSG:4326', outputFormat: 'json', propertyName: 'FEATURENAME,SHAPE', CQL_FILTER: cql,
  });
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      // a compressed answer is sometimes cut off on the way; later tries ask for it uncompressed
      const res = await fetchFn(`${WFS}?${params}`, attempt > 1 ? { headers: { 'accept-encoding': 'identity' } } : undefined);
      if (!res.ok) throw new Error(`Straßengraph antwortet mit ${res.status}`);
      return (await res.json()).features || [];
    } catch (err) {
      lastErr = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw lastErr;
}

const lineParts = (geom) => (geom?.type === 'LineString' ? [geom.coordinates] : geom?.type === 'MultiLineString' ? geom.coordinates : []);
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * Street centre lines for the given official names, using and filling `cache` {lowercased name: lines}.
 * @returns {Promise<Object<string, Array>>} lowercased name -> [[[lon,lat],...], ...]
 */
// Names the street graph had nothing for. Only remembered until the app closes: an empty answer may
// have been a hiccup of the service, and kept for good the street would never get its line.
const unknown = new Set();

async function streetLines(fetchFn, names, cache) {
  const wanted = [...new Set(names.filter(Boolean))];
  const missing = wanted.filter((n) => !cache[n.toLowerCase()]?.length && !unknown.has(n.toLowerCase()));
  const chunks = [];
  for (let i = 0; i < missing.length; i += 20) chunks.push(missing.slice(i, i + 20));
  await Promise.all(chunks.map(async (chunk) => {
    const features = await wfs(fetchFn, `FEATURENAME IN (${chunk.map(quote).join(',')})`);
    const got = {};
    for (const n of chunk) got[n.toLowerCase()] = [];
    for (const f of features) {
      const k = String(f.properties.FEATURENAME).toLowerCase();
      if (got[k]) got[k].push(...lineParts(f.geometry));
    }
    for (const [k, lines] of Object.entries(got)) {
      if (lines.length) cache[k] = lines; else unknown.add(k);
    }
  }));
  const out = {};
  for (const n of wanted) out[n.toLowerCase()] = cache[n.toLowerCase()] || [];
  return out;
}

/** Names of all streets within `radiusDeg` around [lon, lat] (for matching misspelt street names). */
async function streetNamesAround(fetchFn, [lon, lat], radiusDeg = 0.012) {
  const features = await wfs(fetchFn, `BBOX(SHAPE,${lon - radiusDeg * 1.5},${lat - radiusDeg},${lon + radiusDeg * 1.5},${lat + radiusDeg},'EPSG:4326')`);
  return [...new Set(features.map((f) => f.properties.FEATURENAME).filter((n) => n && n !== 'Unbenannte Verkehrsfläche'))];
}

/** All street centre lines around [lon, lat]: [{ name, lines }] (for drawing streets by hand). */
async function streetsAround(fetchFn, [lon, lat], radiusDeg = 0.01) {
  const features = await wfs(fetchFn, `BBOX(SHAPE,${lon - radiusDeg * 1.5},${lat - radiusDeg},${lon + radiusDeg * 1.5},${lat + radiusDeg},'EPSG:4326')`);
  const by = new Map();
  for (const f of features) {
    const n = f.properties.FEATURENAME;
    if (!n || n === 'Unbenannte Verkehrsfläche') continue;
    if (!by.has(n)) by.set(n, []);
    by.get(n).push(...lineParts(f.geometry));
  }
  return [...by.entries()].map(([name, lines]) => ({ name, lines }));
}

module.exports = { streetLines, streetNamesAround, streetsAround };
