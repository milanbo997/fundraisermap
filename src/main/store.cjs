// Local storage in the user's app data folder:
//   data.json    what the user made: settings, maps, visits, drawn lines (small, written at once)
//   cache.json   what can be fetched again: addresses, street lines, area layers (big, written lazily)
//   backups/     one copy of data.json per day the app ran (the last 14)
//   maps/        the leader's screenshots;  apikey.bin  the encrypted API key
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// The number of the data.json layout. Raise it together with a new step in MIGRATIONS whenever the
// layout changes in a way older code could not read.
const DATA_VERSION = 1;
// MIGRATIONS[n] turns a file of version n into version n + 1 (files without a number count as 1).
const MIGRATIONS = {};

/** Brings saved data up to today's layout, one step at a time. Data of a newer app is refused. */
function migrate(data, target = DATA_VERSION, steps = MIGRATIONS) {
  let v = Number.isInteger(data.version) && data.version > 0 ? data.version : 1;
  if (v > target) throw Object.assign(new Error('newer data'), { newer: v });
  for (; v < target; v++) {
    if (!steps[v]) throw new Error(`no migration from version ${v}`);
    data = steps[v](data);
  }
  data.version = target;
  return data;
}

/** A data file (or a backup of one) as the app needs it: all parts there, today's layout. Throws if it is none. */
function fromFile(raw, needed = ['visits']) {
  if (!raw || needed.some((k) => !Array.isArray(raw[k]))) throw new Error('not a data file');
  const data = { ...EMPTY(), ...migrate(raw) };
  for (const k of ['maps', 'visits', 'drawings']) if (!Array.isArray(data[k])) data[k] = [];
  data.settings = { ...EMPTY().settings, ...data.settings };
  return data;
}

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const EMPTY = () => ({ version: DATA_VERSION, settings: { myName: 'Ich', displayMode: 'lines' }, maps: [], visits: [], drawings: [] });
const CACHES = ['geocache', 'streetcache', 'layercache'];
const CACHE_LIMIT = 25e6; // bytes of cache.json above which the big caches start afresh
const BACKUPS_KEPT = 14;

/** Writes a file so that a crash in between leaves the old one intact. */
function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  // onto the disk before the old file is replaced: after a power cut one of the two is whole
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, text);
    try { fs.fsyncSync(fd); } catch { /* not every drive can */ }
  } finally {
    fs.closeSync(fd);
  }
  // Windows: a virus scanner or backup tool may hold the file for a moment -> try again a few times
  for (let i = 0; i < 5; i++) {
    try { fs.renameSync(tmp, file); return; } catch { wait(60 * (i + 1)); }
  }
  // last resort (not safe against a crash in between, but better than losing the change)
  fs.writeFileSync(file, text);
  fs.rmSync(tmp, { force: true });
}

class Store {
  constructor(dir, safeStorage) {
    this.dir = dir;
    this.safeStorage = safeStorage;
    this.mapsDir = path.join(dir, 'maps');
    this.file = path.join(dir, 'data.json');
    this.keyFile = path.join(dir, 'apikey.bin');
    this.cacheFile = path.join(dir, 'cache.json');
    this.backupDir = path.join(dir, 'backups');
    fs.mkdirSync(this.mapsDir, { recursive: true });
    this.backupToday();
    this.data = this.load();
    this.attachCaches();
  }

