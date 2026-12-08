// Automatic updates: the banner in the header and the status in the settings.
import { $, el, setChildren } from './dom.mjs';

function render(u) {
  if (!u) return;
  const texts = {
    dev: 'Updates gibt es nur in der installierten App.',
    idle: '',
    checking: 'Suche nach Updates …',
    current: `Du hast die neueste Version (${u.current}).`,
    downloading: `Version ${u.version} wird geladen … ${u.percent || 0} %`,
    ready: `Version ${u.version} ist bereit.`,
    available: `Version ${u.version} ist erschienen – bitte herunterladen und installieren.`,
    error: `Update-Prüfung fehlgeschlagen: ${u.error || 'unbekannter Fehler'}`,
  };
  const status = $('#updateStatus');
  status.textContent = texts[u.state] ?? '';
  status.className = `status ${u.state === 'error' ? 'bad' : ['ready', 'available', 'current'].includes(u.state) ? 'ok' : ''}`;
  const banner = $('#updateBanner');
  banner.hidden = !['downloading', 'ready', 'available'].includes(u.state);
  setChildren(banner,
    u.state === 'downloading' ? `Update ${u.version} wird geladen … ${u.percent || 0} %` : null,
    u.state === 'ready' ? [`Version ${u.version} ist bereit`, el('button', { class: 'btn small primary', onclick: () => window.fm.installUpdate() }, 'Jetzt neu starten')] : null,
    u.state === 'available' ? [`Version ${u.version} ist da`, el('button', { class: 'btn small primary', onclick: () => window.fm.installUpdate() }, 'Herunterladen')] : null);
}

export function setupUpdates(fm) {
  fm.onUpdate(render);
  fm.updateStatus().then(render).catch(() => {});
  $('#btnCheckUpdates').addEventListener('click', async () => render(await fm.checkUpdates()));
}
