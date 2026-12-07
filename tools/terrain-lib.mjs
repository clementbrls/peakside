// Dev helpers shared by tools/terrain-stats.mjs and tools/terrain-preview.mjs (Node only).
// Builds the real Terrain + Trees systems headless (no renderer) so numbers match the game exactly.
import zlib from 'node:zlib';
import { Terrain } from '../src/world/terrain.js';
import { Trees } from '../src/world/trees.js';
import { VILLAGE_FLAT } from '../src/world/heightgen.js';
import { PISTE } from '../src/config/balance.js';
import { getHomes } from '../src/config/maps.js';
import { resolveMap, isRealTerrain, demSource } from '../src/world/procgen.js';
import { setSnowClimate } from '../src/sim/snow.js';
import { setDisplay } from '../src/world/altitude.js';
import { loadDemSync } from './dem/node.mjs';

/**
 * Resolved map for the tools: real-terrain maps read their crop from disk (public/terrain, tools/dem/node.mjs) and
 * are placed like in the game. sel: {seed, site} (default: the map's own).
 */
export function resolveForTools(map, sel = {}) {
  if (!isRealTerrain(map) || map.proc) return map;
  loadDemSync(demSource(map, sel).file);
  return resolveMap(map, sel);
}

/** Headless terrain + trees for a map definition (real-terrain maps are resolved first: resolveForTools). */
export function buildWorld(map0, sel = {}) {
  const map = resolveForTools(map0, sel);
  setSnowClimate(map);
  setDisplay(map);
  const game = { map, state: { terrainEdits: [], removedTrees: [] }, quality: { treeDensity: 1 } };
  const terrain = new Terrain(game);
  game.terrain = terrain;
  terrain._generate();
  const trees = new Trees(game);
  trees._generate();
  return { terrain, trees, map };
}

/** slope (rise/run) measured like the piste tool: central difference over a 10 m window. */
export function slope10(terrain, x, z) {
  const e = 5;
  const gx = (terrain.heightAt(x + e, z) - terrain.heightAt(x - e, z)) / (2 * e);
  const gz = (terrain.heightAt(x, z + e) - terrain.heightAt(x, z - e)) / (2 * e);
  return Math.hypot(gx, gz);
}

export const slopeClass = (s) => {
  const T = PISTE.DIFFICULTY_THRESHOLDS;
  return s <= T[0] ? 0 : s <= T[1] ? 1 : s <= T[2] ? 2 : s <= PISTE.MAX_SLOPE ? 3 : 4;
};

// ------------------------------------------------------------------ statistics
/**
 * Terrain statistics on the vertex grid.
 * - slope classes (10 m window) for the whole map and per altitude band
 * - "skiable": vertices from which a skier can reach the village moving only to neighbours that
 *   climb at most 3 % and are not steeper than 100 % (BFS outward from the village)
 * - green apron: green (<=20 %) region connected to the village, its reach and rise
 * - longest steepest-descent path (D8) and the longest one ending in the village
 */
