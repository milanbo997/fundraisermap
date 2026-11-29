import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Desktop } = require('../src/main/desktop.cjs');

// Runs on the Windows build machine (GitHub Actions): starts the real PowerShell remote control,
// which compiles the Win32 part, and tries the harmless commands.
test('remote control starts on Windows and answers', { skip: process.platform !== 'win32' }, async () => {
  const d = new Desktop(path.join(os.tmpdir(), `fk-desktop-${process.pid}`));
  try {
    assert.equal(await d.call('ping', {}, 90000), 'pong');
    assert.equal(typeof (await d.foreground()), 'number');
    const wins = await d.find('a');
    assert.ok(Array.isArray(wins));
    for (const w of wins) assert.equal(typeof w.hwnd, 'number');
    // a screen picture may be impossible on a build machine without a desktop; it must not crash the bridge
    const png = await d.capture({ x: 0, y: 0, w: 64, h: 48 }).catch((e) => { console.log('capture:', e.message); return null; });
    if (png) assert.equal(png.subarray(1, 4).toString(), 'PNG');
    await assert.rejects(d.call('bogus'), /unbekannter Befehl/);
    assert.equal(await d.call('ping'), 'pong', 'still alive after an error');
  } finally {
    d.stop();
  }
});

test('remote control explains that it needs Windows', { skip: process.platform === 'win32' }, () => {
  assert.throws(() => new Desktop(os.tmpdir()).start(), /nur unter Windows/);
});
