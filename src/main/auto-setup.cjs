// Connects the WhatsApp automation (automation.cjs) with Electron: remote control, Claude, clipboard,
// the app window (which places maps and draws pictures), notifications, tray and Windows autostart.
const { ipcMain, clipboard, nativeImage, powerMonitor, Notification, Tray, Menu, app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Desktop } = require('./desktop.cjs');
const { WhatsApp } = require('./whatsapp.cjs');
const { Automation, cleanConfig, localDate } = require('./automation.cjs');
const { lookAtScreen, transcribeScreenshot, describeError } = require('./claude.cjs');

// 32×32 tray icon (red map pin), PNG
const TRAY_ICON = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAzklEQVR4nOVWWw7DIAxj0w5Tdv+zlN5m/epUtSOxHRBC8xcSJHHepPTveChC67J8anfvbaN0Uo8twyqRZw/jzHuIAGuckXMJqMZReZNA1Dii5xVRnEv5nkvOko5qpVqsz4avsIj86gy4C3qBJmB5j9yHCbTGfAS8ame7YXgEzIXhDSJmDtSWU2gQqcPnDDMF7G5X9Lg1ECXhyUNFqJJA5OAuYEk0/xH1AkUA9YqJFh0BTzmbqrlScKDmpdItc0Ygpbu36qwYHoEwWn3dh2EHwjJRX8UqZuoAAAAASUVORK5CYII=';

/** Picture for Claude: at most `maxSide` pixels, JPEG (small upload). scale = sent px per screen px. */
function shrink(png, maxSide = 1560) {
  let img = nativeImage.createFromBuffer(png);
  const { width, height } = img.getSize();
  const scale = Math.min(1, maxSide / Math.max(width, height));
  if (scale < 1) img = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
  const size = img.getSize();
  return { mediaType: 'image/jpeg', base64: img.toJPEG(88).toString('base64'), width: size.width, height: size.height, scale: size.width / width };
}

function crop(png, { x, y, w, h }) {
  return nativeImage.createFromBuffer(png).crop({ x, y, width: w, height: h }).toPNG();
}

const clipboardAdapter = {
  readImagePng: () => { const i = clipboard.readImage(); return i.isEmpty() ? null : i.toPNG(); },
  writeImagePng: (buf) => clipboard.writeImage(nativeImage.createFromBuffer(buf)),
  writeText: (s) => clipboard.writeText(s),
  clear: () => clipboard.clear(),
};

/** Runs fn and puts back what was in the clipboard before (text or picture). */
async function keepClipboard(fn) {
  const text = clipboard.readText();
  const image = clipboard.readImage();
  try {
    return await fn();
  } finally {
    if (!image.isEmpty()) clipboard.writeImage(image);
    else if (text) clipboard.writeText(text);
    else clipboard.clear();
  }
}

const SUPPORTED = process.platform === 'win32';

