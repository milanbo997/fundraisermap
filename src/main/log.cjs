// A small log file in the app data folder (log.txt, the one before as log.1.txt). It holds errors and
// how long things took, never addresses, names or message texts. "Diagnose exportieren" packs it up.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LIMIT = 512 * 1024; // bytes per file
let file = null;
let size = 0;

/** No user name in the log: the home folder becomes "~". */
function tidy(text) {
  let s = String(text);
  for (const home of new Set([os.homedir(), os.homedir().replace(/\\/g, '/')])) {
    if (home && home.length > 3) s = s.split(home).join('~');
  }
  return s.replace(/sk-ant-[\w-]+/g, 'sk-ant-…').replace(/\s+/g, ' ').slice(0, 1500);
}

function init(dir) {
  file = path.join(dir, 'log.txt');
  try { size = fs.statSync(file).size; } catch { size = 0; }
}

function write(kind, message) {
  if (!file) return;
  try {
    const line = `${new Date().toISOString()} ${kind} ${tidy(message)}\n`;
    if (size + line.length > LIMIT) {
      try { fs.renameSync(file, file.replace(/\.txt$/, '.1.txt')); } catch { fs.rmSync(file, { force: true }); }
      size = 0;
    }
    fs.appendFileSync(file, line);
    size += line.length;
  } catch { /* a log must never stop the app */ }
}

const describe = (err) => (err?.stack ? err.stack.split('\n').slice(0, 6).join(' | ') : String(err?.message || err));

/** The last lines of both files, oldest first. */
function tail(lines = 400) {
  if (!file) return [];
  let text = '';
  for (const f of [file.replace(/\.txt$/, '.1.txt'), file]) {
    try { text += fs.readFileSync(f, 'utf8'); } catch { /* not there yet */ }
  }
  return text.split('\n').filter(Boolean).slice(-lines);
}

module.exports = { init, write, tail, tidy, describe };
