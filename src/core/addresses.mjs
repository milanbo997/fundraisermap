// Turns transcribed WhatsApp messages into visited addresses.
//
// Input messages (as extracted from screenshots), in chat order:
//   { time: "14:02", sender: "Anna", is_me: false, text: "29",
//     quote: { sender: "Anna", is_me: false, text: "tigerstraße 34" } | null }
//
// Team convention: a message is either "Street 12" or just a number that
// continues a street - via WhatsApp reply (quote) or, without a quote, the
// sender's own last street. "Stiege 2" / "Porzellangasse stiege 3" means another
// staircase of the same house (not a new house number). Optional `day` (YYYY-MM-DD)
// on a message comes from WhatsApp's date separators.

const NUM = String.raw`\d+\s*[a-zA-Z]?(?:\s*[-–]\s*\d+\s*[a-zA-Z]?)?`;
const SEP = String.raw`\s*(?:,|&|\+|\bund\b)\s*`;
const NUMS = `${NUM}(?:${SEP}${NUM})*`;
const ADDRESS_RE = new RegExp(String.raw`^(?<street>[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß.'\-\s]*?)\s*(?<nums>${NUMS})\s*[.!]?$`);
const NUMBERS_RE = new RegExp(String.raw`^(?<nums>${NUMS})\s*[.!]?$`);
const LOOSE_RE = new RegExp(String.raw`^(?<street>[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß.'\-\s]*?)\s*(?<nums>${NUMS})(?<rest>\s+[^\d].*)$`);

export function normalizeText(s) {
  return String(s ?? '')
    .replace(/\/\s*\d+[a-z]?(?:\s*[-–/]\s*\d+[a-z]?)*\b/gi, '') // "106/2", "12/3-4" -> house number only (Stiege/Tür)
    .replace(/\s+/g, ' ')
    .trim();
}

function splitNumbers(nums) {
  return nums
    .split(new RegExp(SEP))
    .map((n) => n.replace(/\s+/g, '').replace(/–/g, '-').toLowerCase())
    .map((n) => {
      // "26-24" -> "24-26" (the address register lists ranges ascending)
      const r = n.match(/^(\d+)([a-z]?)-(\d+)([a-z]?)$/);
      return r && Number(r[1]) > Number(r[3]) ? `${r[3]}${r[4]}-${r[1]}${r[2]}` : n;
    })
    .filter(Boolean);
}

const STREET_IN_TEXT = /[a-zäöüß]{2,}(?:gasse|straße|strasse|str\.|platz|weg|allee|gürtel|guertel|kai|zeile|steig|lände)(?![a-zäöüß])/i;
const STIEGE_RE = /\b(?:stiege|stg\.?)\s*(\d+[a-z]?)\b/i;
const DONE_RE = /\s*\b(?:komplett|fertig|erledigt|gemacht|durch|ganz|alles|alle\s+stiegen|done|ok)\b[.!]*$/i;
// words before an address that are not part of the street: "bin jetzt in der Porzellangasse 12"
const LEAD_RE = /^(?:(?:bin|sind|war|waren|jetzt|nun|dann|noch|auch|gerade|grad|mache|machen|mach|gehe|geh|weiter|mit|und|ecke)\s+)+(?:(?:in\s+der|in|im|auf\s+der|bei\s+der|bei|zur|zum)\s+)?/i;
// a street name ends like this: lets "Tigergasse 5 niemand da" count although words follow the number
const STREET_WORD = /(?:gasse|straße|strasse|str\.?|platz|weg|allee|ring|gürtel|guertel|kai|zeile|hof|steig|lände|laende|markt|promenade|brücke|bruecke|park|ufer|damm|steg)$/i;
// one word that looks like "Street 12" but is not an address
const NOT_A_STREET = new Set(['pause', 'uhr', 'min', 'minuten', 'stunde', 'stunden', 'std', 'um', 'bis', 'ab', 'ca', 'circa', 'team', 'gruppe', 'treffpunkt', 'treffen', 'runde',
  'stock', 'etage', 'tür', 'tuer', 'top', 'haus', 'nummer', 'zimmer', 'euro', 'spender', 'spenden', 'abschluss', 'abschlüsse', 'abschlusse', 'leute', 'personen', 'noch', 'schon', 'erst',
  'linie', 'bus', 'bim', 'gleis', 'ausgang', 'tag', 'woche', 'schicht', 'punkt', 'punkte', 'plus', 'minus', 'nur', 'heute', 'morgen', 'gestern',
  'bin', 'sind', 'war', 'habe', 'hab', 'haben', 'hatte', 'hatten', 'wir', 'uns', 'ich', 'du', 'ihr', 'komme', 'kommen', 'kommt', 'gleich', 'fertig', 'da', 'dort', 'hier', 'wieder',
  'etwa', 'ungefähr', 'insgesamt', 'gesamt', 'total', 'schluss', 'ende', 'start', 'beginn', 'dauert', 'brauche', 'brauchen', 'fehlen', 'fehlt', 'gibt', 'sinds', 'macht', 'in', 'im', 'der', 'die', 'das',
  'mit', 'und', 'oder', 'für', 'von', 'vor', 'nach', 'seit', 'gegen', 'unter', 'über', 'stiege', 'stiegen', 'türen', 'häuser', 'hauser', 'wohnungen', 'parteien', 'stockwerke', 'mal', 'x']);

