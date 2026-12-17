// The web server without a browser and without the network: sign-in, team borders, uploads, the run
// and what is kept of it. The window (the desktop renderer in a headless browser) is replaced by a
// stand-in here; the real one is exercised by web/test/e2e/abend.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { createAuth } from '../server/auth.mjs';
import { checkPicture } from '../server/images.mjs';
import { createRuns } from '../server/runs.mjs';
import { createTeams } from '../server/teams.mjs';
import { minimalVisit } from '../server/window.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const TEAMS = [
  { id: 'team-wien', name: 'Team Wien', emails: ['teamleiter@example.org'] },
  { id: 'team-zwei', name: 'Team Zwei', emails: ['andere@example.org'] },
];

/** A server on a free port with a stand-in window; returns helpers to talk to it. */
async function setup(t, { reader, evening } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-test-'));
  const codes = new Map();
  const auth = createAuth({ dir, teams: TEAMS, sendCode: async (email, code) => { codes.set(email, code); } });
  const seen = { evening: [], placed: 0 };
  const teams = createTeams({ dir, open: async ({ store }) => ({
    placeMap: async () => { seen.placed++; const m = store.addMap({ date: '2026-11-19', bytes: PNG, ext: 'png', width: 1, height: 1, crop: [0, 0, 1, 1] }); store.updateMap(m.id, { affine: [1, 0, 0, 0, -1, 0] }); return { ok: true, map: m, seconds: 1 }; },
    chatParts: async ({ bytes, type }) => [{ mediaType: type, base64: bytes.toString('base64') }],
    evening: async (args) => {
      seen.evening.push(args);
      if (evening) return evening(args, store);
      // as the renderer does: it hands over everything it knows about a visit
      const visits = args.batches.flat().map((m, i) => ({ date: args.date, time: m.time, person: m.sender, text: m.text, note: 'x', label: m.text, street: 'Testgasse', number: String(i + 1), lon: 16.35, lat: 48.22, status: i ? 'ok' : 'unsicher' }));
      store.addVisits(visits.map(minimalVisit));
      const today = store.data.visits.filter((v) => v.date === args.date).length;
      return { ok: true, image: today ? `data:image/jpeg;base64,${PNG.toString('base64')}` : undefined, info: { today, total: today, unsure: 1, notFound: 0 } };
    },
    refresh: async () => {},
    close: async () => {},
  }) });
  const runs = createRuns({ dir, teams, reader: reader || { model: 'test', readChat: async () => [{ time: '14:02', sender: 'Anna', is_me: false, text: 'Testgasse 1', quote: null }] } });
  const server = createApp({ auth, runs, teams, dataDir: dir, secure: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.close(); await teams.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (cookie, method, url, body) => {
    const res = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(body && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}) }, body: Buffer.isBuffer(body) ? body : body ? JSON.stringify(body) : undefined });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  const signIn = async (email) => {
    await call(null, 'POST', '/api/anmelden', { email });
    const res = await call(null, 'POST', '/api/anmelden/code', { email, code: codes.get(email) });
    return res.headers.get('set-cookie')?.split(';')[0];
  };
  const finished = async (cookie, id) => {
    for (let i = 0; i < 200; i++) {
      const r = await call(cookie, 'GET', `/api/laeufe/${id}`);
      if (['fertig', 'fehler'].includes(r.data.status)) return r.data;
      await new Promise((r2) => setTimeout(r2, 25));
    }
    throw new Error('Lauf wurde nicht fertig');
  };
  return { dir, base, call, signIn, codes, seen, finished, teams, runs };
}

