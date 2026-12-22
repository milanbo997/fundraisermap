// Looks up Vienna addresses with the Open Government Data address service of Stadt Wien.
// https://data.wien.gv.at/daten/OGDAddressService.svc/GetAddressInfo

const ENDPOINT = 'https://data.wien.gv.at/daten/OGDAddressService.svc/GetAddressInfo';

async function query(fetchFn, address, attempt = 1) {
  const url = `${ENDPOINT}?${new URLSearchParams({ Address: address, crs: 'EPSG:4326' })}`;
  try {
    const res = await fetchFn(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Adressdienst antwortet mit ${res.status}`);
    const data = await res.json();
    return data.features || [];
  } catch (err) {
    if (attempt >= 3) throw err;
    await new Promise((r) => setTimeout(r, 400 * attempt));
    return query(fetchFn, address, attempt + 1);
  }
}

const house = (s) => String(s).replace(/\/.*$/, '').replace(/\s+/g, ''); // without staircase: "24A/1" -> "24A"
const firstNumber = (s) => (String(s).match(/\d+/) || [''])[0];
/** "31a" is another house than "31": the service answers with 31 if it does not know 31a. */
const letterMissing = (asked, got) => {
  const letter = (/^\s*\d+\s*([a-z])\s*$/i.exec(String(asked)) || [])[1];
  // "18a" -> "18-24": the whole block, 18a is part of it
  return !!letter && /^\d+[a-z]?$/i.test(house(got)) && !house(got).toLowerCase().endsWith(letter.toLowerCase());
};

function pick(features, acceptable = () => true) {
  const withNumber = features.filter((f) => f.properties?.StreetNumber && f.geometry?.coordinates);
  // Prefer the main address ("47-49") over sub-addresses ("47-49/1").
  const main = (list) => list.find((f) => !String(f.properties.Adresse).includes('/')) || list[0] || null;
  // The service may list the same street name of another district first: a hit in the working area wins.
  return main(withNumber.filter(acceptable)) || main(withNumber);
}

// --- fuzzy street names ("Hammerlingplatz" -> Hamerlingplatz, "Ledergasse" -> Lederergasse)
const SUFFIX = /(gasse|strasse|platz|weg|guertel|gurtel|ring|allee|kai|zeile|markt|hof|steig|park|lande)$/;
function normName(s) {
  return String(s).toLowerCase().replace(/ß/g, 'ss').replace(/str\.?(?=\s|$)/g, 'strasse')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
}
function lev(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}
function nameScore(typed, official) {
  const a = normName(typed), b = normName(official);
  if (!a || !b) return 1;
  const full = lev(a, b) / Math.max(a.length, b.length);
  const ba = a.replace(SUFFIX, ''), bb = b.replace(SUFFIX, '');
  const base = ba && bb ? lev(ba, bb) / Math.max(ba.length, bb.length) + 0.15 : 1;
  return Math.min(full, base);
}
/** Best official street name for a typed one, or null. */
function bestStreetMatch(typed, names, maxScore = 0.22) {
  let best = null;
  for (const n of names) {
    const sc = nameScore(typed, n);
    if (sc <= maxScore && (!best || sc < best.score)) best = { name: n, score: sc };
  }
  return best;
}

const kmBetween = ([lon1, lat1], [lon2, lat2]) => {
  const dx = (lon2 - lon1) * 111.32 * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const dy = (lat2 - lat1) * 110.57;
  return Math.hypot(dx, dy);
};
const MAX_KM_FROM_AREA = 3;

/**
 * @param ctx { center?: [lon,lat], names?: string[] } - the working area, to fix misspelt streets
 * @returns {Promise<{ok:true, label, street, number, lon, lat, district, corrected, exact, far} | {ok:false, reason}>}
 */
async function geocode(fetchFn, street, number, ctx = {}) {
  const inArea = (name) => !ctx.names?.length || ctx.names.some((n) => normName(n) === normName(name));
  const near = (hit) => !ctx.center || kmBetween(ctx.center, hit.geometry.coordinates) <= MAX_KM_FROM_AREA;
  // A hit must lie in the working area and be a street of that area (or have a very similar name):
  // the service otherwise answers "Rötenlöwengasse 7" with "Rötzergasse 7" in another district.
  const acceptable = (hit) => near(hit) && (inArea(hit.properties.StreetName) || nameScore(street, hit.properties.StreetName) <= 0.15);
  const tried = new Set();
  let fallback = null;

  const attempt = async (name) => {
    const key = String(name || '').trim().toLowerCase();
    if (!key || tried.has(key)) return null;
    tried.add(key);
    const features = await query(fetchFn, `${name} ${number}`.trim());
    const hit = pick(features, acceptable);
    if (hit && acceptable(hit)) return { done: describe(hit, street, number, false) };
    if (hit) fallback ||= hit;
    return { features };
  };

  // 1) as written
  const first = await attempt(street);
  if (first?.done) return first.done;
  // 2) the street the address service suggests ("tigerstraße" -> "Tigergasse", "Ledergasse" -> "Lederergasse"),
  //    if it exists in the working area
  const suggested = first?.features?.find((f) => !f.properties?.StreetNumber && f.properties?.StreetName)?.properties.StreetName;
  if (suggested && inArea(suggested)) {
    const r = await attempt(suggested);
    if (r?.done) return r.done;
  }
  // 3) closest street name in the working area ("Hammerlingplatz" -> "Hamerlingplatz")
  const fuzzy = ctx.names?.length ? bestStreetMatch(street, ctx.names) : null;
  if (fuzzy) {
    const r = await attempt(fuzzy.name);
    if (r?.done) return r.done;
  }
  if (fallback) return describe(fallback, street, number, true);
  return { ok: false, reason: 'Adresse nicht gefunden' };
}

function describe(hit, street, number, far) {
  const p = hit.properties;
  const [lon, lat] = hit.geometry.coordinates;
  // Ranking >= 1 means the service only found a neighbouring house number.
  // (`far` says something else: the house exists, but not in the working area.)
  const exact = firstNumber(p.StreetNumber) === firstNumber(number) && Number(p.Ranking ?? 0) < 1 && !letterMissing(number, p.StreetNumber);
  return {
    ok: true,
    label: `${p.StreetName} ${String(p.StreetNumber).replace(/\/.*$/, '')}`,
    street: p.StreetName,
    number: String(p.StreetNumber).replace(/\/.*$/, ''),
    lon,
    lat,
    district: p.Bezirk,
    // Only report real corrections ("tigerstraße" -> "Tigergasse"), not spelling variants ("pfeil-gasse").
    corrected: normName(p.StreetName) !== normName(street),
    exact,
    far,
  };
}

/** Geocodes many addresses with a small concurrency limit and a cache {key: result}. */
async function geocodeAll(fetchFn, items, cache = {}, ctx = {}, concurrency = 6) {
  const area = ctx.center ? `@${ctx.center.map((c) => c.toFixed(2)).join(',')}` : '';
  // With an area but without its street list the check "is this a street of the area" was not possible:
  // such a result is not kept, the next reading can do better.
  const keep = (r) => r.ok && !r.far && !(ctx.center && !ctx.names?.length);
  const running = new Map(); // the same address twice in one batch is asked once
  const lookup = (street, number) => {
    const key = `${street} ${number}${area}`.toLowerCase();
    if (cache[key]) return cache[key];
    if (!running.has(key)) {
      running.set(key, geocode(fetchFn, street, number, ctx).then(
        (r) => { if (keep(r)) cache[key] = r; return r; },
        (err) => ({ ok: false, reason: `Adressdienst nicht erreichbar (${err.message})` }),
      ));
    }
    return running.get(key);
  };
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await lookup(items[i].street, items[i].number);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

module.exports = { geocode, geocodeAll, bestStreetMatch };