/** Emoji, ticks, "Nr.", "Top 5", post code and "Wien" removed: what is left is "Street 12" or "12". */
function cleanStatement(text) {
  return String(text ?? '')
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f\u2713\u2714\u2705]/gu, ' ')
    .replace(/\([^)]*\)/g, ' ') // "(Hof)", "(2. Stock)"
    .replace(/\/\s*\d+[a-z]?(?:\s*[-–/]\s*\d+[a-z]?)*\b/gi, '') // "106/2", "12/3-4" -> "106", "12" (Stiege/Tür)
    .replace(/^\s*(?:\d{1,2}\.\s*(?:bezirk\b)?|1[0-2]\d0\b)[\s,]*(?=[A-Za-zÄÖÜäöü])/i, '') // "9., Porzellangasse 12", "1090 Porzellangasse 12"
    .replace(/(\d+[a-z]?)\s*[-–]\s*(\d+[a-z]?)\s*[-–]\s*(\d+[a-z]?)(?:\s*[-–]\s*(\d+[a-z]?))?/gi, (_m, a, b, c, d) => [a, b, c, d].filter(Boolean).join(', ')) // "5-7-9" -> three houses
    .replace(/\b(?:top|tür|tuer)\s*\d+[a-z]?\b/gi, ' ') // flat number
    .replace(/\b(?:haus)?(?:nummer|nr|hnr)\b\.?\s*(?=\d)/gi, ' ') // "Nr. 12" -> "12"
    .replace(/[,\s]+\b1[0-2]\d0\b(?:\s*wien)?/gi, ' ') // ", 1090 Wien" (post code is not a house number)
    .replace(/[,\s]+wien\b/gi, ' ')
    .replace(/^[\s\-–—>→•*:]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s,;:]+$/, '');
}

/**
 * The separate statements of one message: people write several addresses in one message, one per
 * line or with commas ("Porzellangasse 12, Berggasse 5").
 */
