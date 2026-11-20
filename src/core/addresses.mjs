// Turns transcribed WhatsApp messages into visited addresses.
//
// Input messages (as extracted from screenshots), in chat order:
//   { time: "14:02", sender: "Anna", is_me: false, text: "29",
//     quote: { sender: "Anna", is_me: false, text: "tigerstraße 34" } | null }
//
// Team convention: a message is either "Street 12" or just a number that
// continues a street - via WhatsApp reply (quote) or, without a quote, the
// sender's own last street.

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
    .filter(Boolean);
}

/** Parses one message text. Returns {kind:'address', street, numbers} | {kind:'numbers', numbers} | null */
export function parseText(text) {
  const t = normalizeText(text);
  if (!t) return null;
  let m = t.match(NUMBERS_RE);
  if (m) return { kind: 'numbers', numbers: splitNumbers(m.groups.nums) };
  m = t.match(ADDRESS_RE);
  if (m) {
    const street = m.groups.street.replace(/\s+/g, ' ').trim();
    if (street.replace(/[^A-Za-zÄÖÜäöüß]/g, '').length < 4) return null;
    return { kind: 'address', street, numbers: splitNumbers(m.groups.nums) };
  }
  return null;
}

function personKey(sender, isMe) {
  if (isMe) return '@me';
  return String(sender ?? '').replace(/^~\s*/, '').trim().toLowerCase();
}

function sameText(a, b) {
  const x = normalizeText(a).toLowerCase();
  const y = normalizeText(b).toLowerCase();
  if (!x || !y) return false;
  // WhatsApp shortens long quotes; accept prefix matches.
  return x === y || x.startsWith(y) || y.startsWith(x);
}

function messageKey(m) {
  return [m.time, personKey(m.sender, m.is_me), normalizeText(m.text), m.quote ? normalizeText(m.quote.text) : ''].join('|');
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
    .sort((a, b) => (a.m.time || '').localeCompare(b.m.time || '') || a.i - b.i)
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
  const resolved = []; // parallel to messages: { person, street }
  const visits = [];

  const lastStreetOf = (pkey, before) => {
    for (let j = before - 1; j >= 0; j--) {
      if (resolved[j].pkey === pkey && resolved[j].street) return resolved[j].street;
    }
    return null;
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
    const r = { pkey, person, street: null };
    resolved.push(r);
    if (!parsed) return;

    let street = null;
    let status = 'ok';
    let note = '';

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
    for (const number of parsed.numbers) {
      visits.push({
        time: msg.time,
        person,
        street,
        number,
        status: street ? status : 'offen',
        note,
        text: normalizeText(msg.text),
      });
    }
  });

  return visits;
}
