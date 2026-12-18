// Reads WhatsApp screenshots with Claude and returns the messages as structured data.
// Two ways to reach Claude: the Claude API (API key, paid per use) or the Claude Code program
// installed on this computer (uses its Claude subscription). `auth` is the API key or CLAUDE_CODE.
const Anthropic = require('@anthropic-ai/sdk');
const { betaZodOutputFormat } = require('@anthropic-ai/sdk/helpers/beta/zod');
const { z } = require('zod');
const claudeCode = require('./claude-code.cjs');

const CLAUDE_CODE = Object.freeze({ claudeCode: true });
const viaCode = (auth) => auth === CLAUDE_CODE;

// Models the user can choose (Einstellungen). Prices in US$ per million tokens (input / output).
const MODELS = {
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5 – am günstigsten', input: 0.1, output: 0.5, fallback: false },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5 – Mittelweg', input: 2, output: 10, fallback: true },
  'claude-opus-5-5': { label: 'Claude Opus 5.5 – am genauesten', input: 4, output: 20, fallback: true },
};
const DEFAULT_MODEL = 'claude-haiku-5-5';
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
  from_photo: z.boolean().describe('true, wenn text von einem Hausnummernschild auf einem Foto abgelesen wurde').default(false),
  street_unreadable: z.boolean().describe('true, wenn auf dem Foto nur die Hausnummer lesbar ist, nicht der Straßenname').default(false),
});

const Transcript = z.object({ messages: z.array(Message) });

const SYSTEM = `Du transkribierst Screenshots eines WhatsApp-Gruppenchats (WhatsApp Desktop/Web oder Handy, hell oder dunkel) – oder liest ein Foto eines Hausnummernschilds.
Ein Team von Fundraisern meldet darin, an welchen Hausadressen in Wien es war.

Regeln:
- Gib jede Nachrichtenblase von oben nach unten als eigenen Eintrag aus.
- Eigene Nachrichten stehen rechts (grüne Blase): sender "Du", is_me true.
- Fremde Nachrichten stehen links. Der Absendername steht farbig oben in der Blase (oft mit "~" davor und einer Telefonnummer daneben). Gib nur den Namen ohne "~" und ohne Nummer aus.
- Folgeblasen ohne Namenszeile gehören zum selben Absender wie die Blase davor.
- Ein Zitatkasten (Antwort) ist ein abgesetzter Kasten mit farbigem Balken links oben in der Blase. Er enthält den Namen der zitierten Person ("Du" = eigene Nachricht) und den zitierten Text. Gib ihn unter quote aus und NICHT im text.
- Die Uhrzeit steht unten rechts in der Blase. Gib sie immer als HH:MM im 24-Stunden-Format aus („2:05 PM“ wird „14:05“). Die Uhr in der Statusleiste des Handys ganz oben ist keine Nachricht.
- Steht statt eines Namens nur eine Telefonnummer da, gib die Nummer als sender aus.
- Schreibe Texte exakt ab, auch Tippfehler, Kleinschreibung und Bindestriche. Nichts korrigieren oder ergänzen. Zeilenumbrüche in einer Blase bleiben als Zeilenumbruch erhalten (jede Zeile ist oft eine eigene Adresse).
- Ist ein langer Text mit „Mehr lesen“ gekürzt, schreibe den sichtbaren Teil ab.
- Lass Blasen weg, die am oberen oder unteren Bildrand abgeschnitten sind und deren Uhrzeit nicht sichtbar ist.
- Der Vermerk „Bearbeitet“ neben der Uhrzeit gehört nicht zum Text.
- Lass gelöschte Nachrichten („Diese Nachricht wurde gelöscht.“), Systemhinweise (z.B. „… ist beigetreten“, „Nachrichten sind Ende-zu-Ende-verschlüsselt“, „Ungelesene Nachrichten“), Reaktionen (Emoji unter einer Blase), Sprachnachrichten, Anrufe, Sticker, GIFs, Umfragen, Kontaktkarten, Dokumente und reine Bilder oder Videos ohne Text und ohne Hausnummernschild weg. Ein Bild mit Bildunterschrift (z.B. eine Karte mit „Porzellangasse 62“ darunter) wird mit der Bildunterschrift als text ausgegeben.
- Fotos von Hausnummernschildern: Statt eine Adresse zu schreiben, fotografieren manche das Schild am Haus (in Wien meist ein blaues Schild, oben die Nummer, darunter der Straßenname). Ein solches Foto ist eine Nachricht. Lies das Schild ab: text = "Straßenname Nummer", z.B. "Schönburgstraße 24" oder "Johann-Strauß-Gasse 10-14". Schreib Abkürzungen aus („Schellein-G.“ → „Schelleingasse“, „Str.“ → „Straße“, „Pl.“ → „Platz“). from_photo true. Steht eine Bildunterschrift dabei, kommt sie nach einem Zeilenumbruch dazu.
- Ist auf dem Foto nur die Hausnummer sicher lesbar, der Straßenname aber zu klein oder unscharf: text = nur die Nummer (z.B. "31"), street_unreadable true. Rate den Straßennamen nie. Ist auch die Nummer nicht sicher lesbar oder ist kein Hausnummernschild zu sehen, lass das Foto weg (wie andere Bilder ohne Text).
- Ist das ganze Bild kein Chat-Screenshot, sondern selbst ein Foto eines Hausnummernschilds, gib genau eine Nachricht nach denselben Regeln aus: time "", sender "", is_me false, quote null, date_label null.
- Bei allen anderen Nachrichten: from_photo false, street_unreadable false.
- Geteilte Orte, Links und Vorschaukarten (z.B. ein Restaurant aus Google Maps mit Adresse, Öffnungszeiten) sind keine Besuche: lass sie weg. Der Hinweis „Weitergeleitet“ gehört nicht zum Text.
- Datumstrenner (kleine Kästchen mittig, z.B. „12.11.2026“, „Montag“, „Heute“) sind keine Nachrichten. Gib bei jeder Nachricht in date_label den letzten Datumstrenner an, der im Screenshot über ihr steht (auch den oben fixierten), sonst null.`;

