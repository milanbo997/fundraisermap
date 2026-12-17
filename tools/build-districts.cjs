// Builds src/data/bezirksgrenzen.json: the borders of Vienna's 23 districts (Stadt Wien, Open
// Government Data, CC BY 4.0), thinned out to about 2 m so the file stays small.
//   NODE_USE_ENV_PROXY=1 node tools/build-districts.cjs
const fs = require('node:fs');
const path = require('node:path');

const URL = 'https://data.wien.gv.at/daten/geo?service=WFS&request=GetFeature&version=1.1.0&typeName=ogdwien:BEZIRKSGRENZEOGD&srsName=EPSG:4326&outputFormat=json';
const TOL = 2; // metres

/** Douglas-Peucker on [lon, lat] points, tolerance in metres. */
function thin(pts, tol) {
  const kx = 111320 * Math.cos((48.2 * Math.PI) / 180), ky = 110540;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a][0] * kx, ay = pts[a][1] * ky, dx = pts[b][0] * kx - ax, dy = pts[b][1] * ky - ay;
    const len = Math.hypot(dx, dy) || 1;
    let worst = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] * kx - ax, py = pts[i][1] * ky - ay;
      const dist = len === 1 && !dx && !dy ? Math.hypot(px, py) : Math.abs(px * dy - py * dx) / len;
      if (dist > worst) { worst = dist; at = i; }
    }
    if (worst > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

(async () => {
  const data = await (await fetch(URL)).json();
  const out = data.features.map((f) => {
    const polys = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates];
    return {
      nr: f.properties.BEZNR,
      name: f.properties.NAMEK,
      rings: polys.flat().map((ring) => thin(ring, TOL).map(([lon, lat]) => [+lon.toFixed(5), +lat.toFixed(5)])).filter((r) => r.length > 3),
    };
  }).sort((a, b) => a.nr - b.nr);
  if (out.length !== 23) throw new Error(`expected 23 districts, got ${out.length}`);
  const file = path.join(__dirname, '..', 'src', 'data', 'bezirksgrenzen.json');
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(out.length, 'Bezirke,', out.reduce((n, d) => n + d.rings.reduce((m, r) => m + r.length, 0), 0), 'Punkte,', Math.round(fs.statSync(file).size / 1024), 'KB');
})();
