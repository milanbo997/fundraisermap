// The savings calculator of the website (web/site/rechner.js) computes what the page says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ersparnis, spanne } from '../site/rechner.js';

test('the example on the page: five team leaders, five days a week', () => {
  const f = ersparnis({ teamleitungen: 5, einsatztage: 5, euroJeStunde: 28 });
  assert.deepEqual(f.stunden, [25, 33]);
  assert.deepEqual(f.euro, [700, 930]);
  assert.deepEqual(f.arbeitstage, [3, 4]);
  assert.deepEqual(ersparnis({ teamleitungen: 5, einsatztage: 5, euroJeStunde: 38 }).euro, [950, 1270]);
  assert.deepEqual(ersparnis({ teamleitungen: 5, einsatztage: 5, euroJeStunde: 27 }).euro, [680, 900]);
});

test('other sizes and the wording of ranges', () => {
  assert.deepEqual(ersparnis({ teamleitungen: 1, einsatztage: 4, euroJeStunde: 28 }).stunden, [4, 5]);
  assert.deepEqual(ersparnis({ teamleitungen: 20, einsatztage: 6, euroJeStunde: 38 }).euro, [4560, 6080]);
  assert.equal(spanne([950, 1270]), '950 bis 1.270');
  assert.equal(spanne([3, 3]), '3');
});
