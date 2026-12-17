// Rechenbeispiel zum Selberstellen (Abschnitt „Was spart deine Organisation?“).
// Das einzige Skript der Website: Es rechnet nur im Browser und schickt nichts weg. Ohne Skript steht
// im Abschnitt das fertige Beispiel mit fünf Teamleitungen.

/** Ersparnis im Monat: 15 bis 20 Minuten je Teamleitung und Einsatztag, vier Wochen. */
export function ersparnis({ teamleitungen, einsatztage, euroJeStunde }) {
  const tage = teamleitungen * einsatztage * 4;
  const von = (15 * tage) / 60, bis = (20 * tage) / 60;
  const zehner = (n) => Math.round(n / 10) * 10;
  return {
    stunden: [Math.round(von), Math.round(bis)],
    euro: [zehner(von * euroJeStunde), zehner(bis * euroJeStunde)],
    arbeitstage: [Math.round(von / 8), Math.round(bis / 8)],
  };
}

const zahl = (n) => n.toLocaleString('de-DE');
/** „25 bis 33“, oder nur eine Zahl, wenn beide gleich sind */
export const spanne = ([von, bis]) => (von === bis ? zahl(von) : `${zahl(von)} bis ${zahl(bis)}`);

if (typeof document !== 'undefined') {
  const el = (id) => document.getElementById(id);
  const zeigen = () => {
    const teamleitungen = Number(el('r-tl').value), einsatztage = Number(el('r-tage').value);
    const euroJeStunde = Number(document.querySelector('input[name="r-branche"]:checked').value);
    const e = ersparnis({ teamleitungen, einsatztage, euroJeStunde });
    el('o-tl').textContent = teamleitungen;
    el('o-tage').textContent = einsatztage;
    el('o-stunden').textContent = `${spanne(e.stunden)} ${e.stunden[1] === 1 ? 'Stunde' : 'Stunden'}`;
    el('o-euro').textContent = `${spanne(e.euro)} €`;
    el('o-satz').textContent = `${euroJeStunde} €`;
    el('o-arbeitstage').textContent = spanne(e.arbeitstage);
  };
  for (const i of document.querySelectorAll('#rechnung input')) i.addEventListener('input', zeigen);
  el('rechnung').classList.add('mit-rechner');
  zeigen();
}
