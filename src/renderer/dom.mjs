// Small helpers for building the page: elements, icons, messages, dialogs, files.

export const $ = (s, root = document) => root.querySelector(s);

/** On a Mac: ⌘ instead of Strg. */
export const IS_MAC = /Mac/i.test(navigator.platform);
export const PASTE_KEYS = IS_MAC ? '⌘V' : 'Strg+V';
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const present = (k) => k !== null && k !== undefined && k !== false;

/** el('button', { class: 'btn', onclick: fn }, 'Text') – missing children (null, false) are left out. */
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (present(v)) n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter(present));
  return n;
}

/** An icon from the sprite in index.html (<symbol id="i-name">). */
export function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `ic ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/** Replaces the children of a node; missing parts (null, false) are left out. */
export function setChildren(node, ...kids) {
  node.replaceChildren(...kids.flat().filter(present));
}

export const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in local time

export function fmtDate(iso) {
  const [y, m, d] = String(iso).split('-');
  return `${d}.${m}.${y}`;
}

/** "ca. 0,004 $ (0,4 Cent)" – unambiguous, German number format. */
export function formatCost(usd) {
  const nf = (v, d) => v.toLocaleString('de-AT', { minimumFractionDigits: d, maximumFractionDigits: d });
  const dollars = usd < 0.01 ? nf(usd, 4) : nf(usd, 2);
  return `ca. ${dollars} $ (${nf(usd * 100, usd * 100 < 10 ? 1 : 0)} Cent)`;
}

// ---------------------------------------------------------------- messages at the bottom of the window
let toastTimer;
export function toast(msg, bad = false) {
  const t = $('#toast');
  // errors from the main process arrive as "Error invoking remote method 'x': Error: …"
  const text = String(msg).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  setChildren(t, icon(bad ? 'alert' : 'check'), el('span', {}, text));
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 8000 : 3800);
}

// ---------------------------------------------------------------- dialogs
/** Open dialogs, top one last. Escape closes the top one. */
const openDialogs = [];

/** Shows a dialog element (class "modal"); `onClose` runs when it is closed by Escape or the backdrop. */
export function showDialog(node, { onClose = () => {} } = {}) {
  node.hidden = false;
  const entry = { node, close: () => { hideDialog(node); onClose(); } };
  openDialogs.push(entry);
  node.onpointerdown = (e) => { if (e.target === node) entry.close(); };
}

export function hideDialog(node) {
  node.hidden = true;
  const i = openDialogs.findIndex((d) => d.node === node);
  if (i >= 0) openDialogs.splice(i, 1);
}

export const dialogOpen = () => openDialogs.length > 0;

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !openDialogs.length) return;
  e.stopImmediatePropagation();
  openDialogs.at(-1).close();
}, true);

/** A question with two buttons. Resolves to true if the user confirms. */
export function confirmDialog({ title, text, ok = 'OK', cancel = 'Abbrechen', danger = false }) {
  return new Promise((resolve) => {
    const done = (value) => { hideDialog(box); box.remove(); resolve(value); };
    const okBtn = el('button', { class: `btn ${danger ? 'danger-solid' : 'primary'}`, onclick: () => done(true) }, ok);
    const box = el('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true' },
      el('div', { class: 'modal-box confirm' },
        el('h2', {}, title),
        text ? el('p', {}, text) : null,
        el('div', { class: 'row end' }, el('button', { class: 'btn ghost', onclick: () => done(false) }, cancel), okBtn)));
    document.body.append(box);
    showDialog(box, { onClose: () => { box.remove(); resolve(false); } });
    okBtn.focus();
  });
}

// ---------------------------------------------------------------- files and pictures
export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bild konnte nicht gelesen werden'));
    img.src = src;
  });
}

export const imageFiles = (list) => [...(list || [])].filter((f) => f.type.startsWith('image/'));

/** Makes `zone` accept dropped pictures: onFiles([File]). Highlighted with the class `over` while
 *  pictures are dragged over it (counted, so moving over its children does not flicker). */
export function dropTarget(zone, onFiles) {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  zone.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; depth++; zone.classList.add('over'); });
  zone.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation(); // the innermost drop target handles it
    e.dataTransfer.dropEffect = 'copy';
  });
  zone.addEventListener('dragleave', () => { if (depth && --depth === 0) zone.classList.remove('over'); });
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    zone.classList.remove('over');
    const files = imageFiles(e.dataTransfer?.files);
    if (files.length) onFiles(files);
    else toast('Das ist kein Bild – bitte einen Screenshot (PNG oder JPG) hineinziehen.', true);
  });
}

/** Runs an action of a button: the button is disabled meanwhile, errors show as a message. */
export function onClick(btn, action) {
  btn.addEventListener('click', async () => {
    if (btn.dataset.busy) return;
    btn.dataset.busy = '1';
    btn.classList.add('busy');
    try { await action(); } catch (err) { toast(err?.message || String(err), true); } finally {
      delete btn.dataset.busy;
      btn.classList.remove('busy');
    }
  });
}
