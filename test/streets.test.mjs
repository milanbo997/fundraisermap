import test from 'node:test';
import assert from 'node:assert/strict';
import { streetSegments } from '../src/core/streets.mjs';
import { toLonLat, toMerc } from '../src/core/geo.mjs';

// A straight east-west street, 400 m long (mercator metres at Vienna latitude ~ 0.667 ground metres).
const [x0, y0] = toMerc([16.34, 48.21]);
const street = [[x0, y0], [x0 + 600, y0]].map(toLonLat);
const geometry = new Map([['teststraße', [street]]]);
const at = (dx, dy = 15) => toLonLat([x0 + dx, y0 + dy]);
const visit = (dx, date = '2026-11-19', dy = 15) => { const [lon, lat] = at(dx, dy); return { date, street: 'Teststraße', lon, lat }; };

test('neighbouring houses become one continuous section', () => {
  const { segments, unmatched } = streetSegments([visit(100), visit(150), visit(190)], geometry);
  assert.equal(unmatched.length, 0);
  assert.equal(segments.length, 1);
  const xs = segments[0].coords.map((c) => c[0] - x0);
  assert.ok(Math.abs(xs[0] - (100 - 21)) < 1 && Math.abs(xs.at(-1) - (190 + 21)) < 1, xs.join(','));
});

test('far apart houses and different days stay separate', () => {
  const { segments } = streetSegments([visit(50), visit(560), visit(60, '2026-11-18')], geometry);
  assert.equal(segments.length, 3);
});

test('houses without geometry or too far from the street are returned as points', () => {
  const { segments, unmatched } = streetSegments([visit(100, '2026-11-19', 200), { date: 'x', street: 'Andere Gasse', lon: 16.3, lat: 48.2 }], geometry);
  assert.equal(segments.length, 0);
  assert.equal(unmatched.length, 2);
});

test('pieces of a street are joined across crossings', async () => {
  const { chainLines } = await import('../src/core/streets.mjs');
  const a = [[0, 0], [100, 0]], b = [[200, 0], [100, 0]], c = [[200, 0], [300, 5]], side = [[100, 0], [100, 80]], other = [[0, 50], [10, 50]];
  const chains = chainLines([a, b, c, other]);
  assert.equal(chains.length, 2);
  assert.deepEqual(chains[0], [[0, 0], [100, 0], [200, 0], [300, 5]]);
  // a fork (three pieces meeting) is not joined through
  assert.equal(chainLines([a, b, side]).length, 3);
});
