/* Web worker: finds where a map screenshot lies inside an orthophoto mosaic (ORB features + RANSAC). */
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

function toGray(rgba, w, h) {
  const src = cv.matFromImageData({ data: rgba, width: w, height: h });
  const gray = new cv.Mat();
  cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
  src.delete();
  return gray;
}

self.onmessage = async (ev) => {
  // shot: the new screenshot; mosaic: reference image (orthophoto tiles or an earlier screenshot)
  const { shot, mosaic, crop, refCrop, fast = 10 } = ev.data;
  const trash = [];
  const keep = (m) => (trash.push(m), m);
  try {
    await cvReady();
    const g1 = keep(toGray(shot.data, shot.width, shot.height));
    const g2 = keep(toGray(mosaic.data, mosaic.width, mosaic.height));
    const maskFor = (img, [x0, y0, x1, y1]) => {
      const m = keep(cv.Mat.zeros(img.height, img.width, cv.CV_8UC1));
      const roi = m.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0));
      roi.setTo(new cv.Scalar(255));
      roi.delete();
      return m;
    };
    const mask = maskFor(shot, crop);
    const mask2 = refCrop ? maskFor(mosaic, refCrop) : keep(new cv.Mat());

    const orb = (n) => {
      const o = keep(new cv.ORB(n));
      // A lower FAST threshold finds more corners in blurry, WhatsApp-compressed screenshots.
      if (typeof o.setFastThreshold === 'function') o.setFastThreshold(fast);
      return o;
    };
    const orb1 = orb(8000);
    const orb2 = orb(refCrop ? 8000 : 30000);
    const k1 = keep(new cv.KeyPointVector()), d1 = keep(new cv.Mat());
    const k2 = keep(new cv.KeyPointVector()), d2 = keep(new cv.Mat());
    orb1.detectAndCompute(g1, mask, k1, d1);
    orb2.detectAndCompute(g2, mask2, k2, d2);
    self.postMessage({ progress: `${k1.size()} / ${k2.size()} Merkmale gefunden …` });

    const matcher = keep(new cv.BFMatcher(cv.NORM_HAMMING, false));
    const knn = keep(new cv.DMatchVectorVector());
    matcher.knnMatch(d1, d2, knn, 2);
    const src = [], dst = [];
    for (let i = 0; i < knn.size(); i++) {
      const pair = knn.get(i);
      if (pair.size() < 2) continue;
      const a = pair.get(0), b = pair.get(1);
      if (a.distance < 0.85 * b.distance) {
        const p = k1.get(a.queryIdx).pt, q = k2.get(a.trainIdx).pt;
        src.push(p.x, p.y);
        dst.push(q.x, q.y);
      }
    }
    if (src.length < 12) throw new Error('Zu wenige übereinstimmende Merkmale');
    const from = keep(cv.matFromArray(src.length / 2, 1, cv.CV_32FC2, src));
    const to = keep(cv.matFromArray(dst.length / 2, 1, cv.CV_32FC2, dst));
    const inliers = keep(new cv.Mat());
    const A = keep(cv.estimateAffine2D(from, to, inliers, cv.RANSAC, 6, 20000, 0.999, 10));
    if (A.empty()) throw new Error('Keine passende Lage gefunden');
    let count = 0;
    for (let i = 0; i < inliers.rows; i++) if (inliers.data[i]) count++;
    const m = Array.from(A.data64F);
    self.postMessage({ ok: true, affine: m, inliers: count, matches: src.length / 2 });
  } catch (err) {
    self.postMessage({ ok: false, error: err?.message || String(err) });
  } finally {
    for (const m of trash) { try { m.delete(); } catch { /* ignore */ } }
  }
};
