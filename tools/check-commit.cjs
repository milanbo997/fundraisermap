#!/usr/bin/env node
// Guard for a public repository. Refuses a commit that
//   1. adds private files (backups, the golden expectations, .env files, pictures outside the app's own assets),
//   2. adds text that looks like a key, a token or an Austrian mobile number,
//   3. changes the web app (web/) together with the existing tests or test data: those are the reference
//      the web app is measured against, so a web change must never adjust them in the same step.
//
//   node tools/check-commit.cjs            the staged changes (used by .githooks/pre-commit)
//   node tools/check-commit.cjs A..B       every commit in the range (used by CI)
// Exit code 0: fine. 1: refused, with the reasons.
const { execFileSync } = require('node:child_process');

const PICTURE = /\.(png|jpe?g|webp|heic|heif|gif|bmp|tiff?)$/i;
const PICTURES_ALLOWED = [/^build\//, /^src\/renderer\//, /^web\/public\//, /^web\/site\/bilder\//];
const PRIVATE_FILES = [
  [/sicherung[^/]*\.json$/i, 'Sicherungsdatei der App'],
  [/(^|\/)erwartung\.json$/i, 'Erwartungen des festen Testsatzes (bleiben lokal)'],
  [/(^|\/)\.env(\.(?!example$)[^/]*)?$/i, 'Datei mit Zugangsdaten (.env)'],
  [/(^|\/)data\.json$/i, 'Datendatei der App'],
];
const SECRETS = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/, 'Claude-API-Schlüssel'],
  [/sb_secret_[A-Za-z0-9_-]{10,}/, 'geheimer Supabase-Schlüssel'],
  [/eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/, 'Zugangs-Token (JWT)'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'privater Schlüssel'],
  [/gh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub-Token'],
  [/(?:\+43|0043)[\s/-]?6\d{2}[\s/-]?\d{3}[\s/-]?\d{2,}/, 'österreichische Handynummer'],
];
const REFERENCE = [/^test\/[^/]+\.test\.mjs$/, /^test\/fixtures\//, /^test\/golden\//, /^test\/live\//, /^test\/e2e\//];
const isWeb = (f) => f.startsWith('web/');
const isReference = (f) => REFERENCE.some((re) => re.test(f));

/**
 * @param {{ files: string[], removed?: string[], added?: string }} change
 *        files: added or changed paths; removed: deleted paths; added: the added lines of the diff
 * @returns {string[]} reasons to refuse (empty: fine)
 */
function check({ files, removed = [], added = '' }) {
  const out = [];
  for (const f of files) {
    for (const [re, what] of PRIVATE_FILES) if (re.test(f)) out.push(`${f}: ${what} gehört nicht ins öffentliche Repository.`);
    if (PICTURE.test(f) && !PICTURES_ALLOWED.some((re) => re.test(f))) out.push(`${f}: Bilder gehören nur nach build/, src/renderer/, web/public/ oder web/site/bilder/ (keine echten Screenshots ins Repository).`);
  }
  for (const [re, what] of SECRETS) if (re.test(added)) out.push(`Der neue Text enthält etwas, das wie ein(e) ${what} aussieht.`);
  const all = [...files, ...removed];
  const ref = all.filter(isReference);
  if (ref.length && all.some(isWeb)) out.push(`Web-App und bestehende Tests/Testdaten im selben Schritt geändert (${ref.join(', ')}). Die Tests sind der Maßstab: erst mit dem Eigentümer klären, dann getrennt ändern.`);
  return out;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const lines = (s) => s.split('\n').filter(Boolean);
const addedLines = (diff) => diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');

function staged() {
  return {
    files: lines(git('diff', '--cached', '--name-only', '--diff-filter=ACMR')),
    removed: lines(git('diff', '--cached', '--name-only', '--diff-filter=D')),
    added: addedLines(git('diff', '--cached', '-U0', '--diff-filter=ACMR')),
  };
}
function ofCommit(sha) {
  return {
    files: lines(git('show', '--format=', '--name-only', '--diff-filter=ACMR', sha)),
    removed: lines(git('show', '--format=', '--name-only', '--diff-filter=D', sha)),
    added: addedLines(git('show', '--format=', '-U0', '--diff-filter=ACMR', sha)),
  };
}

function main() {
  const range = process.argv[2];
  const jobs = range
    ? lines(git('rev-list', '--no-merges', range)).map((sha) => [sha.slice(0, 7), ofCommit(sha)])
    : [['Commit', staged()]];
  let bad = 0;
  for (const [name, change] of jobs) {
    for (const reason of check(change)) { console.error(`✗ ${name}: ${reason}`); bad++; }
  }
  if (bad) { console.error('\nAbgelehnt. Siehe AGENTS.md, Abschnitt „Grenzen".'); process.exit(1); }
  console.log(`In Ordnung (${jobs.length} geprüft).`);
}

if (require.main === module) main();
module.exports = { check };