test('sign-in: only invited addresses, the code works once', async (t) => {
  const s = await setup(t);
  assert.equal((await s.call(null, 'GET', '/api/start')).status, 401);
  // a stranger gets the same answer as an invited person, but no code is made
  assert.equal((await s.call(null, 'POST', '/api/anmelden', { email: 'fremd@example.org' })).status, 200);
  assert.equal(s.codes.has('fremd@example.org'), false);
  assert.equal((await s.call(null, 'POST', '/api/anmelden/code', { email: 'fremd@example.org', code: '000000' })).status, 401);

  await s.call(null, 'POST', '/api/anmelden', { email: 'Teamleiter@Example.org ' });
  const code = s.codes.get('teamleiter@example.org');
  assert.match(code, /^\d{6}$/);
  const wrong = code === '123456' ? '654321' : '123456';
  assert.equal((await s.call(null, 'POST', '/api/anmelden/code', { email: 'teamleiter@example.org', code: wrong })).status, 401);
  const ok = await s.call(null, 'POST', '/api/anmelden/code', { email: 'teamleiter@example.org', code });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal((await s.call(null, 'POST', '/api/anmelden/code', { email: 'teamleiter@example.org', code })).status, 401, 'used once');
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await s.call(cookie, 'GET', '/api/start')).data.team, 'Team Wien');
  await s.call(cookie, 'POST', '/api/abmelden');
  assert.equal((await s.call(cookie, 'GET', '/api/start')).status, 401);
});

test('sign-in: five wrong codes and the code is dead', async (t) => {
  const s = await setup(t);
  await s.call(null, 'POST', '/api/anmelden', { email: 'teamleiter@example.org' });
  const code = s.codes.get('teamleiter@example.org');
  for (let i = 0; i < 5; i++) await s.call(null, 'POST', '/api/anmelden/code', { email: 'teamleiter@example.org', code: code === '111111' ? '222222' : '111111' });
  assert.equal((await s.call(null, 'POST', '/api/anmelden/code', { email: 'teamleiter@example.org', code })).status, 401);
});

test('a team sees nothing of another team', async (t) => {
  const s = await setup(t);
  const a = await s.signIn('teamleiter@example.org');
  const b = await s.signIn('andere@example.org');
  const run = (await s.call(a, 'POST', '/api/laeufe', { date: '2026-11-19' })).data;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=karte`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`);
  await s.finished(a, run.id);
  for (const url of ['', '/bild', '/unsicher']) assert.equal((await s.call(b, 'GET', `/api/laeufe/${run.id}${url}`)).status, 404, url);
  assert.equal((await s.call(b, 'POST', `/api/laeufe/${run.id}/start`)).status, 404);
  assert.equal((await s.call(b, 'POST', `/api/laeufe/${run.id}/bilder`, PNG)).status, 404);
  const start = (await s.call(b, 'GET', '/api/start')).data;
  assert.deepEqual([start.team, start.maps, start.visits], ['Team Zwei', 0, 0]);
  assert.equal((await s.call(a, 'GET', '/api/start')).data.visits, 1);
});

