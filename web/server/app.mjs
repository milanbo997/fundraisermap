// The web server: the phone's pages, sign-in, and the runs. Everything a signed-in person can reach
// is limited to their own team here (the phone never talks to the data directly).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_BYTES } from './images.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const FONTS = path.join(PUBLIC, '..', '..', 'src', 'renderer', 'fonts');
const MIME = { html: 'text/html; charset=utf-8', mjs: 'text/javascript', js: 'text/javascript', css: 'text/css', png: 'image/png', svg: 'image/svg+xml', json: 'application/json', woff2: 'font/woff2', webmanifest: 'application/manifest+json' };
const COOKIE = 'dorvomap';
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(new Date());

async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, `Das Bild ist zu groß (erlaubt sind ${Math.round(MAX_BYTES / 1024 / 1024)} MB).`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
const json = async (req) => { try { return JSON.parse((await body(req, 20_000)).toString('utf8') || '{}'); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Ungültige Anfrage'); } };

/**
 * @param {object} o  auth (auth.mjs), runs (runs.mjs), teams (teams.mjs), dataDir, secure (cookie only over https)
 */
export function createApp({ auth, runs, teams, dataDir, secure = true, onLog = () => {} }) {
  const send = (res, status, data, type = MIME.json, extra = {}) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(type === MIME.json ? JSON.stringify(data) : String(data));
    res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...extra });
    res.end(buf);
  };
  const tokenOf = (req) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === COOKIE)?.[1] || null;
  const setCookie = (token, maxAge) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  function staticFile(res, rel) {
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
    send(res, 200, fs.readFileSync(file), MIME[path.extname(file).slice(1)] || 'application/octet-stream');
    return true;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const method = req.method;

    // changes only from our own pages (the cookie is SameSite=Lax; this closes the rest)
    if (method !== 'GET' && method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Anfrage von fremder Seite');
    }

    // for the uptime check: the server answers (nothing about its data)
    if (parts[0] === 'api' && parts[1] === 'gesund' && method === 'GET') return send(res, 200, { ok: true });

    if (parts[0] !== 'api') {
      if (method !== 'GET') throw new HttpError(405, 'Nicht erlaubt');
      if (parts[0] === 'lauf' || !parts.length) return staticFile(res, 'index.html');
      // the desktop app's fonts, not copied
      if (parts[0] === 'schrift' && /^[\w-]+\.woff2$/.test(parts[1] || '')) {
        const f = path.join(FONTS, parts[1]);
        if (fs.existsSync(f)) return send(res, 200, fs.readFileSync(f), MIME.woff2, { 'Cache-Control': 'public, max-age=31536000, immutable' });
      }
      if (staticFile(res, parts.join('/'))) return;
      throw new HttpError(404, 'Nicht gefunden');
    }

    // ---- sign-in
    if (parts[1] === 'anmelden' && method === 'POST') {
      const { email, code } = await json(req);
      if (parts[2] === 'code') {
        const s = auth.verifyCode(email, code);
        if (!s) throw new HttpError(401, 'Der Code stimmt nicht oder ist abgelaufen.');
        return send(res, 200, { ok: true, team: s.team.name }, MIME.json, { 'Set-Cookie': setCookie(s.token, 60 * 86400) });
      }
      await auth.requestCode(email);
      return send(res, 200, { ok: true });
    }
    const token = tokenOf(req);
    const team = auth.session(token);
    if (!team) throw new HttpError(401, 'Bitte anmelden.');
    if (parts[1] === 'abmelden' && method === 'POST') {
      auth.signOut(token);
      return send(res, 200, { ok: true }, MIME.json, { 'Set-Cookie': setCookie('', 0) });
    }

    const store = teams.get(team.id).store;

    // ---- start page
    if (parts[1] === 'start' && method === 'GET') {
      const placed = store.data.maps.filter((m) => m.affine);
      const last = [...placed].sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1) || null;
      return send(res, 200, { team: team.name, today: today(), map: last && { date: last.date }, maps: placed.length, visits: store.data.visits.length });
    }

    // ---- runs
    if (parts[1] === 'laeufe') {
      if (parts.length === 2 && method === 'POST') {
        const { date } = await json(req);
        const run = runs.create(team.id, date || today());
        return send(res, 201, runs.view(run));
      }
      const run = runs.get(parts[2] || '', team.id);
      if (!run) throw new HttpError(404, 'Diesen Lauf gibt es nicht.');
      if (parts.length === 3 && method === 'GET') return send(res, 200, runs.view(run));
      if (parts[3] === 'bilder' && method === 'POST') {
        const n = runs.addPicture(run, url.searchParams.get('art') || 'chat', await body(req, MAX_BYTES));
        return send(res, 201, { n });
      }
      if (parts[3] === 'start' && method === 'POST') {
        runs.start(run);
        return send(res, 202, runs.view(run));
      }
      if (parts[3] === 'bild' && method === 'GET') {
        const file = runs.resultFile(run);
        if (!fs.existsSync(file)) throw new HttpError(404, 'Noch kein Bild.');
        return send(res, 200, fs.readFileSync(file), 'image/jpeg', url.searchParams.has('speichern') ? { 'Content-Disposition': `attachment; filename="Dorvomap-${run.date}.jpg"` } : {});
      }
      // the houses of the day that the app is not sure about; one can be taken out again
      if (parts[3] === 'unsicher' && method === 'GET') {
        return send(res, 200, store.data.visits.filter((v) => v.date === run.date && v.status === 'unsicher').map((v) => ({ id: v.id, label: v.label })));
      }
      if (parts[3] === 'unsicher' && parts[4] && method === 'DELETE') {
        // also when the house is gone already (a second tap, or the drawing failed the first time):
        // the picture is drawn again, so that it never shows a house that was taken out
        const v = store.data.visits.find((x) => x.id === parts[4] && x.date === run.date);
        if (v) store.deleteVisits([v.id]);
        await runs.redraw(run);
        return send(res, 200, runs.view(run));
      }
    }
    throw new HttpError(404, 'Nicht gefunden');
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : /^(Ungültig|Höchstens|Unbekannte|Bitte|Der Lauf|Das |Die Datei|Die E-Mail)/.test(err.message || '') ? 400 : 500;
      if (status === 500) onLog(`Fehler bei ${req.method} ${String(req.url).split('?')[0]}: ${err.message}`);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'Etwas ist schiefgegangen. Bitte noch einmal versuchen.' : err.message });
      else res.end();
    });
  });
}
