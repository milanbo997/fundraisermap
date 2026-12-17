// Automatic and manual georeferencing of the team leader's map screenshots.
import { mosaicAffineToMerc, tileXY, toMerc, applyAffine, groundScale, toLonLat, composeAffine, TILE_RES0 } from '../core/geo.mjs';
import { prepareLabels, labelFit, contradicts, fitFromLabels } from '../core/label-fit.mjs';
import { placeIndex, resolvePlaces, placeFit } from '../core/places.mjs';
import { districtFromText } from '../core/districts.mjs';

// The list of named places in Vienna (stations, quarters, parks, estates, hotels, restaurants …), loaded once.
let placesReady = null;
const loadPlaces = () => (placesReady ||= fetch(new URL('../data/orte.json', import.meta.url)).then((r) => r.json()).then(placeIndex)
  .catch(() => { placesReady = null; return new Map(); }));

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
const WEAK_INLIERS = 9; // enough together with street names that lie on their streets
const CONFIRMED_ENOUGH = 25; // inliers enough when the street labels agree too
// Two screenshots of different areas still share Google Maps' buttons and match there. A real
// overlap agrees all over the picture: at least this many of 4 x 4 cells.
const MIN_CELLS_EARLIER = 7;

/** Waits for a promise, but at most `ms`; then null. */
const within = (p, ms) => Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);

/** Centre (lon/lat) of the cropped part of a placed screenshot. */
const cropCenter = (affine, crop) => toLonLat(applyAffine(affine, [(crop[0] + crop[2]) / 2, (crop[1] + crop[3]) / 2]));

/**
 * Finds where the screenshot lies. First it waits for `hint` (where the street names on the map are,
 * read by Claude), then tries, in this order, until one match is clearly good:
 *   1. earlier, already placed screenshots near the hint (same Google Maps look -> matches best);
 *      without a hint the newest ones,
 *   2. orthophoto tiles around the hint – a small area, since the place is roughly known –,
 *      then around `center` (the current view) and Vienna.
 * @param hint Promise of { center: [lon, lat] } | null
 * @param hintMore () => Promise of the same, read a second time and thoroughly (asked only if needed)
 * @param onRough called with [lon, lat] as soon as the place is roughly known
 * @param refs [{ load: () => Promise<img>, crop, affine }] earlier georeferenced maps, most recent first
 * @returns {Promise<{affine, inliers, via, confirmed?, approx?}>}
 */
let running = 0; // placements going on right now (they share the processor cores)
// Whole-picture comparison (see georef-worker.js): how alike the map and the aerial photo must be.
// Right placements score 0.35-0.40 and about twice the next best direction; wrong ones about 0.1.
const WHOLE_MIN = 0.22; // below: not found
const WHOLE_SURE = 0.3; // from here, and clearly ahead of the next best, no further check is needed
const WHOLE_AHEAD = 1.5;

/**
 * @param area { center: [lon, lat], radiusM } search only there with the whole-picture comparison
 *             (the user chose a district)
 */
