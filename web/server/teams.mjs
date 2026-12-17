// One team = one folder with its data (the desktop app's own Store: atomic writes, daily copies)
// and, while it is needed, one window (window.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { openWindow } from './window.mjs';
const require = createRequire(import.meta.url);
const { Store } = require('../../src/main/store.cjs');

const IDLE_MS = 5 * 60_000; // the headless browser is closed when nobody used it for a while

export function createTeams({ dir, locate = null, fetchFn = fetch, onLog = () => {}, open = openWindow }) {
  const teams = new Map();
  const get = (id) => {
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error('Ungültiges Team');
    if (teams.has(id)) return teams.get(id);
    const home = path.join(dir, 'teams', id);
    fs.mkdirSync(path.join(home, 'bilder'), { recursive: true });
    const store = new Store(home, null);
    let win = null, timer = null, queue = Promise.resolve();
    const team = {
      id, home, store,
      /** Runs `fn(window)`; one piece of work at a time per team, in the order asked. */
      withWindow(fn) {
        const run = queue.then(async () => {
          clearTimeout(timer);
          // a window that crashed or never opened is replaced, not kept
          if (win) { const w = await win.catch(() => null); if (!w || w.alive?.() === false) { await w?.close().catch(() => {}); win = null; } }
          win ||= open({ store, tilesDir: path.join(dir, 'tiles'), locate, fetchFn, onLog });
          try { return await fn(await win); } finally {
            timer = setTimeout(() => team.close(), IDLE_MS);
            timer.unref?.();
          }
        });
        queue = run.catch(() => {});
        return run;
      },
      async close() {
        clearTimeout(timer);
        const w = win; win = null;
        if (w) await (await w.catch(() => null))?.close().catch(() => {});
      },
    };
    teams.set(id, team);
    return team;
  };
  /**
   * The storage limit: visits, drawings, maps and pictures of the day older than `days` are deleted,
   * for every team that has data on this server. Returns how much was removed (numbers only).
   */
  const prune = (days, now = Date.now()) => {
    const before = new Date(now - days * 86_400_000).toISOString().slice(0, 10);
    const removed = { visits: 0, drawings: 0, maps: 0, pictures: 0 };
    const root = path.join(dir, 'teams');
    for (const id of fs.existsSync(root) ? fs.readdirSync(root) : []) {
      let team;
      try { team = get(id); } catch { continue; }
      const { store } = team;
      const old = (list) => (list || []).filter((x) => x.date && x.date < before);
      const v = old(store.data.visits), d = old(store.data.drawings), m = old(store.data.maps);
      if (v.length) store.deleteVisits(v.map((x) => x.id));
      if (d.length) store.deleteDrawings(d.map((x) => x.id));
      for (const x of m) store.deleteMap(x.id);
      const pics = path.join(team.home, 'bilder');
      for (const f of fs.readdirSync(pics)) if (now - fs.statSync(path.join(pics, f)).mtimeMs > days * 86_400_000) { fs.rmSync(path.join(pics, f)); removed.pictures++; }
      removed.visits += v.length; removed.drawings += d.length; removed.maps += m.length;
      if (v.length || d.length || m.length) team.close(); // the window would still show the old state
    }
    return removed;
  };
  return { get, prune, closeAll: () => Promise.all([...teams.values()].map((t) => t.close())) };
}
