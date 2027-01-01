// Forest placement (pure, Node-compatible; used by src/world/trees.js): where the trees stand, how big they are and
// which species. Two steps:
//  1. FIELDS on a ~16 m grid of the NATURAL ground (terrain edits never move a tree index): forest density D 0..1,
//     tree size, species shares, and how "broken" the stand is (closed forest -> groups at the treeline);
//  2. SAMPLING: a jittered grid at the spacing of a closed forest (map.treeSpacing; wider only past the tree cap),
//     each candidate kept with a probability that thresholds a small-scale noise by D, so a thinning forest breaks
//     into clumps and groups instead of a uniform scatter (the look of a real stand from a few hundred metres).
//
// Real-terrain maps (map.treeAlt, REAL altitudes, src/world/procgen.js), what an Alpine valley looks like in winter:
//  - closed spruce / fir forest on the valley flanks, up to ~150-200 m under the real tree limit; then an ecotone of
//    thinning, smaller trees in groups up to the limit, a few scattered krummholz ~100-150 m above it. The limit
//    is ~110 m higher on steep sunny (south) faces, lower on shady ones, higher on convex ribs, lower in hollows,
//    and wanders +-70 m with a broad noise (never a contour line);
//  - gentle ground is mostly cleared (valley floor fields, mayens, alpages): forests hold to the steep flanks, the
//    meadows keep a few groves; broad clearings break the forest elsewhere;
//  - avalanche paths (steep release slopes, mostly near / above the tree limit, routed down the fall line on the
//    D8 drainage until the ground flattens) and steep gullies are treeless stripes down the forest; cliffs, rock,
//    ice, the road corridor and the village surroundings are bare;
//  - torrents in the meadows keep a strip of trees;
//  - arolla (stone) pine mixed in the upper forest, more on sunny faces, and dominant at the limit (where the
//    larches stand too: bare in winter, they are left out, a leafless low-poly tree reads as a dead one); the Pyrenees
//    (lat < 44) have mountain pine in the upper belt instead;
//  - trees ~10 % larger in the low forest, ~40 % smaller at the limit.
// Hand-made maps keep their designed forest masses (noise + relative treeline + crests, map.forestCover /
// map.treeline) and get the shared parts: avalanche paths and gullies, clumped ecotone, sizes and species.
// Determinism: only + - * / sqrt, floor and the seeded simplex noise (same trees, same indices in every browser,
// multiplayer sends tree indices).
import { createSimplex, fbm, mulberry32 } from '../core/rng.js';
import { dsmooth as sm, dclamp as clamp, dhypot } from './detmath.js';
import { VILLAGE_FLAT } from './heightgen.js';
import { getHomes } from '../config/maps.js';

/** tree kinds (instanced meshes in src/world/trees.js) */
export const SPRUCE = 0, FIR = 1, PINE = 2;
export const KINDS = 3;

const FIELD = 16;        // field grid spacing target (m): a multiple of the terrain cell
const FILL = 0.92;       // share of the candidates kept inside a full forest
const TEX_MAX = 0.9;     // the texture never fills completely: a closed forest keeps small gaps
const W0 = 0.06, W1 = 0.32; // clump threshold softness: crisp groups (edges, tree limit) .. soft (deep closed forest)
const SP_DEFAULT = 6.5;  // closest spacing (m) of the candidates, when the map gives none (map.treeSpacing)
const SP_MAX = 11;       // widest spacing inside a stand (m): past it the cap thins the stands into groups instead

/**
 * @param {object} terrain Terrain (heights, cell, n, V, rockMask, glacier, road mask; naturalHeights if edited)
 * @param {object} map resolved map
 * @param {number} budget tree cap (src/world/trees.js TREE_CAP): the spacing grows past it, never under map.treeSpacing
 * @returns {{count:number, x:Float32Array, z:Float32Array, y:Float32Array, scale:Float32Array, rot:Float32Array,
 *   variant:Uint8Array, rank:Float32Array, fullDensity:number, spacing:number}}
 *   fullDensity: trees per m2 in a full forest (forest floor tint calibration)
 */