export async function autoGeoref({ img, crop, center, hint = null, hintMore = null, onRough = () => {}, area = null, assetBase, refs = [], radiusM = 1300, onProgress = () => {} }) {
  const shot = imageData(img);
  const t0 = performance.now();
  const mark = (what) => { if (globalThis.FM_DEBUG) console.error(`DBG ${((performance.now() - t0) / 1000).toFixed(1)} s ${what}`); };
  const worker = new Worker(new URL('./georef-worker.js', import.meta.url));
  /** Plausible matches of the screenshot (tried at several sizes) inside `ref`, best first. */
  let stuck = false; // the matcher did not answer: nothing more is asked of it
  const match = (ref, refCrop, scales, minScale, maxScale, minCells = 0, minInliers = MIN_INLIERS, w = worker) => new Promise((resolve) => {
    if (stuck) { resolve([]); return; }
    // never wait forever for the matcher: the map would stay "wird eingepasst …" and block the queue
    const timer = setTimeout(() => { if (w === worker) stuck = true; w.terminate(); resolve([]); }, 150000);
    w.onmessage = (ev) => {
      if (ev.data.progress) return;
      clearTimeout(timer);
      const ok = (ev.data.results || []).filter((r) => r.inliers >= minInliers && r.cells >= minCells && plausible(r.affine, minScale, maxScale));
      resolve(ok.sort((x, y) => y.inliers - x.inliers));
    };
    w.onerror = () => { clearTimeout(timer); resolve([]); };
    const copy = new Uint8ClampedArray(shot.data);
    w.postMessage(
      { shot: { data: copy, width: shot.width, height: shot.height }, mosaic: { data: ref.data, width: ref.width, height: ref.height }, crop, refCrop, scales },
      [copy.buffer, ref.data.buffer],
    );
  });
  // The whole-picture comparison is spread over several processor cores: each worker takes a share of
  // the directions. Maps placed at the same time share the cores.
  const pool = [worker];
  const coresNow = () => Math.max(1, Math.min(4, Math.floor(((navigator.hardwareConcurrency || 2) - 1) / Math.max(1, running))));
  // the workers start OpenCV (1-2 s) while Claude is still reading the map
  const warmUp = () => { while (pool.length < coresNow()) pool.push(new Worker(new URL('./georef-worker.js', import.meta.url))); for (const w of pool) w.postMessage({ warm: true }); };
  const turn = (p, q) => { const d = Math.abs(p - q) % 360; return Math.min(d, 360 - d); };
  const denseOn = (w, ref, o, onShare) => new Promise((resolve) => {
    const timer = setTimeout(() => { stuck = true; for (const x of pool) x.terminate(); resolve([]); }, 900000); // the largest district takes about 12 minutes
    w.onmessage = (ev) => {
      if (typeof ev.data.progress === 'number') { onShare(ev.data.progress); return; }
      if (ev.data.progress) return;
      clearTimeout(timer);
      resolve(ev.data.dense || []);
    };
    w.onerror = () => { clearTimeout(timer); resolve([]); };
    const copy = new Uint8ClampedArray(shot.data);
    w.postMessage({ dense: o, shot: { data: copy, width: shot.width, height: shot.height }, mosaic: ref, crop }, [copy.buffer, ref.data.buffer]);
  });
  /** Whole-picture comparison of the map with an aerial mosaic; `o` see denseSearch in the worker. */
  const dense = async (ref, o, say) => {
    if (stuck) return [];
    const n = o.angles.length >= 3 ? Math.min(coresNow(), o.angles.length) : 1;
    while (pool.length < n) pool.push(new Worker(new URL('./georef-worker.js', import.meta.url)));
    const share = new Array(n).fill(0);
    const parts = await Promise.all(Array.from({ length: n }, (_, k) => {
      // every worker gets its own copy of the aerial picture (the last one the original)
      const data = k < n - 1 ? new Uint8ClampedArray(ref.data) : ref.data;
      const mine = { ...o, angles: o.angles.filter((_, i) => i % n === k), top: Math.max(3, o.top || 3) };
      return denseOn(pool[k], { data, width: ref.width, height: ref.height }, mine, (p) => {
        share[k] = p;
        if (say) onProgress(`${say} ${Math.round((share.reduce((a, b) => a + b, 0) / n) * 100)} %`);
      });
    }));
    // best first; then only directions/sizes clearly different from the ones before (as in the worker)
    const picked = [];
    for (const c of parts.flat().sort((a, b) => b.score - a.score)) {
      if (picked.some((q) => turn(q.angle, c.angle) <= 15 && Math.abs(c.scale / q.scale - 1) <= 0.2)) continue;
      picked.push(c);
      if (picked.length >= (o.top || 3)) break;
    }
    return picked;
  };
  const steps = (from, to, by) => Array.from({ length: Math.round((to - from) / by) + 1 }, (_, i) => from + i * by);
  const mid = [(crop[0] + crop[2]) / 2, (crop[1] + crop[3]) / 2];
  const halfDiag = Math.hypot(crop[2] - crop[0], crop[3] - crop[1]) / 2;
  const pixelOf = (lonlat, mo, z) => { const [tx, ty] = tileXY(toMerc(lonlat), z); return [(tx - mo.tx0) * 256, (ty - mo.ty0) * 256]; };
  // [template width, angle step, size step, metres around, angle steps each way, size steps each way]
  const EXACT = [[200, 1, 1.012, 400, 3, 4], [440, 0.25, 1.004, 150, 3, 4]];
  // after a placement by street names, which is right to 10-30 m already: far fewer tries
  const EXACT_NEAR = [[200, 1, 1.012, 150, 2, 3], [440, 0.3, 1.005, 60, 1, 2]];
  /**
   * Compares the map exactly with the aerial photo around a placement that is roughly right.
   * @param start { affine (to mercator), angle (degrees), scale (metres per picture pixel) }
   * @returns {Promise<{ affine, score } | null>} score about 0.35 where the map really is, about 0.1 elsewhere
   */
  async function exact(start, stages = EXACT) {
    let { affine, angle, scale } = start;
    let score = 0;
    for (const [tw, da, ds, dist, na, ns] of stages) {
      const mc = toLonLat(applyAffine(affine, mid));
      const ground = groundScale(mc[1]);
      const m2 = await orthoMosaic(assetBase, 15, toMerc(mc), (halfDiag * scale + dist + 300) / ground);
      mark(`exact ${tw}: mosaic ${m2.data.width}x${m2.data.height}`);
      const r = await dense(m2.data, {
        angles: steps(-na, na, 1).map((i) => angle + i * da), scales: steps(-ns, ns, 1).map((i) => scale * ds ** i),
        tw, maxDist: dist + halfDiag * scale, hint: pixelOf(mc, m2, 15), resM: (TILE_RES0 / 2 ** 15) * ground, top: 1,
      });
      if (!r.length) return null;
      ({ angle, scale, score } = r[0]);
      affine = mosaicAffineToMerc(r[0].affine, 15, m2.tx0, m2.ty0);
      if (tw === 200 && stages.length > 1 && score < 0.12) return null; // clearly not here: the last, slowest step is not needed
    }
    return { affine, score };
  }
  /**
   * Looks for the map within `aroundM` metres of `at`: roughly in all directions and sizes, then
   * exactly around the best. Most screenshots are (nearly) north-up, so those directions come first;
   * only if the map is not found that way, all others are tried. null if nothing stands out.
   * @returns {Promise<{ affine, score, ahead } | null>}
   */
  async function wholePicture(at, aroundM, say) {
    const ground = groundScale(at[1]);
    const z = aroundM > 2600 ? 14 : 15; // a whole district: coarser tiles are enough for the rough search
    const resM = (TILE_RES0 / 2 ** z) * ground;
    const scales = [];
    for (let g = 0.6; g <= 5; g *= 1.04) scales.push(g);
    const northUp = steps(-12, 12, 3).map((a) => (a + 360) % 360);
    const passes = [northUp, steps(0, 357, 3).filter((a) => !northUp.includes(a))];
    const tries = [];
    let roughBest = [];
    for (const [n, angles] of passes.entries()) {
      // the worker takes the picture data over, so each pass needs its own mosaic (tiles come from the cache)
      const m = await orthoMosaic(assetBase, z, toMerc(at), (aroundM + 2800) / ground);
      const rough = await dense(m.data, { angles, scales, tw: 64, maxDist: aroundM, hint: pixelOf(at, m, z), resM, top: 2 }, say);
      roughBest = [...roughBest, ...rough].sort((a, b) => b.score - a.score);
      if (say) onProgress('Genaue Lage wird bestimmt …');
      for (const start of rough.slice(0, 2)) {
        if (start.score < Math.max(0.15, rough[0].score * 0.8)) break; // far behind the best: not worth the time
        const e = await exact({ affine: mosaicAffineToMerc(start.affine, z, m.tx0, m.ty0), angle: start.angle, scale: start.scale });
        if (e) tries.push(e);
        if (e && e.score >= WHOLE_SURE) break;
      }
      tries.sort((a, b) => b.score - a.score);
      // found beyond doubt (a wrong place scores about 0.1): the other directions need not be tried
      if (tries[0]?.score >= WHOLE_SURE) return { affine: tries[0].affine, score: tries[0].score, ahead: Math.max(WHOLE_AHEAD, tries[0].score / Math.max(0.01, tries[1]?.score || 0.12)) };
      if (n === 0 && say) onProgress(say);
    }
    if (!tries.length || tries[0].score < WHOLE_MIN) return null;
    // how far ahead of the next best direction: after the exact look if there was one, else from the rough search
    const ahead = tries[1] ? tries[0].score / Math.max(0.01, tries[1].score) : roughBest[0].score / Math.max(0.01, roughBest[1]?.score || 0.01);
    return { affine: tries[0].affine, score: tries[0].score, ahead };
  }

  // Small screenshots (WhatsApp shrinks them) are enlarged, big ones reduced, until features match.
  const sizes = shot.width < 700 ? [2, 1.4, 1, 0.75] : [1, 0.75, 1.4, 0.5, 2];

  const found = [];
  // A match the street labels confirm counts double; one they clearly contradict is dropped
  // (Google Maps looks alike everywhere, so image matching alone can land in the wrong street).
  const score = (c) => c.inliers * (c.confirmed ? 2 : 1);
  const best = () => found.reduce((x, y) => (!x || score(y) > score(x) ? y : x), null);
  const done = () => { const b = best(); return !!b && (b.inliers >= GOOD_ENOUGH || (b.confirmed && b.inliers >= CONFIRMED_ENOUGH)); };
  let labels = [];
  let whole = null; // result of the whole-picture comparison
  let fromLabels = null;
  let near = null;
  let places = []; // other names on the map (station, quarter, park, shop …) and where they are in Vienna
  let district = null; // the district a postcode or name on the map tells, if nothing else tells the place
  let at = null; // where the map roughly is: from the street names, else from those places
  /** Do the named places lie where a placement puts them? */
  const placesAt = (affine) => placeFit((px) => toLonLat(applyAffine(affine, px)), places);
  const placesAgree = (affine) => { const p = placesAt(affine); return p.good >= 2 && p.good > p.bad; };
  const placesAgainst = (affine) => { const p = placesAt(affine); return p.bad >= 2 && p.good === 0; };
  const add = (cand) => {
    if (labels.length >= 3 && contradicts(cand.affine, labels)) return;
    if (placesAgainst(cand.affine)) return;
    if (labels.length >= 2) {
      const f = labelFit(cand.affine, labels);
      cand.confirmed = f.n >= 3 ? f.good >= 3 && f.good / f.n >= 0.6 : f.good === f.n;
    }
    if (placesAgree(cand.affine)) cand.confirmed = true;
    // a weak match (zoomed-out maps match only a little) counts only if the street names agree
    if (cand.inliers < MIN_INLIERS && !cand.confirmed) return;
    found.push(cand);
  };
  running++;
  try {
    // While Claude reads the names on the map (a few seconds), the newest earlier maps are compared
    // already: leaders often send the same area again, and then the answer is there at once.
    const refMatches = new Map(); // ref -> its matches
    const matchRef = async (ref, w = worker) => {
      if (refMatches.has(ref)) return;
      const refImg = await ref.load().catch(() => null);
      const rs = refImg ? await match(imageData(refImg), ref.crop, [1, 2, 0.5], 0.2, 5, MIN_CELLS_EARLIER, MIN_INLIERS, w) : [];
      if (!refMatches.has(ref)) refMatches.set(ref, rs);
    };
    warmUp();
    let hintThere = !hint;
    // on a worker of its own: if the street names are enough, the placement does not wait for this
    const earlyWorker = area || !hint || !refs.length ? null : new Worker(new URL('./georef-worker.js', import.meta.url));
    if (earlyWorker) pool.push(earlyWorker); // (only so that it is closed at the end; it gets no share of the search)
    const early = earlyWorker ? (async () => { for (const ref of refs.slice(0, 2)) { if (hintThere) break; await matchRef(ref, earlyWorker); } })() : Promise.resolve();
    if (hint) onProgress('Lese die Namen auf der Karte …');
    near = hint ? await within(hint, 90000) : null;
    hintThere = true;
    mark('names read');
    // enough street names: they place the map faster than the comparison with earlier maps would end
    if (earlyWorker && fitFromLabels(prepareLabels(near?.labels))) { earlyWorker.terminate(); pool.splice(pool.indexOf(earlyWorker), 1); } else await early;
    mark('early maps compared');
    let labelCenter = null;
    /** Takes over what was read from the map: street labels, other places, postcode. */
    const takeHint = async () => {
      labels = prepareLabels(near?.labels);
      // Where the labels alone put the map: a better middle for the aerial search than the addresses
      // (house number 1 is where a street starts, not where the map is).
      fromLabels = fitFromLabels(labels);
      labelCenter = fromLabels ? cropCenter(fromLabels.affine, crop) : null;
      // Other names on the map: stations, quarters ("Sonnwendviertel"), parks, estates, hotels, restaurants.
      // They tell the place when street names are missing, and check a placement like the street names do.
      let placeCenter = null;
      places = [];
      if (near?.placesRead?.length) {
        const r = resolvePlaces(near.placesRead, await loadPlaces(), labelCenter || near.center || null);
        places = r.places;
        placeCenter = r.center;
      }
      at = near?.center || placeCenter;
    };
    await takeHint();
    // Neither streets nor places tell where the map is: Claude reads once more, thoroughly (slower).
    let readTwice = false;
    const readMore = async () => {
      if (readTwice || !hintMore) return false;
      readTwice = true;
      onProgress('Lese die Karte noch einmal gründlich …');
      const more = await within(hintMore(), 120000);
      if (!more) return false;
      near = {
        ...(near || {}), ...more,
        center: near?.center || more.center,
        labels: more.labels?.length > (near?.labels?.length || 0) ? more.labels : near?.labels,
        placesRead: [...(near?.placesRead || []), ...(more.placesRead || [])],
        postcode: near?.postcode || more.postcode, districtRead: near?.districtRead || more.districtRead,
      };
      await takeHint();
      return true;
    };
    if (!area && !at) await readMore();
    if (at || labelCenter) onRough(labelCenter || at); // the area info can be loaded meanwhile
    const takeRefMatches = () => {
      for (const [ref, rs] of refMatches) {
        if (ref.taken) continue;
        ref.taken = true;
        for (const r of rs) {
          const cand = { affine: composeAffine(ref.affine, r.affine), inliers: r.inliers, via: 'frühere Karte' };
          if (!at || kmApart(at, cropCenter(cand.affine, crop)) <= 2) add(cand);
        }
      }
    };
    const finish = () => { const b = best(); return b.inliers < MIN_INLIERS ? { ...b, approx: true } : b; };
    if (!area) {
      // 1. an earlier map of the same area matched while Claude was reading
      takeRefMatches();
      if (done()) return finish();
      mark('start street-name placement');
      // 2. Enough street names: they give place, direction and size to 10-30 m; one exact comparison
      //    with the aerial photo around that does the rest, without the long search.
      if (fromLabels) {
        onProgress('Lage aus den Straßennamen – genauer Abgleich mit dem Luftbild …');
        const [a, b, , d] = fromLabels.affine;
        const start = { affine: fromLabels.affine, angle: (Math.atan2(b, a) * 180) / Math.PI, scale: Math.hypot(a, d) * groundScale(labelCenter[1]) };
        let e = await exact(start, EXACT_NEAR);
        if (!e || e.score < WHOLE_MIN) e = await exact(start); // not found that close: look a bit wider
        mark(`exact after street names: ${e ? e.score.toFixed(2) : 'nothing'}`);
        if (e && e.score >= WHOLE_MIN && !contradicts(e.affine, labels) && !placesAgainst(e.affine)) {
          return { affine: e.affine, inliers: 0, score: e.score, via: 'Gesamtbild', confirmed: true, approx: false };
        }
      }
      // 3. earlier maps near the place (others cannot match and only cost time; a "match" with one
      //    far away would be wrong anyway: Google Maps looks the same everywhere)
      const candidates = at
        ? refs.map((r) => ({ r, km: kmApart(at, cropCenter(r.affine, r.crop)) })).filter((x) => x.km <= 2).sort((x, y) => x.km - y.km).map((x) => x.r).slice(0, 2)
        : refs.slice(0, 3);
      for (const [i, ref] of candidates.entries()) {
        if (refMatches.has(ref)) continue;
        onProgress(`Vergleich mit früherer Karte ${i + 1} …`);
        await matchRef(ref);
        takeRefMatches();
        if (done()) return finish();
      }
    }
    // Nothing tells the place, but a postcode or district name stands on the map: search that district.
    district = !area && !at && near ? districtFromText({ postcode: near.postcode, district: near.districtRead }) : null;
    // 4. The whole picture against the aerial photo, around the names (or in the district the user
    //    chose). Clearly found and not against the names: done, without the slower search.
    if (area || at || district) {
      const say = area ? 'Suche im gewählten Bezirk …'
        : district ? `Suche im ${district.nr}. Bezirk (${district.name}), der auf der Karte steht …`
          : 'Vergleiche das ganze Kartenbild mit dem Luftbild …';
      onProgress(say);
      const w = area ? await wholePicture(area.center, area.radiusM, say)
        : district ? await wholePicture(district.center, district.radiusM + 800, say)
          : await wholePicture(labelCenter || at, labelCenter ? 1500 : near?.center ? 2500 : 2000, say);
      if (globalThis.FM_DEBUG) console.error('DBG whole', JSON.stringify({ w: w && { score: w.score, ahead: w.ahead }, places: w && placesAt(w.affine), n: places.length, at }));
      if (w && !(labels.length >= 3 && contradicts(w.affine, labels)) && !placesAgainst(w.affine)) {
        const f = labels.length >= 2 ? labelFit(w.affine, labels) : null;
        const confirmed = (!!f && (f.n >= 3 ? f.good >= 3 && f.good / f.n >= 0.6 : f.good === f.n)) || placesAgree(w.affine);
        whole = { affine: w.affine, inliers: 0, score: w.score, via: 'Gesamtbild', confirmed, approx: !(confirmed || (w.score >= WHOLE_SURE && w.ahead >= WHOLE_AHEAD)) };
      }
      if (area) {
        if (!whole) throw new Error('Im gewählten Bezirk wurde die Karte nicht gefunden. Anderen Bezirk wählen oder von Hand einpassen.');
        return whole;
      }
      if (whole && !whole.approx) return whole;
    }
    // too few street names for a placement by them alone: a second, thorough reading may find more
    if (!whole && !fromLabels) await readMore();
    // Where to search the aerial photo: where the street names put the map (then nowhere else – a
    // search all over Vienna would only cost minutes), else around the streets found, else around
    // the current view and then all over Vienna.
    const VIENNA = [16.3725, 48.2085];
    const stages = labelCenter
      ? [{ z: 17, at: labelCenter, radius: radiusM * 0.6 }, { z: 16, at: labelCenter, radius: radiusM }]
      : at
        ? [{ z: 17, at, radius: radiusM * 0.6 }, { z: 16, at, radius: radiusM * 1.6 }]
        : [
          { z: 17, at: center, radius: radiusM },
          { z: 16, at: center, radius: radiusM },
          { z: 16, at: center, radius: radiusM * 2.2, wide: true },
          { z: 16, at: VIENNA, radius: radiusM * 2.6, wide: true },
        ];
    for (const st of stages) {
      if (done()) break;
      if (st.wide && best()) break; // a normal match exists, no need to search wider
      onProgress(st.wide ? 'Größere Suche über Wien …' : `Vergleich mit dem Luftbild (Stufe ${st.z}) …`);
      const m = await orthoMosaic(assetBase, st.z, toMerc(st.at), st.radius / groundScale(st.at[1]));
      for (const res of await match(m.data, null, sizes, 0.2, 5, 0, labels.length >= 2 ? WEAK_INLIERS : MIN_INLIERS)) {
        add({ affine: mosaicAffineToMerc(res.affine, st.z, m.tx0, m.ty0), inliers: res.inliers, via: 'Luftbild' });
      }
    }
  } finally {
    running--;
    for (const w of pool) w.terminate();
  }
  let result = best();
  if (result && result.inliers < MIN_INLIERS) result = { ...result, approx: true }; // weak match: to be checked
  // no matching points, but the whole picture looked alike somewhere: that place, to be checked
  if (!result && whole) result = whole;
  if (!result) {
    // No picture match: the street labels alone still give the place (to ~10–30 m), to be checked.
    if (fromLabels) result = { affine: fromLabels.affine, inliers: 0, labels: fromLabels.good, via: 'Straßennamen', approx: true };
  }
  if (!result) {
    // say why, so it is clear what helps
    const why = !hint ? ''
      : !near ? ' Die Straßennamen konnten nicht gelesen werden (Claude nicht erreichbar?).'
        : district ? ` Auf der Karte steht der ${district.nr}. Bezirk (${district.name}), aber dort wurde sie im Luftbild nicht gefunden.`
        : !at ? ' Auf der Karte waren weder Straßennamen, die zusammenpassen, noch bekannte Orte (Bahnhof, Park, Viertel …) oder eine Postleitzahl zu finden.'
          : ` Auf der Karte sind nur ${labels.length} Straßennamen lesbar – zu wenige, um sie allein damit einzupassen.`;
    throw new Error(`Keine sichere Übereinstimmung gefunden.${why} Bitte von Hand einpassen.`);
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
