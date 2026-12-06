// The sentence about the working area that goes with the info picture (button "Anreichern" and
// the morning automation).

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** @param info { newBuildings, dorms, council, councilMaybe } numbers inside the area */
export function areaSummary(info) {
  const parts = [];
  if (info.newBuildings) parts.push(`${count(info.newBuildings, 'Neubau', 'Neubauten')} seit 2011`);
  if (info.dorms) parts.push(count(info.dorms, 'Studentenheim', 'Studentenheime'));
  if (info.council) parts.push(`${count(info.council, 'Gemeindebau', 'Gemeindebauten')} mit Lift`);
  if (info.councilMaybe) parts.push(`${info.councilMaybe} mit Lift möglich`);
  return parts.length
    ? `Im Gebiet: ${parts.join(', ')}.`
    : 'Keine Neubauten, Studentenheime oder Gemeindebauten mit Lift im Gebiet gefunden.';
}
