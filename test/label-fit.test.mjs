import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareLabels, labelFit, contradicts, fitFromLabels } from '../src/core/label-fit.mjs';
import { toMerc, toLonLat, applyAffine, groundScale } from '../src/core/geo.mjs';

// A small grid of streets around the Alsergrund, a screenshot at 1.2 m/px placed north-up.
const LAT = 48.22;
const k = groundScale(LAT);
const [cx, cy] = toMerc([16.362, LAT]);
const s = 1.2 / k;
const TRUE = [s, 0, cx - 500 * s, 0, -s, cy + 800 * s]; // pixel (500, 800) = centre
const inv = ([X, Y]) => [(X - TRUE[2]) / s, (TRUE[5] - Y) / s];

// streets: lines in lon/lat, metres from the centre
const m2ll = (dx, dy) => toLonLat([cx + dx / k, cy + dy / k]);
const streets = {
  a: [[m2ll(-600, 300), m2ll(600, 320)]], // roughly east-west
  b: [[m2ll(-200, -700), m2ll(-180, 700)]], // north-south
  c: [[m2ll(-600, -250), m2ll(600, -300)]],
  d: [[m2ll(250, -700), m2ll(280, 700)]],
  e: [[m2ll(-500, -600), m2ll(500, 600)]], // diagonal
};
// where each name is written: a point on its street, in screenshot pixels, with a little noise
const on = (name, t, noise = [0, 0]) => {
  const [p, q] = streets[name][0].map(toMerc);
  const px = inv([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
  return { x: px[0] + noise[0], y: px[1] + noise[1], lines: streets[name] };
};
const labels = prepareLabels([on('a', 0.3, [5, -4]), on('b', 0.6, [-6, 3]), on('c', 0.7, [4, 6]), on('d', 0.2, [-3, -5]), on('e', 0.45, [7, 2])]);

test('the true placement fits the labels', () => {
  const f = labelFit(TRUE, labels);
  assert.equal(f.n, 5);
  assert.equal(f.good, 5);
  assert.equal(contradicts(TRUE, labels), false);
});

test('a placement 400 m off contradicts the labels', () => {
  const off = [...TRUE];
  off[2] += 400 / k;
  off[5] -= 300 / k;
  assert.equal(contradicts(off, labels), true);
});

test('the labels alone give the placement within a few metres', () => {
  const r = fitFromLabels(labels);
  assert.ok(r, 'found');
  const err = Math.hypot(...[0, 1].map((i) => applyAffine(r.affine, [500, 800])[i] - applyAffine(TRUE, [500, 800])[i])) * k;
  const scaleErr = Math.abs(r.affine[0] / s - 1);
  assert.ok(err < 25, `centre off by ${err.toFixed(1)} m`);
  assert.ok(scaleErr < 0.05, `scale off by ${(scaleErr * 100).toFixed(1)} %`);
});

test('too few labels: no placement from labels', () => {
  assert.equal(fitFromLabels(labels.slice(0, 2)), null);
});