export function terrainStats(map, terrain, trees) {
  const { n, cell, V } = terrain;
  const H = terrain.heights;
  const N = V * V;
  const S = new Float32Array(N);
  const tot = [0, 0, 0, 0, 0];
  const bands = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]);
  let minH = Infinity, maxH = 0, villageMax = 0;
  const maxHeight = terrain.maxHeight;
  const homes = getHomes(map);
  const nearHome = (x, z, r) => homes.some((h) => Math.hypot(x - h.x, z - h.z) < r);
  for (let iz = 0; iz <= n; iz++) for (let ix = 0; ix <= n; ix++) {
    const i = iz * V + ix, x = ix * cell, z = iz * cell;
    const s = slope10(terrain, x, z);
    S[i] = s;
    const h = H[i];
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    if (nearHome(x, z, VILLAGE_FLAT)) villageMax = Math.max(villageMax, s);
    if (x < 10 || z < 10 || x > map.size - 10 || z > map.size - 10) continue;
    const k = slopeClass(s);
    tot[k]++;
    bands[Math.min(4, Math.floor((h / maxHeight) * 5))][k]++;
  }
  const cellArea = cell * cell;
  // --- BFS from the village(s): who can ski home
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const rv = Math.ceil(VILLAGE_FLAT / cell);
  const skiFrom = (hs) => {
  const ski = new Uint8Array(N);
  qh = qt = 0;
  for (const hm of hs) {
  const hix = Math.round(hm.x / cell), hiz = Math.round(hm.z / cell);
  for (let dz = -rv; dz <= rv; dz++) for (let dx = -rv; dx <= rv; dx++) {
    const ix = hix + dx, iz = hiz + dz;
    if (ix < 0 || iz < 0 || ix > n || iz > n || Math.hypot(dx, dz) * cell > VILLAGE_FLAT) continue;
    const i = iz * V + ix;
    ski[i] = 1; q[qt++] = i;
  }
  }
  while (qh < qt) {
    const i = q[qh++];
    const ix = i % V, iz = (i / V) | 0;
    for (const [dx, dz] of NB) {
      const jx = ix + dx, jz = iz + dz;
      if (jx < 0 || jz < 0 || jx > n || jz > n) continue;
      const j = jz * V + jx;
      if (ski[j] || S[j] > PISTE.MAX_SLOPE || terrain.rock[j] > 0.5) continue;
      const dist = Math.hypot(dx, dz) * cell;
      const drop = H[j] - H[i]; // skiing from j to i descends by `drop`
      if (drop < PISTE.MIN_DESCENT * dist || drop > PISTE.MAX_SLOPE * dist) continue;
      ski[j] = 1; q[qt++] = j;
    }
  }
  return ski;
  };
  const ski = skiFrom(homes);
  let skiN = 0;
  for (let i = 0; i < N; i++) skiN += ski[i];
  // --- green apron connected to each village
  const greenFrom = (hm) => {
  const green = new Uint8Array(N);
  const gd = new Float32Array(N).fill(-1);
  qh = qt = 0;
  const hy = terrain.heightAt(hm.x, hm.z);
  for (let i = 0; i < N; i++) if (ski[i] && Math.hypot((i % V) * cell - hm.x, ((i / V) | 0) * cell - hm.z) < VILLAGE_FLAT) { green[i] = 1; gd[i] = 0; q[qt++] = i; }
  let greenN = 0, greenReach = 0, greenRise = 0;
  while (qh < qt) {
    const i = q[qh++];
    greenN++;
    greenReach = Math.max(greenReach, gd[i]);
    greenRise = Math.max(greenRise, H[i] - hy);
    const ix = i % V, iz = (i / V) | 0;
    for (const [dx, dz] of NB.slice(0, 4)) {
      const jx = ix + dx, jz = iz + dz;
      if (jx < 0 || jz < 0 || jx > n || jz > n) continue;
      const j = jz * V + jx;
      if (green[j] || S[j] > PISTE.DIFFICULTY_THRESHOLDS[0] || !ski[j]) continue;
      green[j] = 1; gd[j] = gd[i] + cell; q[qt++] = j;
    }
  }
  return { greenN, greenReach, greenRise };
  };
  const { greenN, greenReach, greenRise } = greenFrom(homes[0]);
  // secondary villages: own height, own green apron, area that can ski down to that village
  const extra = homes.slice(1).map((hm) => {
    const g = greenFrom(hm);
    const own = skiFrom([hm]);
    let ownN = 0;
    for (let i = 0; i < N; i++) ownN += own[i];
    let vmax = 0;
    for (let i = 0; i < N; i++) if (Math.hypot((i % V) * cell - hm.x, ((i / V) | 0) * cell - hm.z) < VILLAGE_FLAT) vmax = Math.max(vmax, S[i]);
    return { x: hm.x, z: hm.z, y: terrain.heightAt(hm.x, hm.z), vmax, skiHa: (ownN * cell * cell) / 1e4, greenHa: (g.greenN * cell * cell) / 1e4, greenReach: g.greenReach, greenRise: g.greenRise };
  });
  // --- steepest descent paths (D8)
  const next = new Int32Array(N).fill(-1);
  for (let iz = 0; iz <= n; iz++) for (let ix = 0; ix <= n; ix++) {
    const i = iz * V + ix;
    let best = 0, bj = -1;
    for (const [dx, dz] of NB) {
      const jx = ix + dx, jz = iz + dz;
      if (jx < 0 || jz < 0 || jx > n || jz > n) continue;
      const j = jz * V + jx;
      const g = (H[i] - H[j]) / Math.hypot(dx, dz);
      if (g > best + 1e-6) { best = g; bj = j; }
    }
    next[i] = bj;
  }
  const memo = new Float32Array(N).fill(-1);
  const endIn = new Int32Array(N).fill(-1);
  const lenFrom = (i0) => {
    const stack = [];
    let i = i0;
    while (memo[i] < 0 && next[i] >= 0) { stack.push(i); i = next[i]; }
    if (memo[i] < 0) { memo[i] = 0; endIn[i] = i; }
    while (stack.length) {
      const k = stack.pop();
      const j = next[k];
      const dx = (k % V) - (j % V), dz = ((k / V) | 0) - ((j / V) | 0);
      memo[k] = memo[j] + Math.hypot(dx, dz) * cell;
      endIn[k] = endIn[j];
    }
    return memo[i0];
  };
  let longest = 0, longestHome = 0, longestHomeDrop = 0;
  for (let i = 0; i < N; i++) {
    const L = lenFrom(i);
    if (L > longest) longest = L;
    const e = endIn[i];
    const ex = (e % V) * cell, ez = ((e / V) | 0) * cell;
    if (nearHome(ex, ez, 160) && L > longestHome) { longestHome = L; longestHomeDrop = H[i] - H[e]; }
  }
  // --- pits: interior vertices strictly lower than all 8 neighbours (outside the village)
  let pits = 0;
  for (let iz = 1; iz < n; iz++) for (let ix = 1; ix < n; ix++) {
    const i = iz * V + ix;
    if (next[i] >= 0) continue;
    if (nearHome(ix * cell, iz * cell, VILLAGE_FLAT + 10)) continue;
    let lower = true;
    for (const [dx, dz] of NB) if (H[(iz + dz) * V + ix + dx] <= H[i]) { lower = false; break; }
    if (lower) pits++;
  }
  // --- summit-restaurant candidates: >= 55 % altitude and <= 15 % slope
  let plateauN = 0;
  for (let i = 0; i < N; i++) if (H[i] >= 0.55 * maxHeight && S[i] <= 0.15) plateauN++;
  const edge = Math.min(map.home.x, map.home.z, map.size - map.home.x, map.size - map.home.z);
  // --- rock (Terrain.isRock on the vertex grid): share of the map, distance from the villages, trees on rock
  let rockN = 0, rockHomeMin = Infinity;
  for (let i = 0; i < N; i++) {
    if (terrain.rock[i] <= 0.5) continue;
    rockN++;
    const x = (i % V) * cell, z = ((i / V) | 0) * cell;
    for (const hm of homes) rockHomeMin = Math.min(rockHomeMin, Math.hypot(x - hm.x, z - hm.z));
  }
  let treesOnRock = 0;
  for (let i = 0; i < trees.count; i++) if (terrain.isRock(trees.x[i], trees.z[i])) treesOnRock++;
  return {
    rockPct: (rockN / N) * 100, rockHa: (rockN * cellArea) / 1e4, rockHomeMin, treesOnRock,
    id: map.id, size: map.size, n, cell, vertices: N, minH, maxH,
    villageMax, homeEdge: edge,
    tot, bands, cellArea,
    skiHa: (skiN * cellArea) / 1e4, skiPct: (skiN / N) * 100,
    greenHa: (greenN * cellArea) / 1e4, greenReach, greenRise,
    longest, longestHome, longestHomeDrop, pits, extra,
    plateauHa: (plateauN * cellArea) / 1e4,
    trees: trees.count,
    ski, S,
  };
}

