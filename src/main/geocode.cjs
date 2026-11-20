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

const firstNumber = (s) => (String(s).match(/\d+/) || [''])[0];

function pick(features) {
  const withNumber = features.filter((f) => f.properties?.StreetNumber);
  // Prefer the main address ("47-49") over sub-addresses ("47-49/1").
  return withNumber.find((f) => !String(f.properties.Adresse).includes('/')) || withNumber[0] || null;
}

/**
 * @returns {Promise<{ok:true, label, street, number, lon, lat, district, corrected, exact} | {ok:false, reason}>}
 */
async function geocode(fetchFn, street, number) {
  const wanted = `${street} ${number}`.trim();
  let features = await query(fetchFn, wanted);
  let hit = pick(features);
  let corrected = false;

  if (!hit && features[0]?.properties?.StreetName) {
    // e.g. "tigerstraße 34" only matched the street "Tigergasse" -> ask again with the official name
    features = await query(fetchFn, `${features[0].properties.StreetName} ${number}`);
    hit = pick(features);
  }
  if (!hit) return { ok: false, reason: 'Adresse nicht gefunden' };

  const p = hit.properties;
  const [lon, lat] = hit.geometry.coordinates;
  // Ranking >= 1 means the service only found a neighbouring house number.
  const exact = firstNumber(p.StreetNumber) === firstNumber(number) && Number(p.Ranking ?? 0) < 1;
  // Only report real corrections ("tigerstraße" -> "Tigergasse"), not spelling variants ("pfeil-gasse", "Josefstädterstraße").
  const key = (s) => String(s).toLowerCase().replace(/ß/g, 'ss').replace(/str\.?(?=\s|$)/g, 'strasse').replace(/[^a-zäöü]/g, '');
  if (key(p.StreetName) !== key(street)) corrected = true;
  return {
    ok: true,
    label: `${p.StreetName} ${String(p.StreetNumber).replace(/\/.*$/, '')}`,
    street: p.StreetName,
    number: String(p.StreetNumber).replace(/\/.*$/, ''),
    lon,
    lat,
    district: p.Bezirk,
    corrected,
    exact,
  };
}

/** Geocodes many addresses with a small concurrency limit and a cache {key: result}. */
async function geocodeAll(fetchFn, items, cache = {}, concurrency = 4) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      const { street, number } = items[i];
      const key = `${street} ${number}`.toLowerCase();
      if (!cache[key]) {
        try {
          cache[key] = await geocode(fetchFn, street, number);
        } catch (err) {
          results[i] = { ok: false, reason: err.message };
          continue;
        }
      }
      results[i] = cache[key];
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

module.exports = { geocode, geocodeAll };
