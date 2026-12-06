import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WhatsApp, sameChat, sameName } = require('../src/main/whatsapp.cjs');
const { Automation, dueJob, cleanConfig, labelIsToday, morningCaption, eveningCaption, NOTE, EVENING_TRIES } = require('../src/main/automation.cjs');
const { areaSummary } = await import('../src/core/summary.mjs');
const { parseKeys } = require('../src/main/desktop.cjs');

const at = (hhmm, day = 28) => { const [h, m] = hhmm.split(':').map(Number); return new Date(2026, 10, day, h, m); };

test('names of chat and team leader are matched loosely', () => {
  assert.ok(sameChat('Team Wien', 'Team Wien'));
  assert.ok(sameChat('team wien 🏠', 'Team Wien'));
  assert.ok(!sameChat('Team Graz', 'Team Wien'));
  assert.ok(!sameChat(null, 'Team Wien'));
  assert.ok(sameName('~ Teamleiter', 'Teamleiter'));
  assert.ok(sameName('Teamleiter Huber', 'Teamleiter'));
  assert.ok(!sameName('Anna', 'Teamleiter'));
});

test('key combinations for the remote control', () => {
  assert.deepEqual(parseKeys('ctrl+v'), { vks: [0x11, 0x56], extended: [false, false] });
  assert.deepEqual(parseKeys('End'), { vks: [0x23], extended: [true] });
  assert.throws(() => parseKeys('ctrl+bogus'));
});

test('schedule: morning looks every few minutes, evening once', () => {
  const cfg = cleanConfig({ enabled: true, group: 'Team Wien', leader: 'Teamleiter' });
  assert.equal(dueJob(at('06:59'), cfg, {}), null);
  assert.equal(dueJob(at('07:00'), cfg, {}), 'morning');
  assert.equal(dueJob(at('07:03'), cfg, { lastMorningLook: at('07:00').getTime() }), null);
  assert.equal(dueJob(at('07:05'), cfg, { lastMorningLook: at('07:00').getTime() }), 'morning');
  assert.equal(dueJob(at('09:00'), cfg, { morningDone: '2026-11-28' }), null);
  assert.equal(dueJob(at('13:30'), cfg, {}), null);
  assert.equal(dueJob(at('20:30'), cfg, {}), 'evening');
  assert.equal(dueJob(at('21:00'), cfg, { eveningDone: '2026-11-28' }), null);
  assert.equal(dueJob(at('20:30'), cleanConfig({ enabled: false }), {}), null);
});

test('schedule: a failed evening report is retried after a pause, at most three times', () => {
  const cfg = cleanConfig({ enabled: true, group: 'Team Wien', leader: 'Teamleiter' });
  const tried = (n, time) => ({ eveningTries: { date: '2026-11-28', n, at: at(time).getTime() } });
  assert.equal(dueJob(at('20:35'), cfg, tried(1, '20:30')), null); // pause
  assert.equal(dueJob(at('20:41'), cfg, tried(1, '20:30')), 'evening');
  assert.equal(dueJob(at('21:30'), cfg, tried(EVENING_TRIES, '20:55')), null); // gives up for today
  assert.equal(dueJob(at('20:30'), cfg, { eveningTries: { date: '2026-11-27', n: EVENING_TRIES, at: 0 } }), 'evening'); // yesterday's failures do not count
});

test('date separators: only today counts', () => {
  const now = at('10:00');
  assert.ok(labelIsToday('Heute', now));
  assert.ok(labelIsToday('28.11.2026', now));
  assert.ok(labelIsToday(null, now));
  assert.ok(!labelIsToday('Gestern', now));
  assert.ok(!labelIsToday('27.11.2026', now));
  assert.ok(!labelIsToday('Freitag', now));
});

