// Dorvomap on the phone: sign in, pick the pictures, watch the run, share the picture of the day.
// The run itself lives on the server; this page only shows its state and can be closed at any time.
import { coverNames, standIns } from '/namen.mjs';

const $ = (sel) => document.querySelector(sel);
const view = $('#view');

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c);
  return n;
}
const show = (...nodes) => view.replaceChildren(...nodes.flat().filter(Boolean));
let toastTimer = null;
function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}

class NotSignedIn extends Error {}
async function api(path, { method = 'GET', json, bytes } = {}) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: json ? { 'Content-Type': 'application/json' } : bytes ? { 'Content-Type': 'application/octet-stream' } : {},
      body: json ? JSON.stringify(json) : bytes || undefined,
    });
  } catch {
    throw new Error('Keine Verbindung. Bitte Internet prüfen und noch einmal versuchen.');
  }
  if (res.status === 401 && !path.startsWith('anmelden')) throw new NotSignedIn();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Etwas ist schiefgegangen.');
  return data;
}

const fmtDate = (iso) => { const [y, m, d] = iso.split('-'); return `${Number(d)}.${Number(m)}.${y}`; };

// ---------------------------------------------------------------- sign-in
function signInView(email = '') {
  stopPolling();
  shown++;
  $('#signOut').hidden = true;
  const input = el('input', { type: 'email', autocomplete: 'email', inputmode: 'email', required: true, value: email, id: 'email' });
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { await api('anmelden', { method: 'POST', json: { email: input.value } }); codeView(input.value); } catch (err) { toast(err.message); }
  } },
  el('h1', {}, 'Anmelden'),
  el('p', { class: 'muted' }, 'Du bekommst einen Code per E-Mail. Ein Passwort brauchst du nicht.'),
  el('label', { class: 'field' }, 'E-Mail-Adresse', input),
  el('div', { class: 'actions' }, el('div', {}, el('button', { class: 'btn primary' }, 'Code schicken'))));
  show(form);
  input.focus();
}

function codeView(email) {
  const input = el('input', { class: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]*', maxlength: 6, required: true, id: 'code' });
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { await api('anmelden/code', { method: 'POST', json: { email, code: input.value } }); route(); } catch (err) { toast(err.message); input.select(); }
  } },
  el('h1', {}, 'Code eingeben'),
  el('p', { class: 'muted' }, `Wenn ${email} eingeladen ist, kommt gleich eine E-Mail mit 6 Ziffern. Der Code gilt 10 Minuten.`),
  el('label', { class: 'field' }, 'Code', input),
  el('div', { class: 'actions' }, el('div', {},
    el('button', { class: 'btn primary' }, 'Anmelden'),
    el('button', { class: 'btn', type: 'button', onclick: () => signInView(email) }, 'Andere Adresse'))));
  show(form);
  input.focus();
}

// ---------------------------------------------------------------- start: pick the pictures
let pendingMap = null; // a new screenshot of the area, chosen before the evening run

const picker = (label, { multiple = false, primary = false, onfiles }) => el('label', { class: `pick${primary ? ' primary' : ''}` }, label,
  // exactly image/*: with anything else Safari converts pictures without asking
  el('input', { type: 'file', accept: 'image/*', multiple, onchange: (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) onfiles(files); } }));

async function startView() {
  const s = await api('start');
  $('#signOut').hidden = false;
  // /?tag=2026-11-19 evaluates another day than today (e.g. yesterday's messages)
  const asked = new URLSearchParams(location.search).get('tag');
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked || '') ? asked : s.today;
  const hasMap = !!s.map || !!pendingMap;
  const area = pendingMap
    ? el('div', { class: 'card' }, el('h2', {}, 'Neues Gebiet gewählt'), el('p', { class: 'muted' }, 'Der Screenshot wird beim Auswerten eingepasst.'),
      el('button', { class: 'link', onclick: () => { pendingMap = null; startView(); } }, 'Doch nicht'))
    : s.map
      ? el('div', { class: 'card' }, el('h2', {}, `Gebiet vom ${fmtDate(s.map.date)}`), el('p', { class: 'muted' }, 'Neues Gebiet? Dann zuerst den Screenshot vom Teamleiter hinzufügen.'))
      : el('div', { class: 'card warn' }, el('h2', {}, 'Noch kein Gebiet'), el('p', {}, 'Füge zuerst den Google-Maps-Screenshot mit dem eingezeichneten Gebiet hinzu.'));
  show(
    el('h1', {}, s.team),
    el('p', { class: 'muted' }, day === s.today ? `Heute ist der ${fmtDate(s.today)}.` : `Auswertung für den ${fmtDate(day)}.`),
    area,
    el('div', { class: 'actions' }, el('div', {},
      hasMap && picker('Tag auswerten', { multiple: true, primary: true, onfiles: (files) => pickedChats(files, day).catch(fail) }),
      !pendingMap && picker(s.map ? 'Neues Gebiet hinzufügen' : 'Gebiet hinzufügen', { primary: !hasMap, onfiles: ([f]) => { pendingMap = f; startView(); } }),
      pendingMap && el('button', { class: 'btn', onclick: () => beginRun([], day) }, 'Nur das Gebiet einpassen'))),
    el('p', { class: 'muted' }, hasMap ? 'Wähle die Screenshots aus der WhatsApp-Gruppe. Die Reihenfolge ist egal.' : ''),
  );
}

