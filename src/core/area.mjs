// Finds the working area the team leader draws by hand (blue or violet line) on a map screenshot.
// Result: a mask of the screenshot pixels inside the area. If the line is not closed (often one
// side is left open), the convex hull of the line is used.

/** Is this pixel part of a hand-drawn blue/violet line? */
function isLineColor(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max < 120 || max - min < 90) return false; // too dark or too grey
  if (b !== max) return false; // blue must dominate
  return b - g > 70 && b - r > 25; // blue (r low) to violet (r medium), not cyan (g high)
}

/** Connected groups of set pixels: { label: Int32Array (group per pixel, -1 = none), comps: [{ id, n, minX, maxX, minY, maxY }] } */
export function components(mask, w, h) {
  const label = new Int32Array(w * h).fill(-1);
  const comps = [];
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || label[i] >= 0) continue;
    const id = comps.length;
    let minX = w, maxX = 0, minY = h, maxY = 0, n = 0;
    stack.push(i);
    label[i] = id;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p / w) | 0;
      n++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || label[q] >= 0 || !mask[q]) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        label[q] = id;
        stack.push(q);
      }
    }
    comps.push({ id, n, minX, maxX, minY, maxY });
  }
  return { label, comps };
}

function dilate(mask, w, h, r) {
  // separable box dilation
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = -1e9;
    for (let x = 0; x < w; x++) { if (mask[y * w + x]) run = x; if (x - run <= r) tmp[y * w + x] = 1; }
    run = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (mask[y * w + x]) run = x; if (run - x <= r) tmp[y * w + x] = 1; }
  }
  for (let x = 0; x < w; x++) {
    let run = -1e9;
    for (let y = 0; y < h; y++) { if (tmp[y * w + x]) run = y; if (y - run <= r) out[y * w + x] = 1; }
    run = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (tmp[y * w + x]) run = y; if (run - y <= r) out[y * w + x] = 1; }
  }
  return out;
}

export function convexHull(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of pts.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

export function pointInPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * @param img {data, width, height} RGBA
 * @param crop [x0, y0, x1, y1] map part of the screenshot
 * @returns {{ found: boolean, method: 'closed'|'hull'|null, contains(x, y): boolean, hull: [[x,y]] }}
 */
export function detectArea(img, crop) {
  const { data, width: w, height: h } = img;
  const [x0, y0, x1, y1] = crop.map(Math.round);
  const line = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      if (isLineColor(data[i], data[i + 1], data[i + 2])) line[y * w + x] = 1;
    }
  }
  // keep only long strokes (the drawn border), not blue icons or the location dot
  const { label, comps } = components(line, w, h);
  const big = new Set(comps.filter((c) => Math.max(c.maxX - c.minX, c.maxY - c.minY) > 0.2 * (x1 - x0)).map((c) => c.id));
  const stroke = new Uint8Array(w * h);
  const pts = [];
  for (let i = 0; i < w * h; i++) {
    if (big.has(label[i])) { stroke[i] = 1; if (i % 3 === 0) pts.push([i % w, (i / w) | 0]); }
  }
  if (pts.length < 50) return { found: false, method: null, contains: () => true, hull: [] };
  const hull = convexHull(pts);

  // closed curve? fill from the crop border; what stays unreached is inside
  const r = Math.max(2, Math.round((x1 - x0) * 0.012));
  const wall = dilate(stroke, w, h, r);
  const outside = new Uint8Array(w * h);
  const stack = [];
  const seed = (x, y) => { const i = y * w + x; if (!wall[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = x0; x < x1; x++) { seed(x, y0); seed(x, y1 - 1); }
  for (let y = y0; y < y1; y++) { seed(x0, y); seed(x1 - 1, y); }
  while (stack.length) {
    const p = stack.pop();
    const x = p % w, y = (p / w) | 0;
    if (x > x0) seed(x - 1, y);
    if (x < x1 - 1) seed(x + 1, y);
    if (y > y0) seed(x, y - 1);
    if (y < y1 - 1) seed(x, y + 1);
  }
  let insideArea = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (!outside[y * w + x]) insideArea++;
  let hullArea = 0;
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) hullArea += (hull[j][0] + hull[i][0]) * (hull[j][1] - hull[i][1]);
  hullArea = Math.abs(hullArea / 2);

  if (insideArea > 0.45 * hullArea && insideArea < 1.05 * hullArea + w * h * 0.02) {
    return { found: true, method: 'closed', hull, contains: (x, y) => x >= x0 && y >= y0 && x < x1 && y < y1 && !outside[Math.round(y) * w + Math.round(x)] };
  }
  return { found: true, method: 'hull', hull, contains: (x, y) => pointInPolygon([x, y], hull) };
}
