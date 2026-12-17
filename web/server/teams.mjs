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
  return { get, closeAll: () => Promise.all([...teams.values()].map((t) => t.close())) };
}
