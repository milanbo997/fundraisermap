// The guard for the public repository (tools/check-commit.cjs) refuses what it must and lets normal work through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { check } = createRequire(import.meta.url)('../../tools/check-commit.cjs');

const fake = (...parts) => parts.join(''); // keeps this file itself free of key-like text

test('normal work passes', () => {
  assert.deepEqual(check({ files: ['web/server/app.mjs', 'docs/web/SPEC.md', 'web/public/icon.png'], added: 'const a = 1;' }), []);
  assert.deepEqual(check({ files: ['src/main/store.cjs', 'test/store.test.mjs'] }), [], 'desktop work on its own tests');
  assert.deepEqual(check({ files: ['web/site/bilder/tageskarte.webp', 'web/site/logo.svg'] }), [], 'pictures of the website');
});

test('private files are refused', () => {
  for (const f of ['Dorvomap-Sicherung-2026-12-16.json', 'golden/erwartung.json', 'web/.env', 'web/.env.local', 'data.json', 'karte.jpg', 'docs/web/chat.png', 'web/site/chat.png'])
    assert.equal(check({ files: [f] }).length, 1, f);
  assert.deepEqual(check({ files: ['web/.env.example'] }), []);
});

test('keys, tokens and phone numbers are refused', () => {
  const samples = [
    fake('sk-', 'ant-', 'api03-', 'a'.repeat(30)),
    fake('sb_', 'secret_', 'b'.repeat(20)),
    fake('eyJ', 'c'.repeat(20), '.eyJ', 'd'.repeat(20), '.', 'e'.repeat(20)),
    fake('-----BEGIN ', 'PRIVATE KEY-----'),
    fake('+43 ', '660 ', '1234567'),
  ];
  for (const s of samples) assert.equal(check({ files: ['web/x.mjs'], added: `+const k = "${s}";` }).length, 1, s.slice(0, 8));
});

test('web changes never come together with the reference tests', () => {
  assert.equal(check({ files: ['web/server/app.mjs', 'test/addresses.test.mjs'] }).length, 1);
  assert.equal(check({ files: ['web/server/app.mjs'], removed: ['test/fixtures/alsergrund-messages.json'] }).length, 1);
  assert.equal(check({ files: ['web/server/app.mjs', 'test/golden/run.cjs'] }).length, 1);
  assert.deepEqual(check({ files: ['web/server/app.mjs', 'web/test/app.test.mjs'] }), []);
});
