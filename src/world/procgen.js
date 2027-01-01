// Real-terrain maps (pure functions, Node-compatible): the relief is a 9.6 km window of the Alps / Pyrenees (Copernicus DEM
// GLO-30, assets built by tools/dem/build.mjs, loaded by src/world/dem.js) played as a 2/3 scale model in a 6.4 km map
// (horizontal AND vertical: slopes, piste classes and balance unchanged; the UI shows real metres, src/world/altitude.js);
// the game is placed on it here.
//  - "Uncharted Valley" (maps.js entry with `procedural: true`, dem: 'zones'): the seed (state.mapSeed) picks one of the
//    pre-selected zones (src/config/demZones.js DEM_ZONES) and one of 8 orientations (4 quarter turns x mirror);
//  - "Real Resorts" (dem: 'resorts'): state.mapSite picks a famous ski area (DEM_RESORTS, north up), bare: the
//    start village sits at the resort's main base.
// Same seed / site => same terrain, bit for bit, in every browser (the asset is integer data; the upsampling and
// everything below use only + - * / sqrt and the helpers of src/world/detmath.js).
//
// Placement on the real relief:
//  - the VALLEY ROAD enters from the lowest point of the map border (y = 0, map.home: the datum, not a village) and
//    follows the valley floor (least-cost path: side slope, climb and grades over ~10 % penalized), either to another
//    edge (through valley) or up to the valley head (dead end); roads.js lays it on the ground (cut / fill <= 3 m);
//  - BASE SITES (map.homes) are scored on the natural ground: gentle footprint, flat area around, no rock / ice,
//    ski terrain around; the start base LOW in the domain (near the valley road, at the bottom of the ski slopes, most
//    of the map above it) but above the real snow line (~1250 m); 1-2 more bases apart from it (a ridge or a valley
//    between). A resort's start base is its real main base. Each base is GRADED only locally and gently (fitted plane
//    <= 3.5 %, blended over ~240 m);
//  - glaciers where real ones can be: above the current equilibrium line (~2950 m), gentle and concave, with tongues
//    (src/world/glaciers.js); rock on the steep real faces (> ~40 deg) + rock outcrop props;
//  - an Alpine climate on the REAL altitude (map.climate, src/sim/snow.js, WEATHER.REAL: calibrated on natural-snow
//    statistics, ~45 cm at 1500 m on day 1, often bare at 1000 m, 0 degC isotherm ~1350 m mid-season; the Pyrenees
//    ~120 m warmer); treeline from the real altitude too (trees thin out toward ~2200 m, ~2250 m in the Pyrenees);
//  - map.altBase = real altitude of y = 0, map.displayScale = 3/2 real m per game m (displayed units).
// The result is cached per crop + orientation (resolveMap and generateHeights both need it).
import { mulberry32 } from '../core/rng.js';
import { WEATHER } from '../config/balance.js';
import { DEM_ZONES, DEM_RESORTS, DEM_RESORTS_OLD, DEM_GRID } from '../config/demZones.js';
import { RESORT_ROADS } from '../config/resortRoads.js';
import { lakesAt, inLake, carveLakes, skirtLakes } from './lakes.js';
import { demGrid, orientPoint, preloadDem } from './dem.js';
import { buildRoads } from './roads.js';
import { glacierMask } from './glaciers.js';
import { dhypot, dsin, dcos, dsmooth as sm, dclamp as clamp } from './detmath.js';

/** true for the map entry generated from a seed ("Uncharted Valley") */
export function isProcedural(map) {
  return !!(map && map.procedural);
}
/** true for the maps on real terrain (seeded zone or famous resort) */
export function isRealTerrain(map) {
  return !!(map && map.dem);
}
/** true for the famous-resorts map (state.mapSite) */
export function isResortMap(map) {
  return !!(map && map.dem === 'resorts');
}

/** seeds are positive integers (shown in the menu) */
export const SEED_MAX = 999999;
export function normalizeSeed(seed) {
  const n = Math.floor(Math.abs(Number(seed)));
  if (!Number.isFinite(n) || n <= 0) return 1;
  return ((n - 1) % SEED_MAX) + 1;
}
/** a fresh random seed (menu "New seed"; not part of the generation) */
export function randomSeed() {
  return 1 + Math.floor(Math.random() * SEED_MAX);
}
/** resort ids offered for a new game (DEM_RESORTS order) */
export const RESORT_IDS = DEM_RESORTS.map((r) => r.id);
export function normalizeSite(site) {
  return RESORT_IDS.includes(site) || DEM_RESORTS_OLD.some((r) => r.id === site) ? site : RESORT_IDS[0]; // old framing: saved games
}

