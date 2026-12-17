// Fixed test set for the placement: the same maps every time, with the place each one must land on.
//
//   NODE_USE_ENV_PROXY=1 node test/golden/run.cjs <folder> [--record]
//
// <folder> holds the leader's screenshots (file names with the date, as WhatsApp names them) and
// erwartung.json. Both stay on your computer: the screenshots and the places a team worked at do not
// belong into the repository. erwartung.json:
//   { "limitSeconds": 90, "toleranceM": 40,
//     "maps": { "<date>": { "reading": what Claude read (recorded once), "corners": [[lon, lat] x 4] } } }
// --record writes the corners of this run into erwartung.json (look at the result before you trust it).
// Exit code 0: every map was placed, within the tolerance and within the time limit.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const R = 6378137;
const lonLat = ([x, y]) => [(x / R) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)];
const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 110540);

/** The four corners of the cropped map picture on the ground, as [lon, lat]. */
function corners({ affine: [a, b, c, d, e, f], crop: [x0, y0, x1, y1] }) {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => lonLat([a * x + b * y + c, d * x + e * y + f]).map((v) => +v.toFixed(6)));
}

/** Compares one placed map with what is expected. */
function judge(map, expected, seconds, { toleranceM, limitSeconds }) {
  if (!map?.affine) return { ok: false, text: 'nicht eingepasst' };
  const off = Math.max(...corners(map).map((p, i) => metres(p, expected.corners[i])));
  const late = seconds != null && seconds > limitSeconds;
  return {
    ok: off <= toleranceM && !late,
    text: `${Math.round(off)} m daneben${off > toleranceM ? ` (erlaubt ${toleranceM} m)` : ''}, ${seconds ?? '?'} s${late ? ` (erlaubt ${limitSeconds} s)` : ''}`,
  };
}

function main() {
  const args = process.argv.slice(2);
  const record = args.includes('--record');
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir) { console.error('Aufruf: node test/golden/run.cjs <Ordner mit Karten und erwartung.json> [--record]'); process.exit(2); }
  const file = path.join(dir, 'erwartung.json');
  const set = JSON.parse(fs.readFileSync(file, 'utf8'));
  const limits = { toleranceM: set.toleranceM ?? 40, limitSeconds: set.limitSeconds ?? 90 };
  const pics = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f));
  const picOf = (date) => pics.find((f) => f.includes(date));
  const dates = Object.keys(set.maps).filter(picOf).sort();
  const missing = Object.keys(set.maps).filter((d) => !picOf(d));
  if (missing.length) console.log(`Ohne Bild im Ordner (ausgelassen): ${missing.join(', ')}`);
  if (!dates.length) { console.error('Kein Bild zu den Einträgen in erwartung.json gefunden.'); process.exit(2); }

  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fk-golden-'));
  const readings = path.join(out, 'locate.json');
  fs.writeFileSync(readings, JSON.stringify(Object.fromEntries(dates.map((d) => [d, set.maps[d].reading || null]))));
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'e2e', 'harness.cjs'), 'x', out], {
    env: { ...process.env, LOCATE: readings, DROP: dates.map((d) => path.join(dir, picOf(d))).join('|'), WAIT: String(Math.max(300, limits.limitSeconds * 3)) },
    encoding: 'utf8',
    timeout: 45 * 60 * 1000,
  });
  const seconds = Object.fromEntries([...String(run.stdout).matchAll(/^ {3}(\d{4}-\d{2}-\d{2}) \S+ nach (\d+) s/gm)].map((m) => [m[1], Number(m[2])]));
  let maps = [];
  try { maps = JSON.parse(fs.readFileSync(path.join(out, 'maps.json'), 'utf8')); } catch { console.error(run.stderr || run.stdout); }

  let bad = 0;
  for (const d of dates) {
    const map = maps.find((m) => m.date === d);
    if (record) {
      if (map?.affine) set.maps[d].corners = corners(map);
      console.log(`${d}  ${map?.affine ? `aufgenommen (${seconds[d] ?? '?'} s)` : 'nicht eingepasst, nichts aufgenommen'}`);
      continue;
    }
    if (!set.maps[d].corners) { console.log(`${d}  keine Erwartung (erst mit --record aufnehmen)`); bad++; continue; }
    const r = judge(map, set.maps[d], seconds[d], limits);
    if (!r.ok) bad++;
    console.log(`${d}  ${r.ok ? 'gut    ' : 'FEHLER '} ${r.text}`);
  }
  if (record) { fs.writeFileSync(file, `${JSON.stringify(set, null, 1)}\n`); console.log(`Erwartung gespeichert: ${file}`); return; }
  console.log(bad ? `${bad} von ${dates.length} Karten nicht wie erwartet.` : `Alle ${dates.length} Karten wie erwartet.`);
  process.exit(bad ? 1 : 0);
}

if (require.main === module) main();
module.exports = { corners, judge, metres };