export function splitStatements(text) {
  return String(text ?? '')
    .split(/\r?\n+|;|\s+\/\s+|,\s*(?=(?:[A-Za-zÄÖÜäöüß.\-]+\s+)*[A-Za-zÄÖÜäöüß.\-]{4,}\s*\d)|\s+(?:und|&|\+)\s+(?=[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß.\-\s]{3,}\d)/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Parses one message text.
 * Returns {kind:'address', street, numbers, stiege?, done?} | {kind:'numbers', numbers, done?}
 *       | {kind:'stiege', stiege, street?} | null
 */
export function parseText(text) {
  const t = cleanStatement(text);
  if (!t) return null;
  // "bin jetzt in der Porzellangasse 12": filler words in front are dropped, but a bare number that
  // remains is no house number ("Noch 10")
  const led = t.replace(LEAD_RE, '');
  if (led !== t) {
    const r = parseClean(led);
    if (r && r.kind !== 'numbers') return r;
    if (r) return null;
  }
  const strict = parseClean(t);
  if (strict) return strict;
  // "Tigergasse 5 niemand da": words after the number are left out, to be checked
  const m = led.match(LOOSE_RE);
  if (m && STREET_WORD.test(m.groups.street.trim()) && !/^\s*(?:uhr|min|h\b|€|euro|stunden|leute|personen|häuser|spenden|abschl)/i.test(m.groups.rest)) {
    const r = parseClean(`${m.groups.street}${m.groups.nums}`);
    if (r?.kind === 'address') return { ...r, loose: m.groups.rest.trim() };
  }
  return null;
}

function parseClean(clean) {
  let t = clean;
  const done = DONE_RE.test(t);
  t = t.replace(DONE_RE, '').trim();
  let stiege = null;
  const st = t.match(STIEGE_RE);
  if (st) {
    stiege = st[1].toLowerCase();
    t = t.replace(STIEGE_RE, ' ').replace(/\s+/g, ' ').trim();
  }
  const extra = { ...(stiege ? { stiege } : {}), ...(done ? { done } : {}) };

  if (stiege && !t) return { kind: 'stiege', ...extra };
  let m = t.match(NUMBERS_RE);
  if (m) return stiege ? null : { kind: 'numbers', numbers: splitNumbers(m.groups.nums), ...extra };
  m = t.match(ADDRESS_RE);
  if (m) {
    const street = m.groups.street.replace(/\s+/g, ' ').trim();
    if (street.replace(/[^A-Za-zÄÖÜäöüß]/g, '').length < 4) return null;
    if (street.toLowerCase().split(/[\s.\-]+/).filter(Boolean).every((w) => NOT_A_STREET.has(w))) return null; // "Pause 30"
    return { kind: 'address', street, numbers: splitNumbers(m.groups.nums), ...extra };
  }
  // "Porzellangasse stiege 2": a street without number, only a staircase
  if (stiege && /^[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß.'\-\s]{3,}$/.test(t)) return { kind: 'stiege', street: t, ...extra };
  return null;
}

function personKey(sender, isMe) {
  if (isMe) return '@me';
  return String(sender ?? '').replace(/^~\s*/, '').trim().toLowerCase();
}

const sameStreet = (a, b) => String(a).toLowerCase().replace(/[^a-zäöüß]/g, '') === String(b).toLowerCase().replace(/[^a-zäöüß]/g, '');

function sameText(a, b) {
  const x = normalizeText(a).toLowerCase();
  const y = normalizeText(b).toLowerCase();
  if (!x || !y) return false;
  // WhatsApp shortens long quotes: a prefix counts, but only for long texts ("2" is not "29")
  return x === y || (Math.min(x.length, y.length) >= 15 && (x.startsWith(y) || y.startsWith(x)));
}

function messageKey(m) {
  return [m.time, personKey(m.sender, m.is_me), normalizeText(m.text), m.quote ? normalizeText(m.quote.text) : ''].join('|');
}

/** "9:05" -> "09:05", "2:05 PM" -> "14:05" (times are compared as text). */
export function normTime(t) {
  const m = String(t || '').match(/(\d{1,2})[:.](\d{2})\s*([ap])?\.?\s*m?/i);
  if (!m) return '';
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  return h < 24 && Number(m[2]) < 60 ? `${String(h).padStart(2, '0')}:${m[2]}` : '';
}

/** Removes duplicates (overlapping screenshots) and sorts by time, keeping order within a minute. */
export function mergeMessages(batches) {
  const seen = new Map(); // key -> messages with that key
  const out = [];
  for (const batch of batches) {
    for (const raw of batch) {
      const m = { ...raw, time: normTime(raw.time) };
      const k = messageKey(m);
      const twins = seen.get(k) || [];
      // the same message again: same day, or one of the two copies has no date separator above it
      const twin = twins.find((t) => !t.day || !m.day || t.day === m.day);
      if (twin) {
        if (!twin.day && m.day) twin.day = m.day;
        continue;
      }
      const copy = { ...m };
      seen.set(k, [...twins, copy]);
      out.push(copy);
    }
  }
  // A follow-on screenshot often shows no date separator at all. Its messages belong to the day of
  // the dated message before them, as long as the clock has not gone back (that would be a new day).
  let last = null;
  for (const m of out) {
    if (m.day) last = m;
    else if (last && m.time && last.time && m.time >= last.time) { m.day = last.day; last = m; }
  }
  // A message above the first date separator of its screenshot has no day. Sorted by day it would
  // jump to the front; it stays next to what follows it instead.
  const dayAt = out.map((m) => m.day || '');
  for (let i = out.length - 2; i >= 0; i--) if (!dayAt[i]) dayAt[i] = dayAt[i + 1];
  return out
    .map((m, i) => ({ m, i }))
    .sort((a, b) => dayAt[a.i].localeCompare(dayAt[b.i]) || (a.m.time || '').localeCompare(b.m.time || '') || a.i - b.i)
    .map(({ m }) => m);
}

/**
 * Resolves messages to visits.
 * @param {Array} messages merged, chronological
 * @param {{myName?: string}} opts
 * @returns {Array<{time, person, street, number, status:'ok'|'unsicher'|'offen', note, text}>}
 */
export function resolveVisits(messages, opts = {}) {
  const myName = opts.myName || 'Ich';
  const resolved = []; // parallel to messages: { person, street, house: {street, number} }
  const visits = [];

  const lastStreetOf = (pkey, before) => {
    if (!pkey) return null; // sender not readable: nobody's "last street"
    for (let j = before - 1; j >= 0; j--) {
      if (resolved[j].pkey === pkey && resolved[j].street) return resolved[j].street;
    }
    return null;
  };
  // Last house of a person, optionally on a given street (for "Stiege 2").
  const lastHouseOf = (pkey, before, street) => {
    for (let j = before - 1; j >= 0; j--) {
      const h = resolved[j].house;
      if (resolved[j].pkey === pkey && h && (!street || sameStreet(h.street, street))) return h;
    }
    return null;
  };
  const quotedIndex = (msg, i) => {
    const qkey = personKey(msg.quote.sender, msg.quote.is_me);
    for (let j = i - 1; j >= 0; j--) {
      const prev = messages[j];
      if (personKey(prev.sender, prev.is_me) === qkey && sameText(prev.text, msg.quote.text)) return j;
    }
    return -1;
  };
  // Latest street anyone mentioned (for a first bare number like "46" right after "Florianigasse 44").
  const lastStreetInChat = (before) => {
    for (let j = before - 1; j >= 0; j--) {
      if (resolved[j].street) return { street: resolved[j].street, person: resolved[j].person };
    }
    return null;
  };

  messages.forEach((msg, i) => {
    const pkey = personKey(msg.sender, msg.is_me);
    const person = msg.is_me ? myName : String(msg.sender ?? '').replace(/^~\s*/, '').trim();
    const r = { pkey, person, street: null, house: null };
    resolved.push(r);
    const parts = splitStatements(msg.text).map(parseText).filter(Boolean);
    const all = parts.length ? parts : [parseText(msg.text)].filter(Boolean);
    for (const parsed of all) resolveOne(msg, i, parsed, r, pkey, person);
    // Looks like an address but was not understood: shown in the list instead of dropped silently.
    const text = normalizeText(msg.text);
    if (!all.length && text.length <= 90 && /\d/.test(text) && STREET_IN_TEXT.test(text)) {
      visits.push({ day: msg.day || null, time: msg.time, person, text, street: null, number: '', status: 'offen', note: 'Nachricht nicht verstanden – bitte Adresse eintragen' });
    }
  });

  function resolveOne(msg, i, parsed, r, pkey, person) {
    let street = null;
    let status = 'ok';
    let note = '';
    const base = { day: msg.day || null, time: msg.time, person, text: normalizeText(msg.text) };

    if (parsed.kind === 'stiege') {
      // another staircase of a house that was already reported
      let house = null;
      if (msg.quote) {
        const j = quotedIndex(msg, i);
        house = j >= 0 ? resolved[j].house : null;
      }
      house ||= (r.house && (!parsed.street || sameStreet(r.house.street, parsed.street)) ? r.house : null); // earlier in this message
      house ||= lastHouseOf(pkey, i, parsed.street);
      if (!house && parsed.street) {
        for (let j = i - 1; j >= 0 && !house; j--) if (resolved[j].house && sameStreet(resolved[j].house.street, parsed.street)) house = resolved[j].house;
      }
      r.street = house?.street || parsed.street || null;
      r.house = house;
      visits.push({
        ...base,
        street: house?.street || parsed.street || null,
        number: house?.number || '',
        stiege: parsed.stiege,
        status: house ? 'ok' : 'offen',
        note: house ? `Stiege ${parsed.stiege} im selben Haus` : `Stiege ${parsed.stiege} – Haus unbekannt, bitte Hausnummer ergänzen`,
      });
      return;
    }

    if (parsed.kind === 'address') {
      street = parsed.street;
      if (parsed.loose) { status = 'unsicher'; note = `Zusatz „${parsed.loose}“ nicht ausgewertet – bitte prüfen`; }
    } else if (r.street) {
      street = r.street; // "Porzellangasse 12" and then "14" in the same message
    } else if (msg.quote) {
      const qkey = personKey(msg.quote.sender, msg.quote.is_me);
      const candidates = [];
      for (let j = i - 1; j >= 0; j--) {
        const prev = messages[j];
        if (personKey(prev.sender, prev.is_me) === qkey && sameText(prev.text, msg.quote.text) && resolved[j].street) {
          candidates.push(resolved[j].street);
        }
      }
      if (candidates.length) {
        street = candidates[0];
        const distinct = new Set(candidates.map((s) => s.toLowerCase()));
        if (distinct.size > 1) {
          status = 'unsicher';
          note = `Zitat „${normalizeText(msg.quote.text)}“ passt zu mehreren Gassen – neueste genommen`;
        }
      } else {
        const q = parseText(msg.quote.text);
        if (q?.kind === 'address') {
          street = q.street;
        } else {
          street = lastStreetOf(qkey, i);
          status = 'unsicher';
          note = street
            ? 'Zitierte Nachricht nicht in den Screenshots – letzte Gasse der zitierten Person angenommen'
            : 'Zitierte Nachricht nicht in den Screenshots';
        }
      }
    } else {
      street = lastStreetOf(pkey, i);
      status = 'unsicher';
      if (street) {
        note = `Nur Nummer ohne Zitat – letzte Gasse von ${person} angenommen`;
      } else {
        const latest = lastStreetInChat(i);
        street = latest?.street || null;
        note = latest
          ? `Nur Nummer ohne Zitat – zuletzt im Chat genannte Gasse angenommen (von ${latest.person})`
          : 'Nur Nummer ohne Zitat – Gasse unbekannt';
      }
    }

    r.street = street;
    if (street && parsed.numbers.length) r.house = { street, number: parsed.numbers.at(-1) };
    const extras = [parsed.stiege ? `Stiege ${parsed.stiege}` : '', parsed.done ? 'komplett' : ''].filter(Boolean);
    for (const number of parsed.numbers) {
      visits.push({
        ...base,
        street,
        number,
        ...(parsed.stiege ? { stiege: parsed.stiege } : {}),
        status: street ? status : 'offen',
        note: [note, ...extras].filter(Boolean).join(' · '),
      });
    }
  }

  return visits;
}

const WEEKDAYS = [['sonntag', 'sunday'], ['montag', 'monday'], ['dienstag', 'tuesday'], ['mittwoch', 'wednesday'], ['donnerstag', 'thursday'], ['freitag', 'friday'], ['samstag', 'saturday']];
const MONTHS = [['jan', 'jän'], ['feb'], ['mär', 'mar'], ['apr'], ['mai', 'may'], ['jun'], ['jul'], ['aug'], ['sep'], ['okt', 'oct'], ['nov'], ['dez', 'dec']];

/**
 * Turns a WhatsApp date separator ("12.11.2026", "Heute", "Gestern", "Montag") into YYYY-MM-DD.
 * @param {string|null} label
 * @param {string} todayIso YYYY-MM-DD
 */
export function dayFromLabel(label, todayIso) {
  const l = String(label || '').trim().toLowerCase();
  if (!l) return null;
  const iso = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  const today = new Date(`${todayIso}T00:00:00Z`);
  const minus = (n) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() - n); return iso(d); };
  const pad = (n) => String(n).padStart(2, '0');
  const valid = (y, mo, d) => mo >= 1 && mo <= 12 && d >= 1 && d <= 31;
  // without a year: this year, or last year if that day would lie in the future (reading December in January)
  const thisOrLastYear = (mo, d) => {
    const y = Number(todayIso.slice(0, 4));
    const guess = `${y}-${pad(mo)}-${pad(d)}`;
    return guess > todayIso ? `${y - 1}-${pad(mo)}-${pad(d)}` : guess;
  };
  let m = l.match(/^(\d{1,2})[./]\s?(\d{1,2})[./]\s?(\d{4}|\d{2})$/); // 12.11.2026, 12/11/2026, 12.11.26
  if (m && valid(0, +m[2], +m[1])) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = l.match(/^(\d{1,2})\.\s?(\d{1,2})\.?$/); // "12.11." without year
  if (m && valid(0, +m[2], +m[1])) return thisOrLastYear(+m[2], +m[1]);
  // "12. November 2026", "12 nov", "November 12, 2026"
  m = l.match(/^(?:[a-zäöü]+\.?,?\s+)?(\d{1,2})\.?\s+([a-zäöü]{3,})\.?,?\s*(\d{4})?$/) || l.match(/^(?:[a-zäöü]+\.?,?\s+)?([a-zäöü]{3,})\.?\s+(\d{1,2}),?\s*(\d{4})?$/);
  if (m) {
    const [dd, name] = /^\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    const mo = MONTHS.findIndex((names) => names.some((n) => name.startsWith(n))) + 1;
    if (mo && valid(0, mo, +dd)) return m[3] ? `${m[3]}-${pad(mo)}-${pad(dd)}` : thisOrLastYear(mo, +dd);
  }
  if (l === 'heute' || l === 'today') return todayIso;
  if (l === 'gestern' || l === 'yesterday') return minus(1);
  const wd = WEEKDAYS.findIndex((names) => names.includes(l));
  if (wd >= 0) return minus((today.getUTCDay() - wd + 7) % 7 || 7);
  return null;
}
