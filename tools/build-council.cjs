// Downloads all council housing blocks (Gemeindebauten, Stadt Wien OGD) once, in pieces, together with
// the number of floors of their buildings, and saves them as src/data/gemeindebauten.json.
// The app then needs no live query for them. Run again now and then to refresh:
//
//   node tools/build-council.cjs
const fs = require('node:fs');
const path = require('node:path');

const WFS = 'https://data.wien.gv.at/daten/geo';
const VIENNA = [16.18, 48.11, 16.58, 48.33];
const STEP = [0.05, 0.03];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wfs(layer, props, [a, b, c, d]) {
  const url = `${WFS}?${new URLSearchParams({
    service: 'WFS', request: 'GetFeature', version: '1.0.0', typeName: `ogdwien:${layer}`, srsName: 'EPSG:4326',
    outputFormat: 'json', propertyName: props, CQL_FILTER: `BBOX(SHAPE,${a},${b},${c},${d},'EPSG:4326')`,
  })}`;
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'accept-encoding': 'identity', 'user-agent': 'FundraisingKnecht-Datenaufbereitung' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()).features || [];
    } catch (err) {
      if (i >= 4) throw err;
      await sleep(1000 * i);
    }
  }
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const round = (ring) => {
  const out = [];
  for (const [x, y] of ring) {
    const p = [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5];
    const last = out.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  return out;
};

(async () => {
  // 1) the blocks, tile by tile
  const blocks = new Map();
  for (let x = VIENNA[0]; x < VIENNA[2]; x += STEP[0]) {
    for (let y = VIENNA[1]; y < VIENNA[3]; y += STEP[1]) {
      const feats = await wfs('GEMBAUTENFLOGD', 'OBJECTID,HOFNAME,ADRESSE,BAUJAHR,WOHNUNGSANZAHL,SHAPE', [x, y, x + STEP[0], y + STEP[1]]);
      for (const f of feats) blocks.set(String(f.properties.OBJECTID), f);
      process.stdout.write(`\rGemeindebauten: ${blocks.size}   `);
      await sleep(150);
    }
  }
  console.log();
  // 2) floors of the buildings in each block, a few blocks at a time
  const list = [...blocks.values()];
  const out = [];
  for (let i = 0; i < list.length; i += 4) {
    const part = await Promise.all(list.slice(i, i + 4).map(async (f) => {
      const p = f.properties;
      const polys = f.geometry?.type === 'MultiPolygon' ? f.geometry.coordinates : f.geometry?.type === 'Polygon' ? [f.geometry.coordinates] : [];
      const rings = polys.map((poly) => poly[0]).filter((r) => r?.length >= 3);
      if (!rings.length) return null;
      const xy = rings.flat();
      const bb = [Math.min(...xy.map((q) => q[0])), Math.min(...xy.map((q) => q[1])), Math.max(...xy.map((q) => q[0])), Math.max(...xy.map((q) => q[1]))];
      const infos = await wfs('GEBAEUDEINFOOGD', 'GESCH_ANZ,SHAPE', bb);
      const floors = Math.max(0, ...infos
        .filter((g) => g.geometry?.type === 'Point' && g.properties.GESCH_ANZ && rings.some((r) => inRing(g.geometry.coordinates, r)))
        .map((g) => Number(g.properties.GESCH_ANZ))) || null;
      return {
        id: String(p.OBJECTID),
        name: p.HOFNAME || p.ADRESSE,
        address: p.ADRESSE,
        year: Number((String(p.BAUJAHR || '').match(/\d{4}/) || [])[0]) || null,
        apartments: p.WOHNUNGSANZAHL || null,
        floors,
        bbox: bb.map((v) => Math.round(v * 1e5) / 1e5),
        rings: rings.map(round),
      };
    }));
    out.push(...part.filter(Boolean));
    process.stdout.write(`\rGeschosse: ${Math.min(i + 4, list.length)} / ${list.length}   `);
    await sleep(100);
  }
  console.log();
  out.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const file = path.join(__dirname, '..', 'src', 'data', 'gemeindebauten.json');
  fs.writeFileSync(file, `${JSON.stringify({
    source: 'Stadt Wien – data.wien.gv.at (GEMBAUTENFLOGD, GEBAEUDEINFOOGD), CC BY 4.0',
    fetched: new Date().toISOString().slice(0, 10),
    blocks: out,
  })}\n`);
  console.log(`${out.length} Gemeindebauten gespeichert: ${file} (${(fs.statSync(file).size / 1e6).toFixed(1)} MB)`);
})().catch((e) => { console.error(e); process.exit(1); });
