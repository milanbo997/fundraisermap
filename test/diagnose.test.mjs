import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Store, migrate, DATA_VERSION } = require('../src/main/store.cjs');
const log = require('../src/main/log.cjs');
const { corners, judge } = require('./golden/run.cjs');
const fakeSafe = { isEncryptionAvailable: () => false };
const dir = () => mkdtempSync(path.join(tmpdir(), 'fm-d-'));

test('data files climb the version ladder one step at a time', () => {
  const steps = { 1: (d) => ({ ...d, a: 1 }), 2: (d) => ({ ...d, b: d.a + 1 }) };
  assert.deepEqual(migrate({ maps: [] }, 3, steps), { maps: [], a: 1, b: 2, version: 3 });
  assert.deepEqual(migrate({ version: 2, a: 5 }, 3, steps), { version: 3, a: 5, b: 6 });
  assert.throws(() => migrate({ version: 1 }, 3, { 1: steps[1] }), /no migration/);
  assert.equal(migrate({ version: 9 }, 9).version, 9);
  try { migrate({ version: DATA_VERSION + 1 }); assert.fail('newer data must be refused'); } catch (err) { assert.equal(err.newer, DATA_VERSION + 1); }
});

test('data of a newer app version is neither renamed nor overwritten', () => {
  const d = dir();
  const text = JSON.stringify({ version: DATA_VERSION + 1, maps: [], visits: [{ id: 'x', date: '2026-01-01', label: 'A 1' }], future: true });
  writeFileSync(path.join(d, 'data.json'), text);
  const s = new Store(d, fakeSafe);
  assert.equal(s.newer, DATA_VERSION + 1);
  s.setSettings({ myName: 'Test' });
  assert.equal(readFileSync(path.join(d, 'data.json'), 'utf8'), text);
  assert.ok(!readdirSync(d).some((f) => f.includes('beschaedigt')));
});

test('a copy of the data is kept before an update, the last three', () => {
  const d = dir();
  const s = new Store(d, fakeSafe);
  assert.equal(s.backupBefore('0.9.5-auf-0.9.6'), null); // nothing saved yet
  s.setSettings({ myName: 'Test' });
  for (const v of ['1', '2', '3', '4']) assert.ok(existsSync(s.backupBefore(`0.9.${v}-auf-x/../y`)));
  const kept = readdirSync(path.join(d, 'backups')).filter((f) => f.startsWith('vor-update-'));
  assert.equal(kept.length, 3);
  assert.ok(kept.every((f) => !f.includes('/')));
});

test('the log keeps the home folder and API keys out and starts a new file when full', () => {
  const d = dir();
  log.init(d);
  log.write('fehler', `Datei ${path.join(os.homedir(), 'x', 'data.json')} nicht lesbar, Schlüssel sk-ant-api03-abcDEF_123\nzweite Zeile`);
  const lines = log.tail();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT\S+ fehler Datei ~/);
  assert.ok(!lines[0].includes(os.homedir()) && !lines[0].includes('abcDEF'));
  for (let i = 0; i < 700; i++) log.write('zeit', 'x'.repeat(1000));
  assert.ok(existsSync(path.join(d, 'log.1.txt')));
  assert.ok(readFileSync(path.join(d, 'log.txt')).length <= 512 * 1024);
  assert.equal(log.tail(50).length, 50);
});

test('the fixed test set judges place and time', () => {
  // 1 m per pixel, north up, at lon 16.37 / lat 48.2
  const X = 1822290, Y = 6141600;
  const map = { affine: [1, 0, X, 0, -1, Y], crop: [0, 0, 1000, 1000] };
  const expected = { corners: corners(map) };
  const limits = { toleranceM: 40, limitSeconds: 90 };
  assert.equal(judge(map, expected, 12, limits).ok, true);
  const moved = { ...map, affine: [1, 0, X + 150, 0, -1, Y] }; // 150 Mercator metres are about 100 m there
  const r = judge(moved, expected, 12, limits);
  assert.equal(r.ok, false);
  assert.match(r.text, /^(9\d|10\d) m daneben/);
  assert.equal(judge(map, expected, 120, limits).ok, false);
  assert.equal(judge({ crop: map.crop }, expected, 5, limits).ok, false);
});
