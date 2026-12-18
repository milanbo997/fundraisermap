// Bilder zum Vergrößern: Ein Klick auf ein Bild mit der Klasse „zoom“ zeigt es groß über der Seite.
// Klick oder Escape schließt es wieder. Ohne Skript öffnet der Link einfach das große Bild.
const lupe = document.createElement('dialog');
lupe.className = 'lupe';
const bild = document.createElement('img');
lupe.append(bild);
document.body.append(lupe);
document.addEventListener('click', (e) => {
  const link = e.target.closest('a.zoom');
  if (!link) return;
  e.preventDefault();
  bild.src = link.href;
  bild.alt = link.querySelector('img:not([aria-hidden])')?.alt || '';
  lupe.showModal();
});
lupe.addEventListener('click', () => lupe.close());