test('every automatic post carries the note', () => {
  const summary = areaSummary({ newBuildings: 3, dorms: 1, council: 2, councilMaybe: 0 });
  assert.equal(summary, 'Im Gebiet: 3 Neubauten seit 2011, 1 Studentenheim, 2 Gemeindebauten mit Lift.');
  assert.equal(areaSummary({ newBuildings: 1, dorms: 0, council: 1, councilMaybe: 4 }), 'Im Gebiet: 1 Neubau seit 2011, 1 Gemeindebau mit Lift, 4 mit Lift möglich.');
  assert.match(areaSummary({ newBuildings: 0, dorms: 0, council: 0, councilMaybe: 0 }), /^Keine Neubauten/);
  assert.ok(morningCaption({ summary }).includes(summary));
  assert.ok(morningCaption({ summary }).endsWith(NOTE));
  assert.ok(eveningCaption({ today: 34, total: 117, unsure: 1, notFound: 2, dateLabel: '28.11.2026' }).endsWith(NOTE));
  assert.ok(NOTE.includes('Automatisch erstellt vom FundraisingKnecht'));
});

/**
 * A pretend WhatsApp: screens follow from the actions (clicks, keys, clipboard).
 * Window at (100, 50), 1000×800 screen px; pictures for Claude are sent at half size.
 */
function fakeWorld({ startView = 'chat_list_only', title = null, leaderImages = true, menuHasCopy = true } = {}) {
  const w = { view: startView, title, actions: [], clipboard: { image: null, text: '' }, sent: [], captionText: '' };
  const S = (x, y) => ({ x: (x - 100) / 2, y: (y - 50) / 2 }); // screen -> picture coordinates
  w.desktop = {
    foreground: async () => 777,
    find: async () => [{ hwnd: 1, process: 'chrome', title: 'WhatsApp', minimized: false }, { hwnd: 42, process: 'WhatsApp', title: 'WhatsApp', minimized: true }],
    activate: async (hwnd) => { w.actions.push(`activate ${hwnd}`); return true; },
    rect: async () => ({ x: 100, y: 50, w: 1000, h: 800 }),
    capture: async () => Buffer.from(`${w.view}|${w.title}|${w.actions.length}`),
    click: async (x, y, o = {}) => {
      w.actions.push(`${o.right ? 'right' : 'click'} ${Math.round(x)},${Math.round(y)}`);
      if (w.view === 'chat_list_only' && Math.round(x) === 300 && Math.round(y) === 250) { w.view = 'chat'; w.title = 'Team Wien'; }
      else if (o.right && w.view === 'chat') w.view = 'context_menu';
      else if (w.view === 'context_menu' && Math.round(y) === 520) { w.clipboard.image = Buffer.alloc(9000, 1); w.view = 'chat'; }
      else if (w.view === 'chat' && Math.round(y) === 500 && !o.right) w.view = 'image_viewer';
    },
    wheel: async (x, y, n) => { w.actions.push(`wheel ${n}`); },
    keys: async (k) => {
      w.actions.push(`keys ${k}`);
      if (k === 'escape') w.view = w.view === 'media_preview' || w.view === 'image_viewer' || w.view === 'context_menu' ? 'chat' : w.view;
      if (k === 'ctrl+v' && w.view === 'chat' && w.clipboard.image) w.view = 'media_preview';
      else if (k === 'ctrl+v' && w.view === 'media_preview') w.captionText = w.clipboard.text;
      if (k === 'enter' && w.view === 'media_preview') { w.sent.push({ caption: w.captionText }); w.view = 'chat'; }
    },
  };
  w.look = async () => ({
    view: w.view,
    open_chat_title: w.view === 'chat_list_only' ? null : w.title,
    target_in_chat_list: S(300, 250),
    search_box: S(300, 120),
    message_input: w.view === 'chat' ? S(700, 800) : null,
    chat_area: w.view === 'chat' ? { x0: S(400, 0).x, y0: S(0, 120).y, x1: S(1100, 0).x, y1: S(0, 760).y } : null,
    copy_menu_item: w.view === 'context_menu' && menuHasCopy ? S(640, 520) : null,
    caption_input: w.view === 'media_preview' ? S(700, 700) : null,
    viewer_image: w.view === 'image_viewer' ? { x0: S(400, 0).x, y0: S(0, 100).y, x1: S(800, 0).x, y1: S(0, 840).y } : null,
    scroll_to_bottom_button: null,
    images: w.view === 'chat' && leaderImages ? [
      { sender: 'Teamleiter', time: '09:10', date_label: 'Gestern', is_map: true, center: S(600, 300) },
      { sender: 'Teamleiter', time: '09:48', date_label: 'Heute', is_map: true, center: S(600, 500) },
      { sender: 'Anna', time: '09:50', date_label: 'Heute', is_map: false, center: S(600, 650) },
    ] : [],
  });
  w.clip = {
    readImagePng: () => w.clipboard.image,
    writeImagePng: (b) => { w.clipboard.image = b; },
    writeText: (t) => { w.clipboard.text = t; },
    clear: () => { w.clipboard.image = null; w.clipboard.text = ''; },
  };
  w.make = (cfg = {}) => new WhatsApp({
    desktop: w.desktop, look: w.look, clipboard: w.clip,
    shrink: () => ({ base64: '', width: 500, height: 400, scale: 0.5 }),
    crop: (png, box) => Buffer.from(`crop ${box.x},${box.y},${box.w},${box.h}`),
    sleep: async () => {}, group: cfg.group || 'Team Wien', leader: cfg.leader || 'Teamleiter',
  });
  return w;
}

