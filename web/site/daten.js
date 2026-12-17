// „Welche Daten speichert Dorvomap?“: Der kleine Film (eine Meldung wird zerlegt) startet, sobald er im Bild
// ist, und lässt sich wiederholen. Die Bewegung selbst steht in seite.css. Ohne Skript sieht man das Endbild.
const film = document.querySelector('.zerlegen');
if (film && 'IntersectionObserver' in window) {
  const start = () => { film.classList.remove('spielt', 'wartet'); void film.offsetWidth; film.classList.add('spielt'); };
  film.classList.add('spielt', 'wartet'); // steht am Anfang still, bis er zu sehen ist
  const auge = new IntersectionObserver(([t]) => { if (t.isIntersecting) { film.classList.remove('wartet'); auge.disconnect(); } }, { threshold: 0.6 });
  auge.observe(film);
  const knopf = film.querySelector('.nochmal');
  if (knopf) { knopf.hidden = false; knopf.addEventListener('click', start); }
}