/**
 * Covers the names on the chosen chat screenshots, here on the device, before anything is sent
 * (namen.mjs). A picture on which nothing was found goes out as it is.
 * @returns {Promise<Array<{ file: Blob, name: string, covered: number, url: string|null }>>}
 */
async function coverAll(files, onStep) {
  const labelFor = standIns(); // one stand-in per person over all pictures of this run
  const out = [];
  for (const [i, f] of files.entries()) {
    onStep(i);
    let item = { file: f, name: f.name, covered: 0, url: null };
    try {
      const bmp = await createImageBitmap(f);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0);
      bmp.close?.();
      const { covered } = coverNames(c, labelFor);
      if (covered) {
        // lossless, so the text stays as sharp as it was; a very large picture as a good JPEG instead
        let blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
        if (!blob || blob.size > 12 * 1024 * 1024) blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.92));
        if (blob) item = { file: blob, name: f.name, covered, url: URL.createObjectURL(blob) };
      }
    } catch { /* not a picture the browser can open: the server says so */ }
    out.push(item);
  }
  return out;
}

/** Shows what will be sent: the screenshots with the names covered. */
function previewView(items, originals, date) {
  const n = items.filter((i) => i.covered).length;
  const go = (files) => { for (const i of items) if (i.url) URL.revokeObjectURL(i.url); beginRun(files, date); };
  show(
    el('h1', {}, 'Namen sind überdeckt'),
    el('p', {}, `So gehen die Bilder an den Server${n < items.length ? ` (auf ${items.length - n} davon wurde nichts gefunden)` : ''}. Statt der Namen steht „Person A“, „Person B“ …`),
    el('p', { class: 'muted' }, 'Bitte kurz ansehen: Ist noch ein Name zu lesen, oder ist eine Adresse verdeckt? Antippen vergrößert das Bild.'),
    el('div', { class: 'preview' }, items.filter((i) => i.url).map((i, k) => el('img', { src: i.url, alt: `Screenshot ${k + 1} mit überdeckten Namen`, tabindex: 0, onclick: (e) => e.target.classList.toggle('gross') }))),
    el('p', { class: 'muted' }, 'Das Überdecken ist ein Versuch. Namen in grauen Hinweisen („… hat … hinzugefügt“) und Namen, die jemand in eine Nachricht tippt, erkennt es nicht.'),
    el('div', { class: 'actions' }, el('div', {},
      el('button', { class: 'btn primary', onclick: () => go(items.map((i) => i.file)) }, 'Auswerten'),
      el('button', { class: 'link wide', onclick: () => go(originals) }, 'Bilder unverändert senden'),
      el('button', { class: 'link wide', onclick: () => { for (const i of items) if (i.url) URL.revokeObjectURL(i.url); startView().catch(fail); } }, 'Abbrechen'))),
  );
}

async function pickedChats(files, date) {
  const text = el('p', {}, 'Namen werden überdeckt …');
  const bar = el('progress', { max: files.length, value: 0 });
  show(el('h1', {}, 'Einen Moment'), el('div', { class: 'card' }, text, bar));
  const items = await coverAll(files, (i) => { bar.value = i; text.textContent = `Bild ${i + 1} von ${files.length}: Namen werden überdeckt …`; });
  if (!items.some((i) => i.covered)) return beginRun(files, date); // nothing found anywhere: straight on
  previewView(items, files, date);
}