export function printStats(st) {
  const pct = (a) => { const s = a.reduce((x, y) => x + y, 0) || 1; return a.map((v) => String(Math.round((v / s) * 100)).padStart(2)).join('/'); };
  const L = [];
  L.push(`== ${st.id}  size ${st.size} m  grid ${st.n}x${st.n} cell ${st.cell.toFixed(2)} m  vertices ${st.vertices}  trees ${st.trees}`);
  L.push(`   height ${st.minH.toFixed(1)}..${st.maxH.toFixed(0)} m   village max slope ${(st.villageMax * 100).toFixed(1)} %   home ${st.homeEdge.toFixed(0)} m from edge   pits ${st.pits}`);
  L.push(`   slope G/B/R/K/rock %: ${pct(st.tot)}`);
  st.bands.forEach((b, i) => L.push(`     alt ${String(i * 20).padStart(2)}-${i * 20 + 20}%: ${pct(b)}   (${((b.reduce((x, y) => x + y, 0) * st.cellArea) / 1e4).toFixed(0)} ha)`));
  L.push(`   rock: ${st.rockPct.toFixed(2)} % of map (${st.rockHa.toFixed(1)} ha), nearest rock to a village ${st.rockHomeMin.toFixed(0)} m, trees on rock ${st.treesOnRock}`);
  L.push(`   skiable-to-village: ${st.skiHa.toFixed(0)} ha (${st.skiPct.toFixed(0)} % of map)`);
  L.push(`   green apron at village: ${st.greenHa.toFixed(1)} ha, reach ${st.greenReach.toFixed(0)} m, rise ${st.greenRise.toFixed(0)} m`);
  (st.extra || []).forEach((e, k) => L.push(`   village ${k + 2} (${e.x},${e.z}) y ${e.y.toFixed(0)} m, max slope ${(e.vmax * 100).toFixed(1)} %, skiable-to-it ${e.skiHa.toFixed(0)} ha, green apron ${e.greenHa.toFixed(1)} ha reach ${e.greenReach.toFixed(0)} m rise ${e.greenRise.toFixed(0)} m`));
  L.push(`   longest fall line ${st.longest.toFixed(0)} m; longest ending at village ${st.longestHome.toFixed(0)} m (drop ${st.longestHomeDrop.toFixed(0)} m)`);
  L.push(`   summit-restaurant ground (>=55 % alt, <=15 % slope): ${st.plateauHa.toFixed(1)} ha`);
  return L.join('\n');
}

