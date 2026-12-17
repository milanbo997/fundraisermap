// District borders on the map: which districts a view touches and where their names go.
import { pointInPolygon } from './area.mjs';

const inDistrict = (p, d) => d.rings.some((ring) => pointInPolygon(p, ring));

/**
 * The districts inside a box [minLon, minLat, maxLon, maxLat], biggest share first.
 * `label` is a point inside the visible part of the district (for its name).
 * Districts covering less than `minShare` of the box are left out (a sliver at the edge is no reason
 * to show a border). `inside(p)` narrows the box to a shape (the team leader's drawn area); the
 * shares then count within that shape.
 */
export function districtsIn([minLon, minLat, maxLon, maxLat], districts, { minShare = 0.02, n = 16, inside = null } = {}) {
  const hits = new Map();
  let total = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p = [minLon + ((i + 0.5) / n) * (maxLon - minLon), minLat + ((j + 0.5) / n) * (maxLat - minLat)];
      if (inside && !inside(p)) continue;
      total++;
      // only districts whose own box holds the point are tested (cheap)
      const d = districts.find((x) => p[0] >= x.box[0] && p[0] <= x.box[2] && p[1] >= x.box[1] && p[1] <= x.box[3] && inDistrict(p, x));
      if (d) (hits.get(d) || hits.set(d, []).get(d)).push(p);
    }
  }
  return [...hits.entries()]
    .map(([d, pts]) => {
      const mean = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
      // the sample nearest to the middle of the visible part is surely inside (the mean itself may not be)
      const label = pts.reduce((best, p) => (Math.hypot(p[0] - mean[0], p[1] - mean[1]) < Math.hypot(best[0] - mean[0], best[1] - mean[1]) ? p : best));
      return { nr: d.nr, name: d.name, rings: d.rings, share: pts.length / total, label };
    })
    .filter((d) => d.share >= minShare)
    .sort((a, b) => b.share - a.share);
}

/** Adds the bounding box to each district (once, after loading the file). */
export function withBoxes(districts) {
  return districts.map((d) => {
    const all = d.rings.flat();
    return { ...d, box: [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))] };
  });
}