test('uploads: what is not a picture or too large is refused in plain words', async (t) => {
  assert.equal(checkPicture(PNG).type, 'image/png');
  assert.equal(checkPicture(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2])).ext, 'jpg');
  assert.match(checkPicture(Buffer.from('<html><script>alert(1)</script>')).error, /kein Bild/);
  assert.match(checkPicture(Buffer.alloc(0)).error, /leer/);
  assert.match(checkPicture(Buffer.concat([PNG, Buffer.alloc(16 * 1024 * 1024)])).error, /zu groß/);

  const s = await setup(t);
  const a = await s.signIn('teamleiter@example.org');
  const run = (await s.call(a, 'POST', '/api/laeufe', {})).data;
  const bad = await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, Buffer.from('%PDF-1.7 not a picture'));
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /kein Bild/);
  assert.equal((await s.call(a, 'POST', `/api/laeufe/${run.id}/start`)).status, 400, 'nothing to work on');
  // the file on disk is named by the server, whatever the upload was called
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat&name=../../x.sh`, PNG);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'runs', run.id)), ['1.png']);
});

test('a run: houses are kept without name, time or message; the screenshots are gone afterwards', async (t) => {
  const s = await setup(t);
  const a = await s.signIn('teamleiter@example.org');
  const run = (await s.call(a, 'POST', '/api/laeufe', { date: '2026-11-19' })).data;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=karte`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, PNG);
  assert.equal(fs.readdirSync(path.join(s.dir, 'runs', run.id)).length, 3);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`); // a second tap does no harm
  const done = await s.finished(a, run.id);
  assert.equal(done.status, 'fertig');
  assert.deepEqual(done.result, { image: true, today: 1, total: 1, unsure: 1, notFound: 0, failed: 0 });
  assert.equal(s.seen.placed, 1);
  assert.equal(s.seen.evening.length, 1, 'the report ran once');

  const visits = s.teams.get('team-wien').store.data.visits;
  assert.deepEqual(Object.keys(visits[0]).sort(), ['date', 'id', 'label', 'lat', 'lon', 'number', 'status', 'street']);
  // nowhere on disk: the sender's name, the time of day, the screenshots
  assert.equal(fs.existsSync(path.join(s.dir, 'runs', run.id)), false, 'screenshots removed');
  const all = fs.readdirSync(s.dir, { recursive: true }).map((f) => path.join(s.dir, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.equal(/Anna/.test(all), false, 'no name');
  assert.equal(/14:02/.test(all), false, 'no time of day');

  const pic = await s.call(a, 'GET', `/api/laeufe/${run.id}/bild`);
  assert.equal(pic.headers.get('content-type'), 'image/jpeg');
  assert.match((await s.call(a, 'GET', `/api/laeufe/${run.id}/bild?speichern`)).headers.get('content-disposition'), /attachment; filename="Dorvomap-2026-11-19\.jpg"/);

  // an unsure house can be taken out; the picture is drawn again
  const unsure = (await s.call(a, 'GET', `/api/laeufe/${run.id}/unsicher`)).data;
  assert.equal(unsure.length, 1);
  const after = await s.call(a, 'DELETE', `/api/laeufe/${run.id}/unsicher/${unsure[0].id}`);
  assert.equal(after.data.result.today, 0);
  assert.equal(s.teams.get('team-wien').store.data.visits.length, 0);
});

test('a run: one unreadable picture does not stop the others and can be tried again', async (t) => {
  let fail = true, n = 0;
  const reader = { model: 'test', readChat: async () => { if (++n === 2 && fail) throw new Error('Auf diesem Bild wurden keine Nachrichten erkannt.'); return [{ time: '15:00', sender: 'Berta', is_me: false, text: `Testgasse ${n}`, quote: null }]; } };
  const s = await setup(t, { reader });
  const a = await s.signIn('teamleiter@example.org');
  const run = (await s.call(a, 'POST', '/api/laeufe', { date: '2026-11-19' })).data;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=karte`, PNG);
  for (let i = 0; i < 3; i++) await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`);
  const first = await s.finished(a, run.id);
  assert.equal(first.status, 'fertig');
  assert.equal(first.result.failed, 1);
  assert.equal(first.result.today, 2);
  assert.equal(first.items.filter((i) => i.status === 'fehler').length, 1);
  assert.equal(fs.existsSync(path.join(s.dir, 'runs', run.id)), true, 'kept for the second try');
  fail = false;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`);
  const second = await s.finished(a, run.id);
  assert.equal(second.result.failed, 0);
  assert.equal(second.result.today, 3);
  assert.equal(s.seen.placed, 1, 'the map is not placed twice');
  assert.equal(fs.existsSync(path.join(s.dir, 'runs', run.id)), false);
});

