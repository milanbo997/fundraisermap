// When a picture was taken, told by its file: from the name if it says so, else from when it was saved.

const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Google's camera writes the world time (UTC) into the name: "PXL_20261119_181508123.jpg" is 19:15 in Vienna. */
function pixelTime(name) {
  const m = name.match(/^PXL_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)/i);
  return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])) : null;
}

/** The day in a file name ("WhatsApp Image 2026-11-19 at 08.15.32.jpeg", "IMG-20261119-WA0003.jpg",
 *  "Screenshot 2026-11-19 …"), or null. */
export function dayFromName(name) {
  const n = String(name || '');
  const px = pixelTime(n);
  if (px) return localDay(px);
  const m = n.match(/(?<!\d)(20\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** The day a picture file ({ name, lastModified }) is from; null if nothing tells it. */
export function dayOfFile(f) {
  return dayFromName(f.name) || (f.lastModified ? localDay(new Date(f.lastModified)) : null);
}

/** The time a picture file was taken ("WhatsApp Image 2026-11-19 at 08.15.32", "IMG_20261119_191508.jpg"),
 *  else when it was saved; '' if nothing tells it. */
export function timeOfFile(f) {
  const n = String(f.name || '');
  const px = pixelTime(n);
  if (px) return localTime(px);
  const m = n.match(/(?<!\d)20\d\d[-_.]?\d\d[-_.]?\d\d(?:\s*at\s*|[ _T-])([01]\d|2[0-3])[.:_-]?([0-5]\d)(?![.:_-]?\d*[.:_-]?\d*\s*[AP]M)/i);
  if (m) return `${m[1]}:${m[2]}`;
  return f.lastModified ? localTime(new Date(f.lastModified)) : '';
}
