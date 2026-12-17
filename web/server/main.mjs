// Start of the web app:  node web/server/main.mjs
// Configuration comes from the environment (see web/.env.example); nothing secret is in the repository.
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.mjs';
import { createAuth } from './auth.mjs';
import { createLocate } from './locate.mjs';
import { smtpSender } from './mail.mjs';
import { claudeReader } from './reader.mjs';
import { createRuns } from './runs.mjs';
import { createTeams } from './teams.mjs';

const env = process.env;
const dataDir = path.resolve(env.DORVOMAP_DATA || './daten');
fs.mkdirSync(dataDir, { recursive: true });
const log = (line) => console.log(new Date().toISOString(), line); // errors and times only – never addresses, names or messages

// teams.json in the data folder: [{ "id": "team-wien", "name": "Team Wien", "emails": ["…"] }]
const teamList = JSON.parse(fs.readFileSync(path.join(dataDir, 'teams.json'), 'utf8'));
// DORVOMAP_LOCAL=1, on the own computer: the sign-in code is shown in the log instead of sent, no https needed
const local = env.DORVOMAP_LOCAL === '1';
const sendCode = local
  ? async (_email, code) => log(`Anmelde-Code (nur lokal sichtbar): ${code}`)
  : smtpSender({ host: env.SMTP_HOST, port: env.SMTP_PORT || 465, user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM });

const reader = claudeReader({ apiKey: env.ANTHROPIC_API_KEY, model: env.DORVOMAP_MODEL });
const auth = createAuth({ dir: dataDir, teams: teamList, sendCode: async (email, code) => { try { await sendCode(email, code); } catch (err) { log(`E-Mail-Versand fehlgeschlagen (${err.code || err.name})`); throw new Error('Die E-Mail konnte nicht verschickt werden. Bitte später noch einmal versuchen.'); } } });
const teams = createTeams({ dir: dataDir, onLog: log, locate: createLocate({ apiKey: env.ANTHROPIC_API_KEY, model: env.DORVOMAP_MODEL }) });
const runs = createRuns({ dir: dataDir, teams, reader, onLog: log });
runs.sweep(); // at every start and every quarter of an hour: no screenshot outlives 24 hours
runs.resume();
setInterval(() => runs.sweep(), 900_000).unref();
// the storage limit (owner's decision: 90 days), at every start and once a day
const keepDays = Math.max(7, Number(env.DORVOMAP_LOESCHFRIST_TAGE) || 90);
const prune = () => { const r = teams.prune(keepDays); if (r.visits || r.maps || r.pictures || r.drawings) log(`Löschfrist ${keepDays} Tage: ${r.visits} Besuche, ${r.maps} Karten, ${r.drawings} Zeichnungen, ${r.pictures} Bilder entfernt`); };
prune();
setInterval(prune, 86_400_000).unref();

const port = Number(env.PORT || 8080);
const host = env.HOST || (local ? '127.0.0.1' : '0.0.0.0');
const server = createApp({ auth, runs, teams, dataDir, secure: !local, onLog: log });
server.listen(port, host, () => log(`Dorvomap läuft auf ${host}:${port}, Lesemodell ${reader.model}${local ? ', lokaler Modus' : ''}`));

// stop cleanly (update, restart): close the headless browsers, then leave
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { server.close(); await teams.closeAll().catch(() => {}); process.exit(0); });