test('a run without a placed map says what is missing', async (t) => {
  const s = await setup(t);
  const a = await s.signIn('teamleiter@example.org');
  const run = (await s.call(a, 'POST', '/api/laeufe', {})).data;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`);
  const done = await s.finished(a, run.id);
  assert.equal(done.status, 'fehler');
  assert.match(done.error, /noch keine eingepasste Gebietskarte/);
});

test('leftover screenshots are swept after 24 hours', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-sweep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-11-19T18:00:00Z');
  const runs = createRuns({ dir, teams: { get: () => ({ home: dir }) }, reader: {}, now: () => clock });
  const run = runs.create('team-wien', '2026-11-19');
  runs.addPicture(run, 'chat', PNG);
  clock += 23 * 3600_000; runs.sweep();
  assert.equal(fs.existsSync(path.join(dir, 'runs', run.id, '1.png')), true);
  clock += 2 * 3600_000; runs.sweep();
  assert.equal(fs.existsSync(path.join(dir, 'runs', run.id)), false);
});

test('pages: security headers, no page for unknown paths', async (t) => {
  const s = await setup(t);
  const page = await s.call(null, 'GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await s.call(null, 'GET', '/lauf/abc')).status, 200, 'the page of a run is the app itself');
  for (const p of ['/..%2f..%2fserver%2fapp.mjs', '/%2e%2e/server/app.mjs', '/schrift/..%2f..%2f..%2fpackage.json']) assert.equal((await s.call(null, 'GET', p)).status, 404, p);
  assert.equal((await s.call(null, 'GET', '/schrift/InterTight-Variable.woff2')).status, 200);
  // a change asked for by another site's page is refused
  const a = await s.signIn('teamleiter@example.org');
  const foreign = await fetch(`${s.base}/api/laeufe`, { method: 'POST', headers: { cookie: a, origin: 'https://example.com', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(foreign.status, 403);
});

test('what is kept of a visit: the house and the day, nothing else', () => {
  const full = { date: '2026-11-19', time: '14:02', person: 'Anna', text: 'bin jetzt Testgasse 1', note: 'schon besucht: 18.11. (Berta)', label: 'Testgasse 1', street: 'Testgasse', number: '1', lon: 16.35, lat: 48.22, status: 'ok', extra: 'x' };
  assert.deepEqual(minimalVisit(full), { date: '2026-11-19', label: 'Testgasse 1', street: 'Testgasse', number: '1', lon: 16.35, lat: 48.22, status: 'ok' });
});

test('sign-in: ten wrong codes lock the address for an hour, also across new codes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-11-19T18:00:00Z'), code = null;
  const auth = createAuth({ dir, teams: TEAMS, sendCode: async (_e, c) => { code = c; }, now: () => clock });
  const email = 'teamleiter@example.org';
  for (let round = 0; round < 2; round++) {
    await auth.requestCode(email);
    for (let i = 0; i < 5; i++) assert.equal(auth.verifyCode(email, code === '000000' ? '111111' : '000000'), null);
    clock += 61_000;
  }
  code = null;
  await auth.requestCode(email);
  assert.equal(code, null, 'no new code while locked');
  clock += 3600_000;
  await auth.requestCode(email);
  assert.ok(auth.verifyCode(email, code), 'works again after the hour');
});

test('a run that failed before the houses were entered reads the messages again', async (t) => {
  let broken = true;
  const s = await setup(t, { evening: (args, store) => {
    if (broken) throw new Error('Fenster abgestürzt');
    for (const [i, m] of args.batches.flat().entries()) store.addVisits([minimalVisit({ date: args.date, label: `${m.text} ${i}`, street: 'Testgasse', number: String(i), lon: 16.35, lat: 48.22, status: 'ok' })]);
    const today = store.data.visits.length;
    return { ok: true, image: `data:image/jpeg;base64,${PNG.toString('base64')}`, info: { today, total: today } };
  } });
  const a = await s.signIn('teamleiter@example.org');
  const run = (await s.call(a, 'POST', '/api/laeufe', { date: '2026-11-19' })).data;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=karte`, PNG);
  for (let i = 0; i < 2; i++) await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`);
  const first = await s.finished(a, run.id);
  assert.equal(first.status, 'fehler');
  assert.equal(fs.readdirSync(path.join(s.dir, 'runs', run.id)).length, 3, 'pictures kept for the second try');
  broken = false;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/start`);
  const second = await s.finished(a, run.id);
  assert.equal(second.status, 'fertig');
  assert.equal(second.result.today, 2, 'both pictures were read again');
  assert.equal(s.seen.placed, 1);
});

