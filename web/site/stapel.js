// Die Abschnitte stapeln sich beim Scrollen (und kennen die Höhe der Kopfzeile, --kopf): Jeder bleibt stehen, sobald er ganz gelesen werden konnte,
// und der nächste schiebt sich darüber. Ein Abschnitt, der höher als das Fenster ist, scrollt erst bis zu
// seinem unteren Ende durch und bleibt dann stehen. Dafür rechnet dieses Skript je Abschnitt aus, wo er
// stehen bleibt (--klebt). Ohne Skript oder bei „weniger Bewegung“ scrollt die Seite ganz normal.
const abschnitte = [...document.querySelectorAll('main > section')];
const ruhig = matchMedia('(prefers-reduced-motion: reduce)');
if (abschnitte.length > 1 && !ruhig.matches) {
  const kopf = document.querySelector('.kopf');
  const rechnen = () => {
    const oben = kopf ? kopf.offsetHeight : 0;
    document.documentElement.style.setProperty('--kopf', `${oben}px`);
    for (const a of abschnitte) a.style.setProperty('--klebt', `${Math.min(oben, innerHeight - a.offsetHeight)}px`);
  };
  document.documentElement.classList.add('stapeln');
  rechnen();
  new ResizeObserver(rechnen).observe(document.documentElement);
  const beobachter = new ResizeObserver(rechnen);
  abschnitte.forEach((a) => beobachter.observe(a));
}
