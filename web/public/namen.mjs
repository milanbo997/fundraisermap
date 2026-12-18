// Covers the names on a chat screenshot before it leaves the phone (docs/web/ENTSCHEIDUNGEN.md, E-18).
//
// What is found, without reading any text:
//   - the coloured name line at the top of a message (with "~" and a phone number beside it),
//   - the coloured name in a quoted reply,
//   - coloured text inside a message (phone numbers, links, @mentions),
//   - the profile pictures in the left margin,
//   - the bar at the top with the group's name and its members.
// A messenger gives every sender a colour of their own. So a covered name is replaced by a stand-in
// ("Person A") in that colour: the name is gone, "the same person as before" stays readable – which the
// address logic needs to tell which street "17 auch" belongs to.
//
// Not found (they are not coloured): names inside grey notices such as "… hat … hinzugefügt", and
// names typed in a message. Message texts, times and date lines are never touched. Photos – a whole
// picture that is a photo, or a photo inside a message – are left alone, so that a coloured house-number
// sign on them is never taken for a name.
//
// Everything here works on plain pixel data ({ data, width, height } as a canvas gives it), so it runs
// in the browser and in the tests alike.

const TOL = 16; // how far a pixel may differ from a background colour per channel and still count as it

const near = (d, i, c, tol = TOL) => Math.abs(d[i] - c[0]) <= tol && Math.abs(d[i + 1] - c[1]) <= tol && Math.abs(d[i + 2] - c[2]) <= tol;
/** Coloured as a name is: clearly one hue, not grey, not near black. */
const coloured = (d, i) => {
  const r = d[i], g = d[i + 1], b = d[i + 2];
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max - min >= 70 && max >= 100;
};

/**
 * A screenshot of a chat is mostly flat: wallpaper, message backgrounds, bars. A photo (of a house-number
 * sign, say) is not – and on a photo, a coloured sign could look like a name. Photos are left alone.
 */
export function looksLikeScreenshot({ data: d, width: W, height: H }) {
  const step = Math.max(2, Math.round(Math.min(W, H) / 180));
  let flat = 0, n = 0;
  for (let y = step; y < H - step; y += step) for (let x = step; x < W - step; x += step) {
    const i = (y * W + x) * 4;
    n++;
    if (near(d, (y * W + x + 2) * 4, [d[i], d[i + 1], d[i + 2]], 4) && near(d, ((y + 2) * W + x) * 4, [d[i], d[i + 1], d[i + 2]], 4)) flat++;
  }
  return n > 0 && flat / n >= 0.5;
}

/** The top band with the group's name: full-width rows of one colour (a message never touches both edges). */
function headerEnd({ data: d, width: W, height: H }) {
  const edge = Math.max(2, Math.round(W * 0.02));
  const uniformRow = (y) => {
    const o = (y * W + 1) * 4, c = [d[o], d[o + 1], d[o + 2]];
    // both edges and most of the row in the colour of its first pixel
    for (let x = 0; x < edge; x++) if (!near(d, (y * W + x) * 4, c) || !near(d, (y * W + W - 1 - x) * 4, c)) return null;
    let same = 0, n = 0;
    for (let x = 0; x < W; x += 4) { n++; if (near(d, (y * W + x) * 4, c)) same++; }
    return same / n >= 0.6 ? c : null;
  };
  let end = 0, y = 0;
  const limit = Math.min(H, Math.round(W * 0.6)); // a header is never taller than that
  // the chat's wallpaper shows at the left edge further down; a band in that colour is chat, not header
  const wo = (Math.floor(H / 2) * W + 1) * 4, wall = [d[wo], d[wo + 1], d[wo + 2]];
  while (y < limit) {
    const c = uniformRow(y);
    if (!c) { y++; continue; }
    if (near(c, 0, wall, 6)) break;
    let y1 = y;
    while (y1 + 1 < limit && (() => { const c2 = uniformRow(y1 + 1); return c2 && near(c2, 0, c, 6); })()) y1++;
    // a band of at least 8 % of the width that starts in the top part: status bar or header
    if (y1 - y + 1 >= W * 0.08 && y <= Math.max(end + W * 0.02, W * 0.12)) end = y1 + 1;
    else if (y > end + W * 0.02) break;
    y = y1 + 1;
  }
  // the whole picture in one colour is not a chat with a header
  return end >= limit ? 0 : end;
}

