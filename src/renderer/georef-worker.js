/* Web worker: finds where a map screenshot lies inside a reference image (orthophoto mosaic or an
   earlier screenshot) with ORB features + RANSAC. Google's satellite pictures and the city's
   orthophoto differ in colour and contrast, so both are contrast-equalised (CLAHE) first, and the
   screenshot is tried at several sizes because its zoom level is unknown. */
/* global cv, importScripts */
importScripts('../vendor/opencv.js');

let ready = null;
function cvReady() {
  if (!ready) {
    ready = (async () => {
      // eslint-disable-next-line no-global-assign
      if (cv instanceof Promise) cv = await cv;
      else if (!cv.Mat) await new Promise((r) => { cv.onRuntimeInitialized = r; });
      return cv;
    })();
  }
  return ready;
}

/**
 * Whole-picture comparison: the map part of the screenshot, shrunk, is laid over the aerial photo in
 * every direction and size asked for; where the two agree best (normalised correlation of the
 * contrast-equalised pictures) is the answer. Unlike single matching points this still works when
 * the map shows a whole quarter and only a few street names.
 *   o.angles  degrees the map may be turned     o.scales  metres per screenshot pixel to try
 *   o.tw      short side of the shrunk map (px)  o.hint    [x, y] in the mosaic, o.maxDist metres around it
 *   o.resM    metres per mosaic pixel
 * Answers { dense: [{ score, angle, scale, affine }] } best first, one entry per direction/size tried
 * that is clearly different from the better ones (affine: screenshot pixel -> mosaic pixel).
 */
