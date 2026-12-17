import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { areaLayers, cellsOf } = createRequire(import.meta.url)('../src/main/layers.cjs');
const BOX = [16.391, 48.251, 16.409, 48.259];
const fill = (cache, at) => {
  for (const [i, j] of cellsOf(BOX)) cache[`nb:${i}:${j}`] = { at, data: { newBuildings: [{ lon: (i + 0.5) * 0.01, lat: (j + 0.5) * 0.0067, status: 'fertiggestellt' }] } };
};

test('cellsOf covers a box with fixed cells', () => {
  const cells = cellsOf(BOX);
  assert.ok(cells.length >= 2 && cells.length <= 9);
  assert.deepEqual(cellsOf(BOX), cellsOf([BOX[0] + 0.0001, BOX[1], BOX[2], BOX[3]])); // a slightly different box: the same cells
});

test('stored cells are used without asking Statistik Austria', async () => {
  const cache = {};
  fill(cache, Date.now());
  const noNet = () => { throw new Error('must not be called'); };
  const r = await areaLayers(noNet, BOX, cache);
  assert.equal(r.cached, true);
  assert.deepEqual(r.errors, []);
  assert.ok(r.newBuildings.every((b) => b.lon >= BOX[0] && b.lon <= BOX[2] && b.lat >= BOX[1] && b.lat <= BOX[3]));
});

test('old cells are used at once and fetched anew in the background', async () => {
  const cache = {};
  fill(cache, Date.now() - 40 * 24 * 3600 * 1000);
  let calls = 0;
  let refreshed;
  const done = new Promise((resolve) => { refreshed = resolve; });
  const offline = async () => { calls++; throw new Error('offline'); };
  const t = Date.now();
  const r = await areaLayers(offline, BOX, cache, { onRefreshed: refreshed });
  assert.ok(Date.now() - t < 500, 'does not wait for the refresh');
  assert.equal(r.cached, true);
  assert.ok(r.newBuildings.length >= 1);
  await done;
  assert.ok(calls > 0, 'tried to refresh');
  assert.ok(Object.values(cache).every((c) => c.data.newBuildings.length === 1), 'failed refresh keeps the old data');
});

test('a missing cell that cannot be loaded gives an error, the rest is kept', async () => {
  const cache = {};
  const r = await areaLayers(async () => { throw new Error('offline'); }, BOX, cache);
  assert.equal(r.newBuildings.length, 0);
  assert.equal(r.errors.length, 1);
  assert.ok(Array.isArray(r.councilHousing) && Array.isArray(r.dorms));
});
