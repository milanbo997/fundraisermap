import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { Store } = createRequire(import.meta.url)('../src/main/store.cjs');
const fakeSafe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) };

test('backup round trip moves maps and visits without duplicates', () => {
  const a = new Store(mkdtempSync(path.join(tmpdir(), 'fm-a-')), fakeSafe);
  a.setApiKey('sk-ant-secret');
  const map = a.addMap({ date: '2026-11-19', bytes: Buffer.from('jpegdata'), ext: 'jpg', width: 10, height: 20, crop: [0, 0, 10, 20] });
  a.updateMap(map.id, { affine: [1, 0, 0, 0, -1, 0] });
  a.addVisits([{ date: '2026-11-19', label: 'Tigergasse 38', lon: 16.34, lat: 48.21 }, { date: '2026-11-19', label: 'Tigergasse 38', lon: 16.34, lat: 48.21 }]);
  assert.equal(a.data.visits.length, 1);
  assert.equal(a.getApiKey(), 'sk-ant-secret');

  const backup = JSON.parse(JSON.stringify(a.exportBackup()));
  assert.ok(!JSON.stringify(backup).includes('sk-ant-secret'));

  const b = new Store(mkdtempSync(path.join(tmpdir(), 'fm-b-')), fakeSafe);
  assert.deepEqual(b.importBackup(backup), { maps: 1, visits: 1, drawings: 0 });
  assert.deepEqual(b.importBackup(backup), { maps: 0, visits: 0, drawings: 0 });
  assert.deepEqual(b.data.maps[0].affine, [1, 0, 0, 0, -1, 0]);
  assert.throws(() => b.importBackup({ foo: 1 }), /keine Dorvomap-Sicherung/);
});

test('a damaged data file is kept, not overwritten', async () => {
  const fs = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(), 'fm-c-'));
  fs.writeFileSync(path.join(dir, 'data.json'), '{ kaputt');
  const s = new Store(dir, fakeSafe);
  assert.ok(s.recovered && fs.readFileSync(s.recovered, 'utf8') === '{ kaputt');
  s.setSettings({ myName: 'X' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8')).settings.myName, 'X');
  assert.equal(s.data.settings.displayMode, 'lines');
});

test('backups from before the renames (FundraiserMap, FundraisingKnecht) can still be imported', () => {
  const s = new Store(mkdtempSync(path.join(tmpdir(), 'fm-d-')), fakeSafe);
  const old = { app: 'FundraiserMap', version: 1, maps: [], visits: [{ date: '2026-11-19', label: 'Tigergasse 38', lon: 16.34, lat: 48.21 }] };
  assert.deepEqual(s.importBackup(old), { maps: 0, visits: 1, drawings: 0 });
  const knecht = { app: 'FundraisingKnecht', version: 1, maps: [], visits: [{ date: '2026-11-20', label: 'Lange Gasse 12', lon: 16.35, lat: 48.21 }] };
  assert.deepEqual(s.importBackup(knecht), { maps: 0, visits: 1, drawings: 0 });
  assert.equal(s.exportBackup().app, 'Dorvomap');
});

test('caches live in cache.json, data.json stays small; old files are moved over; daily backup', async () => {
  const fs = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(), 'fm-e-'));
  // a data file as written up to 0.9.4: caches inside
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ version: 1, settings: { myName: 'A' }, maps: [], visits: [{ id: '1', date: '2026-11-19', label: 'Tigergasse 38' }], drawings: [], geocache: { 'tigergasse 38': { ok: true } }, streetcache: { tigergasse: [[[16.3, 48.2], [16.31, 48.2]]] } }));
  const s = new Store(dir, fakeSafe);
  assert.equal(s.data.geocache['tigergasse 38'].ok, true); // still reachable for the app
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'));
  assert.equal(onDisk.geocache, undefined);
  assert.equal(onDisk.visits.length, 1);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'cache.json'), 'utf8')).streetcache.tigergasse);
  // today's backup holds the file as it was before the app touched it
  const backups = fs.readdirSync(path.join(dir, 'backups'));
  assert.equal(backups.length, 1);
  // a new cache entry is written by saveCacheNow and read again on the next start
  s.data.geocache['berggasse 5'] = { ok: true };
  s.saveCacheNow();
  s.setSettings({ myName: 'B' });
  const again = new Store(dir, fakeSafe);
  assert.equal(again.data.geocache['berggasse 5'].ok, true);
  assert.equal(again.data.settings.myName, 'B');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8')).streetcache, undefined);
});

test('a damaged data file: the newest daily backup is loaded', async () => {
  const fs = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(), 'fm-f-'));
  fs.mkdirSync(path.join(dir, 'backups'));
  fs.writeFileSync(path.join(dir, 'backups', 'data-2026-12-01.json'), JSON.stringify({ visits: [{ id: '1', date: '2026-12-01', label: 'A 1' }] }));
  fs.writeFileSync(path.join(dir, 'backups', 'data-2026-12-10.json'), JSON.stringify({ visits: [{ id: '1', date: '2026-12-01', label: 'A 1' }, { id: '2', date: '2026-12-10', label: 'B 2' }] }));
  fs.writeFileSync(path.join(dir, 'data.json'), '{"visits": [ kaputt');
  const s = new Store(dir, fakeSafe);
  assert.equal(s.restoredFrom, '2026-12-10');
  assert.equal(s.data.visits.length, 2);
  assert.ok(fs.existsSync(s.recovered));
});

test('a damaged data file: the loaded backup is still there at the next start, without any change in between', async () => {
  const fs = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(), 'fm-g-'));
  fs.mkdirSync(path.join(dir, 'backups'));
  fs.writeFileSync(path.join(dir, 'backups', 'data-2026-12-10.json'), JSON.stringify({ maps: [], visits: [{ id: '1', date: '2026-12-01', label: 'A 1' }] }));
  fs.writeFileSync(path.join(dir, 'backups', 'data-2026-12-11.json'), 'null'); // no data: passed over
  fs.writeFileSync(path.join(dir, 'data.json'), '{"visits": [ kaputt');
  assert.equal(new Store(dir, fakeSafe).restoredFrom, '2026-12-10');
  const next = new Store(dir, fakeSafe);
  assert.equal(next.data.visits.length, 1);
  assert.equal(next.recovered, undefined);
});

test('a visit moved to a day on which the house is already entered does not count twice', () => {
  const s = new Store(mkdtempSync(path.join(tmpdir(), 'fm-h-')), fakeSafe);
  s.addVisits([{ date: '2026-12-01', label: 'A 1' }, { date: '2026-12-02', label: 'a 1' }, { date: '2026-12-02', label: 'B 2' }]);
  const [first, , b] = s.data.visits;
  s.updateVisit(first.id, { date: '2026-12-02' });
  assert.equal(s.data.visits.filter((v) => v.date === '2026-12-02').length, 2);
  s.updateVisit(b.id, { date: '2026-12-03' });
  assert.equal(b.date, '2026-12-03');
});
