// Placing a screenshot by hand: click the same spots in the screenshot (left) and on the aerial
// photo (right); from 2 pairs on, the fit and its error are shown.
import { toMerc, toLonLat, georeference } from '../core/geo.mjs';
import { TileCache, drawScene, toScreen, toMap } from './render.mjs';
import { $, toast, showDialog, hideDialog } from './dom.mjs';

const st = { img: null, pairs: [], pending: null, shotView: null, mapView: null, onApply: null };
const tiles = new TileCache('', 'ortho', () => draw());

// The screenshot pane works in image pixels with y down: view { cx, cy, res }.
const shotToScreen = (v, [x, y]) => [(x - v.cx) / v.res + v.w / 2, (y - v.cy) / v.res + v.h / 2];
const screenToShot = (v, [sx, sy]) => [v.cx + (sx - v.w / 2) * v.res, v.cy + (sy - v.h / 2) * v.res];

/** Drag = move, wheel = zoom, click = onClick([x, y]). `yDown`: the view's y axis points down. */
function panZoom(cv, { get, set, onClick, yDown }) {
  const ySign = yDown ? -1 : 1;
  let d = null;
  cv.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; d = { x: e.clientX, y: e.clientY, moved: false, v: get() }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.hypot(dx, dy) > 4) d.moved = true;
    if (d.moved) { set({ ...d.v, cx: d.v.cx - dx * d.v.res, cy: d.v.cy + dy * d.v.res * ySign }); draw(); }
  });
  cv.addEventListener('pointerup', (e) => {
    if (d && !d.moved) {
      const r = cv.getBoundingClientRect();
      onClick([e.clientX - r.left, e.clientY - r.top]);
    }
    d = null;
  });
  cv.addEventListener('pointercancel', () => { d = null; });
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const v = get();
    const r = cv.getBoundingClientRect();
    const res = Math.min(v.maxRes || 40, Math.max(v.minRes || 0.05, v.res * Math.exp(e.deltaY * 0.0015)));
    // keep the spot under the mouse where it is
    const fx = e.clientX - r.left - v.w / 2, fy = (e.clientY - r.top - v.h / 2) * ySign;
    set({ ...v, res, cx: v.cx + fx * (v.res - res), cy: v.cy - fy * (v.res - res) });
    draw();
  }, { passive: false });
}

function sizeCanvas(cv) {
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr);
  cv.height = Math.round(r.height * dpr);
  cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  return [r.width, r.height];
}

function marker(c, [x, y], n, color) {
  c.beginPath();
  c.arc(x, y, 10, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
  c.lineWidth = 2;
  c.strokeStyle = '#fff';
  c.stroke();
  c.fillStyle = '#fff';
  c.font = '600 11px "Segoe UI", sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(String(n), x, y + 0.5);
}

const DONE = '#12a36d', PENDING = '#e2a100';

function draw() {
  if ($('#manualModal').hidden || !st.img) return;
  const sc = $('#manualShot').getContext('2d');
  const sv = st.shotView;
  sc.save();
  sc.fillStyle = '#111417';
  sc.fillRect(0, 0, sv.w, sv.h);
  sc.translate(sv.w / 2 - sv.cx / sv.res, sv.h / 2 - sv.cy / sv.res);
  sc.scale(1 / sv.res, 1 / sv.res);
  sc.drawImage(st.img, 0, 0);
  sc.restore();
  st.pairs.forEach((p, i) => marker(sc, shotToScreen(sv, p.px), i + 1, DONE));
  if (st.pending) marker(sc, shotToScreen(sv, st.pending), st.pairs.length + 1, PENDING);

  const mc = $('#manualMap').getContext('2d');
  drawScene(mc, st.mapView, { tiles, maps: [], visits: [] });
  st.pairs.forEach((p, i) => marker(mc, toScreen(st.mapView, toMerc(p.ll)), i + 1, DONE));

  const info = $('#manualInfo');
  if (st.pairs.length >= 2) {
    try {
      info.textContent = `${st.pairs.length} Paare · Abweichung ± ${georeference(st.pairs).rmsMeters.toFixed(1)} m`;
    } catch (err) { info.textContent = err.message; }
  } else {
    info.textContent = st.pending ? 'Jetzt dieselbe Stelle rechts anklicken.' : `${st.pairs.length} Paare – links eine Stelle anklicken.`;
  }
  $('#btnManualApply').disabled = st.pairs.length < 2;
}

const close = () => hideDialog($('#manualModal'));

panZoom($('#manualShot'), {
  get: () => st.shotView, set: (v) => { st.shotView = v; }, yDown: true,
  onClick: (p) => { st.pending = screenToShot(st.shotView, p); draw(); },
});
panZoom($('#manualMap'), {
  get: () => st.mapView, set: (v) => { st.mapView = v; },
  onClick: (p) => {
    if (!st.pending) { toast('Bitte zuerst links im Screenshot eine Stelle anklicken.'); return; }
    st.pairs.push({ px: st.pending, ll: toLonLat(toMap(st.mapView, p)) });
    st.pending = null;
    draw();
  },
});
$('#btnManualCancel').addEventListener('click', close);
$('#btnManualUndo').addEventListener('click', () => {
  if (st.pending) st.pending = null; else st.pairs.pop();
  draw();
});
$('#btnManualApply').addEventListener('click', async () => {
  try {
    const fit = georeference(st.pairs);
    close();
    await st.onApply(fit);
  } catch (err) { toast(err.message, true); }
});

/**
 * Opens the dialog for one screenshot.
 * @param img the screenshot  @param center/res where the aerial photo starts (mercator, metres per pixel)
 * @param onApply async ({ affine, rmsMeters }) => void
 */
export function openManualGeoref({ img, assetBase, center, res, onApply }) {
  Object.assign(st, { img, pairs: [], pending: null, onApply });
  tiles.assetBase = assetBase;
  showDialog($('#manualModal'));
  const [sw, sh] = sizeCanvas($('#manualShot'));
  const [mw, mh] = sizeCanvas($('#manualMap'));
  const fit = Math.max(img.naturalWidth / sw, img.naturalHeight / sh);
  st.shotView = { cx: img.naturalWidth / 2, cy: img.naturalHeight / 2, res: fit, w: sw, h: sh, minRes: 0.1, maxRes: fit * 2 };
  st.mapView = { cx: center[0], cy: center[1], res: Math.max(0.5, Math.min(res, 10)), w: mw, h: mh };
  draw();
}

// The window was resized or maximised while the dialog is open: the two pictures get their new size
// (otherwise clicks would land beside the place that was meant).
new ResizeObserver(() => {
  if ($('#manualModal').hidden || !st.img || !st.shotView) return;
  const [sw, sh] = sizeCanvas($('#manualShot'));
  const [mw, mh] = sizeCanvas($('#manualMap'));
  if (!sw || !mw) return;
  Object.assign(st.shotView, { w: sw, h: sh });
  Object.assign(st.mapView, { w: mw, h: mh });
  draw();
}).observe($('#manualModal'));
