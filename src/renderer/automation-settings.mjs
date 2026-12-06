// Settings card "Automatik in WhatsApp Desktop": shows and saves the automation's settings,
// starts the jobs by hand and lists the log.
import { $, el, fmtDate, toast, confirmDialog, setChildren, onClick } from './dom.mjs';

// setting -> [input, property]
const FIELDS = {
  enabled: ['#autoEnabled', 'checked'], mode: ['#autoMode', 'value'], group: ['#autoGroup', 'value'], leader: ['#autoLeader', 'value'],
  morning: ['#autoMorning', 'checked'], morningFrom: ['#autoMorningFrom', 'value'], morningTo: ['#autoMorningTo', 'value'],
  interval: ['#autoInterval', 'value'], evening: ['#autoEvening', 'checked'], eveningAt: ['#autoEveningAt', 'value'],
};

function render(st) {
  if (!st) return;
  for (const [k, [sel, prop]] of Object.entries(FIELDS)) if (document.activeElement !== $(sel)) $(sel)[prop] = st.config[k];
  $('#autoStartWin').checked = !!st.startWithWindows;
  const s = $('#autoStatus');
  const on = st.config.enabled;
  s.className = `badge ${!st.platformOk ? '' : st.running ? 'warn' : on ? 'ok' : ''}`;
  s.textContent = !st.platformOk ? 'Nur unter Windows'
    : st.running ? (st.running === 'morning' ? 'Schaut nach der Karte …' : 'Abendbericht läuft …')
      : on ? (st.config.mode === 'send' ? 'An – sendet selbstständig' : 'An – Probelauf') : 'Aus';
  for (const id of ['#btnAutoTest', '#btnAutoMorning', '#btnAutoEvening']) $(id).disabled = !!st.running || !st.platformOk;
  setChildren($('#autoLog'), [...st.log].reverse().map((e) => {
    const t = new Date(e.at);
    const when = `${fmtDate(t.toLocaleDateString('sv-SE'))} ${t.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}`;
    return el('li', { class: e.level }, el('time', {}, when), e.text);
  }));
}

export function setupAutomationSettings(fm) {
  const save = async (extra = {}) => {
    const patch = { ...extra };
    for (const [k, [sel, prop]] of Object.entries(FIELDS)) patch[k] = $(sel)[prop];
    render(await fm.autoConfig(patch));
  };
  /** Posting on its own needs a clear yes. */
  const confirmSending = () => confirmDialog({
    title: 'Selbstständig senden?',
    text: `Ab jetzt postet die App Infokarte und Tageskarte ohne Rückfrage in „${$('#autoGroup').value || 'die Gruppe'}“.`,
    ok: 'Ja, senden',
  });

  fm.onAutoStatus(render);
  fm.autoStatus().then(render).catch(() => {});
  for (const [sel] of Object.values(FIELDS)) {
    if (sel === '#autoEnabled' || sel === '#autoMode') continue;
    $(sel).addEventListener('change', () => save());
  }
  $('#autoEnabled').addEventListener('change', async (e) => {
    if (e.target.checked && $('#autoMode').value === 'send' && !(await confirmSending())) { e.target.checked = false; return; }
    await save();
  });
  $('#autoMode').addEventListener('change', async (e) => {
    if (e.target.value === 'send' && $('#autoEnabled').checked && !(await confirmSending())) { e.target.value = 'probe'; return; }
    await save();
  });
  $('#autoStartWin').addEventListener('change', (e) => save({ startWithWindows: e.target.checked }));

  const run = (id, call) => onClick($(id), async () => {
    const r = await call();
    if (r?.text) toast(r.text, !r.ok);
    else if (r && r.ok === false) toast(r.error, true);
  });
  run('#btnAutoTest', () => fm.autoTest());
  run('#btnAutoMorning', () => fm.autoRun('morning'));
  run('#btnAutoEvening', () => fm.autoRun('evening'));
}
