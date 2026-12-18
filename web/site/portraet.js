// „Wer steht hinter Dorvomap?“: Das Foto ist grau; rund um den Mauszeiger (oder Finger) zeigt es seine Farben.
// Dieses Skript meldet nur, wo der Zeiger ist. Ohne Skript erscheint die Farbe beim Darüberfahren in der Mitte.
const foto = document.querySelector('.portraet');
if (foto) {
  const zeiger = (e) => {
    const r = foto.getBoundingClientRect();
    foto.style.setProperty('--x', `${e.clientX - r.left}px`);
    foto.style.setProperty('--y', `${e.clientY - r.top}px`);
  };
  foto.addEventListener('pointermove', zeiger);
  foto.addEventListener('pointerdown', zeiger);
}
