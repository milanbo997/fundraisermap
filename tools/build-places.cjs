// Builds src/data/orte.json: named places in Vienna (stations, quarters, parks, council estates,
// hotels, restaurants, sights …) with their position, from the open data of the City of Vienna.
// The app uses them, next to the street names, to find where a leader's map lies. Refresh with:
//
//   node tools/build-places.cjs
const fs = require('node:fs');
const path = require('node:path');

const WFS = 'https://data.wien.gv.at/daten/geo';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function layer(name) {
  const url = `${WFS}?${new URLSearchParams({ service: 'WFS', request: 'GetFeature', version: '1.1.0', typeName: `ogdwien:${name}`, srsName: 'EPSG:4326', outputFormat: 'json' })}`;
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'accept-encoding': 'identity', 'user-agent': 'FundraisingKnecht-Datenaufbereitung' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()).features || []).filter((f) => f.geometry?.type === 'Point');
    } catch (err) {
      if (i >= 4) throw err;
      await sleep(1500 * i);
    }
  }
}

// kind: 'p' = a point (the label sits at the place), 'a' = an area (the label is somewhere in it)
const AREA = new Set(['Park', 'Kleingartenanlage', 'Flurname', 'Riedbezeichnung', 'Wiese', 'Wald', 'Friedhof', 'Gartensiedlung und Siedlung', 'Wohngebiete', 'Stehendes Gewässer (See, Teich)', 'Berg', 'Sportplatz', 'Hafenanlage', 'Campingplatz']);
const SKIP = new Set(['Gemeindebezirk', 'Katastralgemeinde', 'Fließgewässer', 'Überregionaler Radweg', 'Parkplatz', 'Unterführung', 'Tunnel', 'U-Bahn', 'Schnellbahn']);
const TOURISM = new Set(['Essen, Trinken & Nightlife', 'Unterkünfte', 'Sightseeing', 'Musik & Theater', 'Freizeit, Unterhaltung & Sport']);

(async () => {
  const out = [];
  const add = (name, f, kind = 'p') => {
    const n = String(name || '').replace(/\s+/g, ' ').trim();
    const [lon, lat] = f.geometry.coordinates;
    if (n.length < 3 || n.length > 60 || !(lon > 16.1 && lon < 16.65 && lat > 48.05 && lat < 48.4)) return;
    out.push([n, lon, lat, kind]);
  };
  for (const f of await layer('GEONAMENOGD')) {
    const p = f.properties;
    if (SKIP.has(p.NAMECAT_NAME)) continue;
    const kind = AREA.has(p.NAMECAT_NAME) ? 'a' : 'p';
    for (const n of [p.FEATURENAME, p.ALIAS1, p.ALIAS2, p.ALIAS3]) if (n) add(n, f, kind);
  }
  // stops: one entry per name (the middle of its platforms), without the "(…)" addition
  const stops = new Map();
  for (const f of [...await layer('OEFFHALTESTOGD'), ...await layer('UBAHNHALTOGD')]) {
    const n = String(f.properties.HTXTK || f.properties.HTXT || '').replace(/\s*\(.*$/, '').trim();
    if (!n) continue;
    if (!stops.has(n)) stops.set(n, []);
    stops.get(n).push(f.geometry.coordinates);
  }
  for (const [n, pts] of stops) {
    const mid = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
    const far = Math.max(...pts.map((p) => Math.hypot((p[0] - mid[0]) * 74.4, (p[1] - mid[1]) * 111.2)));
    if (far < 0.35) add(n, { geometry: { coordinates: mid } }); // the same name far apart: not one place
  }
  for (const f of await layer('PARKINFOOGD')) add(f.properties.ANL_NAME, f, 'a');
  for (const f of await layer('UNTERKUNFTOGD')) add(f.properties.BETRIEB, f);
  for (const f of await layer('WIENTOURISMUSOGD')) if (TOURISM.has(f.properties.CATEGORY_NAME)) add(f.properties.NAME, f);
  for (const [l, key] of [['MUSEUMOGD', 'NAME'], ['KRANKENHAUSOGD', 'BEZEICHNUNG'], ['UNIVERSITAETOGD', 'NAME'], ['SCHWIMMBADOGD', 'NAME'], ['MAERKTEOGD', 'NAME'], ['SEHENSWUERDIGOGD', 'NAME'], ['SCHULEOGD', 'NAME']]) {
    for (const f of await layer(l)) add(f.properties[key], f);
  }
  for (const f of await layer('FRIEDHOFOGD')) add(f.properties.NAME, f, 'a');
  // the same name at (nearly) the same spot only once
  const seen = new Map();
  const list = [];
  for (const e of out) {
    const k = e[0].toLowerCase();
    const same = (seen.get(k) || []).some((o) => Math.hypot((o[1] - e[1]) * 74.4, (o[2] - e[2]) * 111.2) < 0.2);
    if (same) continue;
    if (!seen.has(k)) seen.set(k, []);
    seen.get(k).push(e);
    list.push([e[0], +e[1].toFixed(5), +e[2].toFixed(5), e[3]]);
  }
  list.sort((a, b) => a[0].localeCompare(b[0], 'de'));
  const file = path.join(__dirname, '..', 'src', 'data', 'orte.json');
  fs.writeFileSync(file, `[\n${list.map((e) => JSON.stringify(e)).join(',\n')}\n]\n`);
  console.log(`${list.length} Orte -> ${file}`);
})().catch((err) => { console.error(err); process.exit(1); });
