// Checks of uploaded files before anything else touches them.
export const MAX_BYTES = 15 * 1024 * 1024; // one phone screenshot is 0.2–3 MB; a long scrolled one up to ~10 MB
export const MAX_PICTURES = 30;

/** The picture type as the file's first bytes say it (never the name or the type the browser claims). */
export function pictureType(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'image/png', ext: 'png' };
  if (bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return { type: 'image/webp', ext: 'webp' };
  return null;
}

/** @returns {{ ok: true, type, ext } | { ok: false, error }} with a message the user understands */
export function checkPicture(bytes) {
  if (!bytes?.length) return { ok: false, error: 'Die Datei ist leer.' };
  if (bytes.length > MAX_BYTES) return { ok: false, error: `Das Bild ist zu groß (${Math.round(bytes.length / 1024 / 1024)} MB, erlaubt sind 15 MB).` };
  const t = pictureType(bytes);
  if (!t) return { ok: false, error: 'Das ist kein Bild, das die App lesen kann. Bitte einen Screenshot (JPG, PNG oder WebP) wählen.' };
  return { ok: true, ...t };
}