test('WhatsApp: opens the group, never a browser window, copies today\'s map of the team leader', async () => {
  const w = fakeWorld();
  const wa = w.make();
  const v = await wa.openGroup();
  assert.equal(v.title, 'Team Wien');
  assert.ok(w.actions.includes('activate 42'), 'the WhatsApp app, not the browser tab');
  const maps = wa.leaderMaps(v, (l) => labelIsToday(l, at('10:00')));
  assert.equal(maps.length, 1);
  assert.equal(maps[0].time, '09:48');
  assert.deepEqual(maps[0].center, { x: 600, y: 500 });
  const { png, via } = await wa.copyImage(maps[0].center);
  assert.equal(via, 'Kopieren');
  assert.equal(png.length, 9000);
});

test('WhatsApp: without "Kopieren" the picture is cut out of the viewer', async () => {
  const w = fakeWorld({ startView: 'chat', title: 'Team Wien', menuHasCopy: false });
  const wa = w.make();
  await wa.openGroup();
  const { png, via } = await wa.copyImage({ x: 600, y: 500 });
  assert.equal(via, 'Bildbetrachter');
  assert.equal(String(png), 'crop 300,50,400,740');
  assert.equal(w.view, 'chat');
});

test('WhatsApp: posting checks the group, pastes picture and caption, sends once', async () => {
  const w = fakeWorld({ startView: 'chat', title: 'Team Wien' });
  const r = await w.make().post(Buffer.from('bild'), `Hallo\n\n${NOTE}`);
  assert.deepEqual(r, { sent: true });
  assert.equal(w.sent.length, 1);
  assert.ok(w.sent[0].caption.endsWith(NOTE));
});

test('WhatsApp: a probe run does not touch the chat', async () => {
  const w = fakeWorld({ startView: 'chat', title: 'Team Wien' });
  const r = await w.make().post(Buffer.from('bild'), 'x', { dryRun: true });
  assert.deepEqual(r, { sent: false, dryRun: true });
  assert.equal(w.sent.length, 0);
  assert.ok(!w.actions.some((a) => a.startsWith('keys ctrl+v')));
});

test('WhatsApp: refuses to post into another chat', async () => {
  const w = fakeWorld({ startView: 'chat', title: 'Familie' });
  w.look = ((orig) => async () => ({ ...(await orig()), target_in_chat_list: null, search_box: null }))(w.look);
  await assert.rejects(w.make().post(Buffer.from('bild'), 'x'), /ließ sich nicht öffnen/);
  assert.equal(w.sent.length, 0);
});