export function placeForest(terrain, map, budget) {
  const F = forestFields(terrain, map);
  const { GV, gc, D, Z, L, K, E } = F;
  const size = map.size;
  // spacing and fill from the budget: a full forest at spacing sp holds FILL / sp^2 trees per m2. Past the budget the
  // spacing widens up to SP_MAX, then the stands get gappier (cf < 1: share of a full forest the budget can fill):
  // dense groups with gaps read better than a uniform scatter, and the canopy tint fills the gaps from afar
  let m = 0;
  for (let i = 0; i < D.length; i++) m += D[i] < TEX_MAX ? D[i] : TEX_MAX;
  m *= FILL * gc * gc;
  const spMin = map.treeSpacing ?? SP_DEFAULT;
  const spB = Math.sqrt(m / Math.max(1, budget));
  const sp = clamp(spB, spMin, Math.max(spMin, SP_MAX));
  const cf = spB > sp ? (sp / spB) * (sp / spB) : 1;
  const tex = createSimplex(map.seed * 13 + 4441);
  // the texture noise, normalised (same spread whatever the octave mix), and its distribution (quantile table), so
  // that thresholding it at a density d keeps a share d of the ground
  const texAt = (x, z, wh) => ((1 - wh) * tex(x / 45, z / 45) + wh * tex(x / 16 + 31.7, z / 16 - 17.3)) / Math.sqrt((1 - wh) * (1 - wh) + wh * wh);
  const QN = 8192, qt = new Float32Array(QN);
  { const r = mulberry32(map.seed * 5 + 99); for (let i = 0; i < QN; i++) qt[i] = texAt(r() * 4000, r() * 4000, 0.2 + 0.3 * r()); }
  qt.sort();
  const CB = 1024, CR = 3, ctab = new Float32Array(CB + 1); // cdf on [-CR, CR], tabulated
  for (let b = 0, q = 0; b <= CB; b++) { const v = -CR + (2 * CR * b) / CB; while (q < QN && qt[q] < v) q++; ctab[b] = q / QN; }
  const cdf = (v) => { const f = ((v + CR) * CB) / (2 * CR); return f <= 0 ? 0 : f >= CB ? 1 : ctab[f | 0]; };
  const tOf = thresholdTable();
  const rnd = mulberry32(map.seed * 31 + 5);
  const natRock = rockTester(terrain);
  // typed output buffers, grown on demand (the expected count first)
  let cap = Math.ceil((m / (sp * sp)) * 1.08) + 1024, count = 0;
  let xs = new Float32Array(cap), zs = new Float32Array(cap), ys = new Float32Array(cap), scl = new Float32Array(cap);
  let variant = new Uint8Array(cap);
  const grow = () => {
    cap *= 2;
    const g = (A) => { const B = new A.constructor(cap); B.set(A); return B; };
    xs = g(xs); zs = g(zs); ys = g(ys); scl = g(scl); variant = g(variant);
  };
  const inv = 1 / gc, gmax = GV - 1 - 1e-6;
  const steps = Math.ceil(size / sp);
  const tScale = map.treeScale ?? 1;
  const road = terrain.road && terrain.road.mask, glac = terrain.glacier;
  const lake = terrain.lakes && terrain.lakes.mask;
  const tn = terrain.n, tV = terrain.V, tinv = 1 / terrain.cell;
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      const x = (i + rnd()) * sp, z = (j + rnd()) * sp;
      if (x < 9 || z < 9 || x > size - 9 || z > size - 9) continue;
      // bilinear field lookup
      let fx = x * inv, fz = z * inv;
      if (fx > gmax) fx = gmax;
      if (fz > gmax) fz = gmax;
      const ix = fx | 0, iz = fz | 0, u = fx - ix, w = fz - iz, g = iz * GV + ix;
      const d = (D[g] * (1 - u) + D[g + 1] * u) * (1 - w) + (D[g + GV] * (1 - u) + D[g + GV + 1] * u) * w;
      if (d <= 0.004) continue;
      const pr = rnd();
      if (pr >= FILL) continue; // never kept (p <= FILL): skip the texture
      const gi = u < 0.5 ? (w < 0.5 ? g : g + GV) : (w < 0.5 ? g + 1 : g + GV + 1); // nearest node
      // clumped texture: the ground share d x cf with the highest noise holds the trees; a soft threshold in the
      // closed forest (an even mass, slightly patchy), a crisp one towards the tree limit (separate groups)
      const e = E[gi], wt = W0 + (W1 - W0) * (1 - e) * sm(0.55, 0.9, d);
      const t = tOf((d < TEX_MAX ? d : TEX_MAX) * cf, wt);
      const q = cdf(texAt(x, z, 0.2 + 0.3 * e));
      if (q <= t - wt || pr >= sm(t - wt, t + wt, q) * FILL) continue;
      // terrain vertex cell around the tree: road corridor (any of the 4 vertices), ice (nearest vertex)
      const vx = x * tinv, vz = z * tinv;
      const cx = vx < tn - 1 ? vx | 0 : tn - 1, cz = vz < tn - 1 ? vz | 0 : tn - 1, c = cz * tV + cx;
      if (road && (road[c] === 1 || road[c + 1] === 1 || road[c + tV] === 1 || road[c + tV + 1] === 1)) continue;
      if (lake && (lake[c] || lake[c + 1] || lake[c + tV] || lake[c + tV + 1])) continue; // lakes, dams
      if (glac && glac[(vz - cz < 0.5 ? c : c + tV) + (vx - cx < 0.5 ? 0 : 1)] > 0.15) continue;
      if (natRock(x, z)) continue;                                        // never on rock (natural ground)
      if (count === cap) grow();
      xs[count] = x; zs[count] = z; ys[count] = terrain.heightAt(x, z);
      scl[count] = Z[gi] * (0.78 + 0.5 * rnd()) * tScale;
      const vR = rnd(), l = L[gi], k = K[gi];
      variant[count++] = vR < l + k ? PINE : vR < l + k + (1 - l - k) * 0.38 ? FIR : SPRUCE;
    }
  }
  // rotation and quality rank from a hash of the index (no random draws)
  const rot = new Float32Array(count), rank = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    rot[i] = hash01(i, 0x2545f491) * 6.2831853;
    rank[i] = hash01(i, 0x5bd1e995);
  }
  return {
    count, x: xs.slice(0, count), z: zs.slice(0, count), y: ys.slice(0, count), scale: scl.slice(0, count), rot,
    variant: variant.slice(0, count), rank, fullDensity: (FILL * cf) / (sp * sp), spacing: sp, fill: cf,
  };
}

