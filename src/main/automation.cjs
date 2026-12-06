// Runs the daily work in WhatsApp Desktop on its own:
//   morning: as soon as the team leader posts his map, the app answers with the area info picture;
//   evening: it reads the day's messages from the group, enters the houses and posts the day map.
// Every automatic post says that it was made automatically by FundraisingKnecht.

const NOTE = '🤖 Automatisch erstellt vom FundraisingKnecht';

const DEFAULTS = {
  enabled: false,
  mode: 'probe', // 'probe' = do everything except posting (picture is saved instead), 'send' = post
  group: '', // name of the WhatsApp group, entered in the settings
  leader: '', // name of the team leader as shown in WhatsApp
  morning: true,
  morningFrom: '07:00',
  morningTo: '13:00',
  interval: 5, // minutes between looks for the map
  evening: true,
  eveningAt: '20:30',
  maximize: true,
  idleSeconds: 60, // only take over mouse and keyboard if nobody used the PC for this long ...
  forceAfterMinutes: 20, // ... or after waiting this long (with a warning beforehand)
};

// A failed evening report is tried again a few times (each try reads the chat with Claude and costs money).
const EVENING_TRIES = 3;
const EVENING_RETRY_MINUTES = 10;

const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const minutesOf = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };

function cleanConfig(c = {}) {
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (c[k] !== undefined) out[k] = c[k];
  out.enabled = !!out.enabled;
  out.mode = out.mode === 'send' ? 'send' : 'probe';
  out.morning = !!out.morning;
  out.evening = !!out.evening;
  out.maximize = !!out.maximize;
  out.group = String(out.group || '').trim();
  out.leader = String(out.leader || '').trim();
  for (const k of ['morningFrom', 'morningTo', 'eveningAt']) if (!/^\d{1,2}:\d{2}$/.test(out[k])) out[k] = DEFAULTS[k];
  out.interval = Math.min(60, Math.max(2, Number(out.interval) || DEFAULTS.interval));
  out.idleSeconds = Math.min(600, Math.max(0, Number(out.idleSeconds) || 0));
  out.forceAfterMinutes = Math.min(240, Math.max(1, Number(out.forceAfterMinutes) || DEFAULTS.forceAfterMinutes));
  return out;
}

/**
 * Which job is due now?
 * `st` = { morningDone, eveningDone, lastMorningLook, eveningTries: { date, n, at } } (dates YYYY-MM-DD, times ms).
 */
function dueJob(now, cfg, st) {
  if (!cfg.enabled) return null;
  const today = localDate(now);
  const min = now.getHours() * 60 + now.getMinutes();
  const tries = st.eveningTries?.date === today ? st.eveningTries : { n: 0, at: 0 };
  const eveningOpen = st.eveningDone !== today && tries.n < EVENING_TRIES && now - tries.at >= EVENING_RETRY_MINUTES * 60000;
  if (cfg.evening && eveningOpen && min >= minutesOf(cfg.eveningAt) && min < minutesOf(cfg.eveningAt) + 180) return 'evening';
  if (cfg.morning && st.morningDone !== today && min >= minutesOf(cfg.morningFrom) && min < minutesOf(cfg.morningTo)
    && (!st.lastMorningLook || now - st.lastMorningLook >= cfg.interval * 60000)) return 'morning';
  return null;
}

/** "Heute", "Gestern", "12.11.2026", "Montag" -> is it today? null = unknown (treated as today). */
function labelIsToday(label, now = new Date()) {
  if (!label) return true;
  const l = String(label).trim().toLowerCase();
  if (l === 'heute' || l === 'today') return true;
  const m = l.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return y === now.getFullYear() && Number(m[2]) === now.getMonth() + 1 && Number(m[1]) === now.getDate();
  }
  return false; // "Gestern", a weekday, ...
}

/** `info.summary` is the sentence about the area written by the app window (core/summary.mjs). */
function morningCaption(info) {
  return `Gebietsinfos für heute 📍\n${info.summary}\n\n${NOTE}`;
}

function eveningCaption(info) {
  const lines = [`Stand ${info.dateLabel}: ${info.today} Häuser heute eingetragen${info.total ? ` (${info.total} im Gebiet insgesamt)` : ''}.`];
  if (info.unsure) lines.push(`${info.unsure} Adresse(n) waren unsicher und sind trotzdem eingetragen.`);
  if (info.notFound) lines.push(`${info.notFound} Meldung(en) konnte ich keiner Adresse zuordnen – bitte selbst eintragen.`);
  return `${lines.join('\n')}\n\n${NOTE}`;
}

