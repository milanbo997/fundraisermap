// Runs requests through the Claude Code program installed on this computer (claude -p) instead of
// the Claude API: no API key needed, it uses the Claude subscription Claude Code is signed in with.
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { z } = require('zod');

// Model choice in the settings -> Claude Code's model names
const ALIAS = { 'claude-haiku-5-5': 'haiku', 'claude-sonnet-5-5': 'sonnet', 'claude-opus-5-5': 'opus' };

class ClaudeCodeError extends Error {}

/** Places where the installers put the program (a desktop app does not always get the shell's PATH). */
function candidates() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(home, '.local', 'bin', 'claude.exe'),
      path.join(local, 'Programs', 'claude', 'claude.exe'),
      // installed with npm: the program itself, so it need not go through cmd.exe and its length limit
      path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
      path.join(appData, 'npm', 'claude.cmd'),
    ];
  }
  return [
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    '/usr/bin/claude',
  ];
}

function onPath() {
  return new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'where' : 'which', ['claude'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      resolve(err ? null : String(out).split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null);
    });
  });
}

let found = null;
/** Full path of the claude program, or null if it is not installed. */
async function findClaude({ fresh = false } = {}) {
  if (found && !fresh && fs.existsSync(found)) return found;
  found = candidates().find((p) => fs.existsSync(p)) || (await onPath());
  return found;
}

/** Runs claude with arguments; resolves { code, stdout, stderr }. */
function run(exe, args, { input = null, timeout = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // use the subscription Claude Code is signed in with, never an API key
    delete env.CLAUDECODE;
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fk-claude-')); // no project files or CLAUDE.md
    const isCmd = /\.cmd$/i.test(exe);
    const child = spawn(isCmd ? `"${exe}"` : exe, isCmd ? args.map(quoteForCmd) : args, { cwd, env, windowsHide: true, shell: isCmd });
    let stdout = '';
    let stderr = '';
    const cleanUp = () => fs.rm(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }, () => {});
    const timer = setTimeout(() => {
      stop(child);
      reject(new ClaudeCodeError('Claude Code hat zu lange nicht geantwortet.'));
    }, timeout);
    // whole characters only: an umlaut may be split over two chunks
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => { clearTimeout(timer); cleanUp(); reject(new ClaudeCodeError(`Claude Code konnte nicht gestartet werden: ${err.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      cleanUp();
      resolve({ code, stdout, stderr });
    });
    child.stdin.on('error', () => {}); // it may exit before reading (e.g. wrong option): its output says why
    if (input != null) child.stdin.end(input); else child.stdin.end();
  });
}

/** Ends the program and what it started (on Windows a .cmd file runs inside cmd.exe, which kill() alone would leave behind). */
function stop(child) {
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    child.kill();
  }
}

const schemaJson = new WeakMap(); // the answer format as text, built once per schema
function jsonSchemaText(schema) {
  if (!schemaJson.has(schema)) {
    const js = z.toJSONSchema(schema);
    delete js.$schema;
    schemaJson.set(schema, JSON.stringify(js));
  }
  return schemaJson.get(schema);
}

// npm installs claude as a .cmd file, which Windows only runs through cmd.exe
function quoteForCmd(a) {
  return `"${String(a).replace(/"/g, '""').replace(/[\r\n]+/g, ' ')}"`;
}

/** Is Claude Code installed and signed in? { ok, version?, path?, error? } */
async function status() {
  const exe = await findClaude({ fresh: true });
  if (!exe) return { ok: false, error: 'Claude Code ist auf diesem Computer nicht installiert.' };
  try {
    const { code, stdout } = await run(exe, ['--version'], { timeout: 20000 });
    if (code !== 0) return { ok: false, path: exe, error: 'Claude Code lässt sich nicht starten.' };
    return { ok: true, path: exe, version: stdout.trim().split(/\s/)[0] };
  } catch (err) {
    return { ok: false, path: exe, error: err.message };
  }
}

/**
 * One request with a picture: Claude Code reads it and answers in the given format.
 * @param schema a zod object; @param image { mediaType, base64 }
 * @returns the parsed answer and its (estimated) cost
 */
async function askWithImage({ system, image, text, schema, model, effort = 'medium' }) {
  const exe = await findClaude();
  if (!exe) throw new ClaudeCodeError('Claude Code ist auf diesem Computer nicht installiert. Siehe Einstellungen → Claude.');
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', // pictures only go in as stream-json
    '--json-schema', jsonSchemaText(schema),
    '--system-prompt', system,
    '--model', ALIAS[model] || 'haiku',
    '--effort', effort,
    '--tools', '',
    '--strict-mcp-config',
    '--no-session-persistence',
  ];
  const message = {
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } },
        { type: 'text', text },
      ],
    },
  };
  const { code, stdout, stderr } = await run(exe, args, { input: `${JSON.stringify(message)}\n` });
  // one JSON event per line; the last one, of type "result", holds the answer
  let out = null;
  for (const line of stdout.split(/\r?\n/)) {
    try { const ev = JSON.parse(line); if (ev?.type === 'result') out = ev; } catch { /* not an event */ }
  }
  // without an answer only the program's own messages explain why (not the chat text it may have echoed)
  if (!out) throw new ClaudeCodeError(explain(stderr || stdout.slice(0, 2000)) || `Claude Code ist mit Fehler ${code} beendet worden.`);
  if (out.is_error || out.subtype !== 'success') throw new ClaudeCodeError(explain(`${out.result || ''} ${stderr}`) || `Claude Code: ${out.result || out.subtype}`);
  const parsed = schema.safeParse(out.structured_output);
  if (!parsed.success) throw new ClaudeCodeError('Antwort von Claude Code konnte nicht gelesen werden.');
  return { data: parsed.data, cost: Number(out.total_cost_usd) || 0 };
}

/** Turns typical messages of Claude Code into a plain German hint. */
function explain(text) {
  const t = String(text || '');
  // the limit first: its message also tells to "/login" with another account
  if (/usage limit|rate limit|limit reached|5-hour|weekly limit|out of (?:extra )?usage/i.test(t)) return 'Das Nutzungslimit deines Claude-Abos ist erreicht – später erneut versuchen.';
  if (/overloaded|529|503|temporarily unavailable/i.test(t)) return 'Claude ist gerade überlastet – in ein paar Minuten erneut versuchen.';
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|fetch failed|connection error/i.test(t)) return 'Keine Verbindung zu Claude – Internet prüfen und erneut versuchen.';
  if (/not logged|please log ?in|run \/login|authenticat|invalid api key|oauth|unauthorized|401/i.test(t)) return 'Claude Code ist nicht angemeldet. Einmal „claude“ im Terminal starten und anmelden.';
  if (/unknown option|unrecognized|invalid value/i.test(t)) return 'Diese Claude-Code-Version ist zu alt. Im Terminal „claude update“ ausführen.';
  const line = t.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  return line ? `Claude Code: ${line.slice(0, 200)}` : '';
}

module.exports = { askWithImage, status, findClaude, ClaudeCodeError };
