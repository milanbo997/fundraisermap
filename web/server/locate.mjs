// Where in Vienna a leader's map lies: the desktop app's own reading (src/main/map-locate.cjs – the
// language model reads the street names on the map, the city's address service finds them).
//
// That file loads its picture with Electron's `nativeImage`, which does not exist on a server. So
// Electron is stood in for by a small object here, and the picture is prepared beforehand in the
// window's browser (same size limit and quality as the desktop app asks for). The reading itself is
// the unchanged desktop code.
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const prepared = new Map(); // file -> { full: { width, height }, size: { width, height }, jpeg: Buffer }
const nativeImage = {
  createFromPath(file) {
    const p = prepared.get(file);
    if (!p) return { isEmpty: () => true };
    const picture = (size) => ({ isEmpty: () => false, getSize: () => size, resize: () => picture(p.size), toJPEG: () => p.jpeg });
    return picture(p.full);
  },
};
let locateMapDesktop = null;
/** For tests: the stand-in for Electron's picture object and the pictures prepared for it. */
export const standIn = { nativeImage, prepared };
export function desktopLocate() {
  if (locateMapDesktop) return locateMapDesktop;
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === 'electron' && /map-locate\.cjs$/.test(parent?.filename || '')) return { nativeImage };
    return load.call(this, request, parent, ...rest);
  };
  try { ({ locateMap: locateMapDesktop } = require('../../src/main/map-locate.cjs')); } finally { Module._load = load; }
  return locateMapDesktop;
}

const LONG_EDGE = 1568, QUALITY = 0.88; // as in src/main/map-locate.cjs

/**
 * @param {{ apiKey: string, model?: string, fetchFn?: Function }} o
 * @returns {(map, file, opts, tools: { store, toJpeg }) => Promise<object|null>}  as `fm.locateMap` answers
 */
export function createLocate({ apiKey, model, fetchFn = fetch }) {
  const locateMap = desktopLocate();
  const { modelOrDefault } = require('../../src/main/claude.cjs');
  const done = new Map(); // one reading per map and kind, also when asked again
  return (map, file, opts, { store, toJpeg }) => {
    const key = `${map.id}${opts?.thorough ? ':gründlich' : ''}`;
    if (!done.has(key)) {
      const run = (async () => {
        prepared.set(file, await toJpeg(map.file, LONG_EDGE, QUALITY));
        try {
          store.data.geocache ||= {}; store.data.streetcache ||= {};
          const r = await locateMap({ auth: apiKey, file, model: modelOrDefault(model), fetchFn, geocache: store.data.geocache, streetcache: store.data.streetcache, thorough: !!opts?.thorough });
          store.saveCache();
          return r;
        } finally { prepared.delete(file); }
      })();
      done.set(key, run);
      run.then((r) => { if (!r) done.delete(key); }, () => done.delete(key)); // nothing found or failed: try afresh next time
    }
    return done.get(key);
  };
}
