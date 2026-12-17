import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { districtsIn, withBoxes } from '../src/core/district-borders.mjs';

const districts = withBoxes(JSON.parse(readFileSync(new URL('../src/data/bezirksgrenzen.json', import.meta.url), 'utf8')));

test('Bezirksgrenzen: alle 23 Bezirke sind da', () => {
  assert.equal(districts.length, 23);
  assert.deepEqual(districts.map((d) => d.nr), Array.from({ length: 23 }, (_, i) => i + 1));
  assert.equal(districts[7].name, 'Josefstadt');
});

test('Bezirksgrenzen: ein Ausschnitt mitten in der Josefstadt liegt in einem Bezirk', () => {
  const list = districtsIn([16.343, 48.209, 16.350, 48.213], districts);
  assert.deepEqual(list.map((d) => d.nr), [8]);
  assert.ok(list[0].share > 0.99);
});

test('Bezirksgrenzen: ein Ausschnitt über den Gürtel liegt in zwei Bezirken, der größere zuerst', () => {
  // from Ottakring (16.) across the Gürtel into the Josefstadt (8.)
  const list = districtsIn([16.325, 48.209, 16.345, 48.213], districts, { minShare: 0.05 });
  assert.deepEqual(list.map((d) => d.nr).sort((a, b) => a - b), [8, 16]);
  assert.ok(list[0].share >= list[1].share);
  for (const d of list) assert.ok(d.label[0] > 16.325 && d.label[0] < 16.345, 'der Name sitzt im sichtbaren Teil');
});

test('Bezirksgrenzen: die gezeichnete Gebietsform zählt, nicht das ganze Bild', () => {
  const box = [16.325, 48.209, 16.345, 48.213];
  const onlyEast = districtsIn(box, districts, { inside: (p) => p[0] > 16.342 });
  assert.deepEqual(onlyEast.map((d) => d.nr), [8]);
});

test('Bezirksgrenzen: außerhalb Wiens kommt nichts', () => {
  assert.deepEqual(districtsIn([15.0, 47.0, 15.1, 47.1], districts), []);
});
