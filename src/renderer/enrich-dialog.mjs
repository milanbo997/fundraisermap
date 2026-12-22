// Dialog "Teamleiter-Karte anreichern": takes the team leader's screenshot (clipboard, file, drop),
// shows the three steps while the app works, then offers the picture and the text for WhatsApp.
import { areaSummary } from '../core/summary.mjs';
import { $, $$, PASTE_KEYS, today, fmtDate, toast, showDialog, hideDialog, readFileAsDataUrl, dropTarget, onClick } from './dom.mjs';

const st = { busy: false, result: null, enrich: null };

/** 'input' = waiting for a picture, 'steps' = working, 'result' = picture and text */
function show(stage) {
  $('#enrichInput').hidden = stage !== 'input';
  $('#enrichSteps').hidden = stage === 'input';
  $('#enrichResult').hidden = stage !== 'result';
}

function setStep(step, state, msg = '') {
  const li = $(`#enrichSteps li[data-step="${step}"]`);
  li.className = state;
  $('.msg', li).textContent = msg;
}

export const enrichDialogOpen = () => !$('#enrichModal').hidden;

let dateSetOn = null; // the day on which the user last chose the date himself
export function openEnrichDialog() {
  // left open over night: the date is today again
  if (!$('#enrichDate').value || (dateSetOn !== today() && !st.busy && !st.result)) $('#enrichDate').value = today();
  if (!st.busy) show(st.result ? 'result' : 'input');
  showDialog($('#enrichModal'));
}

/** Runs the whole thing for one picture (data URL). */
export async function enrichFromDataUrl(dataUrl) {
  if (st.busy) return;
  st.busy = true;
  st.result = null;
  const date = $('#enrichDate').value || today();
  for (const li of $$('#enrichSteps li')) setStep(li.dataset.step, '');
  show('steps');
  try {
    const r = await st.enrich({ dataUrl, date, frame: 'detail', reuse: true, onStep: setStep });
    if (!r.ok) {
      toast(r.error, true);
      $('#enrichInput').hidden = false; // the steps stay visible; another try is possible
      return;
    }
    st.result = { ...r, date };
    $('#enrichImg').src = r.image;
    $('#enrichText').value = `Gebietsinfos für ${fmtDate(date)} 📍\n${areaSummary(r.info)}`;
    show('result');
  } catch (err) {
    toast(err.message, true);
    show('input');
  } finally {
    st.busy = false;
  }
}

/**
 * @param fm      the bridge to the main process
 * @param enrich  async ({ dataUrl, date, frame, reuse, onStep }) -> { ok, image, info } | { ok: false, error }
 */
export function setupEnrichDialog(fm, enrich) {
  st.enrich = enrich;
  $('#btnEnrich').addEventListener('click', openEnrichDialog);
  $('#enrichDate').addEventListener('change', () => { dateSetOn = today(); });
  $('#btnEnrichClose').addEventListener('click', () => hideDialog($('#enrichModal')));
  $('#btnEnrichAgain').addEventListener('click', () => {
    st.result = null;
    if (dateSetOn !== today()) $('#enrichDate').value = today();
    show('input');
  });
  onClick($('#btnEnrichPaste'), async () => {
    const dataUrl = await fm.readClipboardImage();
    if (!dataUrl) throw new Error('In der Zwischenablage ist kein Bild. In WhatsApp das Bild öffnen, Rechtsklick → Kopieren.');
    await enrichFromDataUrl(dataUrl);
  });
  $('#enrichFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) await enrichFromDataUrl(await readFileAsDataUrl(f));
  });
  dropTarget($('#enrichInput'), async ([f]) => enrichFromDataUrl(await readFileAsDataUrl(f)));
  onClick($('#btnEnrichCopyImg'), async () => {
    await fm.exportClipboard(st.result.image);
    toast(`Bild in der Zwischenablage – in WhatsApp mit ${PASTE_KEYS} einfügen.`);
  });
  onClick($('#btnEnrichCopyText'), async () => {
    await fm.copyText($('#enrichText').value);
    toast('Text in der Zwischenablage.');
  });
  onClick($('#btnEnrichSave'), async () => {
    const r = await fm.exportSave(st.result.image, `Gebietsinfos-${st.result.date}.jpg`);
    if (r.ok) toast(`Gespeichert: ${r.filePath}`);
  });
}