class Automation {
  /**
   * @param deps.getConfig/saveConfig    settings.auto
   * @param deps.getState/saveState      { morningDone, eveningDone, handled: [] }
   * @param deps.makeWhatsApp(cfg)       -> WhatsApp (whatsapp.cjs)
   * @param deps.askRenderer(fn, args)   runs a step in the app window (georeferencing, drawing)
   * @param deps.transcribe(png)         -> messages of one chat picture
   * @param deps.idleState(seconds)      'active' | 'idle' | 'locked' | 'unknown'
   * @param deps.notify(title, body)
   * @param deps.saveProbe(name, png, caption) -> file path (probe mode)
   * @param deps.keepClipboard           async (fn) => runs fn and restores the clipboard afterwards
   * @param deps.onChange()              status changed (for the window)
   */
  constructor(deps) {
    this.d = deps;
    this.log = [];
    this.running = null;
    this.waitingSince = null;
    this.timer = null;
  }

  status() {
    return { config: cleanConfig(this.d.getConfig()), running: this.running, log: this.log.slice(-40), state: this.d.getState(), platformOk: process.platform === 'win32' };
  }

  addLog(text, level = 'info') {
    const entry = { at: new Date().toISOString(), text, level };
    this.log.push(entry);
    if (this.log.length > 200) this.log.shift();
    this.d.appendLog?.(entry);
    this.d.onChange?.();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((e) => this.addLog(`Fehler im Zeitplan: ${e.message}`, 'bad')), 60000);
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  async tick(now = new Date()) {
    if (this.running) return;
    const cfg = cleanConfig(this.d.getConfig());
    const job = dueJob(now, cfg, this.d.getState());
    if (!job) { this.waitingSince = null; return; }
    // Do not take over mouse and keyboard while someone is working at the PC.
    const idle = await this.d.idleState(cfg.idleSeconds);
    if (idle === 'locked') {
      if (!this.waitingSince) this.addLog('Bildschirm gesperrt – die Automatik wartet, bis Windows entsperrt ist.', 'warn');
      this.waitingSince = this.waitingSince || now.getTime();
      return;
    }
    if (idle === 'active' && cfg.idleSeconds > 0) {
      this.waitingSince = this.waitingSince || now.getTime();
      if (now.getTime() - this.waitingSince < cfg.forceAfterMinutes * 60000) return;
      this.d.notify('FundraisingKnecht', 'Übernimmt in 15 Sekunden kurz Maus und Tastatur für WhatsApp. Bitte nicht eingreifen.');
      await new Promise((r) => setTimeout(r, 15000));
    }
    this.waitingSince = null;
    await this.run(job, { now });
  }

  /** Runs a job now. Manual starts ignore the time windows. */
  async run(job, { now = new Date(), manual = false } = {}) {
    if (this.running) throw new Error('Die Automatik läuft gerade schon.');
    const cfg = cleanConfig(this.d.getConfig());
    if (!manual && !cfg.enabled) return null;
    if (!cfg.group || !cfg.leader) {
      this.addLog('Bitte unter Einstellungen den Namen der Gruppe und des Teamleiters eintragen.', 'bad');
      return { ok: false, error: 'Gruppe und Teamleiter fehlen.' };
    }
    this.running = job;
    this.d.onChange?.();
    const wa = this.d.makeWhatsApp(cfg, (t) => this.addLog(t));
    try {
      return await this.d.keepClipboard(() => (job === 'morning' ? this.morning(wa, cfg, now, manual) : this.evening(wa, cfg, now)));
    } catch (err) {
      this.addLog(`${job === 'morning' ? 'Morgen' : 'Abend'}: ${err.message}`, 'bad');
      if (job === 'evening') {
        const st = this.d.getState();
        const today = localDate(now);
        const n = (st.eveningTries?.date === today ? st.eveningTries.n : 0) + 1;
        st.eveningTries = { date: today, n, at: now.getTime() };
        this.d.saveState(st);
        const more = !manual && n < EVENING_TRIES ? ` Neuer Versuch in ${EVENING_RETRY_MINUTES} Minuten.` : !manual ? ' Für heute gebe ich auf – bitte von Hand posten.' : '';
        if (more) this.addLog(more.trim(), 'warn');
        this.d.notify('FundraisingKnecht', `Abendbericht fehlgeschlagen: ${err.message}${more}`);
      }
      return { ok: false, error: err.message };
    } finally {
      await wa.restore().catch(() => {});
      this.running = null;
      this.d.onChange?.();
    }
  }

