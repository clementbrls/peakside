// Real terrain assets (Copernicus DEM GLO-30 windows built by tools/dem/build.mjs; index in src/config/demZones.js).
// Pure + Node-compatible except the default reader (fetch + DecompressionStream). A game's window is fetched ONCE,
// before the game state is created (preloadDem: main.js awaits it), then everything downstream (procgen.resolveMap,
// heightgen) is synchronous and reads it from the cache (getDem). Node tools register a disk reader instead
// (tools/dem/node.mjs, zlib).
//
// File ("PKT2"): 16-byte header ("PKT2", u16 n, u16 cell m, i32 minimum altitude in dm, u32 reserved), then the gzip
// of the n x n heights in decimetres above the minimum (row-major, +x east, +z south) coded as planar-prediction
// residuals (prediction W + N - NW; first row W, first column N), zigzag, low-byte plane then high-byte plane.
// Model scale: the game plays the window at `scale` (game m per real m, 2/3 on the 6400 m maps), horizontally AND
// vertically: slopes are unchanged; displayed lengths / altitudes are converted back (src/world/altitude.js).
// Determinism: decoding is integer arithmetic; the scale and the 8 orientations (index permutations) use only * and
// copies: same bits everywhere.
import { DEM_GRID } from '../config/demZones.js';

const cache = new Map();   // id -> {n, cell, min, h: Float64Array (m above min)}
const pending = new Map(); // id -> Promise

const isGzip = (u8) => u8.length > 2 && u8[0] === 0x1f && u8[1] === 0x8b;
const toU8 = (buf) => (buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));

/** browser: gunzip the body of a file (header kept) with DecompressionStream */
async function inflateBrowser(buf) {
  const u8 = toU8(buf), body = u8.subarray(16);
  if (!isGzip(body)) return u8;
  const out = await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const res = new Uint8Array(16 + out.byteLength);
  res.set(u8.subarray(0, 16), 0);
  res.set(new Uint8Array(out), 16);
  return res;
}

/** default reader: fetch public/terrain/<id>.bin relative to the page (works under the GitHub Pages base path) */
let reader = async (id) => {
  const base = (import.meta.env && import.meta.env.BASE_URL) || './';
  const res = await fetch(`${base}terrain/${id}.bin`);
  if (!res.ok) throw new Error(`terrain ${id}: HTTP ${res.status}`);
  return inflateBrowser(await res.arrayBuffer());
};
/** tools: replace the reader (e.g. read + gunzip from disk): fn(id) -> bytes | Promise<bytes>, body already inflated */
export function setDemReader(fn) { reader = fn; }

/** decode an inflated asset (ArrayBuffer or typed-array view: header + raw residual planes) */
export function decodeDem(buf) {
  const u8 = toU8(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== 'PKT2') throw new Error('terrain: bad file');
  if (isGzip(u8.subarray(16))) throw new Error('terrain: body still compressed');
  const n = dv.getUint16(4, true), cell = dv.getUint16(6, true), minDm = dv.getInt32(8, true), A = n * n;
  if (u8.length < 16 + 2 * A) throw new Error('terrain: truncated file');
  const q = new Int32Array(A), h = new Float64Array(A);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const i = z * n + x, zz = u8[16 + i] | (u8[16 + A + i] << 8);
      const r = zz & 1 ? -((zz + 1) >> 1) : zz >> 1;
      const p = z === 0 ? (x === 0 ? 0 : q[i - 1]) : x === 0 ? q[i - n] : q[i - 1] + q[i - n] - q[i - n - 1];
      q[i] = p + r;
      h[i] = q[i] / 10;
    }
  }
  return { n, cell, min: minDm / 10, h };
}

/** register an already read + inflated asset (tools) */
export function putDem(id, buf) { cache.set(id, decodeDem(buf)); }

/** fetch + inflate + decode (cached); resolves with the decoded asset */
export function preloadDem(id) {
  if (cache.has(id)) return Promise.resolve(cache.get(id));
  if (!pending.has(id)) {
    pending.set(id, Promise.resolve(reader(id)).then((b) => { putDem(id, b); pending.delete(id); return cache.get(id); },
      (e) => { pending.delete(id); throw e; }));
  }
  return pending.get(id);
}

/** read + decode without keeping it in memory (menu pictures); uses the cached asset when there is one */
export async function readDem(id) { return cache.get(id) || decodeDem(await reader(id)); }

export function hasDem(id) { return cache.has(id); }

/** the decoded asset (must be preloaded) */
export function getDem(id) {
  const d = cache.get(id);
  if (!d) throw new Error(`terrain ${id} not loaded`);
  return d;
}

/**
 * Heights of a window on the game grid (one game vertex per sample), at the model scale, oriented.
 * orient 0..7: (orient & 3) quarter turns clockwise (seen from above, north up), orient >= 4 mirrored east-west first.
 * @param {string} id
 * @param {number} orient
 * @param {number} scale game metres per real metre (horizontal and vertical)
 * @returns {{V: number, cell: number (game m), H: Float64Array (game m above the window minimum), min: number (real m)}}
 */
export function demGrid(id, orient = 0, scale = 1) {
  const d = getDem(id), V = d.n, src = d.h;
  let mn = Infinity;
  for (let i = 0; i < V * V; i++) if (src[i] < mn) mn = src[i];
  // orientation: output (x, z) reads source (sx, sz)
  const H = new Float64Array(V * V), m = V - 1, rot = orient & 3, mir = orient >= 4;
  for (let z = 0; z < V; z++) {
    for (let x = 0; x < V; x++) {
      let sx, sz;
      if (rot === 0) { sx = x; sz = z; } else if (rot === 1) { sx = z; sz = m - x; } else if (rot === 2) { sx = m - x; sz = m - z; } else { sx = m - z; sz = x; }
      if (mir) sx = m - sx;
      H[z * V + x] = (src[sz * V + sx] - mn) * scale;
    }
  }
  return { V, cell: d.cell * scale, H, min: d.min + mn };
}

/** world (x, z) in the oriented window of a source point (window metres, north up): inverse of demGrid's mapping */
export function orientPoint(px, pz, orient, size = DEM_GRID.size) {
  const rot = orient & 3;
  const sx = orient >= 4 ? size - px : px, sz = pz;
  if (rot === 0) return { x: sx, z: sz };
  if (rot === 1) return { x: size - sz, z: sx };
  if (rot === 2) return { x: size - sx, z: size - sz };
  return { x: sz, z: size - sx };
}