/** integer hash (Math.imul: exact everywhere) */
function hash32(x) {
  let h = (x | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * The real-terrain source of a game: asset id, orientation, metadata.
 * @param {object} map entry of MAPS with `dem`
 * @param {{seed?: number, site?: string, lakes?: any, zone?: string, orient?: number}} sel lakes: state.mapLakes (real lakes,
 *   src/world/lakes.js; games created before them keep their ground), zone / orient: explicit zone (tools)
 */
export function demSource(map, sel = {}) {
  if (sel.zone) {
    // tools / dev: an explicit zone + orientation
    const k = DEM_ZONES.findIndex((x) => x.id === sel.zone), z = DEM_ZONES[k < 0 ? 0 : k];
    return { kind: 'zone', file: z.id, orient: (sel.orient | 0) & 7, seed: 1 + (k < 0 ? 0 : k), region: z.region, lat: z.lat, lon: z.lon, min: z.min, max: z.max, village: null };
  }
  if (isResortMap(map)) {
    const id = normalizeSite(sel.site ?? map.site);
    const r = DEM_RESORTS.find((x) => x.id === id) || DEM_RESORTS_OLD.find((x) => x.id === id);
    let s = 0;
    for (let i = 0; i < id.length; i++) s = (s * 31 + id.charCodeAt(i)) % 999983;
    return { kind: 'resort', file: `r-${id}`, orient: 0, site: id, seed: 1 + s, name: r.name, region: r.region, lat: r.lat, lon: r.lon, min: r.min, max: r.max, village: r.village, bases: r.bases || null, lakes: !!sel.lakes };
  }
  const seed = normalizeSeed(sel.seed ?? map.seed);
  const h = hash32(seed), z = DEM_ZONES[h % DEM_ZONES.length];
  return { kind: 'zone', file: z.id, orient: (h >>> 24) & 7, seed, region: z.region, lat: z.lat, lon: z.lon, min: z.min, max: z.max, village: null };
}

/** async: fetch the terrain asset a game needs (call before createState / createGame); no-op for other maps */
export function preloadMapTerrain(map, sel = {}) {
  if (!isRealTerrain(map)) return Promise.resolve(null);
  return preloadDem(demSource(map, sel).file);
}

const FLAT_R = 48;          // = heightgen VILLAGE_FLAT: the village square
const REAL_BASE_R = 200;    // a real departure village moves at most this far (game m) to a workable site
const FOOT_R = 60;          // base footprint checked for slope
const GRADE_R0 = 50, GRADE_R1 = 240; // grading: plane inside R0, blended to the natural ground by R1
const GRADE_MAX = 0.035;    // grade of the fitted plane
const VILLAGE_MIN_ALT = 1250; // real altitude: the start village stays above the early-season snow line if it can
const ELA = 2950;           // real altitude of the current glacier equilibrium line (Western Alps)
const LAND_SNOW_REF_M = 1300; // real altitude of map.snowDatum: land below it (minus zones.snowMargin) is cheap
/** real altitude where the forest ends (scattered trees ~100 m higher): drier inner Alps higher, Tyrol lower */
const treeTop = (lat) => (lat < 44 ? 2250 : lat >= 46.8 ? 2050 : lat >= 45.9 ? 2300 : 2200); // < 44: Pyrenees

const cache = new Map();

/** model scale of a real-terrain map: game metres per real metre (6400 m map / 9600 m window = 2/3) */
export function modelScale(map) {
  return map.size / DEM_GRID.size;
}

/**
 * Terrain + game placement of a real-terrain map (cached).
 * @param {object} map entry with `dem` (size 6400, cell 16)
 * @param {object} src demSource(map, sel)
 */
export function procTerrain(map, src) {
  const key = `${src.file}|${src.orient}|${map.size}|${map.cell}|${src.lakes ? 'lakes' : ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const res = place(map, src);
  res.ms = (typeof performance !== 'undefined' ? performance.now() : 0) - t0;
  cache.set(key, res);
  while (cache.size > 2) cache.delete(cache.keys().next().value);
  return res;
}

/** slope magnitude per vertex */
function slopes(H, V, cell) {
  const s = new Float64Array(V * V);
  for (let iz = 0; iz < V; iz++) {
    for (let ix = 0; ix < V; ix++) {
      const i = iz * V + ix;
      const xm = ix > 0 ? i - 1 : i, xp = ix < V - 1 ? i + 1 : i, zm = iz > 0 ? i - V : i, zp = iz < V - 1 ? i + V : i;
      const gx = (H[xp] - H[xm]) / ((xp - xm) * cell), gz = (H[zp] - H[zm]) / (((zp - zm) / V) * cell);
      s[i] = Math.sqrt(gx * gx + gz * gz);
    }
  }
  return s;
}

/** distance from (x, z) to a polyline [[x, z, ...], ...] */
export function polyDist(P, x, z) {
  let best = Infinity;
  for (let i = 0; i < P.length - 1; i++) {
    const ax = P[i][0], az = P[i][1], dx = P[i + 1][0] - ax, dz = P[i + 1][1] - az, l2 = dx * dx + dz * dz;
    let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = dhypot(x - ax - dx * t, z - az - dz * t);
    if (d < best) best = d;
  }
  return best;
}

/** binary min-heap over node indices keyed by a Float64Array (ties broken by index: deterministic) */
function heap(N, key) {
  const a = new Int32Array(N * 8);
  let size = 0;
  const less = (p, q) => key[p] < key[q] || (key[p] === key[q] && p < q);
  return {
    get size() { return size; },
    push(i) {
      if (size >= a.length) return;
      let c = size++; a[c] = i;
      while (c > 0) { const p = (c - 1) >> 1; if (!less(a[c], a[p])) break; const t = a[p]; a[p] = a[c]; a[c] = t; c = p; }
    },
    pop() {
      const top = a[0]; a[0] = a[--size]; let c = 0;
      for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < size && less(a[l], a[m])) m = l; if (r < size && less(a[r], a[m])) m = r; if (m === c) break; const t = a[m]; a[m] = a[c]; a[c] = t; c = m; }
      return top;
    },
  };
}

/**
 * The valley road. From the outlet (lowest border vertex), a least-cost field over the whole terrain: distance x
 * (1 + side slope), every metre climbed or descended, grades over ~10 % strongly penalized, the map border avoided.
 * The other end: a border vertex reached along a valley floor (no col on the way, not much longer than the straight
 * line: a through valley), else the farthest gentle valley-floor point not much higher than the outlet (dead end).
 * @returns {{pts: number[][], deadEnd: boolean}} 2D polyline outlet -> far end, every ~16 m
 */
function routeRoad(H, sl, V, cell, S) {
  const n = V - 1, N = V * V;
  let a = 0;
  for (let k = 0; k <= n; k++) {
    for (const i of [k, n * V + k, k * V, k * V + n]) if (H[i] < H[a] || (H[i] === H[a] && i < a)) a = i;
  }
  const ax = a % V, az = (a - ax) / V;
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const q = heap(N, dist);
  const edgeM = Math.round(40 / cell), endR2 = (200 / cell) * (200 / cell);
  dist[a] = 0; q.push(a);
  while (q.size > 0) {
    const i = q.pop();
    if (done[i]) continue;
    done[i] = 1;
    const ix = i % V, iz = (i - ix) / V;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const jx = ix + dx, jz = iz + dz;
      if ((!dx && !dz) || jx < 0 || jz < 0 || jx > n || jz > n) continue;
      const j = jz * V + jx;
      if (done[j]) continue;
      const len = (dx && dz ? Math.SQRT2 : 1) * cell, dh = H[j] - H[i], gr = Math.abs(dh) / len;
      const ex = gr > 0.1 ? gr - 0.1 : 0;
      let c = len * (1 + 6 * (sl[i] + sl[j])) + 3 * Math.abs(dh) + len * 900 * ex * ex;
      const e = Math.min(jx, jz, n - jx, n - jz);
      if (e < edgeM && (jx - ax) * (jx - ax) + (jz - az) * (jz - az) > endR2) c *= 4; // keep off the border
      const nd = dist[i] + c;
      if (nd < dist[j]) { dist[j] = nd; prev[j] = i; q.push(j); }
    }
  }
  const pathTo = (b) => { const p = []; for (let i = b; i >= 0; i = prev[i]) { p.push(i); if (i === a) break; } return p.reverse(); };
  // through valley: border vertices far enough, not much higher, cheap per metre; the path may not climb over a col
  const cands = [];
  for (let k = 0; k <= n; k++) {
    for (const i of [k, n * V + k, k * V, k * V + n]) {
      const ix = i % V, iz = (i - ix) / V, d = dhypot(ix - ax, iz - az) * cell;
      if (d < 1800 || H[i] > H[a] + 450 || !(dist[i] < Infinity)) continue;
      cands.push({ i, r: dist[i] / d, d });
    }
  }
  cands.sort((p, q2) => p.r - q2.r || p.i - q2.i);
  let b = -1, deadEnd = false;
  for (const c of cands.slice(0, 40)) {
    const p = pathTo(c.i);
    let mx = -Infinity, len = 0;
    for (let k = 0; k < p.length; k++) {
      if (H[p[k]] > mx) mx = H[p[k]];
      if (k) { const u = p[k - 1], w = p[k]; len += dhypot((u % V) - (w % V), Math.floor(u / V) - Math.floor(w / V)) * cell; }
    }
    if (mx <= H[c.i] + 40 && len <= 1.7 * c.d) { b = c.i; break; }
  }
  if (b < 0) {
    // dead end: the farthest gentle valley-floor point not much higher, reached without a big detour
    deadEnd = true;
    let best = -1;
    for (let i = 0; i < N; i++) {
      if (!(dist[i] < Infinity) || H[i] > H[a] + 380 || sl[i] > 0.16) continue;
      const ix = i % V, iz = (i - ix) / V;
      if (Math.min(ix, iz, n - ix, n - iz) * cell < 300) continue;
      const d = dhypot(ix - ax, iz - az) * cell;
      if (d < 600 || dist[i] > 2.6 * d) continue;
      if (d > best) { best = d; b = i; }
    }
    if (b < 0) b = Math.floor(n / 2) * V + Math.floor(n / 2);
  }
  const path = pathTo(b).map((i) => [(i % V) * cell, Math.floor(i / V) * cell]);
  // light smoothing (grid stairs), the ends stay put
  const pts = path;
  for (let pass = 0; pass < 2; pass++) {
    const c = pts.map((p) => p.slice());
    for (let k = 1; k < pts.length - 1; k++) {
      let sx = 0, sz = 0, w = 0;
      for (let d = -2; d <= 2; d++) { const qq = c[clamp(k + d, 0, c.length - 1)]; sx += qq[0]; sz += qq[1]; w++; }
      pts[k] = [sx / w, sz / w];
    }
  }
  // resample every ~16 m inside [6, S - 6]
  const out = [];
  const put = (p) => out.push([Math.round(clamp(p[0], 6, S - 6) * 10) / 10, Math.round(clamp(p[1], 6, S - 6) * 10) / 10]);
  let acc = 0;
  put(pts[0]);
  for (let k = 1; k < pts.length - 1; k++) {
    acc += dhypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    if (acc >= 16) { put(pts[k]); acc = 0; }
  }
  put(pts[pts.length - 1]);
  return { pts: out.filter((p, k) => k === 0 || dhypot(p[0] - out[k - 1][0], p[1] - out[k - 1][1]) > 0.5), deadEnd };
}

/** max / min of the terrain along a segment (ridge / valley between two bases) */
function alongSeg(H, V, cell, a, b) {
  const l = dhypot(b.x - a.x, b.z - a.z), k = Math.max(2, Math.ceil(l / 20));
  let mx = -Infinity, mn = Infinity;
  for (let j = 1; j < k; j++) {
    const x = a.x + ((b.x - a.x) * j) / k, z = a.z + ((b.z - a.z) * j) / k;
    const h = H[clamp(Math.round(z / cell), 0, V - 1) * V + clamp(Math.round(x / cell), 0, V - 1)];
    if (h > mx) mx = h;
    if (h < mn) mn = h;
  }
  return [mx, mn];
}

function place(map, src) {
  const S = map.size, ms = modelScale(map);
  const g = demGrid(src.file, src.orient, ms);
  const V = g.V, n = V - 1, N = V * V, cell = g.cell;
  if (Math.abs(n * cell - S) > 1e-6) throw new Error(`terrain ${src.file}: ${n * cell} m, map is ${S} m`);
  const H = g.H;
  const sl = slopes(H, V, cell);
  const r = mulberry32((src.seed * 374761393 + 668265263) >>> 0);
  let maxH0 = 0;
  for (let i = 0; i < N; i++) if (H[i] > maxH0) maxH0 = H[i];
  // rock: the steep real faces (~37 deg and more); the terrain shading adds the slope term (Terrain.rockAt)
  const rock = new Float32Array(N);
  for (let i = 0; i < N; i++) rock[i] = sm(0.75, 1.0, sl[i]);
  // glaciers: accumulation above the equilibrium line, gentle and hollow, tongues down the steepest descent
  const gStart = ((ELA - g.min) * ms) / Math.max(1, maxH0);
  const gm = gStart < 1.02 ? glacierMask(H, n, cell, { start: gStart, tongue: 520 }) : { glacier: new Float32Array(N), moraine: new Float32Array(N) };

  // the valley road: a resort's REAL roads (OpenStreetMap, src/config/resortRoads.js: valley road + access to the
  // village) when built, else the least-cost valley road
  const osm = src.kind === 'resort' ? RESORT_ROADS[src.site] : null;
  const lakes = src.lakes ? lakesAt(src.lat, src.lon, ms) : []; // real lakes (src/world/lakes.js)
  const pairs = (a) => {
    const o = [];
    for (let i = 0; i + 1 < a.length; i += 2) { const p = orientPoint(a[i] * ms, a[i + 1] * ms, src.orient, S); o.push([p.x, p.z]); }
    return skirtLakes(o, lakes);
  };
  const realRoad = osm && osm.valley.length >= 4 ? { valley: pairs(osm.valley), access: pairs(osm.access), deadEnd: !!osm.deadEnd } : null;
  let { pts: road, deadEnd } = realRoad ? { pts: realRoad.valley, deadEnd: realRoad.deadEnd } : routeRoad(H, sl, V, cell, S);
  if (!realRoad && lakes.length) road = skirtLakes(road, lakes);
  const roadY = (x, z) => {
    let best = Infinity, y = 0;
    for (const p of road) { const d = dhypot(p[0] - x, p[1] - z); if (d < best) { best = d; y = H[clamp(Math.round(p[1] / cell), 0, n) * V + clamp(Math.round(p[0] / cell), 0, n)]; } }
    return y;
  };
  // height quantiles (snowless share)
  const sorted = Float64Array.from(H).sort();
  const q = (f) => sorted[Math.min(N - 1, Math.floor(f * (N - 1)))];
  // no base and no rock outcrop in the water
  const wet = (x, z, r) => lakes.some((l) => inLake(l, x, z) || inLake(l, x + r, z) || inLake(l, x - r, z) || inLake(l, x, z + r) || inLake(l, x, z - r));
  // --- candidate base sites
  const rf = Math.round(FOOT_R / cell), rr = Math.round(150 / cell), ra = Math.round(220 / cell);
  const margin = Math.ceil(420 / cell);
  const cands = [];
  for (let iz = margin; iz < V - margin; iz += 2) {
    for (let ix = margin; ix < V - margin; ix += 2) {
      const i = iz * V + ix;
      if (sl[i] > 0.22) continue;
      let mx = 0, sum = 0, c = 0, bad = false;
      for (let dz = -rf; dz <= rf && !bad; dz++) {
        for (let dx = -rf; dx <= rf; dx++) {
          if (dx * dx + dz * dz > rf * rf) continue;
          const j = i + dz * V + dx;
          if (sl[j] > mx) mx = sl[j];
          sum += sl[j]; c++;
          if (rock[j] > 0.2 || gm.glacier[j] > 0.05) { bad = true; break; }
        }
      }
      // strict: natural shelf / floor; loose (fallback, graded more): a gentle slope
      if (bad || mx > 0.42 || sum / c > 0.21) continue;
      if (lakes.length && wet(ix * cell, iz * cell, 64)) continue;
      cands.push({ ix, iz, x: ix * cell, z: iz * cell, y: H[i], maxS: mx, meanS: sum / c, strict: mx <= 0.26 && sum / c <= 0.13 });
    }
  }
  // surroundings: slope distribution within 150 m, flat area within 220 m, no rock / ice nearby; lakes (dead flat) avoided
  const tmp = [];
  for (const c of cands) {
    tmp.length = 0;
    let flat = 0, hazard = 0, lake = 0;
    for (let dz = -ra; dz <= ra; dz++) {
      for (let dx = -ra; dx <= ra; dx++) {
        const d2 = dx * dx + dz * dz;
        if (d2 > ra * ra) continue;
        const j = (c.iz + dz) * V + c.ix + dx;
        if (sl[j] < 0.22) flat++;
        if (d2 <= rr * rr) {
          tmp.push(sl[j]);
          if (rock[j] > 0.5 || gm.glacier[j] > 0.3) hazard++;
          if (d2 <= rf * rf && sl[j] < 0.003) lake++;
        }
      }
    }
    tmp.sort((a, b) => a - b);
    c.p50 = tmp[Math.floor(tmp.length * 0.5)];
    c.p90 = tmp[Math.floor(tmp.length * 0.9)];
    c.flatHa = (flat * cell * cell) / 1e4;
    c.score = c.flatHa - 40 * c.p50 - 12 * c.p90 - 60 * c.meanS - 30 * c.maxS - hazard - 2 * lake;
  }
  cands.sort((a, b) => b.score - a.score || a.iz - b.iz || a.ix - b.ix);
  const kept = [];
  for (const c of cands) if (kept.every((k) => dhypot(k.x - c.x, k.z - c.z) > 260)) kept.push(c);
  // the ski terrain around (ring 200-700 m): long 15-30 deg slopes wanted, walls (> 38 deg) not
  const r0 = Math.round(200 / cell), r1 = Math.round(700 / cell);
  const around = (c) => {
    c.dRoad = polyDist(road, c.x, c.z); c.rise = c.y - roadY(c.x, c.z);
    let good = 0, wall = 0, tot = 0;
    for (let dz = -r1; dz <= r1; dz += 2) for (let dx = -r1; dx <= r1; dx += 2) {
      const d2 = dx * dx + dz * dz, x = c.ix + dx, z = c.iz + dz;
      if (d2 < r0 * r0 || d2 > r1 * r1 || x < 0 || z < 0 || x > n || z > n) continue;
      const s = sl[z * V + x];
      tot++;
      if (s > 0.27 && s < 0.58) good++;
      else if (s > 0.78) wall++;
    }
    c.good = good / tot; c.wall = wall / tot;
    c.score += 30 * c.good - 60 * c.wall;
  };
  for (const c of kept) around(c);
  kept.sort((a, b) => b.score - a.score || a.iz - b.iz || a.ix - b.ix);

  // the access road climbs (switchbacks, src/world/roads.js) in a corridor around the line valley road -> village:
  // the ground along it must rise steadily (no ridge to cross, no gully to dive into)
  const climb = (c) => {
    let jd = Infinity, J = road[0];
    for (const p of road) { const d = dhypot(p[0] - c.x, p[1] - c.z); if (d < jd) { jd = d; J = p; } }
    const k = Math.max(4, Math.ceil(jd / 10));
    let hmax = -Infinity, desc = 0, prv = null, lipT = -1;
    const ss = [];
    for (let j = 0; j <= k; j++) {
      const t = j / k, x = J[0] + (c.x - J[0]) * t, z = J[1] + (c.z - J[1]) * t;
      const i = clamp(Math.round(z / cell), 0, n) * V + clamp(Math.round(x / cell), 0, n);
      const h = H[i];
      if ((1 - t) * jd > 60 && h > hmax) hmax = h;
      if (prv !== null && h < prv) desc += prv - h;
      if (lipT < 0 && h >= c.y - 15) lipT = t;
      prv = h;
      ss.push(sl[i]);
    }
    ss.sort((a, b) => a - b);
    if (lipT < 0 || (1 - lipT) * jd < 50) lipT = Math.max(0, 1 - 60 / Math.max(60, jd));
    const lip = { x: J[0] + (c.x - J[0]) * lipT, z: J[1] + (c.z - J[1]) * lipT };
    return { over: hmax - c.y, desc, p90: ss[Math.floor(ss.length * 0.9)], lip };
  };

  // a real place (window metres): the best workable site within maxD game m, else the place itself
  const siteNear = (place, maxD) => {
    const v = orientPoint(place.x * ms, place.z * ms, src.orient, S);
    let best = Infinity, site = null;
    for (const c of cands) {
      const d = dhypot(c.x - v.x, c.z - v.z);
      if (d > maxD) continue;
      const sc = d + (c.strict ? 0 : 120) + 400 * c.meanS;
      if (sc < best) { best = sc; site = c; }
    }
    if (!site) {
      const ix = clamp(Math.round(v.x / cell), margin, n - margin), iz = clamp(Math.round(v.z / cell), margin, n - margin);
      site = { ix, iz, x: ix * cell, z: iz * cell, y: H[iz * V + ix], strict: false, score: 0 };
    }
    return site;
  };

  // --- start base
  let start = null;
  if (src.village) {
    // famous resort: its real main base (the nearest workable site within ~450 m, strict sites preferred)
    start = siteNear(src.village, src.bases ? REAL_BASE_R : 450);
    if (start.dRoad === undefined) around(start);
    if (!kept.includes(start)) kept.unshift(start);
  } else {
    // LOW in the domain: at most `below` of the map lower than the village (unless the real snow line forces it
    // higher: never under VILLAGE_MIN_ALT while a site above it qualifies), near the valley road, lots of vertical
    // above; among those the lowest good site wins (the ski area rises from the village)
    const yMin = ((VILLAGE_MIN_ALT - g.min) * ms), yLow = Math.max(yMin, q(0.04));
    const relax = [[0.2, 1700, 15, 25, 50, 1], [0.3, 2200, 10, 40, 90, 1], [0.3, 2200, 10, 40, 90, 0],
      [0.45, 2800, 0, 80, 160, 0], [0.6, 4000, -1e9, 1e9, 1e9, 0], [1, 1e9, -1e9, 1e9, 1e9, 0]];
    for (const [below, dMax, riseMin, overMax, descMax, strict] of relax) {
      const yMax = Math.max(q(below), yMin + 60);
      let best = -Infinity;
      for (const c of kept) {
        if ((strict && !c.strict) || c.y > yMax || (below < 1 && c.y < yMin) || c.rise < riseMin || c.dRoad < 150 || c.dRoad > dMax) continue;
        const cl = c.climb || (c.climb = climb(c));
        if (cl.over > overMax || cl.desc > descMax) continue;
        // ski potential: vertical available above within ~1.8 km
        let top = c.y;
        const R2 = Math.round(1800 / cell);
        for (let dz = -R2; dz <= R2; dz += 4) for (let dx = -R2; dx <= R2; dx += 4) {
          const x = c.ix + dx, z = c.iz + dz;
          if (x < 0 || z < 0 || x > n || z > n) continue;
          if (H[z * V + x] > top) top = H[z * V + x];
        }
        c.vert = top - c.y;
        const sc = c.score + 0.012 * Math.min(900, c.vert) - 0.0025 * Math.abs(c.dRoad - 500) - 0.004 * Math.abs(c.rise - 80)
          - 0.05 * cl.desc - 10 * cl.p90 - 0.03 * Math.max(0, c.y - yLow);
        if (sc > best) { best = sc; start = c; }
      }
      if (start) break;
    }
    if (!start) start = kept[0] || { x: S / 2, z: S / 2, ix: Math.round(n / 2), iz: Math.round(n / 2), y: H[Math.round(n / 2) * V + Math.round(n / 2)] };
  }
  const bases = [start];
  // a resort's real departure villages (demZones.js `bases`, the start one first)
  if (src.bases) for (const b of src.bases.slice(1)) bases.push(siteNear(b, REAL_BASE_R));
  // --- other bases: ski band around / above the start, apart, a ridge or a valley between them. 1-2 of them; at least
  // one whenever the terrain has a site (the rules relax step by step: distance, separation, altitude band)
  const want = r() < 0.6 ? 2 : 1;
  const ordered = [...kept.filter((k) => k.strict), ...kept.filter((k) => !k.strict)];
  const rounds = src.bases ? [] : [[900, 40, 80, -40, 600, 60, want], [700, 25, 50, -80, 700, 30, 1], [550, 15, 30, -120, 800, 0, 1]];
  for (const [dMin, ridge, vall, lo, hi, riseMin, extra] of rounds) {
    for (const c of ordered) {
      if (bases.length > extra) break;
      if (bases.includes(c)) continue;
      if (c.y < start.y + lo || c.y > start.y + hi || c.rise < riseMin || c.dRoad < 200) continue;
      let ok = true;
      for (const b of bases) {
        if (dhypot(b.x - c.x, b.z - c.z) < dMin) { ok = false; break; }
        const [mx, mn] = alongSeg(H, V, cell, b, c);
        if (!(mx >= Math.max(b.y, c.y) + ridge || mn <= Math.min(b.y, c.y) - vall)) { ok = false; break; }
      }
      if (ok) bases.push(c);
    }
  }

  // --- grading: a gentle plane fitted to the natural ground, blended back over GRADE_R1
  for (const b of bases) {
    const R0 = Math.round(FOOT_R / cell);
    let m = 0, c = 0;
    for (let dz = -R0; dz <= R0; dz++) for (let dx = -R0; dx <= R0; dx++) { if (dx * dx + dz * dz > R0 * R0) continue; m += H[(b.iz + dz) * V + b.ix + dx]; c++; }
    m /= c;
    let sxx = 0, sxh = 0, szh = 0;
    for (let dz = -R0; dz <= R0; dz++) for (let dx = -R0; dx <= R0; dx++) {
      if (dx * dx + dz * dz > R0 * R0) continue;
      const h = H[(b.iz + dz) * V + b.ix + dx] - m;
      sxx += dx * dx * cell * cell; sxh += dx * cell * h; szh += dz * cell * h;
    }
    let gx = sxh / sxx, gz = szh / sxx;
    const gl = dhypot(gx, gz);
    if (gl > GRADE_MAX) { gx *= GRADE_MAX / gl; gz *= GRADE_MAX / gl; }
    const R1 = Math.ceil(GRADE_R1 / cell);
    for (let dz = -R1; dz <= R1; dz++) {
      for (let dx = -R1; dx <= R1; dx++) {
        const x = b.ix + dx, z = b.iz + dz;
        if (x < 0 || z < 0 || x > n || z > n) continue;
        const d = dhypot(dx, dz) * cell;
        if (d >= GRADE_R1) continue;
        const w = 1 - sm(GRADE_R0, GRADE_R1, d);
        const j = z * V + x;
        H[j] += (m + gx * dx * cell + gz * dz * cell - H[j]) * w;
      }
    }
    b.y = H[b.iz * V + b.ix];
  }
  // --- final drainage: border + village squares are the outlets (skiable down to a village or the map edge)
  fill(H, V, cell, bases);
  let mn = Infinity, mx = 0;
  for (let i = 0; i < N; i++) { if (H[i] < mn) mn = H[i]; }
  for (let i = 0; i < N; i++) { H[i] -= mn; if (H[i] > mx) mx = H[i]; }
  for (const b of bases) b.y = H[b.iz * V + b.ix];
  const altBase = Math.round((g.min + mn / ms) * 10) / 10; // real altitude of y = 0
  const sY = bases[0].y;
  // glaciers never at a village
  const glacier = gm.glacier, moraine = gm.moraine;
  for (const b of bases) {
    const R = Math.ceil(400 / cell);
    for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
      const x = b.ix + dx, z = b.iz + dz;
      if (x < 0 || z < 0 || x > n || z > n) continue;
      const w = sm(175, 400, dhypot(dx, dz) * cell), j = z * V + x;
      glacier[j] *= w; moraine[j] *= w;
    }
  }
  // access road: switchbacks from the valley road up to the lip (where the ground reaches the village height),
  // then along the shelf / valley floor to the start village
  let lip = (start.climb || climb(start)).lip, accessPath = null;
  if (realRoad) {
    // the real access road up to the point nearest the start village (the game joins it to the village), or a short
    // spur from the valley road when the village lies on it
    const A = realRoad.access;
    let k = -1, kd = Infinity;
    for (let i = 0; i < A.length; i++) { const d = dhypot(A[i][0] - start.x, A[i][1] - start.z); if (d < kd) { kd = d; k = i; } }
    if (k >= 1) accessPath = A.slice(0, k + 1);
    else {
      let J = road[0], jd = Infinity;
      for (const p of road) { const d = dhypot(p[0] - start.x, p[1] - start.z); if (d < jd) { jd = d; J = p; } }
      accessPath = [J];
    }
    lip = { x: accessPath[0][0], z: accessPath[0][1] };
  }
  // datum (y = 0): the road end at the outlet
  const home = road[0];
  // uphill direction from the start village (highest ground within 1.5 km): the start land extends that way
  let up = [0, -1], top = -Infinity;
  const RU = Math.round(1500 / cell);
  for (let dz = -RU; dz <= RU; dz += 2) for (let dx = -RU; dx <= RU; dx += 2) {
    const x = start.ix + dx, z = start.iz + dz;
    if (x < 0 || z < 0 || x > n || z > n || dx * dx + dz * dz > RU * RU) continue;
    if (H[z * V + x] > top) { top = H[z * V + x]; up = [dx, dz]; }
  }
  const heights = Float32Array.from(H);
  // treeline (fraction of the relief, src/world/trees.js): none ~100 m above the real tree limit, thinning below it
  const treeline = clamp(((treeTop(src.lat) - altBase) * ms) / mx + 0.08, -0.2, 1.2);
  // the forest by REAL altitude (game y, src/world/trees.js): continuous forest up to ~400 m under the tree limit,
  // open larch / arolla forest up to it, a few scattered firs ~100 m above
  const tt = treeTop(src.lat), treeAlt = { dense: (tt - 400 - altBase) * ms, full: (tt - 250 - altBase) * ms, top: (tt + 100 - altBase) * ms };
  const accessLine = accessPath ? [...accessPath, [bases[0].x, bases[0].z]] : [[lip.x, lip.z], [bases[0].x, bases[0].z]];
  let rockSites = placeRocks(H, V, cell, S, src.seed, glacier, road, bases, accessLine, mx, Math.round(110 * (S / 4800) ** 2));
  if (lakes.length) rockSites = rockSites.filter((k) => !wet(k.x, k.z, 8));
  return {
    heights, n, cell, rock, glacier, moraine, road, deadEnd, rockSites,
    bases: bases.map((b) => ({ x: Math.round(b.x), z: Math.round(b.z), y: b.y, ix: b.ix, iz: b.iz })),
    access: { lip, base: { x: Math.round(start.x), z: Math.round(start.z) }, ...(accessPath ? { path: accessPath } : {}) }, up,
    osm: !!realRoad,
    home: { x: home[0], z: home[1] },
    // Alpine climate on the real altitude (src/sim/snow.js, WEATHER.REAL); the Pyrenees a bit warmer / drier
    climate: { altBase, scale: 1 / ms, ref: sY, offset: src.lat < 44 ? WEATHER.REAL.PYRENEES_OFFSET_M : 0 },
    snowDatum: Math.round((LAND_SNOW_REF_M - altBase) * ms * 10) / 10,
    treeline, treeAlt, maxHeight: mx, altBase, scale: ms,
  };
}

/** priority flood (eps) from the border and the village squares */
function fill(H, V, cell, bases) {
  const N = V * V, n = V - 1;
  const done = new Uint8Array(N);
  const q = heap(N, H);
  const rf = Math.ceil(FLAT_R / cell);
  for (let iz = 0; iz <= n; iz++) for (let ix = 0; ix <= n; ix++) {
    const i = iz * V + ix;
    if (ix === 0 || iz === 0 || ix === n || iz === n) { done[i] = 1; q.push(i); }
  }
  for (const b of bases) for (let dz = -rf; dz <= rf; dz++) for (let dx = -rf; dx <= rf; dx++) {
    const x = b.ix + dx, z = b.iz + dz, i = z * V + x;
    if (x < 0 || z < 0 || x > n || z > n || done[i] || dhypot(dx, dz) * cell > FLAT_R) continue;
    done[i] = 1; q.push(i);
  }
  const eps = 0.01 * cell;
  while (q.size > 0) {
    const i = q.pop();
    const ix = i % V, iz = (i - ix) / V;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const jx = ix + dx, jz = iz + dz;
      if ((!dx && !dz) || jx < 0 || jz < 0 || jx > n || jz > n) continue;
      const j = jz * V + jx;
      if (done[j]) continue;
      done[j] = 1;
      const m = H[i] + eps * (dx && dz ? Math.SQRT2 : 1);
      if (H[j] < m) H[j] = m;
      q.push(j);
    }
  }
}

/**
 * Rock outcrops (props, src/entities/rocks.js): clusters of boulders / slabs on the steep real faces (> ~40 deg),
 * the crest shoulders and the high ground, never on ice, near a village, the valley road or the access climb.
 * Cluster centres are drawn (seeded) with a probability growing with steepness, convexity and altitude, at least
 * ~110 m apart; each cluster has 3-11 rocks of 1.2-6 m (a few up to 9 m).
 * @returns {{x: number, z: number, size: number, rot: number, seed: number}[]}
 */
function placeRocks(H, V, cell, S, seed, glacier, road, bases, access, mx, maxC) {
  const n = V - 1, N = V * V, r = mulberry32((seed * 2246822519 + 3266489917) >>> 0);
  const sl = slopes(H, V, cell);
  // convexity: height above the mean of a ~60 m ring (crests, shoulders, knolls > 0)
  const conv = new Float64Array(N), K = 5;
  for (let iz = K; iz <= n - K; iz++) for (let ix = K; ix <= n - K; ix++) {
    const i = iz * V + ix;
    conv[i] = H[i] - 0.25 * (H[i - K] + H[i + K] + H[i - K * V] + H[i + K * V]);
  }
  const ok = (x, z, i) => {
    if (x < 30 || z < 30 || x > S - 30 || z > S - 30 || glacier[i] > 0.05) return false;
    for (const b of bases) if (dhypot(x - b.x, z - b.z) < 200) return false;
    return polyDist(road, x, z) > 60 && polyDist(access, x, z) > 70;
  };
  const score = (i) => {
    const s = sl[i], hi = sm(0.55, 0.9, H[i] / mx);
    return sm(0.7, 1.05, s) * (0.6 + 0.4 * hi) + 0.6 * sm(3, 10, conv[i]) * (0.3 + 0.7 * hi) * sm(0.3, 0.6, s) + 0.2 * hi * sm(0.4, 0.7, s);
  };
  const centres = [], sites = [], tries = Math.round(24 * maxC), minD = 110;
  for (let k = 0; k < tries && centres.length < maxC; k++) {
    const x = 30 + r() * (S - 60), z = 30 + r() * (S - 60);
    const i = clamp(Math.round(z / cell), 0, n) * V + clamp(Math.round(x / cell), 0, n);
    const sc = score(i);
    if (r() > sc || !ok(x, z, i)) continue;
    let near = false;
    for (const c of centres) if (dhypot(c[0] - x, c[1] - z) < minD) { near = true; break; }
    if (near) continue;
    centres.push([x, z]);
    const m = 3 + Math.floor(r() * 9 * Math.min(1, 0.4 + sc)), rad = 10 + r() * 30;
    for (let j = 0; j < m; j++) {
      const a = r() * 6.2832, d = rad * Math.sqrt(r());
      const rx = x + d * dcos(a), rz = z + d * dsin(a);
      const ri = clamp(Math.round(rz / cell), 0, n) * V + clamp(Math.round(rx / cell), 0, n);
      if (!ok(rx, rz, ri)) continue;
      const big = r() < 0.08 ? 1.6 : 1;
      sites.push({ x: Math.round(rx * 10) / 10, z: Math.round(rz * 10) / 10, size: Math.round((1.2 + 4.8 * r() * r()) * big * 10) / 10 + (j === 0 ? 1.5 : 0), rot: Math.round(r() * 6283) / 1000, seed: Math.floor(r() * 1e9) });
    }
  }
  return sites;
}

/**
 * The map definition actually played. For the real-terrain maps: a copy with the seed, map.home = the datum point
 * at the outlet of the valley road (y = 0, not a village), homes = the base areas (start first), startHome, startYaw
 * (the camera looks uphill), altBase (real altitude of y = 0), displayScale (real m per game m), climate (real-altitude
 * snow climate, src/sim/snow.js), treeline, glaciers, proc (road polyline, access), rockSites and demInfo.
 * Other maps are returned unchanged. Runs the placement (cached). The terrain asset must be preloaded
 * (preloadMapTerrain).
 * @param {object} map entry of MAPS
 * @param {{seed?: number, site?: string, lakes?: any}} [sel] state.mapSeed / state.mapSite / state.mapLakes
 */
export function resolveMap(map, sel = {}) {
  if (!isRealTerrain(map)) return map;
  const src = demSource(map, sel);
  const P = procTerrain(map, src);
  const resort = src.kind === 'resort';
  const homes = P.bases.map((b, i) => ({
    x: b.x, z: b.z, rot: 0,
    nameKey: src.bases ? `map.stations.base.${src.site}.${i + 1}` : resort && i === 0 ? `map.stations.site.${src.site}` : `map.procedural.village.${i + 1}`,
  }));
  // start land: 3 x 4 tiles, the long side uphill of the start village
  let zones = map.zones;
  const [ux, uz] = P.up;
  if (zones && zones.start) {
    const k = Math.abs(ux) >= Math.abs(uz);
    zones = { ...zones, start: { left: k && ux < 0 ? 2 : 1, right: k && ux > 0 ? 2 : 1, up: !k && uz < 0 ? 2 : 1, down: !k && uz > 0 ? 2 : 1 } };
  }
  // camera: from below the village, looking uphill (yaw 0 = looking north); display only (not in the height path)
  const ul = Math.hypot(ux, uz) || 1;
  const startYaw = Math.round(Math.atan2(-ux / ul, -uz / ul) * 100) / 100;
  return {
    ...map, zones, seed: src.seed, home: { x: P.home.x, z: P.home.z, rot: 0 }, homes, startHome: homes[0], startYaw,
    altBase: P.altBase, displayScale: 1 / P.scale, modelScale: P.scale,
    climate: P.climate, snowDatum: P.snowDatum, // snowDatum: the snow-line reference of the land prices (zoneRules)
    treeline: P.treeline, treeAlt: P.treeAlt, glaciers: { generated: true },
    proc: { road: P.road, access: P.access, deadEnd: P.deadEnd, osm: P.osm }, // osm: real roads (resortRoads.js)
    rockSites: P.rockSites,
    road: P.road,
    ...(resort ? { site: src.site } : {}),
    demSrc: src, // the crop + orientation (generateProceduralHeights)
    demInfo: { kind: src.kind, file: src.file, orient: src.orient, region: src.region, lat: src.lat, lon: src.lon, name: src.name || null },
  };
}

/**
 * Heights of a resolved real-terrain map (heightgen.generateHeights delegates here): the cached graded terrain, then
 * the roads cut into it (src/world/roads.js), glaciers cleared off the road.
 */
export function generateProceduralHeights(map) {
  const src = map.demSrc || demSource(map, { seed: map.seed, site: map.site });
  const P = procTerrain(map, src);
  const k = Math.max(1, Math.round(map.meshDetail || 1)); // the mesh is k x finer than the DEM samples
  let out, rock, glacier, moraine, n = P.n, cell = P.cell;
  if (k === 1) {
    out = Float32Array.from(P.heights); rock = Float32Array.from(P.rock);
    glacier = Float32Array.from(P.glacier); moraine = Float32Array.from(P.moraine);
  } else {
    out = upsampleCubic(P.heights, P.n + 1, k);
    rock = upsampleLinear(P.rock, P.n + 1, k);
    glacier = upsampleLinear(P.glacier, P.n + 1, k);
    moraine = upsampleLinear(P.moraine, P.n + 1, k);
    n = P.n * k; cell = P.cell / k;
    microRelief(out, n + 1, cell, k, map.homes || []);
  }
  const lakes = src.lakes ? carveLakes(out, n, cell, map, rock, glacier) : null; // before the roads: they win over the water
  const road = buildRoads(out, n, cell, map);
  if (road) for (let i = 0; i < glacier.length; i++) if (road.mask[i]) { glacier[i] = 0; moraine[i] = 0; }
  let maxH = 0;
  for (let i = 0; i < out.length; i++) if (out[i] > maxH) maxH = out[i];
  if (road) road.deadEnd = !!(map.proc && map.proc.deadEnd);
  return { heights: out, n, cell, maxHeight: maxH, rock, road, glacier, moraine, lakes };
}

/** Catmull-Rom through p1 (t = 0) and p2 (t = 1) */
function catmull(p0, p1, p2, p3, t) {
  return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

/** Vc x Vc grid -> ((Vc - 1) * k + 1)^2, bicubic (Catmull-Rom, border-clamped): passes exactly through the samples */
function upsampleCubic(S, Vc, k) {
  const Vf = (Vc - 1) * k + 1, c = (i) => (i < 0 ? 0 : i > Vc - 1 ? Vc - 1 : i);
  const tmp = new Float32Array(Vf * Vc), out = new Float32Array(Vf * Vf);
  for (let iz = 0; iz < Vc; iz++) {
    const r = iz * Vc;
    for (let fx = 0; fx < Vf; fx++) {
      const i = Math.floor(fx / k), t = (fx - i * k) / k;
      tmp[iz * Vf + fx] = t === 0 ? S[r + i] : catmull(S[r + c(i - 1)], S[r + i], S[r + c(i + 1)], S[r + c(i + 2)], t);
    }
  }
  for (let fz = 0; fz < Vf; fz++) {
    const j = Math.floor(fz / k), t = (fz - j * k) / k;
    for (let fx = 0; fx < Vf; fx++) {
      out[fz * Vf + fx] = t === 0 ? tmp[j * Vf + fx]
        : catmull(tmp[c(j - 1) * Vf + fx], tmp[j * Vf + fx], tmp[c(j + 1) * Vf + fx], tmp[c(j + 2) * Vf + fx], t);
    }
  }
  return out;
}

/** same grid change, bilinear (masks) */
function upsampleLinear(S, Vc, k) {
  const Vf = (Vc - 1) * k + 1, out = new Float32Array(Vf * Vf);
  for (let fz = 0; fz < Vf; fz++) {
    const j = Math.min(Vc - 2, Math.floor(fz / k)), tz = fz / k - j;
    for (let fx = 0; fx < Vf; fx++) {
      const i = Math.min(Vc - 2, Math.floor(fx / k)), tx = fx / k - i, o = j * Vc + i;
      out[fz * Vf + fx] = (S[o] * (1 - tx) + S[o + 1] * tx) * (1 - tz) + (S[o + Vc] * (1 - tx) + S[o + Vc + 1] * tx) * tz;
    }
  }
  return out;
}

const MICRO_AMP = 0.04;                // facet relief added to the new vertices, x the fine cell size (m)
const MICRO_HOME_R0 = 60, MICRO_HOME_R1 = 140; // none within R0 of a base area, full from R1

/**
 * Small deterministic bumps on the NEW vertices only (the DEM samples are untouched), so the finer mesh reads as
 * low-poly facets like the hand-made maps. Scaled by the slope (flat ground stays flat) and faded around the bases.
 */
function microRelief(H, V, cell, k, homes) {
  const sl = slopes(H, V, cell);
  const hash = (x, z) => { let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  for (let iz = 0; iz < V; iz++) {
    for (let ix = 0; ix < V; ix++) {
      if (ix % k === 0 && iz % k === 0) continue;
      const i = iz * V + ix;
      let a = sm(0.08, 0.3, sl[i]);
      if (a <= 0) continue;
      const x = ix * cell, z = iz * cell;
      for (const h of homes) a = Math.min(a, sm(MICRO_HOME_R0, MICRO_HOME_R1, dhypot(x - h.x, z - h.z)));
      H[i] += MICRO_AMP * cell * a * (2 * hash(ix, iz) - 1);
    }
  }
}

export { DEM_GRID };
