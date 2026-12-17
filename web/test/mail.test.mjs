// The sign-in code really leaves by SMTP (against a small stand-in mail server on this computer), and
// the desktop app's map reading loads on a server without Electron.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { smtpSender } from '../server/mail.mjs';
import { desktopLocate, standIn } from '../server/locate.mjs';
import { createRequire } from 'node:module';

// The mail library belongs to the web app's own packages (web/package.json). The automatic check
// installs them; a working copy with only the main folder's packages skips the sending test and says so.
let hasMailer = true;
try { createRequire(import.meta.url).resolve('nodemailer'); } catch { hasMailer = false; }
const needsMailer = { skip: !hasMailer && 'nodemailer ist hier nicht installiert (läuft in der automatischen Prüfung)' };

/** A mail server that accepts one message and keeps what it was told. */
function fakeSmtp() {
  const seen = { lines: [], data: '' };
  const server = net.createServer((sock) => {
    let inData = false, buf = '';
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          seen.data = buf.slice(0, end); buf = buf.slice(end + 5); inData = false;
          sock.write('250 angenommen\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
        seen.lines.push(line);
        const cmd = line.split(' ')[0].toUpperCase();
        if (cmd === 'EHLO') sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (cmd === 'AUTH') sock.write('235 ok\r\n');
        else if (cmd === 'DATA') { inData = true; sock.write('354 los\r\n'); }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, seen, port: server.address().port })));
}

test('the sign-in code is sent by SMTP to the address, with the code in subject and text', needsMailer, async (t) => {
  const { server, seen, port } = await fakeSmtp();
  t.after(() => server.close());
  const send = smtpSender({ host: '127.0.0.1', port, user: 'hallo@example.org', pass: 'geheim', from: 'Dorvomap <hallo@example.org>', insecureLocal: true });
  await send('teamleiter@example.org', '042917');
  assert.ok(seen.lines.some((l) => /^AUTH /i.test(l)), 'signs in at the mail server');
  assert.ok(seen.lines.some((l) => /^RCPT TO:<teamleiter@example\.org>/i.test(l)));
  assert.match(seen.data, /Subject: 042917 ist dein Dorvomap-Code/);
  assert.match(seen.data, /042917/);
  assert.match(seen.data, /10 Minuten/);
});

test('sending needs its settings, and unencrypted sending is for the own computer only', needsMailer, () => {
  assert.throws(() => smtpSender({ host: 'mail.example.org', user: 'a', pass: '', from: 'a@example.org' }), /SMTP_PASS/);
  assert.throws(() => smtpSender({ host: 'mail.example.org', user: 'a', pass: 'b', from: 'a@example.org', insecureLocal: true }), /nur zum Testen/);
});

test('the desktop map reading loads without Electron and gets its picture from the stand-in', () => {
  assert.equal(typeof desktopLocate(), 'function');
  const { nativeImage, prepared } = standIn;
  assert.equal(nativeImage.createFromPath('/nicht/da.jpg').isEmpty(), true);
  prepared.set('/karte.jpg', { full: { width: 3000, height: 2000 }, size: { width: 1568, height: 1045 }, jpeg: Buffer.from('jpeg') });
  const img = nativeImage.createFromPath('/karte.jpg');
  assert.deepEqual(img.getSize(), { width: 3000, height: 2000 });
  const small = img.resize({ width: 1568, height: 1045, quality: 'best' });
  assert.deepEqual(small.getSize(), { width: 1568, height: 1045 });
  assert.equal(small.toJPEG(88).toString(), 'jpeg');
  prepared.delete('/karte.jpg');
});
