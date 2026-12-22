import test from 'node:test';
import assert from 'node:assert/strict';
import { dayFromName, dayOfFile, timeOfFile } from '../src/core/filedates.mjs';

const saved = new Date(2026, 11, 1, 9, 5).getTime(); // when the file was saved: 1 December, 09:05

test('day and time from the usual file names', () => {
  for (const [name, day, time] of [
    ['WhatsApp Image 2026-11-19 at 08.15.32.jpeg', '2026-11-19', '08:15'],
    ['IMG_20261119_191508.jpg', '2026-11-19', '19:15'],
    ['Screenshot_20261119-191508.png', '2026-11-19', '19:15'],
    ['IMG-20261119-WA0012.jpg', '2026-11-19', '09:05'], // no time in the name: when it was saved
    ['WhatsApp Image 2026-11-19 at 08.15.32 PM.jpeg', '2026-11-19', '09:05'], // 12-hour clock: not taken for 08:15
    ['foto.jpg', '2026-12-01', '09:05'],
  ]) {
    assert.equal(dayOfFile({ name, lastModified: saved }), day, name);
    assert.equal(timeOfFile({ name, lastModified: saved }), time, name);
  }
  assert.equal(dayOfFile({ name: 'foto.jpg' }), null);
  assert.equal(timeOfFile({ name: 'foto.jpg' }), '');
});

test('a long number in a name is no date', () => {
  assert.equal(dayFromName('FB_IMG_17200512034.jpg'), null);
  assert.equal(dayFromName('foto.jpg'), null);
});

test('Pixel phones write world time into the name', () => {
  const taken = new Date(Date.UTC(2026, 10, 19, 23, 30));
  const f = { name: 'PXL_20261119_233008123.jpg', lastModified: saved };
  assert.equal(timeOfFile(f), taken.toTimeString().slice(0, 5));
  assert.equal(dayOfFile(f), taken.toLocaleDateString('sv-SE'));
});