/** Runs of coloured text: boxes around what is coloured and of a text line's height. */
function colouredRuns({ data: d, width: W, height: H }, fromY) {
  const s = Math.max(1, Math.round(W / 540)); // work on a grid of about 540 columns
  const w = Math.floor(W / s), h = Math.floor(H / s);
  const grid = new Uint8Array(w * h);
  // coloured, and the pixel beside it in the same hue: the stroke of a coloured letter is a few pixels
  // wide, the coloured fringe some screens draw beside black letters is a single one
  const hue = (i) => (d[i] >= d[i + 1] ? (d[i] >= d[i + 2] ? 0 : 2) : (d[i + 1] >= d[i + 2] ? 1 : 2));
  for (let gy = Math.ceil(fromY / s); gy < h; gy++) for (let gx = 0; gx < w; gx++) {
    const i = ((gy * s) * W + gx * s) * 4;
    if (!coloured(d, i)) continue;
    const l = gx * s > 0 && coloured(d, i - 4) && hue(i - 4) === hue(i), r = gx * s < W - 1 && coloured(d, i + 4) && hue(i + 4) === hue(i);
    if (l || r) grid[gy * w + gx] = 1;
  }
  // close the gaps between letters and between the words of a name
  const gap = Math.max(2, Math.round((W * 0.022) / s));
  for (let gy = 0; gy < h; gy++) {
    let last = -1;
    for (let gx = 0; gx < w; gx++) {
      if (grid[gy * w + gx] !== 1) continue;
      if (last >= 0 && gx - last > 1 && gx - last <= gap) for (let x = last + 1; x < gx; x++) grid[gy * w + x] = 2;
      last = gx;
    }
  }
  const seen = new Uint8Array(w * h), runs = [], stack = [];
  for (let start = 0; start < w * h; start++) {
    if (!grid[start] || seen[start]) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, real = 0, r = 0, g = 0, b = 0;
    stack.push(start); seen[start] = 1;
    while (stack.length) {
      const p = stack.pop(), px = p % w, py = (p - px) / w;
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
      if (grid[p] === 1) { const i = ((py * s) * W + px * s) * 4; real++; r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (grid[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    const box = { x0: x0 * s, y0: y0 * s, x1: (x1 + 1) * s, y1: (y1 + 1) * s, colour: [Math.round(r / real), Math.round(g / real), Math.round(b / real)] };
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    // a line of text: not a coloured area (own message, photo), not a speck
    if (bh >= W * 0.012 && bh <= W * 0.065 && bw >= W * 0.02) runs.push(box);
  }
  return runs.sort((a, b2) => a.y0 - b2.y0 || a.x0 - b2.x0);
}

/**
 * Looks at one screenshot.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} img
 * @returns {{ header: number, gutter: number, names: Array, inline: Array }}
 *   names: { x0, y0, x1, y1 (what to cover), colour, bg, quote } – a sender's name line
 *   inline: { x0, y0, x1, y1, bg } – coloured text inside a message
 */
export function findNames(img) {
  const { data: d, width: W, height: H } = img;
  const at = (x, y) => (Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))) * 4;
  const header = headerEnd(img);
  const names = [], inline = [];
  const up = Math.max(2, Math.round(W * 0.005)); // a row just above the text, where no letter reaches
  for (const run of colouredRuns(img, header)) {
    const y = run.y0 - up;
    if (y <= header) continue;
    // the background behind the run: the most frequent colour around it (a single pixel could be a
    // letter of the line above)
    const count = new Map();
    const tally = (x, yy) => {
      const i = at(x, yy), k = (d[i] >> 3 << 10) | (d[i + 1] >> 3 << 5) | (d[i + 2] >> 3);
      const e = count.get(k) || [0, 0, 0, 0];
      e[0]++; e[1] += d[i]; e[2] += d[i + 1]; e[3] += d[i + 2];
      count.set(k, e);
    };
    // a ring around the run: above, below, left and right of it
    for (let x = run.x0 - up; x < run.x1 + up; x++) { tally(x, y); tally(x, run.y1 + up); }
    for (let yy = run.y0; yy < run.y1; yy++) { tally(run.x0 - up, yy); tally(run.x1 + up, yy); }
    const top = [...count.values()].sort((p, q) => q[0] - p[0])[0];
    const bg = [Math.round(top[1] / top[0]), Math.round(top[2] / top[0]), Math.round(top[3] / top[0])];
    // a name sits on a flat background; coloured writing on a textured one (a photo inside a message,
    // a sign on it) is left alone
    let ring = 0; for (const e of count.values()) ring += e[0];
    let flatRing = 0;
    for (const e of count.values()) if (near([e[1] / e[0], e[2] / e[0], e[3] / e[0]], 0, bg, TOL)) flatRing += e[0];
    if (flatRing / ring < 0.6) continue;
    if (bg[0] === undefined || (Math.max(...bg) - Math.min(...bg) >= 70 && Math.max(...bg) >= 100)) continue; // not on a message's background
    // Is the writing itself coloured? Some screens draw black letters with thin coloured fringes
    // (red on one side, blue on the other). Taken together those fringes are grey, a name is not.
    let n = 0, mr = 0, mg = 0, mb = 0;
    for (let yy = run.y0; yy < run.y1; yy++) for (let x = run.x0; x < run.x1; x++) {
      const i = at(x, yy);
      if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) < 60) continue;
      n++; mr += d[i]; mg += d[i + 1]; mb += d[i + 2];
    }
    if (!n) continue;
    const ink = [mr / n, mg / n, mb / n];
    if (Math.max(...ink) - Math.min(...ink) < 55) continue;
    // On a tinted background (an own message) only a quoted name is looked for: own messages carry no
    // name line, and the ticks beside their time are coloured too.
    const tinted = Math.max(...bg) - Math.min(...bg) >= 36;
    let xl = run.x0, xr = run.x1;
    while (xl > 0 && near(d, at(xl - 1, y), bg)) xl--;
    while (xr < W - 1 && near(d, at(xr + 1, y), bg)) xr++;
    const pad = Math.max(1, Math.round(W * 0.004));
    const more = Math.round(up * 1.5); // a little beyond the letters: accents, descenders, the haze of a compressed picture
    const band = { y0: Math.max(header, run.y0 - more), y1: Math.min(H, run.y1 + more) };

    // a quoted reply: a coloured bar stands right to the left of the name, taller than the name
    let quote = false;
    // (a compressed picture blurs the bar's edge: look a few pixels further for its colour)
    let bx = -1;
    for (let k = 1; k <= Math.max(2, Math.round(W * 0.008)) && xl - k >= 0 && bx < 0; k++) if (coloured(d, at(xl - k, y))) bx = xl - k;
    if (bx >= 0 && run.x0 - bx <= W * 0.06) {
      let top = y, bottom = y;
      while (top > 0 && coloured(d, at(bx, top - 1))) top--;
      while (bottom < H - 1 && coloured(d, at(bx, bottom + 1))) bottom++;
      quote = bottom - top >= (run.y1 - run.y0) * 1.6;
      // the quote's box is only a shade away from the message around it: its right end needs a closer look
      if (quote) { xr = run.x1; while (xr < W - 1 && near(d, at(xr + 1, y), bg, 5)) xr++; }
    }
    if (tinted && !quote) continue;
    // the first line of a message: its background ends shortly above (the upper edge of the bubble)
    let first = false;
    if (!quote && run.x0 - xl <= W * 0.085) {
      const span = Math.round(W * 0.1), limit = Math.round(W * 0.05);
      for (let k = 1; k <= limit && y - k >= 0; k++) {
        let same = 0;
        for (let x = run.x0; x < run.x0 + span && x < W; x += 2) if (near(d, at(x, y - k), bg)) same++;
        if (same / Math.ceil(Math.min(span, W - run.x0) / 2) < 0.4) {
          // an edge, not a line of text above: it stays "not background" for a while
          let stays = 0;
          for (let m = 0; m < Math.round(W * 0.012) && y - k - m >= 0; m++) {
            let s2 = 0;
            for (let x = run.x0; x < run.x0 + span && x < W; x += 2) if (near(d, at(x, y - k - m), bg)) s2++;
            if (s2 / Math.ceil(Math.min(span, W - run.x0) / 2) < 0.4) stays++;
          }
          first = stays >= Math.round(W * 0.012) * 0.8 || y - k <= header + 1;
          break;
        }
      }
    }
    if (quote || first) {
      names.push({ x0: quote ? run.x0 - pad : xl + pad, x1: Math.max(run.x1 + pad, xr - pad), ...band, colour: run.colour, bg, quote, bubbleLeft: xl });
    } else if (run.x1 - run.x0 >= W * 0.03) {
      inline.push({ x0: run.x0 - pad, x1: run.x1 + pad, ...band, bg });
    }
  }
  // profile pictures: the margin left of the incoming messages, if there is one
  const lefts = names.filter((n) => !n.quote).map((n) => n.bubbleLeft);
  const left = lefts.length ? Math.min(...lefts) : 0;
  const gutter = left > W * 0.08 && left < W * 0.3 ? left - 1 : 0;
  return { header, gutter, names, inline };
}

