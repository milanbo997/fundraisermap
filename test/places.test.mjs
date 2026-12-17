import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { placeKey, placeIndex, resolvePlaces, placeFit } from '../src/core/places.mjs';

const index = placeIndex(JSON.parse(fs.readFileSync(new URL('../src/data/orte.json', import.meta.url), 'utf8')));
const kmTo = (c, lon, lat) => Math.hypot((c[0] - lon) * 74.4, (c[1] - lat) * 111.2);

test('placeKey ignores case, accents and filler words', () => {
  assert.equal(placeKey('SCHLINGERHOF'), placeKey('Schlingerhof'));
  assert.equal(placeKey('Wien Hauptbahnhof'), placeKey('Hauptbahnhof Wien'));
  assert.equal(placeKey('U-Bahn Station Floridsdorf'), placeKey('Floridsdorf'));
  assert.equal(placeKey('MÜHLSCHÜTTEL'), 'muhlschuttel');
  assert.equal(placeKey('Hotel'), 'hotel'); // nothing but a filler word: kept
});

test('Sonnwendviertel and Hauptbahnhof give the place in Favoriten', () => {
  const r = resolvePlaces([{ name: 'SONNWENDVIERTEL', x: 300, y: 700 }, { name: 'Wien Hauptbahnhof', x: 200, y: 150 }], index);
  assert.ok(r.center);
  assert.ok(kmTo(r.center, 16.38, 48.183) < 1, String(r.center));
  assert.equal(r.places.length, 2);
});

test('names from the Floridsdorf map agree with each other', () => {
  const r = resolvePlaces([{ name: 'SCHLINGERHOF', x: 670, y: 340 }, { name: 'Floridsdorf', x: 615, y: 460 }, { name: 'Wasserpark', x: 100, y: 500 }, { name: 'Gibt es nicht 123', x: 1, y: 1 }], index);
  assert.ok(kmTo(r.center, 16.40, 48.257) < 1, String(r.center));
  assert.ok(r.places.length >= 2);
});

test('an unknown name or one without a position gives nothing', () => {
  assert.deepEqual(resolvePlaces([{ name: 'Gibt es nicht 123', x: 1, y: 1 }], index), { places: [], center: null });
  assert.deepEqual(resolvePlaces([{ name: 'Schlingerhof', x: null, y: null }], index), { places: [], center: null });
  assert.deepEqual(resolvePlaces(null, index), { places: [], center: null });
});

test('with a hint only places near it count', () => {
  const far = resolvePlaces([{ name: 'Schlingerhof', x: 5, y: 5 }], index, [16.33, 48.19]);
  assert.equal(far.places.length, 0);
  const close = resolvePlaces([{ name: 'Schlingerhof', x: 5, y: 5 }], index, [16.40, 48.26]);
  assert.equal(close.places.length, 1);
});

test('placeFit counts places that lie where the placement puts them', () => {
  const places = [{ x: 0, y: 0, lon: 16.4, lat: 48.26, kind: 'p' }, { x: 10, y: 0, lon: 16.41, lat: 48.26, kind: 'a' }];
  const right = placeFit(([x]) => [16.4 + x * 0.001, 48.26], places);
  assert.deepEqual(right, { n: 2, good: 2, bad: 0 });
  const wrong = placeFit(() => [16.3, 48.2], places);
  assert.deepEqual(wrong, { n: 2, good: 0, bad: 2 });
});
