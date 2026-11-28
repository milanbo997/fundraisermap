import test from 'node:test';
import assert from 'node:assert/strict';
import { detectArea, pointInPolygon, convexHull } from '../src/core/area.mjs';

function canvas(w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4] = 110; data[i * 4 + 1] = 105; data[i * 4 + 2] = 100; data[i * 4 + 3] = 255; }
  const line = (ax, ay, bx, by, t = 4) => {
    const n = Math.ceil(Math.hypot(bx - ax, by - ay));
    for (let k = 0; k <= n; k++) {
      const x = Math.round(ax + ((bx - ax) * k) / n), y = Math.round(ay + ((by - ay) * k) / n);
      for (let dx = -t; dx <= t; dx++) for (let dy = -t; dy <= t; dy++) {
        const i = ((y + dy) * w + (x + dx)) * 4;
        data[i] = 70; data[i + 1] = 60; data[i + 2] = 230;
      }
    }
  };
  return { img: { data, width: w, height: h }, line };
}

test('closed blue border: inside and outside', () => {
  const { img, line } = canvas(400, 500);
  line(50, 60, 350, 60); line(350, 60, 350, 440); line(350, 440, 50, 440); line(50, 440, 50, 60);
  const a = detectArea(img, [0, 0, 400, 500]);
  assert.equal(a.method, 'closed');
  assert.ok(a.contains(200, 250));
  assert.ok(!a.contains(20, 20));
  assert.ok(!a.contains(380, 480));
});

test('border open on one side falls back to the convex hull', () => {
  const { img, line } = canvas(400, 500);
  line(50, 60, 350, 60); line(350, 60, 350, 440); line(350, 440, 50, 440); // left side missing
  const a = detectArea(img, [0, 0, 400, 500]);
  assert.equal(a.method, 'hull');
  assert.ok(a.contains(200, 250));
  assert.ok(!a.contains(380, 250));
});

test('no drawn border: everything counts as inside', () => {
  const { img } = canvas(200, 200);
  const a = detectArea(img, [0, 0, 200, 200]);
  assert.equal(a.found, false);
  assert.ok(a.contains(5, 5));
});

test('polygon helpers', () => {
  const sq = convexHull([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5]]);
  assert.equal(sq.length, 4);
  assert.ok(pointInPolygon([5, 5], sq) && !pointInPolygon([15, 5], sq));
});