async function beginRun(chatFiles, date) {
  const files = [...(pendingMap ? [['karte', pendingMap]] : []), ...chatFiles.map((f) => ['chat', f])];
  const bar = el('progress', { max: files.length, value: 0 });
  const text = el('p', {}, 'Bilder werden hochgeladen …');
  show(el('h1', {}, 'Einen Moment'), el('div', { class: 'card' }, text, bar));
  try {
    const run = await api('laeufe', { method: 'POST', json: { date } });
    let done = 0;
    const refused = [];
    for (const [art, f] of files) {
      text.textContent = `Bild ${done + 1} von ${files.length} wird hochgeladen …`;
      try { await api(`laeufe/${run.id}/bilder?art=${art}`, { method: 'POST', bytes: f }); } catch (err) { if (err instanceof NotSignedIn) throw err; refused.push(`${f.name || 'Bild'}: ${err.message}`); }
      bar.value = ++done;
    }
    if (refused.length === files.length) throw new Error(refused[0].split(': ').slice(1).join(': '));
    if (refused.length) toast(`${refused.length} Datei(en) wurden nicht angenommen.`);
    await api(`laeufe/${run.id}/start`, { method: 'POST' });
    pendingMap = null;
    history.pushState({}, '', `/lauf/${run.id}`);
    runView(run.id);
  } catch (err) {
    if (err instanceof NotSignedIn) return signInView();
    show(el('h1', {}, 'Das hat nicht geklappt'), el('div', { class: 'card bad' }, err.message),
      el('div', { class: 'actions' }, el('div', {}, el('button', { class: 'btn primary', onclick: () => startView().catch(fail) }, 'Zurück'))));
  }
}

// ---------------------------------------------------------------- a run: progress, then the result
let poll = null;
let shown = 0; // counts the views: an answer that arrives after the person moved on is dropped
const stopPolling = () => { clearInterval(poll); poll = null; };
const STEP_TEXT = { hochladen: 'Wartet auf den Start …', start: 'Geht gleich los …', karte: 'Das Gebiet wird eingepasst …', lesen: 'Die Nachrichten werden gelesen …', 'karte-zeichnen': 'Die Karte wird gezeichnet …' };

function share(file) {
  return el('button', { class: 'btn primary', onclick: async () => {
    // only the picture, no text: with both, the iPhone can lose the picture on the way to WhatsApp
    try { await navigator.share({ files: [file] }); } catch (err) { if (err.name !== 'AbortError') toast('Teilen hat nicht geklappt. Bitte „Bild speichern" verwenden.'); }
  } }, 'In WhatsApp teilen');
}

async function doneView(run) {
  const mine = ++shown;
  const id = run.id, r = run.result || {};
  const failed = run.items.filter((i) => i.status === 'fehler');
  const unsure = r.unsure ? await api(`laeufe/${id}/unsicher`) : [];
  // the file for sharing is ready before the button is tapped (sharing must follow the tap at once)
  let file = null;
  if (r.image) {
    const res = await fetch(`/api/laeufe/${id}/bild`).catch(() => null);
    if (res?.ok) {
      const f = new File([await res.blob()], `Dorvomap-${run.date}.jpg`, { type: 'image/jpeg' });
      if (navigator.canShare?.({ files: [f] })) file = f;
    }
  }
  if (mine !== shown) return;
  const remove = async (v, li) => {
    li.querySelector('button').disabled = true;
    try { doneView(await api(`laeufe/${id}/unsicher/${v.id}`, { method: 'DELETE' })); } catch (err) { toast(err.message); li.querySelector('button').disabled = false; }
  };
  show(
    el('h1', {}, r.today ? `Tageskarte ${fmtDate(run.date)}` : 'Fertig'),
    el('div', { class: 'two' },
      el('div', {},
        el('div', { class: 'card' },
          el('div', { class: 'facts' },
            el('div', {}, el('b', {}, String(r.today || 0)), 'Häuser heute'),
            r.total > r.today ? el('div', {}, el('b', {}, String(r.total)), 'insgesamt im Gebiet') : null),
          !r.today && el('p', {}, run.items.some((i) => i.kind === 'chat') ? 'Für diesen Tag wurden keine Adressen im Gebiet gefunden.' : 'Das Gebiet ist eingepasst. Am Abend die Screenshots der Gruppe auswerten.'),
          r.notFound ? el('p', { class: 'muted' }, `${r.notFound} Meldung(en) konnten keiner Adresse im Gebiet zugeordnet werden.`) : null),
        failed.length ? el('div', { class: 'card bad' }, el('h2', {}, `${failed.length} Bild(er) nicht gelesen`),
          el('ul', { class: 'plain' }, failed.map((i) => el('li', {}, `Bild ${i.n}: ${i.error}`))),
          el('button', { class: 'btn', onclick: async () => { await api(`laeufe/${id}/start`, { method: 'POST' }); runView(id); } }, 'Nochmal versuchen')) : null,
        unsure.length ? el('div', { class: 'card warn' }, el('h2', {}, 'Bitte kurz prüfen'),
          el('p', {}, 'Bei diesen Häusern ist die App nicht sicher. Was nicht stimmt, kannst du entfernen.'),
          el('ul', { class: 'plain' }, unsure.map((v) => { const li = el('li', {}, v.label, el('button', { class: 'btn', onclick: () => remove(v, li) }, 'Entfernen')); return li; }))) : null),
      r.image ? el('img', { class: 'result', src: `/api/laeufe/${id}/bild?v=${r.today}-${unsure.length}`, alt: `Karte der besuchten Häuser am ${fmtDate(run.date)}` }) : null),
    el('div', { class: 'actions' }, el('div', {},
      file && share(file),
      r.image && el('a', { class: `btn${file ? '' : ' primary'}`, href: `/api/laeufe/${id}/bild?speichern`, download: `Dorvomap-${run.date}.jpg` }, 'Bild speichern'),
      el('button', { class: 'link wide', onclick: () => { history.pushState({}, '', '/'); route(); } }, 'Zur Startseite'))),
  );
}

