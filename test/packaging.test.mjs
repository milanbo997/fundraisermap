// The installer only ships "dependencies". Every package the app loads at runtime must be listed
// there, not in "devDependencies" – otherwise the installed app fails with "Cannot find module".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';

const root = path.join(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(c|m)?js$/.test(e.name) ? [p] : [];
  });
}

test('every package used by the app is a runtime dependency', () => {
  const allowed = new Set([...Object.keys(pkg.dependencies || {}), 'electron', ...builtinModules]);
  const missing = [];
  for (const f of files(path.join(root, 'src'))) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?:require\(\s*|import\s*\(\s*|from\s+)['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:') || spec.startsWith('fm:')) continue;
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (!allowed.has(name)) missing.push(`${path.relative(root, f)}: ${name}`);
    }
  }
  assert.deepEqual(missing, []);
});