async function denseSearch({ shot, mosaic, crop, dense: o }) {
  const trash = [];
  const keep = (m) => (trash.push(m), m);
  const free = (...ms) => { for (const m of ms) m.delete(); };
  try {
    await cvReady();
    const clahe = keep(new cv.CLAHE(2.5, new cv.Size(8, 8)));
    const gray = (img) => {
      const src = cv.matFromImageData({ data: img.data, width: img.width, height: img.height });
      const g = keep(new cv.Mat());
      cv.cvtColor(src, g, cv.COLOR_RGBA2GRAY);
      src.delete();
      return g;
    };
    const sg = gray(shot);
    const x0 = Math.max(0, Math.round(crop[0])), y0 = Math.max(0, Math.round(crop[1]));
    const cw = Math.min(shot.width, Math.round(crop[2])) - x0, ch = Math.min(shot.height, Math.round(crop[3])) - y0;
    const part = keep(sg.roi(new cv.Rect(x0, y0, cw, ch)));
    const f = o.tw / Math.min(cw, ch);
    const small = keep(new cv.Mat());
    cv.resize(part, small, new cv.Size(Math.round(cw * f), Math.round(ch * f)), 0, 0, cv.INTER_AREA);
    const T = keep(new cv.Mat());
    clahe.apply(small, T);
    // the aerial photo only as fine as the finest size tried needs it
    const full = gray(mosaic);
    const kc = Math.min(1, o.resM / (Math.min(...o.scales) / f));
    let M = full;
    if (kc < 1) { M = keep(new cv.Mat()); cv.resize(full, M, new cv.Size(Math.round(full.cols * kc), Math.round(full.rows * kc)), 0, 0, cv.INTER_AREA); }
    const hx = o.hint[0] * kc, hy = o.hint[1] * kc, res = o.resM / kc;
    const all = [];
    const rot = keep(new cv.Mat());
    const size = new cv.Size(M.cols, M.rows);
    for (const [i, a] of o.angles.entries()) {
      const R = cv.getRotationMatrix2D(new cv.Point(hx, hy), -a, 1);
      cv.warpAffine(M, rot, R, size, cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar());
      R.delete();
      for (const g of o.scales) {
        const k = res / (g / f); // mosaic pixel -> template pixel
        const half = (o.maxDist + Math.max(T.rows, T.cols) * (g / f)) / res;
        const rx = Math.max(0, Math.floor(hx - half)), ry = Math.max(0, Math.floor(hy - half));
        const rw = Math.min(M.cols, Math.ceil(hx + half)) - rx, rh = Math.min(M.rows, Math.ceil(hy + half)) - ry;
        const w = Math.round(rw * k), h = Math.round(rh * k);
        if (w <= T.cols || h <= T.rows) continue;
        const roi = rot.roi(new cv.Rect(rx, ry, rw, rh));
        const scaled = new cv.Mat(), eq = new cv.Mat(), out = new cv.Mat();
        cv.resize(roi, scaled, new cv.Size(w, h), 0, 0, k < 1 ? cv.INTER_AREA : cv.INTER_LINEAR);
        clahe.apply(scaled, eq);
        cv.matchTemplate(eq, T, out, cv.TM_CCOEFF_NORMED);
        const mm = cv.minMaxLoc(out);
        all.push({ score: mm.maxVal, angle: a, scale: g, x: (mm.maxLoc.x / (w / rw) + rx) / kc, y: (mm.maxLoc.y / (h / rh) + ry) / kc });
        free(roi, scaled, eq, out);
      }
      if (i % 6 === 5) self.postMessage({ progress: (i + 1) / o.angles.length });
    }
    all.sort((p, q) => q.score - p.score);
    // best first; then only directions/sizes clearly different from the ones before
    const turn = (p, q) => { const d = Math.abs(p - q) % 360; return Math.min(d, 360 - d); };
    const picked = [];
    for (const c of all) {
      if (picked.some((p) => turn(p.angle, c.angle) <= 15 && Math.abs(c.scale / p.scale - 1) <= 0.2)) continue;
      picked.push(c);
      if (picked.length >= (o.top || 3)) break;
    }
    const [mx, my] = o.hint;
    for (const c of picked) {
      // screenshot pixel -> turned mosaic -> mosaic (turned back around the hint)
      const s = c.scale / o.resM;
      const al = Math.cos((c.angle * Math.PI) / 180), be = Math.sin((c.angle * Math.PI) / 180);
      const tx = c.x - x0 * s, ty = c.y - y0 * s;
      c.affine = [al * s, be * s, al * tx + be * ty + (1 - al) * mx - be * my, -be * s, al * s, -be * tx + al * ty + be * mx + (1 - al) * my];
    }
    self.postMessage({ ok: true, dense: picked });
  } catch (err) {
    self.postMessage({ ok: false, error: err?.message || String(err), dense: [] });
  } finally {
    for (const m of trash) { try { m.delete(); } catch { /* ignore */ } }
  }
}