/** Gives every colour its stand-in, the same over all pictures of a run: "Person A", "Person B", … */
export function standIns() {
  const known = []; // [r, g, b]
  return (colour) => {
    let i = known.findIndex((c) => Math.hypot(c[0] - colour[0], c[1] - colour[1], c[2] - colour[2]) < 48);
    if (i < 0) { known.push(colour); i = known.length - 1; }
    return `Person ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) + 1 : ''}`;
  };
}

/**
 * Covers what findNames found, on a canvas that shows the screenshot.
 * @returns {{ covered: number, people: string[] }} how many places were covered, and the stand-ins used
 */
export function coverNames(canvas, labelFor) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (!looksLikeScreenshot(img)) return { covered: 0, people: [], found: { header: 0, gutter: 0, names: [], inline: [] }, photo: true };
  const found = findNames(img);
  const { data: d, width: W, height: H } = img;
  const css = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  let covered = 0;
  if (found.header) {
    // the band stays, what is written on it goes: every row in the colour of its first pixel
    for (let y = 0; y < found.header; y++) {
      const o = (y * W + 1) * 4;
      let differs = false;
      for (let x = 0; x < W && !differs; x += 3) differs = !near(d, (y * W + x) * 4, [d[o], d[o + 1], d[o + 2]], 6);
      if (differs) { ctx.fillStyle = css([d[o], d[o + 1], d[o + 2]]); ctx.fillRect(0, y, W, 1); covered = 1; }
    }
  }
  if (found.gutter) {
    // each row of the margin in the colour of its outermost pixel (the wallpaper)
    for (let y = found.header; y < H; y++) { const o = (y * W + 1) * 4; ctx.fillStyle = css([d[o], d[o + 1], d[o + 2]]); ctx.fillRect(0, y, found.gutter, 1); }
    covered++;
  }
  const people = new Set();
  for (const n of found.names) {
    const label = labelFor(n.colour);
    people.add(label);
    ctx.fillStyle = css(n.bg);
    ctx.fillRect(n.x0, n.y0, n.x1 - n.x0, n.y1 - n.y0);
    const size = Math.round((n.y1 - n.y0) * 0.78);
    ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = css(n.colour);
    ctx.fillText(label, n.x0 + Math.round(W * 0.004), Math.round((n.y0 + n.y1) / 2), n.x1 - n.x0 - Math.round(W * 0.008));
    covered++;
  }
  for (const n of found.inline) {
    ctx.fillStyle = css(n.bg);
    ctx.fillRect(n.x0, n.y0, n.x1 - n.x0, n.y1 - n.y0);
    ctx.fillStyle = 'rgb(128,128,128)';
    ctx.fillRect(n.x0, Math.round(n.y0 + (n.y1 - n.y0) * 0.3), n.x1 - n.x0, Math.round((n.y1 - n.y0) * 0.4));
    covered++;
  }
  return { covered, people: [...people], found };
}