test('WhatsApp: reading the chat scrolls back until an earlier day shows up', async () => {
  const w = fakeWorld({ startView: 'chat', title: 'Team Wien' });
  let n = 0;
  const batches = await w.make().readChat({
    read: async () => { n++; return n < 3 ? [{ time: `1${n}:00`, date_label: 'Heute' }] : [{ time: '18:00', date_label: 'Gestern' }, { time: '09:00', date_label: 'Heute' }]; },
    enough: (msgs) => msgs.some((m) => m.date_label && !labelIsToday(m.date_label, at('20:30'))),
  });
  assert.equal(batches.length, 3);
  assert.equal(batches[0][0].time, '18:00', 'oldest first');
  assert.equal(w.actions.filter((a) => a === 'wheel 4').length, 2);
});

function fakeAutomation(world, cfg, rendererResult) {
  const st = { handled: [] };
  const notes = [];
  const probes = [];
  const auto = new Automation({
    getConfig: () => ({ group: 'Team Wien', leader: 'Teamleiter', ...cfg }),
    getState: () => st,
    saveState: () => {},
    makeWhatsApp: () => world.make(cfg),
    askRenderer: async (fn, args) => rendererResult(fn, args),
    transcribe: async () => ({ messages: [{ time: '10:00', date_label: 'Gestern' }], cost: 0.004 }),
    idleState: async () => 'idle',
    notify: (t, b) => notes.push(b),
    saveProbe: (what, png, caption) => { probes.push({ what, caption }); return `C:/Probelauf/${what}.png`; },
    keepClipboard: (fn) => fn(),
  });
  return { auto, st, notes, probes };
}

test('morning job: finds the map, lets the app place it and posts the info picture', async () => {
  const w = fakeWorld();
  const calls = [];
  const { auto, st } = fakeAutomation(w, { enabled: true, mode: 'send' }, (fn, args) => {
    calls.push(fn);
    assert.match(args.dataUrl, /^data:image\/png;base64,/);
    return { ok: true, image: `data:image/jpeg;base64,${Buffer.from('karte').toString('base64')}`, info: { newBuildings: 3, dorms: 1, council: 1, councilMaybe: 5, summary: 'Im Gebiet: 3 Neubauten seit 2011.' } };
  });
  const r = await auto.run('morning', { now: at('10:00') });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, ['morning']);
  assert.equal(w.sent.length, 1);
  assert.ok(w.sent[0].caption.endsWith(NOTE));
  assert.equal(st.morningDone, '2026-11-28');
  assert.ok(st.handled.includes('2026-11-28|09:48|Teamleiter'));
  // the same map is not handled twice
  st.morningDone = null;
  const again = await auto.run('morning', { now: at('10:05') });
  assert.equal(again.found, false);
  assert.equal(w.sent.length, 1);
});

test('morning job in probe mode saves the picture instead of sending', async () => {
  const w = fakeWorld();
  const { auto, probes } = fakeAutomation(w, { enabled: true }, () => ({ ok: true, image: 'data:image/jpeg;base64,AA==', info: {} }));
  await auto.run('morning', { now: at('10:00') });
  assert.equal(w.sent.length, 0);
  assert.equal(probes.length, 1);
  assert.ok(probes[0].caption.endsWith(NOTE));
  assert.match(auto.log.at(-1).text, /Probelauf/);
});

