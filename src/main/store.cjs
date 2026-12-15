// Local storage in the user's app data folder: data.json + screenshots + encrypted API key.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const EMPTY = () => ({ version: 1, settings: { myName: 'Ich', displayMode: 'lines' }, maps: [], visits: [], drawings: [], geocache: {}, streetcache: {} });

class Store {
  constructor(dir, safeStorage) {
    this.dir = dir;
    this.safeStorage = safeStorage;
    this.mapsDir = path.join(dir, 'maps');
    this.file = path.join(dir, 'data.json');
    this.keyFile = path.join(dir, 'apikey.bin');
    fs.mkdirSync(this.mapsDir, { recursive: true });
    this.data = this.load();
  }

  load() {
    if (!fs.existsSync(this.file)) return EMPTY();
    try {
      const data = { ...EMPTY(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
      data.settings = { ...EMPTY().settings, ...data.settings };
      // until 0.6 the area cache also held the council housing polygons; they ship with the app now
      for (const entry of Object.values(data.layercache || {})) delete entry?.data?.councilHousing;
      return data;
    } catch {
      // Keep the damaged file instead of overwriting it with an empty one on the next save.
      const keep = `${this.file}.beschaedigt-${Date.now()}`;
      try { fs.renameSync(this.file, keep); } catch { /* ignore */ }
      this.recovered = keep;
      return EMPTY();
    }
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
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
    if (/^\d{4}-\d{2}-\d{2}$/.test(patch.date || '')) v.date = patch.date;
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
      app: 'FundraisingKnecht',
      version: 1,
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
    if (!['FundraisingKnecht', 'FundraiserMap'].includes(backup?.app)) throw new Error('Das ist keine FundraisingKnecht-Sicherung.');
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

module.exports = { Store };
