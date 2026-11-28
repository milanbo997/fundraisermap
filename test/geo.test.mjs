import test from 'node:test';
import assert from 'node:assert/strict';
import { toMerc, toLonLat, georeference, applyAffine, invertAffine, mosaicAffineToMerc, fitAffine } from '../src/core/geo.mjs';

test('mercator round trip', () => {
  const ll = [16.3449, 48.2102];
  const back = toLonLat(toMerc(ll));
  assert.ok(Math.abs(back[0] - ll[0]) < 1e-9 && Math.abs(back[1] - ll[1]) < 1e-9);
});

test('georeference recovers a rotated, scaled screenshot', () => {
  const truth = [1.1 * Math.cos(0.1), -1.1 * Math.sin(0.1), 1819000, -1.1 * Math.sin(0.1), -1.1 * Math.cos(0.1), 6141000];
  const pxs = [[100, 400], [800, 420], [450, 1500], [60, 1300]];
  const points = pxs.map((px) => ({ px, ll: toLonLat(applyAffine(truth, px)) }));
  const { affine, rmsMeters } = georeference(points);
  assert.ok(rmsMeters < 0.01, `rms ${rmsMeters}`);
  for (let i = 0; i < 6; i++) assert.ok(Math.abs(affine[i] - truth[i]) < 1e-3);
  const inv = invertAffine(affine);
  const p = applyAffine(inv, applyAffine(affine, [10, 20]));
  assert.ok(Math.abs(p[0] - 10) < 1e-6 && Math.abs(p[1] - 20) < 1e-6);
});

test('affine fit with three points is exact', () => {
  const src = [[0, 0], [10, 0], [0, 10]];
  const dst = [[5, 5], [25, 6], [4, 35]];
  const A = fitAffine(src, dst);
  src.forEach((s, i) => {
    const q = applyAffine(A, s);
    assert.ok(Math.abs(q[0] - dst[i][0]) < 1e-9 && Math.abs(q[1] - dst[i][1]) < 1e-9);
  });
});

test('mosaic affine maps the matched screenshot of 19.11. into Josefstadt', () => {
  // Result of matching the team leader's screenshot against basemap.at orthophoto tiles (z17, tile 71483/45444).
  const A = [1.0, 0, 1247.659, 0, 1.0, -19.837];
  const M = mosaicAffineToMerc(A, 17, 71483, 45444);
  const [lon, lat] = toLonLat(applyAffine(M, [0, 340]));
  assert.ok(Math.abs(lon - 16.3473) < 0.0003 && Math.abs(lat - 48.2151) < 0.0003, `${lon} ${lat}`);
});

test('misspelt street names are matched to the working area', async () => {
  const { createRequire } = await import('node:module');
  const { bestStreetMatch } = createRequire(import.meta.url)('../src/main/geocode.cjs');
  const area = ['Hamerlingplatz', 'Lederergasse', 'Fuhrmannsgasse', 'Lange Gasse', 'Tigergasse', 'Josefstädter Straße', 'Feldgasse', 'Albertgasse', 'Laudongasse'];
  const m = (s) => bestStreetMatch(s, area)?.name;
  assert.equal(m('Hammerlingplatz'), 'Hamerlingplatz');
  assert.equal(m('Fuhrmanngasse'), 'Fuhrmannsgasse');
  assert.equal(m('Langegasse'), 'Lange Gasse');
  assert.equal(m('Josefstädterstraße'), 'Josefstädter Straße');
  assert.equal(m('Ledergasse'), 'Lederergasse');
  assert.equal(m('Kochgasse'), undefined);
});

test('lift estimate for council housing', async () => {
  const { createRequire } = await import('node:module');
  const { liftEstimate } = createRequire(import.meta.url)('../src/main/layers.cjs');
  assert.equal(liftEstimate(1985, 5), 'wahrscheinlich');
  assert.equal(liftEstimate(1985, 2), 'unwahrscheinlich');
  assert.equal(liftEstimate(1956, 8), 'wahrscheinlich');
  assert.equal(liftEstimate(1956, 5), 'möglich');
  assert.equal(liftEstimate(1956, 3), 'unwahrscheinlich');
  assert.equal(liftEstimate(1928, 6), 'möglich');
  assert.equal(liftEstimate(1928, 4), 'unwahrscheinlich');
});
