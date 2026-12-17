// The 23 districts of Vienna: middle and half the width of their bounding box (metres).
// From the district borders of Stadt Wien (data.wien.gv.at, BEZIRKSGRENZEOGD).
export const DISTRICTS = [
  { nr: 1, name: 'Innere Stadt', center: [16.37005, 48.20901], radiusM: 1105 },
  { nr: 2, name: 'Leopoldstadt', center: [16.43297, 48.20072], radiusM: 4874 },
  { nr: 3, name: 'Landstraße', center: [16.40308, 48.19428], radiusM: 2102 },
  { nr: 4, name: 'Wieden', center: [16.37025, 48.19228], radiusM: 939 },
  { nr: 5, name: 'Margareten', center: [16.35529, 48.18807], radiusM: 1008 },
  { nr: 6, name: 'Mariahilf', center: [16.35166, 48.19549], radiusM: 1067 },
  { nr: 7, name: 'Neubau', center: [16.34922, 48.20223], radiusM: 917 },
  { nr: 8, name: 'Josefstadt', center: [16.34748, 48.21084], radiusM: 672 },
  { nr: 9, name: 'Alsergrund', center: [16.35552, 48.22506], radiusM: 1251 },
  { nr: 10, name: 'Favoriten', center: [16.38449, 48.15302], radiusM: 3909 },
  { nr: 11, name: 'Simmering', center: [16.45454, 48.16263], radiusM: 4408 },
  { nr: 12, name: 'Meidling', center: [16.32079, 48.17193], radiusM: 2154 },
  { nr: 13, name: 'Hietzing', center: [16.25099, 48.17826], radiusM: 5145 },
  { nr: 14, name: 'Penzing', center: [16.25286, 48.2257], radiusM: 5036 },
  { nr: 15, name: 'Rudolfsheim-Fünfhaus', center: [16.32505, 48.19549], radiusM: 1306 },
  { nr: 16, name: 'Ottakring', center: [16.29644, 48.21495], radiusM: 3185 },
  { nr: 17, name: 'Hernals', center: [16.29569, 48.23523], radiusM: 3445 },
  { nr: 18, name: 'Währing', center: [16.31807, 48.23411], radiusM: 2656 },
  { nr: 19, name: 'Döbling', center: [16.32873, 48.26119], radiusM: 3257 },
  { nr: 20, name: 'Brigittenau', center: [16.37962, 48.24392], radiusM: 2092 },
  { nr: 21, name: 'Floridsdorf', center: [16.41533, 48.27951], radiusM: 4799 },
  { nr: 22, name: 'Donaustadt', center: [16.48782, 48.21438], radiusM: 8802 },
  { nr: 23, name: 'Liesing', center: [16.29349, 48.14107], radiusM: 6222 },
];

/** The district a place most likely lies in (nearest middle, measured in district sizes). */
export function districtAt([lon, lat]) {
  let best = null;
  for (const d of DISTRICTS) {
    const km = Math.hypot((lon - d.center[0]) * 74.4, (lat - d.center[1]) * 111.2);
    const score = km / (d.radiusM / 1000);
    if (!best || score < best.score) best = { d, score };
  }
  return best && best.score < 1.4 ? best.d : null;
}

/**
 * The district meant by what stands on a map: a postcode ("1210" -> 21) or a district's number or
 * name ("10.", "Favoriten"). null if neither says it.
 */
export function districtFromText({ postcode = null, district = null } = {}) {
  const pc = /\b1(\d\d)0\b/.exec(String(postcode || ''));
  const byNr = (n) => DISTRICTS.find((d) => d.nr === Number(n)) || null;
  if (pc && byNr(pc[1])) return byNr(pc[1]);
  const text = String(district || '').trim().toLowerCase();
  if (!text) return null;
  const pc2 = /\b1(\d\d)0\b/.exec(text);
  if (pc2 && byNr(pc2[1])) return byNr(pc2[1]);
  const nr = /^(\d{1,2})\.?(\s|$)/.exec(text);
  if (nr) return byNr(nr[1]);
  return DISTRICTS.find((d) => text.includes(d.name.toLowerCase())) || null;
}
