// Automatic and manual georeferencing of Faraz' map screenshots.
import { mosaicAffineToMerc, tileXY, toMerc, applyAffine, groundScale, toLonLat } from '../core/geo.mjs';

const Z = 17;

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

/**
 * Finds the screenshot inside orthophoto tiles around `center` ([lon,lat]).
 * @returns {Promise<{affine, inliers, rmsMeters:null}>}
 */
export async function autoGeoref({ img, crop, center, assetBase, radiusM = 1600, onProgress = () => {} }) {
  const [cx, cy] = toMerc(center);
  const r = radiusM / groundScale(center[1]);
  const [tx0f, ty0f] = tileXY([cx - r, cy + r], Z);
  const [tx1f, ty1f] = tileXY([cx + r, cy - r], Z);
  const tx0 = Math.floor(tx0f), ty0 = Math.floor(ty0f), tx1 = Math.floor(tx1f), ty1 = Math.floor(ty1f);
  const W = (tx1 - tx0 + 1) * 256, H = (ty1 - ty0 + 1) * 256;

  onProgress('Luftbild wird geladen …');
  const mc = document.createElement('canvas');
  mc.width = W; mc.height = H;
  const mctx = mc.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let x = tx0; x <= tx1; x++) {
    for (let y = ty0; y <= ty1; y++) {
      jobs.push(loadImage(`${assetBase}tiles/ortho/${Z}/${y}/${x}.jpeg`)
        .then((t) => mctx.drawImage(t, (x - tx0) * 256, (y - ty0) * 256))
        .catch(() => {}));
    }
  }
  await Promise.all(jobs);

  const sc = document.createElement('canvas');
  sc.width = img.naturalWidth; sc.height = img.naturalHeight;
  const sctx = sc.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(img, 0, 0);
  const shot = sctx.getImageData(0, 0, sc.width, sc.height);
  const mosaic = mctx.getImageData(0, 0, W, H);

  onProgress('Screenshot wird gesucht …');
  const worker = new Worker(new URL('./georef-worker.js', import.meta.url));
  try {
    const result = await new Promise((resolve, reject) => {
      worker.onmessage = (ev) => {
        if (ev.data.progress) return onProgress(ev.data.progress);
        if (ev.data.ok) resolve(ev.data);
        else reject(new Error(ev.data.error));
      };
      worker.onerror = (e) => reject(new Error(e.message || 'Fehler in der Bilderkennung'));
      worker.postMessage(
        { shot: { data: shot.data, width: shot.width, height: shot.height }, mosaic: { data: mosaic.data, width: W, height: H }, crop },
        [shot.data.buffer, mosaic.data.buffer],
      );
    });
    const [a, b, , d, e] = result.affine;
    const sx = Math.hypot(a, d), sy = Math.hypot(b, e);
    const shear = Math.abs(a * b + d * e) / (sx * sy);
    if (result.inliers < 15 || sx / sy > 1.15 || sy / sx > 1.15 || shear > 0.1 || sx < 0.2 || sx > 5) {
      throw new Error(`Keine sichere Übereinstimmung (${result.inliers} Treffer). Bitte von Hand einpassen oder die Karte näher an das Gebiet schieben.`);
    }
    return { affine: mosaicAffineToMerc(result.affine, Z, tx0, ty0), inliers: result.inliers };
  } finally {
    worker.terminate();
  }
}

/** Centre of a georeferenced map (lon/lat). */
export function mapCenter(map) {
  const [x0, y0, x1, y1] = map.crop;
  return toLonLat(applyAffine(map.affine, [(x0 + x1) / 2, (y0 + y1) / 2]));
}
