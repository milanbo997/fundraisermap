// Sends the sign-in code by e-mail through an ordinary mailbox (SMTP), e.g. the one that comes with the domain.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

/**
 * @param {{ host, port, user, pass, from, insecureLocal? }} o  insecureLocal: no encryption, for tests against 127.0.0.1 only
 * @returns {(email: string, code: string) => Promise<void>}
 */
export function smtpSender({ host, port = 465, user, pass, from, insecureLocal = false }) {
  for (const [k, v] of Object.entries({ SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass, SMTP_FROM: from })) if (!v) throw new Error(`Für den E-Mail-Versand fehlt die Einstellung ${k}.`);
  if (insecureLocal && !['127.0.0.1', 'localhost'].includes(host)) throw new Error('Unverschlüsselter Versand ist nur zum Testen am eigenen Rechner erlaubt.');
  const nodemailer = require('nodemailer');
  const transport = nodemailer.createTransport({
    host, port: Number(port),
    secure: !insecureLocal && Number(port) === 465, // 465: encrypted from the start; 587: STARTTLS, required below
    requireTLS: !insecureLocal, ignoreTLS: insecureLocal,
    auth: { user, pass },
    connectionTimeout: 15000, socketTimeout: 20000,
  });
  return async (email, code) => {
    await transport.sendMail({
      from, to: email,
      subject: `${code} ist dein Dorvomap-Code`,
      text: `Dein Code für die Anmeldung bei Dorvomap: ${code}\n\nEr gilt 10 Minuten und nur einmal. Wenn du dich nicht anmelden wolltest, kannst du diese Nachricht ignorieren.\n`,
    });
  };
}
