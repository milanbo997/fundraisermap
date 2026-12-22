import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { geocodeAll } = require('../src/main/geocode.cjs');
const { streetLines } = require('../src/main/streets.cjs');

const feature = (street, number, lon, lat) => ({ geometry: { coordinates: [lon, lat] }, properties: { StreetName: street, StreetNumber: number, Adresse: `${street} ${number}`, Bezirk: '8', Ranking: 0 } });
const service = (answers) => {
  const calls = [];
  const fetchFn = async (url) => {
    const q = new URL(url).searchParams.get('Address');
    calls.push(q);
    return { ok: true, json: async () => ({ features: answers[q] || [] }) };
  };
  return { fetchFn, calls };
};

test('a hit in the working area wins over the same street name elsewhere, and a repeated address is asked once', async () => {
  const { fetchFn, calls } = service({ 'Lange Gasse 5': [feature('Lange Gasse', '5', 16.50, 48.30), feature('Lange Gasse', '5', 16.35, 48.21)] });
  const cache = {};
  const ctx = { center: [16.35, 48.21], names: ['Lange Gasse'] };
  const items = [{ street: 'Lange Gasse', number: '5' }, { street: 'Lange Gasse', number: '5' }];
  const [a, b] = await geocodeAll(fetchFn, items, cache, ctx);
  assert.equal(a.lon, 16.35);
  assert.equal(a.far, false);
  assert.equal(a, b);
  assert.equal(calls.length, 1);
  assert.equal(Object.keys(cache).length, 1);
});

test('results that could not be checked against the area are not kept', async () => {
  const far = service({ 'Lange Gasse 5': [feature('Lange Gasse', '5', 16.50, 48.30)] });
  const cache = {};
  const [r] = await geocodeAll(far.fetchFn, [{ street: 'Lange Gasse', number: '5' }], cache, { center: [16.35, 48.21], names: ['Lange Gasse'] });
  assert.equal(r.far, true);
  assert.deepEqual(cache, {}); // far away: maybe the wrong street, look again next time
  const noNames = service({ 'Lange Gasse 5': [feature('Lange Gasse', '5', 16.35, 48.21)] });
  await geocodeAll(noNames.fetchFn, [{ street: 'Lange Gasse', number: '5' }], cache, { center: [16.35, 48.21], names: [] });
  assert.deepEqual(cache, {}); // the street list of the area was not available
  const down = async () => { throw new Error('offline'); };
  const [e] = await geocodeAll(down, [{ street: 'Lange Gasse', number: '5' }], cache, {});
  assert.match(e.reason, /nicht erreichbar/);
});

test('street lines: an empty answer is not kept for good', async () => {
  let n = 0;
  const fetchFn = async () => { n++; return { ok: true, json: async () => ({ features: n === 1 ? [] : [{ properties: { FEATURENAME: 'Testgasse' }, geometry: { type: 'LineString', coordinates: [[16, 48], [16.001, 48]] } }] }) }; };
  const cache = {};
  assert.deepEqual(await streetLines(fetchFn, ['Testgasse'], cache), { testgasse: [] });
  assert.deepEqual(cache, {});
});

test('far away does not mean that the house number is unknown', async () => {
  const s = service({ 'Lange Gasse 5': [feature('Lange Gasse', '5', 16.50, 48.30)] });
  const [r] = await geocodeAll(s.fetchFn, [{ street: 'Lange Gasse', number: '5' }], {}, { center: [16.35, 48.21], names: ['Lange Gasse'] });
  assert.equal(r.far, true);
  assert.equal(r.exact, true);
});

test('31a is not taken for 31, but found in a block and with its staircase', async () => {
  const s = service({
    'Lange Gasse 31a': [{ ...feature('Lange Gasse', '31', 16.35, 48.21), properties: { StreetName: 'Lange Gasse', StreetNumber: '31', Adresse: 'Lange Gasse 31', Ranking: 1e-8 } }],
    'Lange Gasse 18a': [feature('Lange Gasse', '18-24', 16.35, 48.21)],
    'Lange Gasse 5a': [feature('Lange Gasse', '5A/1', 16.35, 48.21)],
  });
  const got = await geocodeAll(s.fetchFn, ['31a', '18a', '5a'].map((number) => ({ street: 'Lange Gasse', number })));
  assert.deepEqual(got.map((r) => r.exact), [false, true, true]);
});
