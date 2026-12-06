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

self.onmessage = async (ev) => {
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