  /** Keeps a copy of data.json once per day (before anything is changed today). */
  backupToday() {
    try {
      if (!fs.existsSync(this.file)) return;
      JSON.parse(fs.readFileSync(this.file, 'utf8')); // never keep a damaged file as a backup
      fs.mkdirSync(this.backupDir, { recursive: true });
      const target = path.join(this.backupDir, `data-${new Date().toLocaleDateString('sv-SE')}.json`);
      if (!fs.existsSync(target)) fs.copyFileSync(this.file, target);
      const old = fs.readdirSync(this.backupDir).filter((f) => /^data-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().slice(0, -BACKUPS_KEPT);
      for (const f of old) fs.rmSync(path.join(this.backupDir, f), { force: true });
    } catch { /* a backup must never stop the app from starting */ }
  }

  /** Keeps a copy of data.json before an update is installed (the last 3 of these). */
  backupBefore(tag) {
    try {
      if (!fs.existsSync(this.file)) return null;
      fs.mkdirSync(this.backupDir, { recursive: true });
      const target = path.join(this.backupDir, `vor-update-${String(tag).replace(/[^\w.-]/g, '')}.json`);
      fs.copyFileSync(this.file, target);
      const old = fs.readdirSync(this.backupDir).filter((f) => f.startsWith('vor-update-'))
        .map((f) => ({ f, t: fs.statSync(path.join(this.backupDir, f)).mtimeMs })).sort((a, b) => a.t - b.t).slice(0, -3);
      for (const { f } of old) fs.rmSync(path.join(this.backupDir, f), { force: true });
      return target;
    } catch { return null; }
  }

  /**
   * The caches live in cache.json. `data.geocache` etc. keep working for the rest of the app, but
   * are not written into data.json any more (until 0.9.4 they were: moved over on the first start).
   */
  attachCaches() {
    let cache = {};
    try {
      if (fs.statSync(this.cacheFile).size < CACHE_LIMIT) cache = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
    } catch { /* none yet, too big or damaged: everything in it can be fetched again */ }
    let moved = false;
    for (const k of CACHES) {
      if (this.data[k] && typeof this.data[k] === 'object') { cache[k] = { ...this.data[k], ...cache[k] }; moved = true; }
      delete this.data[k];
      cache[k] ||= {};
      Object.defineProperty(this.data, k, { enumerable: false, configurable: true, get: () => cache[k], set: (v) => { cache[k] = v || {}; } });
    }
    this.cache = cache;
    if (moved) { this.saveCacheNow(); if (fs.existsSync(this.file)) this.save(); }
  }

  /** Writes the caches soon (several changes in a row become one write). */
  saveCache() {
    if (this.cacheTimer) return;
    this.cacheTimer = setTimeout(() => this.saveCacheNow(), 3000);
    this.cacheTimer.unref?.();
  }

  saveCacheNow() {
    clearTimeout(this.cacheTimer);
    this.cacheTimer = null;
    try { writeAtomic(this.cacheFile, JSON.stringify(this.cache)); } catch { /* disk full etc.: only a cache */ }
  }

  load() {
    if (!fs.existsSync(this.file)) return EMPTY();
    // A virus scanner or cloud sync may hold the file for a moment: that is not a damaged file.
    let text = null;
    for (let i = 0; i < 6 && text === null; i++) {
      try { text = fs.readFileSync(this.file, 'utf8'); } catch { wait(250); }
    }
    try {
      if (text === null) throw new Error('unreadable');
      const raw = JSON.parse(text);
      let data;
      try {
        data = fromFile(raw, ['maps', 'visits']);
      } catch (err) {
        if (!err.newer) throw err;
        // Written by a newer app version (e.g. after going back to an old installer): the file is whole,
        // so it is neither renamed nor overwritten. The app shows a message and saves nothing.
        this.newer = err.newer;
        return EMPTY();
      }
      // until 0.6 the area cache also held the council housing polygons; they ship with the app now
      for (const entry of Object.values(data.layercache || {})) delete entry?.data?.councilHousing;
      return data;
    } catch {
      // Keep the damaged file instead of overwriting it with an empty one on the next save.
      const keep = `${this.file}.beschaedigt-${Date.now()}`;
      try { fs.renameSync(this.file, keep); } catch { try { fs.copyFileSync(this.file, keep); } catch { /* ignore */ } }
      this.recovered = keep;
      // go on with the newest daily backup instead of an empty app
      try {
        for (const f of fs.readdirSync(this.backupDir).filter((x) => /^data-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().reverse()) {
          try {
            const data = fromFile(JSON.parse(fs.readFileSync(path.join(this.backupDir, f), 'utf8')));
            this.restoredFrom = f.slice(5, 15);
            // Written down at once: the damaged file has been moved away, so without this the next start
            // would find no data at all if nothing was changed until then.
            try { writeAtomic(this.file, JSON.stringify(data, null, 1)); } catch { /* disk full: the next change tries again */ }
            return data;
          } catch { /* try an older one */ }
        }
      } catch { /* no backups yet */ }
      return EMPTY();
    }
  }

  save() {
    if (this.newer) return; // never overwrite data of a newer app version
    writeAtomic(this.file, JSON.stringify(this.data, null, 1));
  }

  newId() {
    return crypto.randomUUID();
  }

  // --- API key (encrypted with the OS key store via Electron safeStorage)
  hasApiKey() {
    return fs.existsSync(this.keyFile);
  }

  getApiKey() {
    if (!this.hasApiKey()) return null;
    const buf = fs.readFileSync(this.keyFile);
    try {
      return this.safeStorage.isEncryptionAvailable() ? this.safeStorage.decryptString(buf) : buf.toString('utf8');
    } catch {
      // e.g. the data folder was copied from another PC or Windows user: the key cannot be decrypted there
      throw new Error('Der gespeicherte API-Schlüssel lässt sich auf diesem PC nicht lesen. Bitte unter Einstellungen neu eintragen.');
    }
  }

  /** 'code' (Claude Code on this computer) or 'api'; without a choice: the API if a key is saved. */
  claudeVia() {
    const v = this.data.settings.claudeVia;
    return v === 'code' || v === 'api' ? v : this.hasApiKey() ? 'api' : 'code';
  }

  /** What to reach Claude with: the API key, or CLAUDE_CODE when the settings say "über Claude Code".
   *  Throws a plain German message if neither is set up. */
  claudeAuth(CLAUDE_CODE) {
    if (this.claudeVia() === 'code') return CLAUDE_CODE;
    const k = this.getApiKey();
    if (!k) throw new Error('Bitte zuerst unter „Einstellungen“ den Claude-API-Schlüssel eintragen – oder dort „Über Claude Code“ wählen.');
    return k;
  }

  setApiKey(key) {
    const k = String(key || '').trim();
    if (!k) {
      fs.rmSync(this.keyFile, { force: true });
      return;
    }
    const buf = this.safeStorage.isEncryptionAvailable() ? this.safeStorage.encryptString(k) : Buffer.from(k, 'utf8');
    fs.writeFileSync(this.keyFile, buf);
  }

  // --- maps (the team leader's screenshots)
  addMap({ date, bytes, ext, width, height, crop }) {
    const id = this.newId();
    const file = `${id}.${ext}`;
    fs.writeFileSync(path.join(this.mapsDir, file), bytes);
    const map = { id, date, file, width, height, crop, affine: null, rmsMeters: null, opacity: 1, createdAt: new Date().toISOString() };
    this.data.maps.push(map);
    this.save();
    return map;
  }

  updateMap(id, patch) {
    const map = this.data.maps.find((m) => m.id === id);
    if (!map) throw new Error('Karte nicht gefunden');
    if (!patch || typeof patch !== 'object') return map;
    const allowed = ['date', 'crop', 'affine', 'rmsMeters', 'opacity', 'georefMethod', 'hiddenDays'];
    for (const k of allowed) if (k in patch) map[k] = patch[k];
    this.save();
    return map;
  }

  deleteMap(id) {
    const map = this.data.maps.find((m) => m.id === id);
    if (!map) return;
    fs.rmSync(path.join(this.mapsDir, map.file), { force: true });
    this.data.maps = this.data.maps.filter((m) => m.id !== id);
    this.save();
  }

  // --- visits
  addVisits(visits) {
    const key = (v) => `${v.date}|${v.label}`.toLowerCase();
    const existing = new Set(this.data.visits.map(key));
    let added = 0;
    for (const v of visits) {
      if (existing.has(key(v))) continue;
      existing.add(key(v));
      this.data.visits.push({ ...v, id: this.newId() });
      added++;
    }
    this.save();
    return { added, skipped: visits.length - added };
  }

  deleteVisits(ids) {
    const del = new Set(ids);
    this.data.visits = this.data.visits.filter((v) => !del.has(v.id));
    this.save();
  }

  /** Move a visit to another day (late reports) - the only field that may change. */
  updateVisit(id, patch) {
    const v = this.data.visits.find((x) => x.id === id);
    if (!v) throw new Error('Besuch nicht gefunden');
    if (/^\d{4}-\d{2}-\d{2}$/.test(patch.date || '') && patch.date !== v.date) {
      // the same house is already entered for that day: one entry stays, as when entering it twice
      const same = (x) => x !== v && x.date === patch.date && String(x.label).toLowerCase() === String(v.label).toLowerCase();
      const twin = this.data.visits.find(same);
      if (twin) {
        this.data.visits = this.data.visits.filter((x) => x !== v);
        this.save();
        return twin;
      }
      v.date = patch.date;
    }
    this.save();
    return v;
  }

  // --- lines drawn by hand (streets nobody reported, corrections)
  addDrawing({ date, coords, note }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Array.isArray(coords) || coords.length < 2) throw new Error('Ungültige Linie');
    const d = { id: this.newId(), date, coords: coords.map(([lon, lat]) => [Number(lon), Number(lat)]), note: String(note || '') };
    this.data.drawings.push(d);
    this.save();
    return d;
  }

  deleteDrawings(ids) {
    const del = new Set(ids);
    this.data.drawings = this.data.drawings.filter((d) => !del.has(d.id));
    this.save();
  }

  /** Everything except the API key, screenshots embedded as base64. */
  exportBackup() {
    return {
      app: 'Dorvomap',
      version: DATA_VERSION,
      exportedAt: new Date().toISOString(),
      settings: this.data.settings,
      // a map whose picture file is gone is left out instead of failing the whole backup
      maps: this.data.maps.flatMap((m) => {
        try { return [{ ...m, image: fs.readFileSync(path.join(this.mapsDir, m.file)).toString('base64') }]; } catch { return []; }
      }),
      visits: this.data.visits,
      drawings: this.data.drawings,
    };
  }

  importBackup(backup) {
    // Backups from before the rename ("FundraiserMap") are accepted too.
    if (!['Dorvomap', 'FundraisingKnecht', 'FundraiserMap'].includes(backup?.app)) throw new Error('Das ist keine Dorvomap-Sicherung.');
    try {
      backup = migrate({ ...backup });
    } catch (err) {
      throw new Error(err.newer ? 'Diese Sicherung stammt aus einer neueren Version von Dorvomap. Bitte zuerst die App aktualisieren.' : 'Diese Sicherung kann nicht gelesen werden.');
    }
    let maps = 0;
    for (const m of backup.maps || []) {
      if (!m?.id || !m.file || typeof m.image !== 'string' || this.data.maps.some((x) => x.id === m.id)) continue;
      const { image, ...meta } = m;
      fs.writeFileSync(path.join(this.mapsDir, path.basename(meta.file)), Buffer.from(image, 'base64'));
      this.data.maps.push({ ...meta, file: path.basename(meta.file) });
      maps++;
    }
    let drawings = 0;
    for (const d of backup.drawings || []) {
      if (!d?.id || !Array.isArray(d.coords) || this.data.drawings.some((x) => x.id === d.id)) continue;
      this.data.drawings.push(d);
      drawings++;
    }
    // corrections of lifts made on the other computer come along; what was set here stays
    const lifts = backup.settings?.liftOverrides;
    if (lifts && typeof lifts === 'object') {
      const ok = Object.fromEntries(Object.entries(lifts).filter(([, v]) => v === 'ja' || v === 'nein'));
      this.data.settings.liftOverrides = { ...ok, ...this.data.settings.liftOverrides };
    }
    this.save();
    const { added } = this.addVisits((backup.visits || []).filter((v) => v?.date && v.label));
    return { maps, visits: added, drawings };
  }

  setSettings(patch) {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
    return this.data.settings;
  }
}

module.exports = { Store, writeAtomic, migrate, DATA_VERSION };
