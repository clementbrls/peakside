// Glacier mask (pure, Node-compatible; heightgen.generateHeights, maps with `glaciers`): ice where snow
// accumulates -- high, not steep, hollow (cirque floors, shoulders under the summits), preferably shady (north
// facing) -- then flowing down the steepest descent as a tongue that thins out over a few hundred metres (valley
// heads). Sharp crests, steep faces and sunny slopes stay free. A moraine band marks the lower edge (snout).
// Values per heightmap vertex, 0..1. Read by Terrain (glacierAt, colours) and the snow model (glacier floor).
import { clamp } from '../core/rng.js';

const sm = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/**
 * @param {Float32Array} H heights
 * @param {number} n cells per side
 * @param {number} cell m
 * @param {object} opts { start: relief share where accumulation starts (0.62), top: OR the share of the map area
 *   above it (e.g. 0.1: the highest 10 %; robust to one tall summit), tongue: m (380), exclude(x, z) -> bool }
 * @returns {{glacier: Float32Array, moraine: Float32Array}}
 */
export function glacierMask(H, n, cell, opts = {}) {
  const V = n + 1, N = V * V;
  let maxH = 0;
  for (let i = 0; i < N; i++) if (H[i] > maxH) maxH = H[i];
  let g0 = opts.start ?? 0.62;
  if (opts.top) {
    // height quantile: the accumulation zone starts where only `top` of the map lies higher
    const hist = new Uint32Array(256);
    for (let i = 0; i < N; i++) hist[Math.min(255, Math.floor((H[i] / (maxH || 1)) * 256))]++;
    let acc = 0, b = 255;
    for (; b > 0; b--) { acc += hist[b]; if (acc >= opts.top * N) break; }
    g0 = b / 256;
  }
  const decay = cell / (opts.tongue ?? 380);
  const r = Math.max(2, Math.round(40 / cell)); // concavity radius (~40 m)
  const F = new Float32Array(N);
  const slope = new Float32Array(N);
  const cand = [];
  for (let iz = 0; iz <= n; iz++) {
    for (let ix = 0; ix <= n; ix++) {
      const i = iz * V + ix;
      const a = H[i] / (maxH || 1);
      const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i, zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
      const gx = (H[xp] - H[xm]) / ((xp - xm || 1) * cell), gz = (H[zp] - H[zm]) / (((zp - zm) / V || 1) * cell);
      const s = Math.sqrt(gx * gx + gz * gz); // exact (deterministic: the real-terrain placement uses the mask)
      slope[i] = s;
      if (a < g0 - 0.2) continue;
      cand.push(i);
      const e = sm(g0 - 0.03, g0 + 0.06, a);
      if (e <= 0) continue;
      const north = s > 0.05 ? gz / s : 0.4;            // downhill toward -z (north) => shady
      const aspect = 0.45 + 0.55 * clamp(0.5 + 0.5 * north, 0, 1);
      const flat = 1 - sm(0.42, 0.78, s);
      const x0 = Math.max(0, ix - r), x1 = Math.min(n, ix + r), z0 = Math.max(0, iz - r), z1 = Math.min(n, iz + r);
      const lap = (H[iz * V + x0] + H[iz * V + x1] + H[z0 * V + ix] + H[z1 * V + ix]) / 4 - H[i]; // > 0: hollow
      const hollow = sm(-9, 3, lap);
      const A = e * aspect * flat * hollow;
      if (A > 0.3) F[i] = 1;
    }
  }
  // flow: high to low, along the steepest descent; the tongue thins out (F - decay per cell)
  cand.sort((p, q) => H[q] - H[p]);
  for (const i of cand) {
    const f = F[i];
    if (f <= 0) continue;
    const ix = i % V, iz = (i / V) | 0;
    let j = -1, bd = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const x = ix + dx, z = iz + dz;
        if (x < 0 || z < 0 || x > n || z > n) continue;
        const k = z * V + x, drop = (H[i] - H[k]) / (dx && dz ? Math.SQRT2 : 1);
        if (drop > bd) { bd = drop; j = k; }
      }
    }
    if (j >= 0) { const v = f - decay * (bd / cell > 0.9 ? 2.5 : 1); if (v > F[j]) F[j] = v; } // icefalls thin fast
  }
  // widen (two box blurs, ~3 cells) and shape
  const B = blur(blur(F, n, 2), n, 2);
  const glacier = new Float32Array(N), moraine = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const b = B[i];
    if (b <= 0.02) continue;
    const ix = i % V, iz = (i / V) | 0;
    if (opts.exclude && opts.exclude(ix * cell, iz * cell)) continue;
    const steep = 1 - sm(0.8, 1.05, slope[i]);
    glacier[i] = sm(0.26, 0.46, b) * steep;
    const a = H[i] / (maxH || 1);
    moraine[i] = sm(0.08, 0.2, b) * (1 - sm(0.28, 0.42, b)) * (1 - sm(g0, g0 + 0.12, a) * 0.85);
  }
  return { glacier, moraine };
}

function blur(src, n, rad) {
  const V = n + 1, tmp = new Float32Array(V * V), out = new Float32Array(V * V);
  for (let iz = 0; iz <= n; iz++) {
    let acc = 0, cnt = 0;
    for (let ix = -rad; ix <= n + rad; ix++) {
      if (ix + rad <= n) { acc += src[iz * V + ix + rad]; cnt++; }
      if (ix - rad - 1 >= 0) { acc -= src[iz * V + ix - rad - 1]; cnt--; }
      if (ix >= 0 && ix <= n) tmp[iz * V + ix] = acc / cnt;
    }
  }
  for (let ix = 0; ix <= n; ix++) {
    let acc = 0, cnt = 0;
    for (let iz = -rad; iz <= n + rad; iz++) {
      if (iz + rad <= n) { acc += tmp[(iz + rad) * V + ix]; cnt++; }
      if (iz - rad - 1 >= 0) { acc -= tmp[(iz - rad - 1) * V + ix]; cnt--; }
      if (iz >= 0 && iz <= n) out[iz * V + ix] = acc / cnt;
    }
  }
  return out;
}
