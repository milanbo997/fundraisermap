// „So wertest du den Tag aus“: Im Handy blättert ein Dreh am Mausrad genau einen Bildschirm weiter.
// Die Darstellung (Balken, hervorgehobener Schritt) macht seite.css aus dem Scroll-Stand des Handys;
// dieses Skript sorgt nur für das Einrasten. Ohne Skript scrollt das Handy stufenlos.
const handy = document.querySelector('.stapel');
if (handy) {
  let gesperrtBis = 0;
  const aktiv = () => handy.scrollHeight > handy.clientHeight + 1; // nur in der Ansicht mit einem Handy
  const blaettern = (richtung) => {
    const hoch = handy.clientHeight;
    const ziel = Math.round(handy.scrollTop / hoch) + richtung;
    if (ziel < 0 || ziel > handy.children.length - 1) return false; // am Ende scrollt die Seite weiter
    handy.scrollTo({ top: ziel * hoch, behavior: 'smooth' });
    return true;
  };
  const versuchen = (ereignis, richtung) => {
    if (!aktiv() || !richtung) return;
    const jetzt = performance.now();
    if (jetzt < gesperrtBis) { ereignis.preventDefault(); return; } // ein Dreh = ein Bildschirm, auch am Trackpad
    if (blaettern(richtung)) { ereignis.preventDefault(); gesperrtBis = jetzt + 600; }
  };
  handy.classList.add('rastet');
  handy.addEventListener('wheel', (e) => versuchen(e, Math.sign(e.deltaY)), { passive: false });
  handy.addEventListener('keydown', (e) => {
    const richtung = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key];
    versuchen(e, richtung);
  });
}
