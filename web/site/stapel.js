// Die Abschnitte stapeln sich beim Scrollen: Jeder bleibt stehen, sobald er ganz zu sehen war, und der
// nächste schiebt sich darüber. Am Rechner mit Maus blättert ein Dreh am Mausrad genau einen Bildschirm weiter:
// zum nächsten Abschnitt, oder bei einem Abschnitt, der höher als das Fenster ist, erst eine Fensterhöhe weiter.
// Ohne Skript oder bei „weniger Bewegung“ scrollt die Seite ganz normal. Setzt außerdem --kopf (Höhe der
// Kopfzeile) und je Abschnitt --klebt (wo er stehen bleibt).
const abschnitte = [...document.querySelectorAll('main > section')];
const ruhig = matchMedia('(prefers-reduced-motion: reduce)');
if (abschnitte.length > 1 && !ruhig.matches) {
  const kopf = document.querySelector('.kopf');
  const hoeheKopf = () => (kopf ? kopf.offsetHeight : 0);
  const rechnen = () => {
    const oben = hoeheKopf();
    document.documentElement.style.setProperty('--kopf', `${oben}px`);
    for (const a of abschnitte) a.style.setProperty('--klebt', `${Math.min(oben, innerHeight - a.offsetHeight)}px`);
  };
  document.documentElement.classList.add('stapeln');
  rechnen();
  new ResizeObserver(rechnen).observe(document.documentElement);
  const beobachter = new ResizeObserver(rechnen);
  abschnitte.forEach((a) => beobachter.observe(a));

  // Haltepunkte: Anfang jedes Abschnitts; bei hohen Abschnitten zusätzlich je eine Fensterhöhe weiter bis zum Ende.
  // Gerechnet aus den Höhen, weil die Abschnitte beim Stapeln nicht an ihrem eigentlichen Platz stehen.
  const haltepunkte = () => {
    const oben = hoeheKopf(), sicht = innerHeight - oben;
    let y = abschnitte[0].parentElement.getBoundingClientRect().top + scrollY;
    const punkte = [0];
    for (const a of abschnitte) {
      const anfang = y - oben, ende = y + a.offsetHeight - innerHeight;
      if (anfang > 0) punkte.push(anfang);
      for (let p = anfang + sicht; p < ende; p += sicht) punkte.push(p);
      if (ende > anfang + 1) punkte.push(ende);
      y += a.offsetHeight;
    }
    const max = document.documentElement.scrollHeight - innerHeight;
    // winzige Schritte weglassen: Punkte, die weniger als ein Siebtel Fenster vom vorigen entfernt sind
    const sortiert = [...new Set(punkte.map((p) => Math.round(Math.min(Math.max(p, 0), max))))].sort((a, b) => a - b);
    return sortiert.filter((p, i) => i === 0 || p - sortiert[i - 1] >= sicht * 0.15);
  };

  const maus = matchMedia('(pointer: fine) and (min-width: 940px)');
  let gesperrt = false, letzter = 0;
  addEventListener('wheel', (e) => {
    if (!maus.matches || document.querySelector('dialog[open]') || e.defaultPrevented || e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    const jetzt = performance.now();
    if (gesperrt) { letzter = jetzt; e.preventDefault(); return; } // Nachlauf vom Trackpad schlucken, bis Ruhe ist
    const punkte = haltepunkte(), y = scrollY;
    const ziel = e.deltaY > 0 ? punkte.find((p) => p > y + 2) : [...punkte].reverse().find((p) => p < y - 2);
    if (ziel === undefined) return; // ganz oben oder ganz unten: normales Verhalten (z. B. Fußzeile)
    e.preventDefault();
    gesperrt = true; letzter = jetzt;
    scrollTo({ top: ziel, behavior: 'smooth' });
    const freigeben = () => { if (performance.now() - letzter > 160) gesperrt = false; else setTimeout(freigeben, 80); };
    setTimeout(freigeben, 700);
  }, { passive: false });
}
