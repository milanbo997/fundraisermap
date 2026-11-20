// Web Mercator (EPSG:3857) helpers and affine fitting between screenshot pixels and map coordinates.

export const R = 6378137;
export const ORIGIN = Math.PI * R; // 20037508.34
export const TILE_RES0 = (2 * ORIGIN) / 256; // metres per pixel at zoom 0

export function toMerc([lon, lat]) {
  const x = (lon * Math.PI * R) / 180;
  const y = R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  return [x, y];
}

export function toLonLat([x, y]) {
  const lon = (x / R) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI);
  return [lon, lat];
}

/** Ground metres per mercator metre at a latitude (for distance display). */
export const groundScale = (lat) => Math.cos((lat * Math.PI) / 180);

// Affine as [a, b, c, d, e, f]: X = a*x + b*y + c ; Y = d*x + e*y + f
export function applyAffine(A, [x, y]) {
  return [A[0] * x + A[1] * y + A[2], A[3] * x + A[4] * y + A[5]];
}

/** M ∘ A: first A, then M. */
export function composeAffine(M, A) {
  return [
    M[0] * A[0] + M[1] * A[3], M[0] * A[1] + M[1] * A[4], M[0] * A[2] + M[1] * A[5] + M[2],
    M[3] * A[0] + M[4] * A[3], M[3] * A[1] + M[4] * A[4], M[3] * A[2] + M[4] * A[5] + M[5],
  ];
}

export function invertAffine([a, b, c, d, e, f]) {
  const det = a * e - b * d;
  if (!det) throw new Error('Transformation nicht umkehrbar');
  return [e / det, -b / det, (b * f - c * e) / det, -d / det, a / det, (c * d - a * f) / det];
}

/** Similarity transform (scale, rotation, shift) from >= 2 point pairs, least squares. */
export function fitSimilarity(src, dst) {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx, py = src[i][1] - sy;
    const qx = dst[i][0] - dx, qy = dst[i][1] - dy;
    num1 += px * qx + py * qy;
    num2 += px * qy - py * qx;
    den += px * px + py * py;
  }
  if (!den) throw new Error('Passpunkte liegen aufeinander');
  const a = num1 / den, b = num2 / den;
  // [X;Y] = [a -b; b a][x;y] + t
  return [a, -b, dx - a * sx + b * sy, b, a, dy - b * sx - a * sy];
}

/** Full affine from >= 3 point pairs, least squares (normal equations). */
export function fitAffine(src, dst) {
  if (src.length < 3) return fitSimilarity(src, dst);
  // Solve for [a b c] and [d e f] separately with M^T M p = M^T v
  const M = src.map(([x, y]) => [x, y, 1]);
  const solve3 = (v) => {
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const B = [0, 0, 0];
    for (let i = 0; i < M.length; i++) {
      for (let r = 0; r < 3; r++) {
        B[r] += M[i][r] * v[i];
        for (let c = 0; c < 3; c++) A[r][c] += M[i][r] * M[i][c];
      }
    }
    // Gaussian elimination
    for (let col = 0; col < 3; col++) {
      let piv = col;
      for (let r = col + 1; r < 3; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      [A[col], A[piv]] = [A[piv], A[col]];
      [B[col], B[piv]] = [B[piv], B[col]];
      if (Math.abs(A[col][col]) < 1e-12) throw new Error('Passpunkte liegen auf einer Linie');
      for (let r = 0; r < 3; r++) {
        if (r === col) continue;
        const f = A[r][col] / A[col][col];
        for (let c = col; c < 3; c++) A[r][c] -= f * A[col][c];
        B[r] -= f * B[col];
      }
    }
    return [B[0] / A[0][0], B[1] / A[1][1], B[2] / A[2][2]];
  };
  const [a, b, c] = solve3(dst.map((p) => p[0]));
  const [d, e, f] = solve3(dst.map((p) => p[1]));
  return [a, b, c, d, e, f];
}

/**
 * Fits pixel -> mercator from control points [{px:[x,y], ll:[lon,lat]}].
 * Returns { affine, rmsMeters, residuals } or throws.
 */
export function georeference(points) {
  if (points.length < 2) throw new Error('Mindestens 2 Passpunkte nötig');
  const src = points.map((p) => p.px);
  const dst = points.map((p) => toMerc(p.ll));
  const affine = points.length >= 4 ? fitAffine(src, dst) : fitSimilarity(src, dst);
  const lat = points[0].ll[1];
  const residuals = points.map((p, i) => {
    const q = applyAffine(affine, p.px);
    return Math.hypot(q[0] - dst[i][0], q[1] - dst[i][1]) * groundScale(lat);
  });
  const rmsMeters = Math.sqrt(residuals.reduce((s, r) => s + r * r, 0) / residuals.length);
  return { affine, rmsMeters, residuals };
}

/** Bounding box in mercator of the rectangle [x0,y0,x1,y1] in image pixels. */
export function footprint(affine, [x0, y0, x1, y1]) {
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => applyAffine(affine, p));
  return {
    corners: pts,
    minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])),
    minY: Math.min(...pts.map((p) => p[1])), maxY: Math.max(...pts.map((p) => p[1])),
  };
}

/** Converts a pixel-space affine fitted against a tile mosaic (top-left tile tx0,ty0 at zoom z) to pixel -> mercator. */
export function mosaicAffineToMerc(A, z, tx0, ty0) {
  const res = TILE_RES0 / 2 ** z;
  const ox = -ORIGIN + tx0 * 256 * res;
  const oy = ORIGIN - ty0 * 256 * res;
  // X = ox + res * (a x + b y + c);  Y = oy - res * (d x + e y + f)
  return [res * A[0], res * A[1], ox + res * A[2], -res * A[3], -res * A[4], oy - res * A[5]];
}

export function tileXY([x, y], z) {
  const n = 2 ** z;
  return [((x + ORIGIN) / (2 * ORIGIN)) * n, ((ORIGIN - y) / (2 * ORIGIN)) * n];
}
