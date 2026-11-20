import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { transcribeScreenshot, describeError, MODEL } = require('../src/main/claude.cjs');

test('transcribeScreenshot sends the image and parses the structured answer', async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body), headers: new Headers(init.headers) });
    const answer = { messages: [{ time: '14:02', sender: 'Anna', is_me: false, text: '29', quote: { sender: 'Anna', is_me: false, text: 'tigerstraße 34' }, date_label: '12.11.2026' }] };
    return new Response(JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: MODEL, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(answer) }],
      usage: { input_tokens: 1500, output_tokens: 80 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const msgs = await transcribeScreenshot('sk-ant-test', { mediaType: 'image/png', base64: 'iVBORw0KGgo=' });
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].quote.text, 'tigerstraße 34');
    assert.equal(msgs[0].date_label, '12.11.2026');
    const req = sent[0];
    assert.match(req.url, /\/v1\/messages/);
    assert.equal(req.body.model, 'claude-opus-5-5');
    assert.equal(req.body.fallbacks, 'default');
    assert.match(req.headers.get('anthropic-beta'), /server-side-fallback-2026-07-01/);
    assert.equal(req.body.output_config.format.type, 'json_schema');
    assert.equal(req.body.messages[0].content[0].type, 'image');
    const auth = req.headers.get('x-api-key') || req.headers.get('authorization');
    assert.match(auth, /sk-ant-test/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('refusals are reported, not parsed', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: 'msg_test', type: 'message', role: 'assistant', model: MODEL, stop_reason: 'refusal', stop_sequence: null,
    stop_details: { type: 'refusal', category: null, explanation: null },
    content: [], usage: { input_tokens: 10, output_tokens: 0 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    await assert.rejects(transcribeScreenshot('k', { mediaType: 'image/png', base64: 'x' }), /abgelehnt/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('API errors get a German explanation', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  try {
    await transcribeScreenshot('bad', { mediaType: 'image/png', base64: 'x' }).then(
      () => assert.fail('should throw'),
      (err) => assert.match(describeError(err), /API-Schlüssel ungültig/),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
