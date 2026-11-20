// Reads WhatsApp screenshots with the Claude API and returns the messages as structured data.
const Anthropic = require('@anthropic-ai/sdk');
const { betaZodOutputFormat } = require('@anthropic-ai/sdk/helpers/beta/zod');
const { z } = require('zod');

// Models the user can choose (Einstellungen). Prices in US$ per million tokens (input / output).
const MODELS = {
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5 – am günstigsten', input: 0.1, output: 0.5, fallback: false },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5 – Mittelweg', input: 2, output: 10, fallback: true },
  'claude-opus-5-5': { label: 'Claude Opus 5.5 – am genauesten', input: 4, output: 20, fallback: true },
};
const DEFAULT_MODEL = 'claude-haiku-5-5';
const MODEL = DEFAULT_MODEL;
const modelOrDefault = (m) => (MODELS[m] ? m : DEFAULT_MODEL);

/** Estimated cost in US$ of a response's token usage. */
function costOf(model, usage) {
  const p = MODELS[modelOrDefault(model)];
  return ((usage?.input_tokens || 0) * p.input + (usage?.output_tokens || 0) * p.output) / 1e6;
}

const Quote = z.object({
  sender: z.string().describe('Name im Zitatkasten, z.B. "Anna". "Du" = eigene Nachricht.'),
  is_me: z.boolean().describe('true, wenn im Zitatkasten "Du" steht'),
  text: z.string().describe('Zitierter Text, exakt abgeschrieben'),
});

const Message = z.object({
  time: z.string().describe('Uhrzeit der Nachricht im Format HH:MM'),
  sender: z.string().describe('Absendername ohne "~" und ohne Telefonnummer; "Du" für eigene Nachrichten'),
  is_me: z.boolean().describe('true für eigene Nachrichten (rechts, grüne Blase)'),
  text: z.string().describe('Nachrichtentext exakt wie geschrieben, ohne den Zitatkasten'),
  quote: Quote.nullable().describe('Zitierte Nachricht (Antwort), sonst null'),
  date_label: z.string().nullable().describe('Text des letzten Datumstrenners über dieser Nachricht im Screenshot, z.B. "12.11.2026", "Montag", "Gestern", "Heute"; null wenn keiner sichtbar'),
});

const Transcript = z.object({ messages: z.array(Message) });

const SYSTEM = `Du transkribierst Screenshots eines WhatsApp-Gruppenchats (WhatsApp Desktop/Web oder Handy, hell oder dunkel).
Ein Team von Fundraisern meldet darin, an welchen Hausadressen in Wien es war.

Regeln:
- Gib jede Nachrichtenblase von oben nach unten als eigenen Eintrag aus.
- Eigene Nachrichten stehen rechts (grüne Blase): sender "Du", is_me true.
- Fremde Nachrichten stehen links. Der Absendername steht farbig oben in der Blase (oft mit "~" davor und einer Telefonnummer daneben). Gib nur den Namen ohne "~" und ohne Nummer aus.
- Folgeblasen ohne Namenszeile gehören zum selben Absender wie die Blase davor.
- Ein Zitatkasten (Antwort) ist ein abgesetzter Kasten mit farbigem Balken links oben in der Blase. Er enthält den Namen der zitierten Person ("Du" = eigene Nachricht) und den zitierten Text. Gib ihn unter quote aus und NICHT im text.
- Die Uhrzeit steht unten rechts in der Blase.
- Schreibe Texte exakt ab, auch Tippfehler, Kleinschreibung und Bindestriche. Nichts korrigieren oder ergänzen.
- Lass Blasen weg, die am oberen oder unteren Bildrand abgeschnitten sind und deren Uhrzeit nicht sichtbar ist.
- Der Vermerk „Bearbeitet“ neben der Uhrzeit gehört nicht zum Text.
- Lass gelöschte Nachrichten („Diese Nachricht wurde gelöscht.“), Systemhinweise, Reaktionen (Emoji unter einer Blase) und reine Bilder ohne Text weg. Ein Bild mit Bildunterschrift (z.B. eine Karte mit „Porzellangasse 62“ darunter) wird mit der Bildunterschrift als text ausgegeben.
- Geteilte Orte, Links und Vorschaukarten (z.B. ein Restaurant aus Google Maps mit Adresse, Öffnungszeiten) sind keine Besuche: lass sie weg. Der Hinweis „Weitergeleitet“ gehört nicht zum Text.
- Datumstrenner (kleine Kästchen mittig, z.B. „12.11.2026“, „Montag“, „Heute“) sind keine Nachrichten. Gib bei jeder Nachricht in date_label den letzten Datumstrenner an, der im Screenshot über ihr steht (auch den oben fixierten), sonst null.`;

function clientFor(apiKey) {
  return new Anthropic({ apiKey, maxRetries: 3 });
}

/**
 * @param {string} apiKey
 * @param {{mediaType: string, base64: string}} image
 * @returns {Promise<Array>} messages
 */
async function transcribeScreenshot(apiKey, image, model = DEFAULT_MODEL, { withUsage = false } = {}) {
  const client = clientFor(apiKey);
  const m = modelOrDefault(model);
  const response = await client.beta.messages.parse({
    model: m,
    max_tokens: 16000,
    // Opus/Sonnet: if a safety check declines, the API retries on another model in the same call.
    // Haiku has no server-side fallback.
    ...(MODELS[m].fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    output_config: { format: betaZodOutputFormat(Transcript), effort: 'medium' },
    system: SYSTEM,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } },
          { type: 'text', text: 'Transkribiere alle Nachrichten in diesem Screenshot.' },
        ],
      },
    ],
  });
  if (response.stop_reason === 'refusal') {
    throw new Error('Claude hat das Auslesen dieses Screenshots abgelehnt.');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('Antwort abgeschnitten – bitte einen kleineren Ausschnitt verwenden.');
  }
  if (!response.parsed_output) throw new Error('Antwort von Claude konnte nicht gelesen werden.');
  if (withUsage) return { messages: response.parsed_output.messages, usage: response.usage, cost: costOf(m, response.usage) };
  return response.parsed_output.messages;
}

function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'API-Schlüssel ungültig. Bitte unter Einstellungen prüfen.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'Der API-Schlüssel hat keine Berechtigung für dieses Modell.';
  if (err instanceof Anthropic.RateLimitError) return 'Zu viele Anfragen – bitte kurz warten und erneut versuchen.';
  if (err instanceof Anthropic.BadRequestError) return `Anfrage abgelehnt: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Keine Verbindung zur Claude-API. Internet prüfen.';
  if (err instanceof Anthropic.APIError) return `Claude-API-Fehler ${err.status ?? ''}: ${err.message}`;
  return err?.message || String(err);
}

module.exports = { transcribeScreenshot, describeError, MODEL, MODELS, DEFAULT_MODEL, costOf, modelOrDefault };
