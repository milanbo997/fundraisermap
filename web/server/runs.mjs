// An evening run: pictures in, picture of the day out. It lives on the server and keeps going when the
// phone's page is frozen or closed; the page only asks for the state (docs/web/ENTSCHEIDUNGEN.md, E-06).
//
// Private material (chat screenshots, what was read from them) exists only while the run needs it:
// the pictures in the run's folder, the messages in memory. Both are gone when the run is finished,
// and a sweeper removes leftovers after 24 hours.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkPicture, MAX_PICTURES } from './images.mjs';

const KEEP_MS = 24 * 3600_000;
const READ_PARALLEL = 4; // a few at a time: twenty at once would run into the API's rate limit
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);

async function inParallel(jobs, n) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => { while (i < jobs.length) await jobs[i++](); }));
}

export function createRuns({ dir, teams, reader, now = Date.now, onLog = () => {} }) {
  const home = path.join(dir, 'runs');
  fs.mkdirSync(home, { recursive: true });
  const file = (id) => path.join(home, `${id}.json`);
  const folder = (id) => path.join(home, id);
  const active = new Map(); // id -> run (while it is worked on, the copy in memory counts)

  const save = (run) => { fs.writeFileSync(`${file(run.id)}.tmp`, JSON.stringify(run)); fs.renameSync(`${file(run.id)}.tmp`, file(run.id)); };
  const load = (id) => {
    if (!/^[a-f0-9]{32}$/.test(id)) return null;
    if (active.has(id)) return active.get(id);
    try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; }
  };
  const dropPictures = (id) => fs.rmSync(folder(id), { recursive: true, force: true });
  const resultFile = (run) => path.join(teams.get(run.team).home, 'bilder', `${run.id}.jpg`);

  function progress(run) {
    const chat = run.items.filter((i) => i.kind === 'chat');
    const read = chat.filter((i) => i.status === 'gelesen' || i.status === 'fehler').length;
    return { step: run.step, read, of: chat.length };
  }

  async function work(run) {
    const team = teams.get(run.team);
    const set = (patch) => { Object.assign(run, patch); save(run); };
    const bytesOf = (item) => fs.readFileSync(path.join(folder(run.id), item.file));
    try {
      set({ status: 'läuft', step: 'start', error: null, startedAt: now() });
      // 1. a new map of the area, if one came along
      const mapItems = run.items.filter((i) => i.kind === 'karte' && i.status === 'wartet');
      // a map that was added but never placed (an earlier try was cut off) would make the renderer take
      // the same picture for a duplicate: it is removed, the picture is placed afresh
      const stale = mapItems.length ? team.store.data.maps.filter((m) => !m.affine) : [];
      if (stale.length) {
        for (const m of stale) team.store.deleteMap(m.id);
        await team.withWindow((w) => w.refresh());
      }
      for (const item of mapItems) {
        set({ step: 'karte' });
        const r = await team.withWindow((w) => w.placeMap({ bytes: bytesOf(item), name: `Karte-${run.date}.${item.file.split('.').pop()}`, type: item.type, lastModified: Date.parse(`${run.date}T08:00:00Z`) }));
        item.status = r.ok ? 'gelesen' : 'fehler';
        item.error = r.ok ? null : `Die Karte ließ sich nicht automatisch einpassen${r.error ? ` (${r.error})` : ''}.`;
        item.seconds = r.seconds;
        save(run);
      }
      // 2. read the chat screenshots (each on its own: one unreadable picture does not stop the others)
      set({ step: 'lesen' });
      const batches = new Map();
      await inParallel(run.items.filter((i) => i.kind === 'chat' && i.status === 'wartet').map((item) => async () => {
        try {
          item.status = 'liest'; save(run);
          const parts = await team.withWindow((w) => w.chatParts({ bytes: bytesOf(item), type: item.type }));
          const read = [];
          for (const part of parts) read.push(await reader.readChat(part));
          batches.set(item.n, read);
          item.status = 'gelesen'; item.error = null;
        } catch (err) {
          item.status = 'fehler'; item.error = String(err.message || err).slice(0, 300);
        }
        save(run);
      }), READ_PARALLEL);
      // 3. enter the houses and draw the picture of the day – the desktop app's own evening report
      set({ step: 'karte-zeichnen' });
      if (!team.store.data.maps.some((m) => m.affine)) throw new Error('Es gibt noch keine eingepasste Gebietskarte. Bitte zuerst den Screenshot des Gebiets hinzufügen.');
      const ordered = [...batches.keys()].sort((a, b) => a - b).flatMap((n) => batches.get(n));
      const res = await team.withWindow((w) => w.evening({ batches: ordered, date: run.date }));
      if (!res?.ok) throw new Error(res?.error || 'Der Abendbericht ist fehlgeschlagen.');
      if (res.image) fs.writeFileSync(resultFile(run), Buffer.from(res.image.split(',')[1], 'base64'));
      const failed = run.items.filter((i) => i.status === 'fehler').length;
      set({ status: 'fertig', step: 'fertig', finishedAt: now(), model: reader.model, result: { image: !!res.image, today: res.info?.today || 0, total: res.info?.total || 0, unsure: res.info?.unsure || 0, notFound: res.info?.notFound || 0, failed } });
      // the screenshots are no longer needed – only one that failed stays for another try
      if (!failed) dropPictures(run.id);
      else for (const i of run.items.filter((x) => x.status === 'gelesen')) fs.rmSync(path.join(folder(run.id), i.file), { force: true });
    } catch (err) {
      onLog(`Lauf ${run.id} fehlgeschlagen im Schritt „${run.step}" (${err.name || 'Fehler'})`); // no free text in the log
      set({ status: 'fehler', error: String(err.message || err).slice(0, 300), finishedAt: now() });
    } finally {
      active.delete(run.id);
    }
  }

  const api = {
    create(teamId, date) {
      if (!isDate(date)) throw new Error('Ungültiges Datum');
      const run = { id: crypto.randomBytes(16).toString('hex'), team: teamId, date, createdAt: now(), status: 'offen', step: 'hochladen', items: [], result: null, error: null };
      fs.mkdirSync(folder(run.id), { recursive: true });
      save(run);
      return run;
    },
    /** @returns the run if it exists and belongs to the team, else null */
    get(id, teamId) {
      const run = load(id);
      return run && run.team === teamId ? run : null;
    },
    view(run) {
      return { id: run.id, date: run.date, status: run.status, error: run.error, result: run.result, progress: progress(run),
        items: run.items.map(({ n, kind, status, error }) => ({ n, kind, status, error })) };
    },
    addPicture(run, kind, bytes) {
      if (run.status !== 'offen') throw new Error('Der Lauf wurde schon gestartet.');
      if (run.items.length >= MAX_PICTURES) throw new Error(`Höchstens ${MAX_PICTURES} Bilder pro Lauf.`);
      if (!['chat', 'karte'].includes(kind)) throw new Error('Unbekannte Bildart');
      const check = checkPicture(bytes);
      if (!check.ok) throw new Error(check.error);
      const n = run.items.length + 1;
      const name = `${n}.${check.ext}`; // named by the server, never by the upload
      fs.writeFileSync(path.join(folder(run.id), name), bytes);
      run.items.push({ n, kind, file: name, type: check.type, status: 'wartet', error: null });
      save(run);
      return n;
    },
    /** Starts the run, or starts it again for the pictures that failed. Asking twice does no harm. */
    start(run) {
      if (active.has(run.id)) return;
      if (run.status === 'fertig' && !run.items.some((i) => i.status === 'fehler')) return;
      if (!run.items.length) throw new Error('Bitte zuerst Bilder auswählen.');
      // What was read lives in memory only until the houses are entered. So a run that did not get
      // that far (interrupted by a restart, or failed) reads everything again; a finished run only
      // the pictures that failed.
      const again = run.status === 'fertig' ? ['fehler', 'liest'] : ['fehler', 'liest', 'gelesen'];
      const there = (i) => fs.existsSync(path.join(folder(run.id), i.file)); // a picture already removed cannot be read again
      for (const i of run.items) if (again.includes(i.status) && !(i.kind === 'karte' && i.status === 'gelesen') && there(i)) i.status = 'wartet';
      active.set(run.id, run);
      work(run);
    },
    /** Draws the picture of the day again (after a visit was removed). */
    async redraw(run) {
      const team = teams.get(run.team);
      const res = await team.withWindow(async (w) => { await w.refresh(); return w.evening({ batches: [], date: run.date }); });
      if (!res?.ok) throw new Error('Das Bild konnte nicht neu gezeichnet werden.');
      if (res?.image) fs.writeFileSync(resultFile(run), Buffer.from(res.image.split(',')[1], 'base64'));
      else fs.rmSync(resultFile(run), { force: true });
      run.result = { ...run.result, image: !!res?.image, today: res?.info?.today || 0, total: res?.info?.total || run.result?.total || 0, unsure: team.store.data.visits.filter((v) => v.date === run.date && v.status === 'unsicher').length };
      save(run);
    },
    resultFile,
    /** After a restart: runs that were under way start again (nothing is entered twice). */
    resume() {
      for (const f of fs.readdirSync(home).filter((x) => x.endsWith('.json'))) {
        const run = load(f.slice(0, -5));
        if (run?.status === 'läuft') { try { api.start(run); } catch { /* pictures gone: stays as it is */ } }
      }
    },
    /** Removes the pictures of runs older than 24 hours, whatever state they are in. */
    sweep() {
      for (const f of fs.readdirSync(home).filter((x) => x.endsWith('.json'))) {
        const run = load(f.slice(0, -5));
        if (!run || active.has(run.id) || now() - run.createdAt <= KEEP_MS) continue;
        dropPictures(run.id);
        // error texts are for the person looking at the run; they are not kept either
        if (run.error || run.items.some((i) => i.error)) { run.error = run.error && 'Fehlgeschlagen.'; for (const i of run.items) if (i.error) i.error = 'Nicht gelesen.'; save(run); }
      }
    },
  };
  return api;
}