test('evening job: reads, enters and posts the day map; nothing to post without visits', async () => {
  const w = fakeWorld({ startView: 'chat', title: 'Team Wien' });
  const { auto, st } = fakeAutomation(w, { enabled: true, mode: 'send' }, (fn, args) => {
    assert.equal(fn, 'evening');
    assert.equal(args.batches.length, 1);
    return { ok: true, image: 'data:image/jpeg;base64,AA==', info: { today: 34, total: 117, unsure: 0, notFound: 1, dateLabel: '28.11.2026' } };
  });
  await auto.run('evening', { now: at('20:30') });
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].caption, /34 Häuser heute/);
  assert.equal(st.eveningDone, '2026-11-28');

  const w2 = fakeWorld({ startView: 'chat', title: 'Team Wien' });
  const quiet = fakeAutomation(w2, { enabled: true, mode: 'send' }, () => ({ ok: true, info: { today: 0 } }));
  const r = await quiet.auto.run('evening', { now: at('20:30') });
  assert.equal(r.posted, false);
  assert.equal(w2.sent.length, 0);
});

test('without group and team leader nothing runs', async () => {
  const w = fakeWorld();
  const { auto } = fakeAutomation(w, { enabled: true, group: '', leader: '' }, () => ({ ok: true }));
  const r = await auto.run('morning', { now: at('10:00') });
  assert.equal(r.ok, false);
  assert.ok(!w.actions.length, 'WhatsApp was not touched');
});

test('a failing step is logged and reported, nothing is sent', async () => {
  const w = fakeWorld();
  const { auto, notes } = fakeAutomation(w, { enabled: true, mode: 'send' }, () => ({ ok: false, error: 'nicht eingepasst' }));
  const r = await auto.run('morning', { now: at('10:00') });
  assert.equal(r.ok, false);
  assert.equal(w.sent.length, 0);
  assert.match(auto.log.at(-1).text, /nicht eingepasst/);
  assert.match(notes.at(-1), /nicht eingepasst/); // the user is told that the map needs a hand
});

test('the scheduler waits while someone works at the PC or the screen is locked', async () => {
  const w = fakeWorld();
  const { auto } = fakeAutomation(w, { enabled: true }, () => ({ ok: true, info: {} }));
  let ran = 0;
  auto.run = async () => { ran++; };
  auto.d.idleState = async () => 'locked';
  await auto.tick(at('10:00'));
  auto.d.idleState = async () => 'active';
  await auto.tick(at('10:01'));
  assert.equal(ran, 0);
  auto.d.idleState = async () => 'idle';
  await auto.tick(at('10:02'));
  assert.equal(ran, 1);
});

test('evening job: a failure is counted, so the scheduler does not retry without end', async () => {
  const w = fakeWorld();
  const { auto, st, notes } = fakeAutomation(w, { enabled: true }, () => ({ ok: false, error: 'Eintragen fehlgeschlagen.' }));
  for (let i = 1; i <= EVENING_TRIES; i++) {
    const r = await auto.run('evening', { now: at('20:30') });
    assert.equal(r.ok, false);
    assert.equal(st.eveningTries.n, i);
  }
  assert.equal(st.eveningDone, undefined);
  assert.match(notes.at(-1), /gebe ich auf/);
  assert.equal(dueJob(at('21:00'), cleanConfig({ enabled: true }), st), null);
});

test('morning job: a map that is already in the app ends the morning looks for today', async () => {
  const w = fakeWorld();
  const { auto, st } = fakeAutomation(w, { enabled: true }, () => ({ ok: true, duplicate: true }));
  const r = await auto.run('morning', { now: at('10:00') });
  assert.equal(r.duplicate, true);
  assert.equal(st.morningDone, '2026-11-28');
  assert.equal(w.sent.length, 0);
});

test('the picture for Claude is sent with its real type (JPEG after shrinking)', async () => {
  const w = fakeWorld();
  const seen = [];
  const wa = w.make({});
  wa.shrink = () => ({ mediaType: 'image/jpeg', base64: '', width: 500, height: 400, scale: 0.5 });
  const look = wa.look;
  wa.look = async (image) => { seen.push(image.mediaType); return look(image); };
  await wa.activate();
  await wa.see();
  assert.deepEqual(seen, ['image/jpeg']);
});
