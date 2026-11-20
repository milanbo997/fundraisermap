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

export function normalizeText(s) {
  return String(s ?? '')
    .replace(/\/\d+\b/g, '') // "106/2" -> "106" (Stiege/Tür)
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

const STIEGE_RE = /\b(?:stiege|stg\.?)\s*(\d+[a-z]?)\b/i;
const DONE_RE = /\s*\b(?:komplett|fertig|erledigt|ganz|alles|alle\s+stiegen)\b[.!]*$/i;

/**
 * Parses one message text.
 * Returns {kind:'address', street, numbers, stiege?, done?} | {kind:'numbers', numbers, done?}
 *       | {kind:'stiege', stiege, street?} | null
 */
export function parseText(text) {
  let t = normalizeText(text);
  if (!t) return null;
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
  // WhatsApp shortens long quotes; accept prefix matches.
  return x === y || x.startsWith(y) || y.startsWith(x);
}

function messageKey(m) {
  return [m.day || '', m.time, personKey(m.sender, m.is_me), normalizeText(m.text), m.quote ? normalizeText(m.quote.text) : ''].join('|');
}

/** Removes duplicates (overlapping screenshots) and sorts by time, keeping order within a minute. */
export function mergeMessages(batches) {
  const seen = new Set();
  const out = [];
  for (const batch of batches) {
    for (const m of batch) {
      const k = messageKey(m);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(m);
    }
  }
  return out
    .map((m, i) => ({ m, i }))
    .sort((a, b) => (a.m.day || '').localeCompare(b.m.day || '') || (a.m.time || '').localeCompare(b.m.time || '') || a.i - b.i)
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
    const parsed = parseText(msg.text);
    const r = { pkey, person, street: null, house: null };
    resolved.push(r);
    if (!parsed) return;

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
  });

  return visits;
}

const WEEKDAYS = ['sonntag', 'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag'];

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
  let m = l.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = l.match(/^(\d{1,2})\.\s?(\d{1,2})\.?$/); // "12.11." without year
  if (m) return `${todayIso.slice(0, 4)}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (l === 'heute' || l === 'today') return todayIso;
  if (l === 'gestern' || l === 'yesterday') return minus(1);
  const wd = WEEKDAYS.indexOf(l);
  if (wd >= 0) return minus((today.getUTCDay() - wd + 7) % 7 || 7);
  return null;
}
