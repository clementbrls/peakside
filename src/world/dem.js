// Real terrain assets (Copernicus DEM GLO-30 crops built by tools/dem/build.mjs; index in src/config/demZones.js).
// Pure + Node-compatible except the default reader (fetch). A game's crop is fetched ONCE, before the game state is
// created (preloadDem: main.js awaits it), then everything downstream (procgen.resolveMap, heightgen) is synchronous
// and reads it from the cache (getDem). Node tools register a disk reader instead (tools/dem/node.mjs).
//
// File: 16-byte header ("PKT1", u16 n, u16 cell m, i32 minimum altitude in dm, u32 reserved) + n x n uint16 LE
// decimetres above the minimum, row-major (+x east, +z south).
// Determinism: decoding is integer arithmetic; the upsampling to the game grid (Catmull-Rom midpoints,
// (-a + 9 b + 9 c - d) / 16) and the 8 orientations (index permutations) use only + - * /: same bits everywhere.
import { DEM_GRID } from '../config/demZones.js';

const cache = new Map();   // id -> {n, cell, min, h: Float64Array (m above min)}
const pending = new Map(); // id -> Promise

/** default reader: fetch public/terrain/<id>.bin relative to the page (works under the GitHub Pages base path) */
let reader = async (id) => {
  const base = (import.meta.env && import.meta.env.BASE_URL) || './';
  const res = await fetch(`${base}terrain/${id}.bin`);
  if (!res.ok) throw new Error(`terrain ${id}: HTTP ${res.status}`);
  return res.arrayBuffer();
};
/** tools: replace the reader (e.g. read from disk): fn(id) -> ArrayBuffer | Promise<ArrayBuffer> */
export function setDemReader(fn) { reader = fn; }

/** decode an asset (ArrayBuffer or typed-array view) */
export function decodeDem(buf) {
  const u8 = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== 'PKT1') throw new Error('terrain: bad file');
  const n = dv.getUint16(4, true), cell = dv.getUint16(6, true), minDm = dv.getInt32(8, true);
  const h = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) h[i] = dv.getUint16(16 + 2 * i, true) / 10;
  return { n, cell, min: minDm / 10, h };
}

/** register an already read asset (tools) */
export function putDem(id, buf) { cache.set(id, decodeDem(buf)); }

/** fetch + decode (cached); resolves with the decoded asset */
export function preloadDem(id) {
  if (cache.has(id)) return Promise.resolve(cache.get(id));
  if (!pending.has(id)) {
    pending.set(id, Promise.resolve(reader(id)).then((b) => { putDem(id, b); pending.delete(id); return cache.get(id); },
      (e) => { pending.delete(id); throw e; }));
  }
  return pending.get(id);
}

export function hasDem(id) { return cache.has(id); }

/** the decoded asset (must be preloaded) */
export function getDem(id) {
  const d = cache.get(id);
  if (!d) throw new Error(`terrain ${id} not loaded`);
  return d;
}

/**
 * Heights of a crop on the game grid: `factor` x finer (Catmull-Rom midpoints), then oriented.
 * orient 0..7: (orient & 3) quarter turns clockwise (seen from above, north up), orient >= 4 mirrored east-west first.
 * @returns {{V: number, cell: number, H: Float64Array (m above the crop minimum), min: number (real m)}}
 */
export function demGrid(id, orient = 0) {
  const d = getDem(id), n = d.n, src = d.h;
  // 2x upsampling (n -> 2n - 1): even vertices are the samples, odd ones Catmull-Rom midpoints
  const V = 2 * n - 1, A = new Float64Array(V * n), G = new Float64Array(V * V);
  const c = (k) => (k < 0 ? 0 : k > n - 1 ? n - 1 : k);
  const mid = (a, b, cc, dd) => (9 * (b + cc) - a - dd) / 16;
  for (let z = 0; z < n; z++) {
    const r = z * n;
    for (let x = 0; x < V; x++) {
      const k = x >> 1;
      A[z * V + x] = x & 1 ? mid(src[r + c(k - 1)], src[r + k], src[r + c(k + 1)], src[r + c(k + 2)]) : src[r + k];
    }
  }
  for (let z = 0; z < V; z++) {
    const k = z >> 1;
    for (let x = 0; x < V; x++) {
      G[z * V + x] = z & 1
        ? mid(A[c(k - 1) * V + x], A[k * V + x], A[c(k + 1) * V + x], A[c(k + 2) * V + x])
        : A[k * V + x];
    }
  }
  let mn = Infinity;
  for (let i = 0; i < V * V; i++) if (G[i] < mn) mn = G[i];
  // orientation: output (x, z) reads source (sx, sz)
  const H = new Float64Array(V * V), m = V - 1, rot = orient & 3, mir = orient >= 4;
  for (let z = 0; z < V; z++) {
    for (let x = 0; x < V; x++) {
      let sx, sz;
      if (rot === 0) { sx = x; sz = z; } else if (rot === 1) { sx = z; sz = m - x; } else if (rot === 2) { sx = m - x; sz = m - z; } else { sx = m - z; sz = x; }
      if (mir) sx = m - sx;
      H[z * V + x] = G[sz * V + sx] - mn;
    }
  }
  return { V, cell: d.cell / 2, H, min: d.min + mn };
}

/** world (x, z) in the oriented crop of a source point (crop metres, north up): inverse of demGrid's mapping */
export function orientPoint(px, pz, orient, size = DEM_GRID.size) {
  const rot = orient & 3;
  const sx = orient >= 4 ? size - px : px, sz = pz;
  if (rot === 0) return { x: sx, z: sz };
  if (rot === 1) return { x: size - sz, z: sx };
  if (rot === 2) return { x: size - sx, z: size - sz };
  return { x: sz, z: size - sx };
}
