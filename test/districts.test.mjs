import test from 'node:test';
import assert from 'node:assert/strict';
import { DISTRICTS, districtAt } from '../src/core/districts.mjs';

test('all 23 districts with a centre and a radius', () => {
  assert.equal(DISTRICTS.length, 23);
  for (const d of DISTRICTS) {
    assert.ok(d.name && d.radiusM > 300 && d.radiusM < 12000, d.name);
    assert.ok(d.center[0] > 16.1 && d.center[0] < 16.6 && d.center[1] > 48.1 && d.center[1] < 48.35, d.name);
  }
  assert.deepEqual(DISTRICTS.map((d) => d.nr), Array.from({ length: 23 }, (_, i) => i + 1));
});

test('districtAt finds the district of a point', () => {
  assert.equal(districtAt([16.3725, 48.2085]).nr, 1); // Stephansplatz
  assert.equal(districtAt([16.3990, 48.2570]).nr, 21); // Floridsdorf, Am Spitz
  assert.equal(districtAt([16.3560, 48.2230]).nr, 9); // Porzellangasse
});
