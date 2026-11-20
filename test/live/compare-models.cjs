// Live check (costs a little API credit): reads WhatsApp screenshots with each model and compares the
// resulting addresses with a checked transcription (test/fixtures/*.json).
//
//   ANTHROPIC_API_KEY=… node test/live/compare-models.cjs <fixture.json> <batchIndex:screenshot> … [--models=haiku,sonnet,opus]
//   e.g. node test/live/compare-models.cjs test/fixtures/2026-11-19-messages.json 0:4.png 1:3.png 2:6.png 3:5.png
//
// The fixtures use changed names (Anna, Berta, Teamleiter, …); pass --names=RealName=Anna,OtherName=Berta,…
// so that real names on the screenshots are compared correctly.
const fs = require('node:fs');
const path = require('node:path');
const { transcribeScreenshot } = require('../../src/main/claude.cjs');

const args = process.argv.slice(2);
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const fixture = JSON.parse(fs.readFileSync(args[0], 'utf8'));
const shots = args.slice(1).filter((a) => !a.startsWith('--')).map((a) => {
  const [i, file] = [a.slice(0, a.indexOf(':')), a.slice(a.indexOf(':') + 1)];
  return { batch: Number(i), file };
});
const MODELS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' };
const models = (opt('models') || 'haiku,sonnet,opus').split(',').map((m) => MODELS[m] || m);
const alias = new Map((opt('names') || '').split(',').filter(Boolean).map((p) => p.split('=')));

(async () => {
  const { mergeMessages, resolveVisits } = await import('../../src/core/addresses.mjs');
  const key = (v) => `${v.time} ${String(v.street || '').toLowerCase().replace(/[^a-zäöüß]/g, '')} ${v.number}${v.stiege ? ` St.${v.stiege}` : ''}`;
  const expected = resolveVisits(mergeMessages(shots.map((s) => fixture[s.batch])), { myName: 'Ich' }).map(key);

  for (const model of models) {
    let cost = 0;
    const batches = [];
    const t0 = Date.now();
    for (const s of shots) {
      const ext = path.extname(s.file).slice(1).toLowerCase();
      const mediaType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      try {
        const r = await transcribeScreenshot(process.env.ANTHROPIC_API_KEY, { mediaType, base64: fs.readFileSync(s.file).toString('base64') }, model, { withUsage: true });
        cost += r.cost;
        const rename = (n) => alias.get(String(n).replace(/^~\s*/, '').trim()) || n;
        batches.push(r.messages.map((m) => ({ ...m, sender: rename(m.sender), quote: m.quote && { ...m.quote, sender: rename(m.quote.sender) } })));
      } catch (err) {
        console.log(`  ${model} ${s.file}: FEHLER ${err.message}`);
      }
    }
    const got = resolveVisits(mergeMessages(batches), { myName: 'Ich' }).map(key);
    const missing = expected.filter((k) => !got.includes(k));
    const extra = got.filter((k) => !expected.includes(k));
    const ok = expected.length - missing.length;
    console.log(`${model}: ${ok}/${expected.length} Adressen richtig, ${extra.length} falsch/zusätzlich, ${(cost * 100).toFixed(2)} US-Cent, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    if (missing.length) console.log(`  fehlt:   ${missing.join(' | ')}`);
    if (extra.length) console.log(`  falsch:  ${extra.join(' | ')}`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