function setupAutomation({ store, getWin, onQuitRequest }) {
  const userData = app.getPath('userData');
  let desktop = null;
  const getDesktop = () => (desktop ||= new Desktop(userData));
  const apiKey = () => {
    const k = store.getApiKey();
    if (!k) throw new Error('Kein Claude-API-Schlüssel eingetragen (Einstellungen).');
    return k;
  };

  // ---- asking the app window to do a step (place the map, draw the picture)
  let seq = 0;
  const pending = new Map();
  ipcMain.on('auto:result', (_e, { id, ok, result, error }) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    if (ok) p.resolve(result); else p.reject(new Error(error));
  });
  const askRenderer = (fn, args, timeoutMs = 10 * 60000) => new Promise((resolve, reject) => {
    const win = getWin();
    if (!win || win.isDestroyed()) { reject(new Error('Das App-Fenster ist nicht offen.')); return; }
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Die App hat nicht rechtzeitig geantwortet.')); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('auto:call', { id, fn, args });
  });

  const logFile = path.join(userData, 'automatik.log');
  const automation = new Automation({
    getConfig: () => store.data.settings.auto || {},
    getState: () => (store.data.autoState ||= { handled: [] }),
    saveState: () => store.save(),
    makeWhatsApp: (cfg, log) => new WhatsApp({
      desktop: getDesktop(),
      look: async (image) => (await lookAtScreen(apiKey(), image, { group: cfg.group, leader: cfg.leader }, store.data.settings.model)).state,
      clipboard: clipboardAdapter,
      shrink,
      crop,
      log,
      group: cfg.group,
      leader: cfg.leader,
      maximize: cfg.maximize,
    }),
    askRenderer,
    transcribe: async (png) => {
      const img = shrink(png, 1560);
      try {
        return await transcribeScreenshot(apiKey(), { mediaType: img.mediaType, base64: img.base64 }, store.data.settings.model, { withUsage: true });
      } catch (err) { throw new Error(describeError(err)); }
    },
    idleState: async (s) => { try { return powerMonitor.getSystemIdleState(Math.max(1, s)); } catch { return 'unknown'; } },
    notify: (title, body) => { try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch { /* no notifications */ } },
    saveProbe: (what, image, caption) => {
      const dir = path.join(userData, 'Probelauf');
      fs.mkdirSync(dir, { recursive: true });
      const base = path.join(dir, `${localDate(new Date())}-${what}`);
      const file = `${base}.${image[0] === 0xff && image[1] === 0xd8 ? 'jpg' : 'png'}`;
      fs.writeFileSync(file, image);
      fs.writeFileSync(`${base}.txt`, caption, 'utf8');
      return file;
    },
    keepClipboard,
    appendLog: (e) => { try { fs.appendFileSync(logFile, `${e.at} [${e.level}] ${e.text}\n`, 'utf8'); } catch { /* disk full etc. */ } },
    onChange: () => {
      const win = getWin();
      if (win && !win.isDestroyed()) win.webContents.send('auto:status', status());
      refreshTray();
    },
  });

  // ---- tray: with the automation on, closing the window keeps the app running
  let tray = null;
  function refreshTray() {
    if (!SUPPORTED) return;
    const cfg = cleanConfig(store.data.settings.auto);
    if (!cfg.enabled) { if (tray) { tray.destroy(); tray = null; } return; }
    if (!tray) {
      tray = new Tray(nativeImage.createFromDataURL(`data:image/png;base64,${TRAY_ICON}`));
      tray.on('click', () => { const w = getWin(); if (w) { w.show(); w.focus(); } });
    }
    tray.setToolTip(`FundraisingKnecht – Automatik ${automation.running ? 'arbeitet gerade' : cfg.mode === 'send' ? 'an' : 'im Probelauf'}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Öffnen', click: () => { const w = getWin(); if (w) { w.show(); w.focus(); } } },
      { label: 'Jetzt nach der Karte schauen', click: () => automation.run('morning', { manual: true }).catch(() => {}) },
      { label: 'Abendbericht jetzt', click: () => automation.run('evening', { manual: true }).catch(() => {}) },
      { type: 'separator' },
      { label: 'Beenden', click: onQuitRequest },
    ]));
  }

  /** What the settings page shows: the automation's state plus the Windows autostart switch. */
  function status() {
    return { ...automation.status(), startWithWindows: !!store.data.settings.startWithWindows };
  }

  ipcMain.handle('auto:status', () => status());
  ipcMain.handle('auto:config', (_e, patch) => {
    const cfg = cleanConfig({ ...(store.data.settings.auto || {}), ...(patch || {}) });
    store.setSettings({ auto: cfg });
    if ('startWithWindows' in (patch || {})) {
      store.setSettings({ startWithWindows: !!patch.startWithWindows });
      if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!patch.startWithWindows, args: ['--hidden'] });
    }
    refreshTray();
    return status();
  });
  ipcMain.handle('auto:run', async (_e, job) => {
    if (!['morning', 'evening'].includes(job)) throw new Error('unbekannter Ablauf');
    return automation.run(job, { manual: true });
  });
  /** Test of the remote control without changing anything: open the group and describe the screen. */
  ipcMain.handle('auto:test', async () => {
    const cfg = cleanConfig(store.data.settings.auto);
    if (!cfg.group || !cfg.leader) return { ok: false, text: 'Bitte zuerst Gruppe und Teamleiter eintragen.' };
    const wa = automation.d.makeWhatsApp(cfg, (t) => automation.addLog(t));
    try {
      const v = await wa.openGroup();
      const maps = wa.leaderMaps(v);
      const text = `Test ok: Gruppe „${v.title}“ ist offen, Eingabefeld ${v.input ? 'gefunden' : 'NICHT gefunden'}, ${maps.length} Karte(n) von ${cfg.leader} sichtbar.`;
      automation.addLog(text, 'ok');
      return { ok: true, text };
    } catch (err) {
      automation.addLog(`Test: ${err.message}`, 'bad');
      return { ok: false, text: err.message };
    } finally {
      await wa.restore().catch(() => {});
    }
  });

  // Remote-controlling WhatsApp Desktop works on Windows only (e.g. after importing a Windows backup
  // on a Mac the setting may still say "on": nothing runs, no tray, closing the window quits).
  if (!SUPPORTED) return { automation, keepRunning: () => false, stop: () => {} };
  refreshTray();
  automation.start();
  return {
    automation,
    /** Should closing the window only hide it? */
    keepRunning: () => cleanConfig(store.data.settings.auto).enabled,
    stop: () => { automation.stop(); desktop?.stop(); },
  };
}

module.exports = { setupAutomation };