test('after a restart a run that was under way starts again', async (t) => {
  const s = await setup(t);
  const a = await s.signIn('teamleiter@example.org');
  const run = (await s.call(a, 'POST', '/api/laeufe', { date: '2026-11-19' })).data;
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=karte`, PNG);
  await s.call(a, 'POST', `/api/laeufe/${run.id}/bilder?art=chat`, PNG);
  // as the file looks when the server was stopped in the middle of reading
  const file = path.join(s.dir, 'runs', `${run.id}.json`);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.status = 'läuft'; saved.items[1].status = 'gelesen';
  fs.writeFileSync(file, JSON.stringify(saved));
  s.runs.resume();
  const done = await s.finished(a, run.id);
  assert.equal(done.status, 'fertig');
  assert.equal(done.result.today, 1);
});

test('old runs lose their error texts with their pictures', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-scrub-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-11-19T18:00:00Z');
  const runs = createRuns({ dir, teams: { get: () => ({ home: dir }) }, reader: {}, now: () => clock });
  const run = runs.create('team-wien', '2026-11-19');
  runs.addPicture(run, 'chat', PNG);
  const file = path.join(dir, 'runs', `${run.id}.json`);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.status = 'fehler'; saved.error = 'etwas mit Inhalt'; saved.items[0].error = 'etwas mit Inhalt';
  fs.writeFileSync(file, JSON.stringify(saved));
  clock += 25 * 3600_000; runs.sweep();
  assert.equal(fs.readFileSync(file, 'utf8').includes('mit Inhalt'), false);
});

test('the storage limit removes what is older than 90 days, and only that', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorvo-frist-'));
  const teams = createTeams({ dir, open: async () => ({ close: async () => {} }) });
  t.after(async () => { await teams.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  const team = teams.get('team-wien');
  const visit = (date, n) => ({ date, label: `Testgasse ${n}`, street: 'Testgasse', number: String(n), lon: 16.35, lat: 48.22, status: 'ok' });
  team.store.addVisits([visit('2026-08-01', 1), visit('2026-09-20', 2), visit('2026-12-16', 3)]);
  team.store.addMap({ date: '2026-08-01', bytes: PNG, ext: 'png', width: 1, height: 1, crop: [0, 0, 1, 1] });
  const kept = team.store.addMap({ date: '2026-12-16', bytes: PNG, ext: 'png', width: 1, height: 1, crop: [0, 0, 1, 1] });
  const oldPic = path.join(team.home, 'bilder', 'alt.jpg'), newPic = path.join(team.home, 'bilder', 'neu.jpg');
  fs.writeFileSync(oldPic, PNG); fs.writeFileSync(newPic, PNG);
  const now = Date.parse('2026-12-17T12:00:00Z');
  fs.utimesSync(oldPic, new Date(now - 100 * 86_400_000), new Date(now - 100 * 86_400_000));
  fs.utimesSync(newPic, new Date(now), new Date(now));
  // 90 days before 17.12. is 18.9.
  assert.deepEqual(teams.prune(90, now), { visits: 1, drawings: 0, maps: 1, pictures: 1 });
  assert.deepEqual(team.store.data.visits.map((v) => v.date), ['2026-09-20', '2026-12-16']);
  assert.deepEqual(team.store.data.maps.map((m) => m.id), [kept.id]);
  assert.deepEqual(fs.readdirSync(path.join(team.home, 'bilder')), ['neu.jpg']);
  assert.equal(fs.readdirSync(team.store.mapsDir).length, 1, 'the old map picture file is gone too');
  assert.deepEqual(teams.prune(90, now), { visits: 0, drawings: 0, maps: 0, pictures: 0 });
});