// ------------------------------------------------------------------ PNG
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** RGB Uint8Array (w*h*3) -> PNG Buffer */
export function encodePNG(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ renders
const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const CLASS_COL = [hex('#5cb85c'), hex('#4a86e8'), hex('#e05a5a'), hex('#2b2b33'), hex('#8f90a6')];
const FIR = hex('#3f6e5a');
const ROCK_COL = hex('#6e6a8a'); // rock grid (Terrain.isRock), distinct from the >100 % slope class

/** top-down map: hillshade x slope-class tint (or hypsometric tint when relief=true), contours, grid, trees, home. */
export function renderTop(map, terrain, trees, st, px = 900, relief = false, view = null) {
  const W = px, Hh = px, k = (view ? view.span : map.size) / px;
  const ox = view ? view.x0 : 0, oz = view ? view.z0 : 0; // world origin of the crop
  const rgb = new Uint8Array(W * Hh * 3);
  const ht = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) ht[y * W + x] = terrain.heightAt(ox + (x + 0.5) * k, oz + (y + 0.5) * k);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const wx = ox + (x + 0.5) * k, wz = oz + (y + 0.5) * k;
    const s = slope10(terrain, wx, wz);
    const e = 3;
    const gx = (terrain.heightAt(wx + e, wz) - terrain.heightAt(wx - e, wz)) / (2 * e);
    const gz = (terrain.heightAt(wx, wz + e) - terrain.heightAt(wx, wz - e)) / (2 * e);
    // light from the north-west, 45 deg
    const lx = -0.5, ly = 0.707, lz = -0.5;
    const nl = Math.max(0, (-gx * lx + ly - gz * lz) / Math.sqrt(1 + gx * gx + gz * gz));
    const shade = 0.55 + 0.6 * nl;
    const rk = terrain.rockAt(wx, wz);
    let c = rk > 0.5 ? ROCK_COL : CLASS_COL[slopeClass(s)];
    let tint = rk > 0.5 ? 0.85 : 0.42;
    if (relief) {
      const t = Math.min(1, terrain.heightAt(wx, wz) / Math.max(1, terrain.maxHeight));
      const ramp = [[150, 190, 140], [200, 200, 150], [190, 160, 120], [235, 235, 240], [255, 255, 255]];
      const f = t * (ramp.length - 1), i0 = Math.min(ramp.length - 2, Math.floor(f)), u = f - i0;
      c = ramp[i0].map((v, j) => v + (ramp[i0 + 1][j] - v) * u);
      tint = 0.85;
      if (rk > 0.5) c = ROCK_COL;
    }
    let r = (245 * (1 - tint) + c[0] * tint) * shade;
    let g = (248 * (1 - tint) + c[1] * tint) * shade;
    let b = (252 * (1 - tint) + c[2] * tint) * shade;
    // contours
    const h = ht[y * W + x];
    const hr = x + 1 < W ? ht[y * W + x + 1] : h, hd = y + 1 < Hh ? ht[(y + 1) * W + x] : h;
    const crosses = (step) => Math.floor(h / step) !== Math.floor(hr / step) || Math.floor(h / step) !== Math.floor(hd / step);
    if (crosses(100)) { r *= 0.45; g *= 0.45; b *= 0.5; } else if (crosses(20)) { r *= 0.78; g *= 0.78; b *= 0.82; }
    // 100 m grid
    if (Math.floor(wx / 100) !== Math.floor((wx + k) / 100) || Math.floor(wz / 100) !== Math.floor((wz + k) / 100)) { r = r * 0.85 + 30; g = g * 0.85 + 10; b = b * 0.85 + 40; }
    const o = (y * W + x) * 3;
    rgb[o] = Math.min(255, r); rgb[o + 1] = Math.min(255, g); rgb[o + 2] = Math.min(255, b);
  }
  // trees
  const tr = Math.max(1, 2.0 / k);
  for (let i = 0; i < trees.count; i++) {
    const cx = (trees.x[i] - ox) / k, cy = (trees.z[i] - oz) / k;
    const rr = tr * trees.scale[i];
    for (let y = Math.floor(cy - rr); y <= Math.ceil(cy + rr); y++) for (let x = Math.floor(cx - rr); x <= Math.ceil(cx + rr); x++) {
      if (x < 0 || y < 0 || x >= W || y >= Hh || (x - cx) ** 2 + (y - cy) ** 2 > rr * rr) continue;
      const o = (y * W + x) * 3;
      rgb[o] = rgb[o] * 0.25 + FIR[0] * 0.75; rgb[o + 1] = rgb[o + 1] * 0.25 + FIR[1] * 0.75; rgb[o + 2] = rgb[o + 2] * 0.25 + FIR[2] * 0.75;
    }
  }
  // home(s) + village radius
  for (const hm of getHomes(map)) {
  const hx = (hm.x - ox) / k, hy = (hm.z - oz) / k, vr = VILLAGE_FLAT / k;
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - hx, y - hy);
    const o = (y * W + x) * 3;
    if (d < 6) { rgb[o] = 255; rgb[o + 1] = 140; rgb[o + 2] = 30; } else if (Math.abs(d - vr) < 1) { rgb[o] = 200; rgb[o + 1] = 90; rgb[o + 2] = 20; }
  }
  }
  return encodePNG(W, Hh, rgb);
}