let client = null; // one client per key: its connections are reused between screenshots
function clientFor(apiKey) {
  if (client?.key !== apiKey) client = { key: apiKey, api: new Anthropic({ apiKey, maxRetries: 3, timeout: 120000 }) };
  return client.api;
}

/**
 * @param {string|CLAUDE_CODE} auth
 * @param {{mediaType: string, base64: string}} image
 * @returns {Promise<Array>} messages
 */
async function transcribeScreenshot(auth, image, model = DEFAULT_MODEL, { withUsage = false } = {}) {
  const m = modelOrDefault(model);
  if (viaCode(auth)) {
    const { data, cost } = await claudeCode.askWithImage({ system: SYSTEM, image, text: 'Transkribiere alle Nachrichten in diesem Screenshot.', schema: Transcript, model: m, effort: 'medium' });
    return withUsage ? { messages: data.messages, cost } : data.messages;
  }
  const client = clientFor(auth);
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
  if (err instanceof claudeCode.ClaudeCodeError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return 'API-Schlüssel ungültig. Bitte unter Einstellungen prüfen.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'Der API-Schlüssel hat keine Berechtigung für dieses Modell.';
  if (err instanceof Anthropic.RateLimitError) return 'Zu viele Anfragen – bitte kurz warten und erneut versuchen.';
  if (err instanceof Anthropic.BadRequestError) return `Anfrage abgelehnt: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return 'Keine Verbindung zur Claude-API. Internet prüfen.';
  if (err instanceof Anthropic.APIError) return `Claude-API-Fehler ${err.status ?? ''}: ${err.message}`;
  return err?.message || String(err);
}

// ---------------------------------------------------------------- looking at the WhatsApp Desktop window
const Point = z.object({ x: z.number().describe('x in Pixeln dieses Bildes'), y: z.number().describe('y in Pixeln dieses Bildes') });
const Box = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() });

const ScreenState = z.object({
  view: z.enum(['chat', 'chat_list_only', 'image_viewer', 'context_menu', 'media_preview', 'not_whatsapp', 'other'])
    .describe('chat = ein Chat ist offen; chat_list_only = nur die Chatliste, kein Chat offen; image_viewer = ein Bild ist groß geöffnet; context_menu = ein Kontextmenü ist offen; media_preview = Vorschau vor dem Senden eines Bildes (mit Feld für die Bildunterschrift); not_whatsapp = gar nicht WhatsApp'),
  open_chat_title: z.string().nullable().describe('Name des offenen Chats in der Kopfzeile über den Nachrichten, exakt abgeschrieben; sonst null'),
  target_in_chat_list: Point.nullable().describe('Mitte des Eintrags der gesuchten Gruppe in der Chatliste links, falls sichtbar; sonst null'),
  search_box: Point.nullable().describe('Mitte des Suchfelds über der Chatliste; sonst null'),
  message_input: Point.nullable().describe('Mitte des Eingabefelds "Nachricht eingeben" unten im offenen Chat; sonst null'),
  chat_area: Box.nullable().describe('Bereich mit den Nachrichtenblasen des offenen Chats (ohne Kopfzeile und ohne Eingabefeld); sonst null'),
  copy_menu_item: Point.nullable().describe('Im offenen Kontextmenü: Mitte des Eintrags zum Kopieren des Bildes ("Kopieren", "Bild kopieren", "Copy"); sonst null'),
  caption_input: Point.nullable().describe('In der Sende-Vorschau: Mitte des Felds für die Bildunterschrift; sonst null'),
  viewer_image: Box.nullable().describe('Im großen Bildbetrachter: Rand des angezeigten Bildes; sonst null'),
  scroll_to_bottom_button: Point.nullable().describe('Runder Knopf mit Pfeil nach unten über dem Eingabefeld (springt zur neuesten Nachricht); sonst null'),
  images: z.array(z.object({
    sender: z.string().describe('Absendername der Bildnachricht ("Du" bei eigenen)'),
    time: z.string().nullable().describe('Uhrzeit HH:MM der Bildnachricht'),
    date_label: z.string().nullable().describe('letzter Datumstrenner darüber ("Heute", "Gestern", "12.11.2026"), sonst null'),
    is_map: z.boolean().describe('true, wenn das Bild ein Kartenausschnitt (Google Maps, Luftbild mit Straßen) ist'),
    center: Point,
  })).describe('Alle Bildnachrichten, die im offenen Chat ganz sichtbar sind, von oben nach unten'),
});

const SCREEN_SYSTEM = `Du siehst ein Bildschirmfoto des Programms WhatsApp Desktop unter Windows (Deutsch oder Englisch, hell oder dunkel).
Beschreibe genau, was zu sehen ist, und gib Klickpositionen als Pixelkoordinaten dieses Bildes an (0,0 = links oben).
Rate keine Positionen: was nicht eindeutig zu sehen ist, ist null.`;

/**
 * Describes a picture of the WhatsApp window: which view is open and where to click.
 * @param image { mediaType, base64, width, height }
 */
async function lookAtScreen(auth, image, { group, leader } = {}, model = DEFAULT_MODEL) {
  const m = modelOrDefault(model);
  const text = `Das Bild ist ${image.width} × ${image.height} Pixel groß. Gesuchte Gruppe: "${group || ''}". Teamleiter: "${leader || ''}".`;
  if (viaCode(auth)) {
    const { data, cost } = await claudeCode.askWithImage({ system: SCREEN_SYSTEM, image, text, schema: ScreenState, model: m, effort: 'low' });
    return { state: data, cost };
  }
  const client = clientFor(auth);
  const response = await client.beta.messages.parse({
    model: m,
    max_tokens: 4000,
    ...(MODELS[m].fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    output_config: { format: betaZodOutputFormat(ScreenState), effort: 'low' },
    system: SCREEN_SYSTEM,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } },
        { type: 'text', text },
      ],
    }],
  });
  if (!response.parsed_output) throw new Error('Bildschirm konnte nicht erkannt werden.');
  return { state: response.parsed_output, cost: costOf(m, response.usage) };
}

// ---------------------------------------------------------------- where in Vienna is a leader's map?
const MapStreets = z.object({
  district: z.string().nullable().describe('Bezirksname oder -nummer, falls auf der Karte zu lesen (z.B. "Favoriten", "10."); sonst null'),
  streets: z.array(z.object({
    name: z.string().describe('Straßenname exakt wie beschriftet, z.B. "Laxenburger Straße"'),
    number: z.string().nullable().describe('Hausnummer, nur wenn direkt an dieser Straße eine steht; sonst null'),
    x: z.number().nullable().describe('Mitte der Beschriftung: Pixel von links'),
    y: z.number().nullable().describe('Mitte der Beschriftung: Pixel von oben'),
  })).describe('Bis zu 12 gut lesbare Straßen- und Platznamen, über die ganze Karte verteilt'),
  postcode: z.string().nullable().describe('Postleitzahl, falls eine in der Suchleiste, im Infofeld oder auf der Karte steht (z.B. "1210" aus "1210 Wien"); sonst null'),
  places: z.array(z.object({
    name: z.string().describe('Name exakt wie beschriftet, z.B. "Wien Hauptbahnhof", "SONNWENDVIERTEL", "Schlingerhof"'),
    x: z.number().nullable().describe('Pixel von links: das Symbol (Pin) des Ortes, wenn eines da ist; sonst die Mitte der Schrift'),
    y: z.number().nullable().describe('Pixel von oben, ebenso'),
  })).describe('Bis zu 12 andere beschriftete Orte auf der Karte (keine Straßen)'),
});

const MAP_SYSTEM = `Du siehst einen Kartenausschnitt (Google Maps, oft Satellitenansicht) eines Gebiets in Wien.
Schreibe die Straßen- und Platznamen ab, die als Beschriftung auf der Karte stehen – möglichst aus verschiedenen Teilen des Bildes.
Gib zu jedem Namen die Mitte seiner Beschriftung als Pixelkoordinate an (x nach rechts, y nach unten, 0,0 = links oben).
Steht ein Name mehrmals da, nimm ihn bis zu zweimal mit verschiedenen Stellen.
Straßennamen stehen in kleiner Schrift entlang der Straße, oft schräg oder senkrecht – auch am Bildrand, dort teilweise abgeschnitten.
Nicht als Straße nehmen: Namen neben einem U-Bahn-, Bahn- oder Straßenbahn-Symbol (das sind Haltestellen, auch wenn sie wie eine Straße heißen, z.B. „Längenfeldgasse“ mit U-Symbol),
Geschäfte, Lokale, Hotels, Sehenswürdigkeiten, Parks, Bezirks- und Grätzlnamen in GROSSBUCHSTABEN und die Suchleiste oben.
Diese anderen Orte kommen stattdessen in „places“: Bahnhöfe und Haltestellen, Viertel- und Grätzlnamen (z.B. „SONNWENDVIERTEL“), Parks, Wohnhausanlagen und Höfe,
Einkaufszentren, Hotels, Lokale, Bars, Schulen, Spitäler, Museen, Sehenswürdigkeiten – mit der Stelle ihres Symbols (Pin); gibt es keines, mit der Mitte der Schrift.
Steht irgendwo eine Postleitzahl (oft in der Suchleiste oder im weißen Feld unten, z.B. „1210 Wien“), kommt sie in „postcode“.
Nichts raten: nur, was eindeutig zu lesen ist.`;

const MAP_SYSTEM_MORE = `${MAP_SYSTEM}
Lies diesmal besonders gründlich: auch kleine, blasse und schräge Straßennamen im ganzen Bild. Es geht darum, möglichst viele (mindestens 4) verschiedene Straßen zu finden.`;

/** Street names written on a map screenshot, to find roughly where it lies. */
async function readMapStreets(auth, image, model = DEFAULT_MODEL, size = null, { thorough = false } = {}) {
  const m = modelOrDefault(model);
  const text = `Welche Straßennamen stehen auf dieser Karte?${size ? ` Das Bild ist ${size.width} × ${size.height} Pixel groß.` : ''}`;
  const system = thorough ? MAP_SYSTEM_MORE : MAP_SYSTEM;
  const effort = thorough ? 'medium' : 'low';
  if (viaCode(auth)) return (await claudeCode.askWithImage({ system, image, text, schema: MapStreets, model: m, effort })).data;
  const response = await clientFor(auth).beta.messages.parse({
    model: m,
    max_tokens: 4000,
    output_config: { format: betaZodOutputFormat(MapStreets), effort },
    system,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } }, { type: 'text', text }] }],
  });
  if (!response.parsed_output) throw new Error('Straßennamen konnten nicht gelesen werden.');
  return response.parsed_output;
}

module.exports = { readMapStreets, CLAUDE_CODE, transcribeScreenshot, lookAtScreen, ScreenState, describeError, MODELS, DEFAULT_MODEL, costOf, modelOrDefault };