/** well-mixed 32-bit hash of an index (murmur3 finaliser) -> [0, 1) */
function hash01(i, seed) {
  let h = (i ^ seed) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Threshold t such that a uniform q in [0, 1] passes smoothstep(t - w, t + w, q) with mean `share` (exact: the
 * smoothstep integrates to u^3 - u^4 / 2), tabulated over the share and the window w in [W0, W1].
 * @returns {(share: number, w: number) => number}
 */
function thresholdTable() {
  const P = (u) => (u <= 0 ? 0 : u >= 1 ? u - 0.5 : u * u * u - 0.5 * u * u * u * u);
  const mean = (t, w) => 2 * w * (P((1 - t + w) / (2 * w)) - P((w - t) / (2 * w)));
  const WB = 8, SB = 128, T = new Float32Array((WB + 1) * (SB + 1));
  for (let wb = 0; wb <= WB; wb++) {
    const w = W0 + ((W1 - W0) * wb) / WB;
    for (let k = 0; k <= SB; k++) {
      let lo = -w, hi = 1 + w; // mean() decreases with t
      for (let it = 0; it < 30; it++) { const mid = 0.5 * (lo + hi); if (mean(mid, w) > k / SB) lo = mid; else hi = mid; }
      T[wb * (SB + 1) + k] = 0.5 * (lo + hi);
    }
  }
  return (share, w) => {
    const fw = ((w - W0) / (W1 - W0)) * WB, fs = (share < 0 ? 0 : share > 1 ? 1 : share) * SB;
    const wb = fw <= 0 ? 0 : fw >= WB - 1 ? WB - 1 : fw | 0, k = fs >= SB - 1 ? SB - 1 : fs | 0;
    const a = clamp(fw - wb, 0, 1), b = fs - k, j = wb * (SB + 1) + k;
    return (T[j] * (1 - b) + T[j + 1] * b) * (1 - a) + (T[j + SB + 1] * (1 - b) + T[j + SB + 2] * b) * a;
  };
}

/** rock on the natural ground at (x, z): any of the 4 mesh vertices around it rocky (terrain._computeRock formula) */
function rockTester(terrain) {
  const H = terrain.naturalHeights || terrain.heights, M = terrain.rockMask, G = terrain.glacier;
  const V = terrain.V, n = terrain.n, cell = terrain.cell;
  if (!M) return (x, z) => terrain.rockAt(x, z) > 0.2;
  const rk = (ix, iz) => {
    const i = iz * V + ix;
    const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i, zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
    const gx = (H[xp] - H[xm]) / ((xp - xm || 1) * cell), gz = (H[zp] - H[zm]) / (((zp - zm) / V || 1) * cell);
    const s = Math.sqrt(gx * gx + gz * gz);
    let r = M[i] * sm(0.5, 0.8, s);
    const r2 = sm(0.95, 1.1, s);
    if (r2 > r) r = r2;
    if (G && G[i] > 0) r *= 1 - G[i];
    return r;
  };
  const inv = 1 / cell;
  return (x, z) => {
    const ix = clamp(Math.floor(x * inv), 0, n - 1), iz = clamp(Math.floor(z * inv), 0, n - 1);
    return rk(ix, iz) > 0.28 || rk(ix + 1, iz) > 0.28 || rk(ix, iz + 1) > 0.28 || rk(ix + 1, iz + 1) > 0.28;
  };
}

/**
 * Forest fields on a ~16 m grid of the natural ground.
 * @returns {{GV:number, gc:number, D:Float32Array, Z:Float32Array, L:Float32Array, K:Float32Array, E:Float32Array}}
 *   D density 0..1, Z size factor, L + K arolla / mountain pine share, E ecotone 0 (closed forest) .. 1 (tree limit)
 */
export function forestFields(terrain, map) {
  const tc = terrain.cell, n = terrain.n, V = terrain.V;
  const k = Math.max(1, Math.round(FIELD / tc)), gc = tc * k, gn = Math.floor(n / k), GV = gn + 1, GN = GV * GV;
  const NH = terrain.naturalHeights || terrain.heights;
  const H = new Float32Array(GN);
  let minH = Infinity, maxH = -Infinity;
  for (let iz = 0; iz <= gn; iz++) for (let ix = 0; ix <= gn; ix++) {
    const h = NH[iz * k * V + ix * k];
    H[iz * GV + ix] = h;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  if (!(maxH > minH)) maxH = minH + 1;
  const cl = (v) => (v < 0 ? 0 : v > gn ? gn : v);
  // slope (32 m baseline) and southness (64 m baseline: the face, not the bumps)
  const S = new Float32Array(GN), SO = new Float32Array(GN);
  for (let iz = 0; iz <= gn; iz++) {
    const z1 = cl(iz - 1) * GV, z2 = cl(iz + 1) * GV, z3 = cl(iz - 2) * GV, z4 = cl(iz + 2) * GV, r = iz * GV;
    for (let ix = 0; ix <= gn; ix++) {
      const gx = (H[r + cl(ix + 1)] - H[r + cl(ix - 1)]) / (2 * gc), gz = (H[z2 + ix] - H[z1 + ix]) / (2 * gc);
      S[r + ix] = Math.sqrt(gx * gx + gz * gz);
      const ax = (H[r + cl(ix + 2)] - H[r + cl(ix - 2)]) / (4 * gc), az = (H[z4 + ix] - H[z3 + ix]) / (4 * gc);
      const sa = Math.sqrt(ax * ax + az * az);
      SO[r + ix] = sa > 1e-4 ? -az / sa : 0; // + = facing south (+z, the sun at noon), see src/sim/snow.js aspectShift
    }
  }
  // topographic position: height above the mean of a ring (8 points), small (~32 m: ribs / gullies) and large
  // (~90 m: crests / valley bottoms)
  const tpiField = (r) => {
    const q = Math.max(1, Math.round(r * 0.7071)), T = new Float32Array(GN);
    for (let iz = 0; iz <= gn; iz++) {
      const a = cl(iz - r) * GV, b = cl(iz + r) * GV, c = cl(iz - q) * GV, d = cl(iz + q) * GV, row = iz * GV;
      for (let ix = 0; ix <= gn; ix++) {
        const xr = cl(ix + r), xl = cl(ix - r), xq = cl(ix + q), xp = cl(ix - q);
        T[row + ix] = H[row + ix] - 0.125 * (H[row + xr] + H[row + xl] + H[a + ix] + H[b + ix] + H[d + xq] + H[d + xp] + H[c + xq] + H[c + xp]);
      }
    }
    return T;
  };
  const TPS = tpiField(Math.max(1, Math.round(32 / gc))), TPL = tpiField(Math.max(2, Math.round(90 / gc)));

  // ---- altitude frame: rr = altitude above the local tree limit (real m) on real maps; hand-made: relative relief
  const TA = map.treeAlt || null;
  const ms = map.modelScale || (map.displayScale ? 1 / map.displayScale : 1); // game m per real m
  const lat = map.demInfo?.lat ?? 45.5;
  const pyr = !!TA && lat < 44;
  const ttY = TA ? TA.top - 100 * ms : 0;       // game y of the real tree limit (procgen: top = limit + 100 m)
  const noise = createSimplex(map.seed + 777);  // the forest masses of the hand-made maps (unchanged noise)
  const noise2 = createSimplex(map.seed * 7 + 1291);
  const treeline = map.treeline ?? 0.58;
  const cover = map.forestCover ?? 0;
  const FN = { f: 0.0045, w: 0.4, ...(map.forestNoise || {}) };
  const homes = getHomes(map);
  const meadowR = TA ? 260 : 100; // open meadows around a village (m past the flat square)
  const relief = maxH - minH;
  // broad noises (wavelengths >= ~400 m) on a 4-node grid, interpolated: the treeline wander, the meadows / alpages,
  // the clearings (warped: irregular outlines, not round blobs)
  const coarse = (fn) => {
    const st = 4, cn = Math.ceil(gn / st), CV = cn + 1, c = new Float32Array(CV * CV), out = new Float32Array(GN);
    for (let cz = 0; cz <= cn; cz++) for (let cx = 0; cx <= cn; cx++) c[cz * CV + cx] = fn(cx * st * gc, cz * st * gc);
    for (let iz = 0; iz <= gn; iz++) {
      const cz = Math.min(cn - 1, (iz / st) | 0), w = iz / st - cz;
      for (let ix = 0; ix <= gn; ix++) {
        const cx = Math.min(cn - 1, (ix / st) | 0), u = ix / st - cx, j = cz * CV + cx;
        out[iz * GV + ix] = (c[j] * (1 - u) + c[j + 1] * u) * (1 - w) + (c[j + CV] * (1 - u) + c[j + CV + 1] * u) * w;
      }
    }
    return out;
  };
  const NS = TA ? coarse((x, z) => fbm(noise2, x / 900, z / 900, 2)) : null;
  const MN = TA ? coarse((x, z) => 0.5 + 0.5 * fbm(noise2, x / 520 + 11.3, z / 520 - 5.1, 3)) : null;
  const CL = TA ? coarse((x, z) => {
    const wx = x + 160 * noise2(x / 700 - 3.7, z / 700 + 8.2), wz = z + 160 * noise2(x / 700 + 21.1, z / 700 - 9.9);
    return 0.5 + 0.5 * fbm(noise, wx / 420 + 40.5, wz / 420 - 17.2, 3);
  }) : null;

  // ---- drainage (D8 on the field grid): water (torrents) and avalanche paths. Nodes in descending height
  const order = sortDesc(H);
  const WAT = new Float32Array(GN).fill(1), AV = new Float32Array(GN);
  const RR = new Float32Array(GN); // rr per node (needed by the release weights)
  for (let i = 0; i < GN; i++) {
    const ix = i % GV, iz = (i - ix) / GV, h = H[i];
    if (TA) {
      const sh = 110 * SO[i] * sm(0.08, 0.35, S[i])
        + 70 * NS[i]
        + clamp((TPS[i] / ms) * 9, -110, 50);
      RR[i] = (h - ttY) / ms - sh;
    } else {
      RR[i] = ((h - minH) / relief - treeline) / 0.3 * 250; // ~ the same frame: -250 = start of the thinning
    }
  }
  const d8 = [1, 0, -1, 0, 0, 1, 0, -1, 1, 1, -1, 1, 1, -1, -1, -1];
  const avT0 = (TA ? 4500 : 3000), avT1 = (TA ? 16000 : 10000); // release area (m2) for a path to show / be full
  for (let o = 0; o < GN; o++) {
    const i = order[o], ix = i % GV, iz = (i - ix) / GV, h = H[i];
    // release: steep open slopes (27-40 deg), mostly from the upper forest up
    AV[i] += sm(0.5, 0.85, S[i]) * (0.3 + 0.7 * sm(-450, -50, RR[i])) * gc * gc;
    let best = -1, bd = 0;
    for (let q = 0; q < 16; q += 2) {
      const jx = ix + d8[q], jz = iz + d8[q + 1];
      if (jx < 0 || jz < 0 || jx > gn || jz > gn) continue;
      const j = jz * GV + jx, drop = (h - H[j]) / (q >= 8 ? 1.41421356 : 1);
      if (drop > bd) { bd = drop; best = j; }
    }
    if (best < 0) continue;
    WAT[best] += WAT[i];
    const g = bd / gc; // slope towards the receiver: an avalanche runs out on gentle ground
    AV[best] += AV[i] * sm(0.12, 0.32, g);
  }
  // corridor 0..1 (big paths a node wider)
  const COR = new Float32Array(GN);
  for (let i = 0; i < GN; i++) COR[i] = sm(avT0, avT1, AV[i]);
  const COR2 = new Float32Array(GN);
  for (let iz = 0; iz <= gn; iz++) for (let ix = 0; ix <= gn; ix++) {
    const i = iz * GV + ix;
    let c = COR[i];
    for (let q = 0; q < 8; q += 2) {
      const jx = ix + d8[q], jz = iz + d8[q + 1];
      if (jx < 0 || jz < 0 || jx > gn || jz > gn) continue;
      const j = jz * GV + jx;
      const big = COR[j] * 0.8 * sm(avT1, avT1 * 3, AV[j]);
      if (big > c) c = big;
    }
    COR2[i] = c;
  }

  // ---- density and the other fields
  const D = new Float32Array(GN), Z = new Float32Array(GN), L = new Float32Array(GN), K = new Float32Array(GN), E = new Float32Array(GN);
  for (let iz = 0; iz <= gn; iz++) for (let ix = 0; ix <= gn; ix++) {
    const i = iz * GV + ix, x = ix * gc, z = iz * gc, h = H[i], s = S[i], rr = RR[i], so = SO[i];
    if (TA && rr > 115) { D[i] = 0; E[i] = 1; Z[i] = 0.62; L[i] = 0; K[i] = pyr ? 0.9 : 0.3; continue; } // far above the limit
    let dh = Infinity;
    for (const hm of homes) { const dd = dhypot(x - hm.x, z - hm.z); if (dd < dh) dh = dd; }
    const edge = Math.min(x, z, map.size - x, map.size - z);
    let d;
    if (TA) {
      // altitude: closed forest, ecotone (groups), krummholz
      d = 1 - 0.5 * sm(-250, -100, rr) - 0.38 * sm(-100, 0, rr) - 0.12 * sm(0, 110, rr);
      if (d > 0) {
        // gentle ground is mostly cleared: fields, mayens, alpages (pastures climb to ~25 deg, more of them on the
        // sunny side; the upper belt is alpage); the sunny side is cleared on steeper ground too (hamlets, hay)
        const sun = so > 0 ? so : 0, mn = MN[i];
        const gentle = 1 - sm(0.2, 0.5, s);
        const cs = 0.66 + 0.2 * sun + 0.12 * sm(-650, -300, rr);
        d *= 1 - 0.88 * gentle * sm(1 - cs - 0.12, 1 - cs + 0.12, mn);
        d *= 1 - 0.6 * sun * (1 - sm(0.45, 0.8, s)) * (1 - sm(-500, -200, rr)) * sm(0.35, 0.5, mn);
        // broad clearings elsewhere
        d *= 1 - 0.85 * sm(0.62, 0.7, CL[i]);
        // cliffs / very steep faces: scree and rock, no trees
        d *= 1 - sm(0.95, 1.25, s);
        // crests near the tree limit stay bare (wind)
        d *= 1 - sm(5, 25, TPL[i]) * sm(-400, -100, rr);
      }
    } else {
      // hand-made maps: the designed forest masses (as before TREE_GEN 6)
      const f = fbm(noise, x * FN.f, z * FN.f, 3) + FN.w * fbm(noise, x * 0.02 + 20, z * 0.02, 2);
      const a = (h - minH) / relief;
      const low = 1 - sm(0.12, 0.45, a);
      const thr = cover - 0.2 * low;
      d = sm(-0.08 + thr, 0.28 + thr, f) * (1 - sm(treeline - 0.3, treeline, a));
      if (d > 0) {
        d *= 1 - sm(6, 30, TPL[i]);            // crests and secondary summits stay bare
        d *= 1 - sm(0.5, 0.85, s) * 0.9;
      }
    }
    if (d > 0) {
      d *= 1 - 0.95 * COR2[i];                                  // avalanche paths
      d *= 1 - 0.55 * sm(1.2, 4, -TPS[i]) * sm(0.35, 0.6, s);   // steep gullies
      d *= sm(9, 30, edge);
      d *= sm(VILLAGE_FLAT + 14, VILLAGE_FLAT + meadowR, dh);   // open meadows around the villages
    }
    // torrents across the meadows keep a strip of trees (below the closed-forest limit)
    if (TA && WAT[i] * gc * gc > 3e5 && s < 0.3) {
      const rip = sm(3e5, 1.5e6, WAT[i] * gc * gc) * (1 - sm(0.2, 0.3, s)) * (1 - sm(-300, -150, rr)) * sm(VILLAGE_FLAT + 14, VILLAGE_FLAT + 120, dh);
      if (0.6 * rip > d) d = 0.6 * rip;
    }
    D[i] = d > 0 ? d : 0;
    // size, species, ecotone
    if (TA) {
      E[i] = sm(-300, 60, rr);
      Z[i] = 1.1 - 0.1 * sm(-600, -250, rr) - 0.38 * sm(-250, 100, rr);
      if (pyr) { L[i] = 0; K[i] = 0.25 + 0.65 * sm(-700, -300, rr); }
      else {
        L[i] = sm(-750, -300, rr) * (1 - 0.5 * sm(0, 100, rr)) * (0.12 + 0.22 * (so > 0 ? so : 0));
        K[i] = 0.3 * sm(-350, -100, rr);
      }
    } else {
      const e = sm(-250, 0, rr);
      E[i] = e; Z[i] = 1.05 - 0.35 * e; L[i] = 0.3 * e; K[i] = 0.12 * e;
    }
  }
  return { GV, gc, D, Z, L, K, E };
}

/** node indices sorted by height, highest first (LSD radix sort on the float bits: heights shifted >= 0) */
function sortDesc(H) {
  const N = H.length;
  let mn = Infinity;
  for (let i = 0; i < N; i++) if (H[i] < mn) mn = H[i];
  const f = new Float32Array(N), key = new Uint32Array(f.buffer);
  for (let i = 0; i < N; i++) f[i] = H[i] - mn;
  let a = new Uint32Array(N), b = new Uint32Array(N);
  for (let i = 0; i < N; i++) a[i] = i;
  const cnt = new Uint32Array(65536);
  for (let pass = 0; pass < 2; pass++) {
    const sh = pass * 16;
    cnt.fill(0);
    for (let i = 0; i < N; i++) cnt[(key[a[i]] >>> sh) & 65535]++;
    let sum = 0;
    for (let c = 65535; c >= 0; c--) { const t = cnt[c]; cnt[c] = sum; sum += t; } // descending
    for (let i = 0; i < N; i++) { const v = a[i]; b[cnt[(key[v] >>> sh) & 65535]++] = v; }
    const t = a; a = b; b = t;
  }
  return a;
}
