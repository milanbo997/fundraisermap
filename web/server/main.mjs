// Start of the web app:  node web/server/main.mjs
// Configuration comes from the environment (see web/.env.example); nothing secret is in the repository.
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.mjs';
import { createAuth } from './auth.mjs';
import { claudeReader } from './reader.mjs';
import { createRuns } from './runs.mjs';
import { createTeams } from './teams.mjs';

const env = process.env;
const dataDir = path.resolve(env.DORVOMAP_DATA || './daten');
fs.mkdirSync(dataDir, { recursive: true });
const log = (line) => console.log(new Date().toISOString(), line); // errors and times only – never addresses, names or messages

// teams.json in the data folder: [{ "id": "team-wien", "name": "Team Wien", "emails": ["…"] }]
const teamList = JSON.parse(fs.readFileSync(path.join(dataDir, 'teams.json'), 'utf8'));
const local = env.DORVOMAP_LOCAL === '1'; // on the own computer: the code is shown in the log instead of sent
if (!local) throw new Error('Der Versand der Anmelde-Codes per E-Mail ist noch nicht eingerichtet (kommt mit dem Server-Betrieb). Zum Ausprobieren am eigenen Rechner DORVOMAP_LOCAL=1 setzen.');

const auth = createAuth({ dir: dataDir, teams: teamList, sendCode: async (email, code) => log(`Anmelde-Code (nur lokal sichtbar): ${code}`) });
const teams = createTeams({ dir: dataDir, onLog: log });
const runs = createRuns({ dir: dataDir, teams, reader: claudeReader({ apiKey: env.ANTHROPIC_API_KEY, model: env.DORVOMAP_MODEL }), onLog: log });
runs.sweep(); // at every start and every quarter of an hour: no screenshot outlives 24 hours
runs.resume();
setInterval(() => runs.sweep(), 900_000).unref();

const port = Number(env.PORT || 8080);
createApp({ auth, runs, teams, dataDir, secure: !local, onLog: log }).listen(port, local ? '127.0.0.1' : '0.0.0.0', () => log(`Dorvomap läuft auf Port ${port}`));