  async morning(wa, cfg, now, manual) {
    const st = this.d.getState();
    st.lastMorningLook = now.getTime();
    this.d.saveState(st);
    const v = await wa.openGroup();
    await wa.toNewest(v);
    const after = await wa.see();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    // without a date separator in view, a map "from later than now" can only be from an earlier day
    const maps = wa.leaderMaps(after, (label) => labelIsToday(label, now))
      .filter((m) => m.date_label || !m.time || minutesOf(m.time) <= nowMin + 2);
    const handled = new Set(st.handled || []);
    const fresh = maps.filter((m) => !handled.has(`${localDate(now)}|${m.time}|${m.sender}`));
    if (!fresh.length) {
      if (manual) this.addLog(`Keine neue Karte von ${cfg.leader} im Chat gefunden.`);
      return { ok: true, found: false };
    }
    const pick = fresh.at(-1);
    const key = `${localDate(now)}|${pick.time}|${pick.sender}`;
    this.addLog(`Karte von ${pick.sender} (${pick.time || '?'}) gefunden – wird übernommen …`);
    const { png, via } = await wa.copyImage(pick.center);
    this.addLog(`Bild übernommen (${via}). Einpassen und Gebietsinfos laden …`);
    // The app window does the rest: place the map, load the area info, draw the info picture.
    const res = await this.d.askRenderer('morning', { dataUrl: `data:image/png;base64,${png.toString('base64')}`, date: localDate(now) });
    st.handled = [...handled, key].slice(-60);
    this.d.saveState(st);
    if (res.duplicate) {
      // someone already put this map into the app (e.g. with "Anreichern"): the reply is theirs to post
      this.addLog('Diese Karte ist schon in der App – für heute ist nichts mehr zu tun.');
      st.morningDone = localDate(now);
      this.d.saveState(st);
      return { ok: true, found: true, duplicate: true };
    }
    if (!res.ok) {
      this.d.notify('FundraisingKnecht', `Die Karte von ${pick.sender} konnte nicht verarbeitet werden: ${res.error || 'unbekannter Fehler'}`);
      throw new Error(res.error || 'Karte konnte nicht verarbeitet werden.');
    }
    const caption = morningCaption(res.info);
    const image = Buffer.from(res.image.split(',')[1], 'base64');
    await this.publish(wa, cfg, image, caption, 'Infokarte');
    st.morningDone = localDate(now);
    this.d.saveState(st);
    return { ok: true, found: true };
  }

  async evening(wa, cfg, now) {
    const today = localDate(now);
    this.addLog('Abend: Nachrichten des Tages werden gelesen …');
    let cost = 0;
    const batches = await wa.readChat({
      read: async (png) => {
        const r = await this.d.transcribe(png);
        cost += r.cost || 0;
        return r.messages;
      },
      // enough when the pictures reach messages from before today
      enough: (msgs) => msgs.some((m) => m.date_label && !labelIsToday(m.date_label, now)),
    });
    this.addLog(`${batches.length} Bildschirmseite(n) gelesen${cost ? ` (ca. ${(cost * 100).toFixed(1)} Cent)` : ''}. Adressen werden eingetragen …`);
    const res = await this.d.askRenderer('evening', { batches, date: today });
    if (!res.ok) throw new Error(res.error || 'Eintragen fehlgeschlagen.');
    const st = this.d.getState();
    if (!res.info.today) {
      this.addLog('Heute wurden keine Häuser gemeldet – kein Abendbericht.');
      st.eveningDone = today;
      this.d.saveState(st);
      return { ok: true, posted: false };
    }
    await this.publish(wa, cfg, Buffer.from(res.image.split(',')[1], 'base64'), eveningCaption(res.info), 'Tageskarte');
    st.eveningDone = today;
    this.d.saveState(st);
    return { ok: true, posted: true };
  }

  async publish(wa, cfg, png, caption, what) {
    if (cfg.mode !== 'send') {
      await wa.post(png, caption, { dryRun: true });
      const file = this.d.saveProbe(what, png, caption);
      this.addLog(`Probelauf: ${what} NICHT gesendet, gespeichert unter ${file}. Zum echten Senden unter Einstellungen „Automatisch senden“ wählen.`, 'ok');
      this.d.notify('FundraisingKnecht – Probelauf', `${what} wäre jetzt gesendet worden (gespeichert unter ${file}).`);
      return;
    }
    await wa.post(png, caption);
    this.addLog(`${what} in „${cfg.group}“ gesendet.`, 'ok');
  }
}

module.exports = { Automation, DEFAULTS, NOTE, EVENING_TRIES, cleanConfig, dueJob, labelIsToday, morningCaption, eveningCaption, localDate };