self.onmessage = async (ev) => {
  if (ev.data.warm) { await cvReady().catch(() => {}); return; } // start OpenCV ahead of the first task
  if (ev.data.dense) { await denseSearch(ev.data); return; }
  const { shot, mosaic, crop, refCrop, scales = [1], fast = 7, equalize = true } = ev.data;
  const trash = [];
  const keep = (m) => (trash.push(m), m);
  try {
    await cvReady();
    const clahe = equalize ? keep(new cv.CLAHE(2.5, new cv.Size(8, 8))) : null;
    const gray = (img) => {
      const src = keep(cv.matFromImageData({ data: img.data, width: img.width, height: img.height }));
      const g = keep(new cv.Mat());
      cv.cvtColor(src, g, cv.COLOR_RGBA2GRAY);
      return g;
    };
    const prep = (g) => {
      if (!clahe) return g;
      const out = keep(new cv.Mat());
      clahe.apply(g, out);
      return out;
    };
    const maskFor = (rows, cols, [x0, y0, x1, y1]) => {
      const m = keep(cv.Mat.zeros(rows, cols, cv.CV_8UC1));
      const rx = Math.max(0, Math.round(x0)), ry = Math.max(0, Math.round(y0));
      const rw = Math.min(cols, Math.round(x1)) - rx, rh = Math.min(rows, Math.round(y1)) - ry;
      if (rw > 0 && rh > 0) {
        const roi = m.roi(new cv.Rect(rx, ry, rw, rh));
        roi.setTo(new cv.Scalar(255));
        roi.delete();
      }
      return m;
    };
    const orb = (n) => {
      const o = keep(new cv.ORB(n));
      if (typeof o.setFastThreshold === 'function') o.setFastThreshold(fast);
      return o;
    };

    // reference features once
    const ref = prep(gray(mosaic));
    const k2 = keep(new cv.KeyPointVector()), d2 = keep(new cv.Mat());
    orb(refCrop ? 10000 : 40000).detectAndCompute(ref, refCrop ? maskFor(ref.rows, ref.cols, refCrop) : keep(new cv.Mat()), k2, d2);
    const matcher = keep(new cv.BFMatcher(cv.NORM_HAMMING, false));
    const shotGray = gray(shot);

    const results = [];
    for (const f of scales) {
      const g = keep(new cv.Mat());
      cv.resize(shotGray, g, new cv.Size(Math.round(shot.width * f), Math.round(shot.height * f)), 0, 0, f < 1 ? cv.INTER_AREA : cv.INTER_CUBIC);
      const g1 = prep(g);
      const k1 = keep(new cv.KeyPointVector()), d1 = keep(new cv.Mat());
      orb(10000).detectAndCompute(g1, maskFor(g1.rows, g1.cols, crop.map((c) => c * f)), k1, d1);
      if (d1.rows < 10 || d2.rows < 10) continue;
      const knn = keep(new cv.DMatchVectorVector());
      matcher.knnMatch(d1, d2, knn, 2);
      const src = [], dst = [];
      for (let i = 0; i < knn.size(); i++) {
        const pair = knn.get(i);
        if (pair.size() < 2) continue;
        const a = pair.get(0), b = pair.get(1);
        if (a.distance < 0.9 * b.distance) {
          const p = k1.get(a.queryIdx).pt, q = k2.get(a.trainIdx).pt;
          src.push(p.x / f, p.y / f); // back to original screenshot pixels
          dst.push(q.x, q.y);
        }
      }
      if (src.length < 24) continue;
      const from = keep(cv.matFromArray(src.length / 2, 1, cv.CV_32FC2, src));
      const to = keep(cv.matFromArray(dst.length / 2, 1, cv.CV_32FC2, dst));
      const inliers = keep(new cv.Mat());
      const A = keep(cv.estimateAffine2D(from, to, inliers, cv.RANSAC, 5, 30000, 0.999, 10));
      if (A.empty()) continue;
      // How much of the screenshot do the agreeing points cover? (4 x 4 cells of the crop.)
      // Google Maps' own buttons look the same in every screenshot and match in a few spots only.
      const [cx0, cy0, cx1, cy1] = crop;
      const cells = new Set();
      let count = 0;
      for (let i = 0; i < inliers.rows; i++) {
        if (!inliers.data[i]) continue;
        count++;
        const gx = Math.min(3, Math.max(0, Math.floor(((src[2 * i] - cx0) / (cx1 - cx0)) * 4)));
        const gy = Math.min(3, Math.max(0, Math.floor(((src[2 * i + 1] - cy0) / (cy1 - cy0)) * 4)));
        cells.add(gy * 4 + gx);
      }
      results.push({ scale: f, affine: Array.from(A.data64F), inliers: count, cells: cells.size });
      self.postMessage({ progress: true });
      if (count >= 60) break; // clearly found
    }
    self.postMessage({ ok: true, results });
  } catch (err) {
    self.postMessage({ ok: false, error: err?.message || String(err) });
  } finally {
    for (const m of trash) { try { m.delete(); } catch { /* ignore */ } }
  }
};
