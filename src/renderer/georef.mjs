// Automatic and manual georeferencing of the team leader's map screenshots.
import { mosaicAffineToMerc, tileXY, toMerc, applyAffine, groundScale, toLonLat, composeAffine } from '../core/geo.mjs';

/** Guesses the map area of a phone screenshot (cuts status bar, search bar, chips and bottom sheet). */
export function guessCrop(img) {
  const w = img.naturalWidth, h = img.naturalHeight;
  if (h < w * 1.3) return [0, 0, w, h]; // not a phone screenshot
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h).data;
  const whiteShare = (y) => {
    let n = 0;
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) n++;
    }
    return n / Math.ceil(w / 2);
  };
  let top = 0;
  for (let y = 0; y < h * 0.3; y++) if (whiteShare(y) > 0.55) top = y + 6;
  let bottom = h;
  for (let y = Math.floor(h * 0.55); y < h; y++) {
    if (whiteShare(y) > 0.8) { bottom = y - 6; break; }
  }
  if (bottom - top < h * 0.3) return [0, 0, w, h];
  return [0, top, w, bottom];
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Bild konnte nicht geladen werden: ${url}`));
    img.src = url;
  });
}

function imageData(img) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** Orthophoto mosaic at zoom z around a mercator centre. */
async function orthoMosaic(assetBase, z, [cx, cy], r) {
  const [tx0f, ty0f] = tileXY([cx - r, cy + r], z);
  const [tx1f, ty1f] = tileXY([cx + r, cy - r], z);
  const tx0 = Math.floor(tx0f), ty0 = Math.floor(ty0f), tx1 = Math.floor(tx1f), ty1 = Math.floor(ty1f);
  const W = (tx1 - tx0 + 1) * 256, H = (ty1 - ty0 + 1) * 256;
  const mc = document.createElement('canvas');
  mc.width = W; mc.height = H;
  const mctx = mc.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let x = tx0; x <= tx1; x++) {
    for (let y = ty0; y <= ty1; y++) {
      jobs.push(loadImage(`${assetBase}tiles/ortho/${z}/${y}/${x}.jpeg`)
        .then((t) => mctx.drawImage(t, (x - tx0) * 256, (y - ty0) * 256))
        .catch(() => {}));
    }
  }
  await Promise.all(jobs);
  return { data: mctx.getImageData(0, 0, W, H), tx0, ty0 };
}

/** Is a fitted affine a plausible map screenshot transform (north-up-ish, no shear, sane scale)? */
function plausible([a, b, , d, e], minScale = 0.2, maxScale = 5) {
  const sx = Math.hypot(a, d), sy = Math.hypot(b, e);
  const shear = Math.abs(a * b + d * e) / (sx * sy);
  return sx / sy < 1.15 && sy / sx < 1.15 && shear < 0.1 && sx > minScale && sx < maxScale;
}

const GOOD_ENOUGH = 40; // inliers at which we stop trying further references
const MIN_INLIERS = 15;
// Two screenshots of different areas still share Google Maps' buttons and match there. A real
// overlap agrees all over the picture: at least this many of 4 x 4 cells.
const MIN_CELLS_EARLIER = 7;

/**
 * Finds where the screenshot lies. Tries, in this order, until one match is clearly good:
 *   1. earlier, already placed screenshots (same Google Maps look -> matches best),
 *   2. orthophoto tiles at zoom 17 and 16 around `hint` (where the street names on the map are),
 *      then around `center` (the current view) and Vienna.
 * @param hint Promise of { center: [lon, lat] } | null – read from the map's street names
 * @param refs [{ img, crop, affine }] earlier georeferenced maps, most recent first
 * @returns {Promise<{affine, inliers, via}>}
 */
export async function autoGeoref({ img, crop, center, hint = null, assetBase, refs = [], radiusM = 1300, onProgress = () => {} }) {
  const shot = imageData(img);
  const worker = new Worker(new URL('./georef-worker.js', import.meta.url));
  /** Best plausible match of the screenshot (tried at several sizes) inside `ref`, or null. */
  const match = (ref, refCrop, scales, minScale, maxScale, minCells = 0) => new Promise((resolve) => {
    worker.onmessage = (ev) => {
      if (ev.data.progress) return;
      const ok = (ev.data.results || []).filter((r) => r.inliers >= MIN_INLIERS && r.cells >= minCells && plausible(r.affine, minScale, maxScale));
      resolve(ok.reduce((x, y) => (!x || y.inliers > x.inliers ? y : x), null));
    };
    worker.onerror = () => resolve(null);
    const copy = new Uint8ClampedArray(shot.data);
    worker.postMessage(
      { shot: { data: copy, width: shot.width, height: shot.height }, mosaic: { data: ref.data, width: ref.width, height: ref.height }, crop, refCrop, scales },
      [copy.buffer, ref.data.buffer],
    );
  });
  // Small screenshots (WhatsApp shrinks them) are enlarged, big ones reduced, until features match.
  const sizes = shot.width < 700 ? [2, 1.4, 1, 0.75] : [1, 0.75, 1.4, 0.5, 2];

  const found = [];
  const best = () => found.reduce((x, y) => (!x || y.inliers > x.inliers ? y : x), null);
  try {
    for (const [i, ref] of refs.slice(0, 3).entries()) {
      onProgress(`Vergleich mit früherer Karte ${i + 1} …`);
      const r = await match(imageData(ref.img), ref.crop, [1, 2, 0.5], 0.2, 5, MIN_CELLS_EARLIER);
      if (!r) continue;
      found.push({ affine: composeAffine(ref.affine, r.affine), inliers: r.inliers, via: 'frühere Karte' });
      if (r.inliers >= GOOD_ENOUGH) break;
    }
    // Where the street names on the map are: a match of an earlier map far away from there is wrong
    // (Google Maps looks the same everywhere), and the aerial search starts there.
    const near = await Promise.resolve(hint).catch(() => null);
    if (near?.center) {
      const far = (f) => kmApart(near.center, toLonLat(applyAffine(f.affine, [(crop[0] + crop[2]) / 2, (crop[1] + crop[3]) / 2]))) > 2;
      for (let i = found.length - 1; i >= 0; i--) if (far(found[i])) found.splice(i, 1);
    }
    // Near the street names, then near the current view; if nothing fits, a wider search.
    const VIENNA = [16.3725, 48.2085];
    const stages = [
      ...(near?.center ? [{ z: 17, at: near.center, radius: radiusM }, { z: 16, at: near.center, radius: radiusM }] : []),
      { z: 17, at: center, radius: radiusM },
      { z: 16, at: center, radius: radiusM },
      { z: 16, at: center, radius: radiusM * 2.2, wide: true },
      { z: 16, at: VIENNA, radius: radiusM * 2.6, wide: true },
    ];
    for (const st of stages) {
      if ((best()?.inliers || 0) >= GOOD_ENOUGH) break;
      if (st.wide && best()) break; // a normal match exists, no need to search wider
      onProgress(st.wide ? 'Größere Suche über Wien …' : `Vergleich mit dem Luftbild (Stufe ${st.z}) …`);
      const m = await orthoMosaic(assetBase, st.z, toMerc(st.at), st.radius / groundScale(st.at[1]));
      const res = await match(m.data, null, sizes, 0.2, 5);
      if (!res) continue;
      found.push({ affine: mosaicAffineToMerc(res.affine, st.z, m.tx0, m.ty0), inliers: res.inliers, via: 'Luftbild' });
    }
  } finally {
    worker.terminate();
  }
  const result = best();
  if (!result) {
    throw new Error('Keine sichere Übereinstimmung gefunden. Bitte von Hand einpassen oder die Karte näher an das Gebiet schieben und erneut versuchen.');
  }
  return result;
}

/** Distance in km between two [lon, lat] in Vienna (good enough for a few km). */
function kmApart(a, b) {
  return Math.hypot((a[0] - b[0]) * 74.4, (a[1] - b[1]) * 111.2);
}

/** Centre of a georeferenced map (lon/lat). */
export function mapCenter(map) {
  const [x0, y0, x1, y1] = map.crop;
  return toLonLat(applyAffine(map.affine, [(x0 + x1) / 2, (y0 + y1) / 2]));
}