async function runView(id) {
  stopPolling();
  const mine = ++shown;
  const bar = el('progress', { max: 100, value: 2 });
  const text = el('p', {}, 'Geht gleich los …');
  const rest = el('p', { class: 'muted' }, '');
  show(el('h1', {}, 'Wird ausgewertet'), el('div', { class: 'card' }, text, bar, rest),
    el('p', { class: 'muted' }, 'Du kannst die Seite verlassen. Die Auswertung läuft weiter, und beim Zurückkommen siehst du den Stand.'));
  const tick = async () => {
    let run;
    try { run = await api(`laeufe/${id}`); } catch (err) {
      if (mine !== shown) return;
      if (err instanceof NotSignedIn) { stopPolling(); return signInView(); }
      rest.textContent = err.message; return; // e.g. no connection for a moment: keep asking
    }
    if (mine !== shown) return;
    $('#signOut').hidden = false;
    if (run.status === 'fertig') { stopPolling(); return doneView(run).catch(fail); }
    if (run.status === 'fehler') {
      stopPolling();
      return show(el('h1', {}, 'Das hat nicht geklappt'), el('div', { class: 'card bad' }, run.error || 'Unbekannter Fehler'),
        el('div', { class: 'actions' }, el('div', {},
          el('button', { class: 'btn primary', onclick: async () => { try { await api(`laeufe/${id}/start`, { method: 'POST' }); runView(id); } catch (e) { toast(e.message); } } }, 'Nochmal versuchen'),
          el('button', { class: 'btn', onclick: () => { history.pushState({}, '', '/'); route(); } }, 'Zur Startseite'))));
    }
    // rough share of the work done: placing the map, reading, drawing
    const p = run.progress, hasMap = run.items.some((i) => i.kind === 'karte');
    const mapPart = hasMap ? 30 : 0, readPart = p.of ? 50 : 0;
    const done = p.step === 'karte' ? 5 : p.step === 'lesen' ? mapPart + (readPart * p.read) / Math.max(1, p.of) : p.step === 'karte-zeichnen' ? mapPart + readPart + 5 : 2;
    bar.value = Math.max(bar.value, Math.round(done));
    text.textContent = p.step === 'lesen' && p.of ? `${p.read} von ${p.of} Bildern gelesen …` : STEP_TEXT[p.step] || 'Läuft …';
    const left = (p.step === 'karte' || p.step === 'start' ? (hasMap ? 25 : 0) : 0) + (p.step !== 'karte-zeichnen' ? Math.ceil((p.of - p.read) / 4) * 12 : 0) + 12;
    rest.textContent = `Noch etwa ${left < 20 ? 'ein paar' : Math.round(left / 10) * 10} Sekunden.`;
  };
  poll = setInterval(tick, 1500);
  tick();
}

// ---------------------------------------------------------------- start
function fail(err) {
  if (err instanceof NotSignedIn) return signInView();
  show(el('h1', {}, 'Das hat nicht geklappt'), el('div', { class: 'card bad' }, err.message),
    el('div', { class: 'actions' }, el('div', {}, el('button', { class: 'btn primary', onclick: () => route() }, 'Noch einmal versuchen'))));
}
function route() {
  stopPolling();
  shown++;
  const m = /^\/lauf\/([a-f0-9]{32})$/.exec(location.pathname);
  (m ? runView(m[1]) : startView()).catch(fail);
}
$('#signOut').addEventListener('click', async () => { await api('abmelden', { method: 'POST' }).catch(() => {}); signInView(); });
window.addEventListener('popstate', route);
// back from WhatsApp or a call: show the current state at once
document.addEventListener('visibilitychange', () => { if (!document.hidden && /^\/lauf\//.test(location.pathname) && poll) route(); });
route();
