// Sign-in with a one-time code sent to an invited e-mail address, then a session cookie.
// Who may sign in and which team they belong to comes from the configuration (no self-registration).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const SESSION_DAYS = 60;
const LOCK_FAILS = 10; // wrong codes for one address, over all its codes ...
const LOCK_MS = 3600_000; // ... within an hour: no sign-in for that address until the hour is over
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const norm = (email) => String(email || '').trim().toLowerCase();

/**
 * @param {object} o
 * @param {string} o.dir          where sessions are kept (only hashes of the tokens)
 * @param {Array<{ id, name, emails: string[] }>} o.teams
 * @param {(email: string, code: string) => Promise<void>} o.sendCode  delivers the code (e-mail)
 * @param {() => number} [o.now]
 */
export function createAuth({ dir, teams, sendCode, now = Date.now }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'sessions.json');
  let sessions = {};
  try { sessions = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const save = () => { fs.writeFileSync(`${file}.tmp`, JSON.stringify(sessions)); fs.renameSync(`${file}.tmp`, file); };
  const codes = new Map(); // email -> { hash, until, tries, sentAt }
  const fails = new Map(); // email -> { n, since }
  const locked = (e) => { const f = fails.get(e); if (f && now() - f.since > LOCK_MS) fails.delete(e); return (fails.get(e)?.n || 0) >= LOCK_FAILS; };
  const failed = (e) => { const f = fails.get(e) || { n: 0, since: now() }; f.n++; fails.set(e, f); };
  const teamOf = (email) => teams.find((t) => t.emails.map(norm).includes(norm(email))) || null;

  return {
    teamOf,
    /** Always answers the same way, so that nobody learns which addresses are invited. */
    async requestCode(email) {
      const e = norm(email);
      const last = codes.get(e);
      if (last && now() - last.sentAt < 60_000) return { ok: true }; // at most one code a minute
      if (!teamOf(e) || locked(e)) return { ok: true };
      const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
      codes.set(e, { hash: sha(code), until: now() + CODE_MINUTES * 60_000, tries: 0, sentAt: now() });
      await sendCode(e, code);
      return { ok: true };
    },
    /** @returns {{ token: string, team } | null} */
    verifyCode(email, code) {
      const e = norm(email);
      const c = codes.get(e);
      if (!c || now() > c.until || c.tries >= CODE_TRIES || locked(e)) return null;
      c.tries++;
      const given = Buffer.from(sha(String(code || '').trim()));
      if (!crypto.timingSafeEqual(given, Buffer.from(c.hash))) { failed(e); return null; }
      fails.delete(e);
      codes.delete(e);
      const team = teamOf(e);
      if (!team) return null;
      const token = crypto.randomBytes(32).toString('base64url');
      sessions[sha(token)] = { team: team.id, until: now() + SESSION_DAYS * 86_400_000 };
      save();
      return { token, team };
    },
    /** @returns the team of a session token, or null */
    session(token) {
      const s = token && sessions[sha(token)];
      if (!s || now() > s.until) return null;
      return teams.find((t) => t.id === s.team) || null;
    },
    signOut(token) { if (token && sessions[sha(token)]) { delete sessions[sha(token)]; save(); } },
  };
}
