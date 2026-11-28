// Builds src/data/studentenheime.json from the student-dorm list (Word file copied from studium.at by hand).
//   NODE_USE_ENV_PROXY=1 node tools/build-dorms.cjs <liste.docx>
// Addresses are located with the address service of Stadt Wien (OGD).
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function docxText(file) {
  // minimal .docx reader: word/document.xml from the zip, paragraphs as lines
  const buf = fs.readFileSync(file);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < buf.readUInt16LE(eocd + 10); i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const local = buf.readUInt32LE(p + 42);
    if (name === 'word/document.xml') {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      const xml = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
      const dec = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
      return (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || [])
        .map((para) => dec((para.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')).trim())
        .filter(Boolean);
    }
    p += 46 + nlen + elen + clen;
  }
  throw new Error('word/document.xml nicht gefunden');
}

/** name / [status] / address "…, 1xxx Wien" / "Plätze gesamtN" */
function parseList(lines) {
  const out = [];
  let cur = null;
  for (const l of lines) {
    const places = l.match(/^Plätze gesamt\s*(\d+)/i);
    if (places) { if (cur) { cur.places = Number(places[1]); out.push(cur); } cur = null; continue; }
    if (/,\s*1\d\d0\s+Wien\s*$/.test(l) && cur) { cur.address = l.replace(/\s+,/g, ',').trim(); continue; }
    if (!cur) cur = { name: l };
  }
  return out;
}

/** "Sonnenallee 41 / Ecke Maria-Tusch-Straße, 1220 Wien" -> { street: "Sonnenallee", number: "41", plz: "1220" } */
function splitAddress(a) {
  const plz = (a.match(/(1\d\d0)\s+Wien/) || [])[1];
  let s = a.replace(/,\s*1\d\d0\s+Wien\s*$/, '').replace(/\(.*?\)|".*?"|„.*?“/g, '').replace(/\s*\/\s*Ecke.*$/i, '').trim();
  const m = s.match(/^(.*?)\s+(\d+\s*[a-zA-Z]?(?:\s*-\s*\d+\s*[a-zA-Z]?)?)\b/);
  if (!m) return { street: s, number: '', plz };
  return { street: m[1].trim(), number: m[2].replace(/\s+/g, ''), plz };
}

async function locate(street, number, plz) {
  const q = async (address) => {
    const url = `https://data.wien.gv.at/daten/OGDAddressService.svc/GetAddressInfo?${new URLSearchParams({ Address: address, crs: 'EPSG:4326' })}`;
    for (let i = 0; i < 3; i++) {
      try { const r = await fetch(url); if (r.ok) return (await r.json()).features || []; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
    return [];
  };
  const district = plz ? String(Number(plz.slice(1, 3))) : null;
  let fs1 = await q(`${street} ${number}`.trim());
  if (district) fs1 = fs1.filter((f) => String(f.properties.Bezirk) === district).concat(fs1.filter((f) => String(f.properties.Bezirk) !== district));
  const withNum = fs1.find((f) => f.properties.StreetNumber);
  const hit = withNum || fs1[0];
  if (!hit) return null;
  return { lon: hit.geometry.coordinates[0], lat: hit.geometry.coordinates[1], found: hit.properties.Adresse, exact: !!withNum && Number(hit.properties.Ranking || 0) < 1 };
}

(async () => {
  const lines = docxText(process.argv[2]);
  const dorms = parseList(lines);
  const out = [];
  for (const d of dorms) {
    const { street, number, plz } = splitAddress(d.address || '');
    const loc = await locate(street, number, plz);
    out.push({ name: d.name, address: d.address, places: d.places || null, ...(loc || {}), approx: !loc || !loc.exact });
    console.log(`${loc ? (loc.exact ? 'ok ' : '~  ') : '-- '} ${d.address}  ->  ${loc?.found || 'nicht gefunden'}`);
  }
  const file = path.join(__dirname, '..', 'src', 'data', 'studentenheime.json');
  fs.writeFileSync(file, JSON.stringify({ source: 'studium.at (Liste von Hand übernommen)', updated: new Date().toISOString().slice(0, 10), dorms: out }, null, 1));
  console.log(`${out.length} Heime gespeichert in ${file}`);
})();