/**
 * Oblique "voxel space" render seen from behind the village (or from `view`), snow shaded with the
 * game's baked sun direction, firs as dark green, slope-class hint off.
 */
export function renderOblique(map, terrain, trees, opts = {}) {
  const W = opts.w || 1100, Hh = opts.h || 620;
  const size = map.size;
  const yaw = opts.yaw ?? 0; // 0 = looking north (-z)
  const fx = Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = Math.sin(yaw);
  const back = opts.back ?? size * 0.12;
  const cx = (opts.cx ?? map.home.x) - fx * back, cz = (opts.cz ?? map.home.z + size * 0.1) - fz * back;
  const camH = opts.camH ?? terrain.maxHeight * 0.7 + size * 0.12;
  const horizon = opts.horizon ?? Hh * 0.28;
  const scale = opts.scale ?? W * 0.6;
  const fov = opts.fov ?? 0.62; // half-width tangent
  // tree density raster
  const tc = 4, tn = Math.ceil(size / tc);
  const tree = new Float32Array(tn * tn);
  for (let i = 0; i < trees.count; i++) {
    const ix = Math.floor(trees.x[i] / tc), iz = Math.floor(trees.z[i] / tc);
    if (ix >= 0 && iz >= 0 && ix < tn && iz < tn) tree[iz * tn + ix] += trees.scale[i];
  }
  const rgb = new Uint8Array(W * Hh * 3);
  for (let i = 0; i < W * Hh; i++) { const y = Math.floor(i / W); const t = y / Hh; rgb[i * 3] = 190 + 40 * t; rgb[i * 3 + 1] = 215 + 25 * t; rgb[i * 3 + 2] = 245; }
  const sun = [-0.45, 0.78, 0.42]; const sl = Math.hypot(...sun); sun[0] /= sl; sun[1] /= sl; sun[2] /= sl;
  for (let col = 0; col < W; col++) {
    const u = (col / (W - 1)) * 2 - 1;
    const dx = fx + rx * u * fov, dz = fz + rz * u * fov;
    let ybuf = Hh;
    for (let d = 5; d < size * 2.2; d += 0.6 + d * 0.004) {
      const wx = cx + dx * d, wz = cz + dz * d;
      if (wx < 0 || wz < 0 || wx > size || wz > size) continue;
      const h = terrain.heightAt(wx, wz);
      const sy = Math.floor(horizon + ((camH - h) / d) * scale);
      if (sy >= ybuf) continue;
      const e = 2.5;
      const gx = (terrain.heightAt(wx + e, wz) - terrain.heightAt(wx - e, wz)) / (2 * e);
      const gz = (terrain.heightAt(wx, wz + e) - terrain.heightAt(wx, wz - e)) / (2 * e);
      const s = Math.hypot(gx, gz);
      const nl = Math.max(0, (-gx * sun[0] + sun[1] - gz * sun[2]) / Math.sqrt(1 + s * s));
      let c;
      const ti = Math.floor(wz / tc) * tn + Math.floor(wx / tc);
      const td = Math.min(1, (tree[ti] || 0) * 0.55);
      const rock = Math.min(1, Math.max(0, (terrain.rockAt(wx, wz) - 0.3) / 0.25));
      const lit = 0.62 + 0.45 * nl;
      c = [244 * lit, 247 * lit, 252 * (0.06 + lit * 0.96)];
      if (rock > 0) c = c.map((v, k) => v * (1 - rock) + [143, 144, 166][k] * lit * rock);
      if (td > 0) c = c.map((v, k) => v * (1 - td) + FIR[k] * (0.7 + 0.5 * nl) * td);
      if (getHomes(map).some((hm) => Math.hypot(wx - hm.x, wz - hm.z) < 14)) c = [255, 120, 40];
      const fog = Math.min(0.55, d / (size * 3));
      c = c.map((v, k) => v * (1 - fog) + [220, 232, 248][k] * fog);
      for (let y = Math.max(0, sy); y < ybuf; y++) {
        const o = (y * W + col) * 3;
        rgb[o] = Math.min(255, c[0]); rgb[o + 1] = Math.min(255, c[1]); rgb[o + 2] = Math.min(255, c[2]);
      }
      ybuf = Math.max(0, sy);
      if (ybuf <= 0) break;
    }
  }
  return encodePNG(W, Hh, rgb);
}
