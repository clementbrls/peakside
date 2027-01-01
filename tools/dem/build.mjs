// Offline build of the real-terrain assets (Copernicus DEM GLO-30) used by "Uncharted Valley" and "Real Resorts".
//   node tools/dem/build.mjs <dir with the Copernicus_DSM_COG_10_*_DEM.tif tiles> [--sheets <dir>] [--zones 50]
// The raw tiles (1 arc-second, ~40 MB each) are NOT part of the repo; download them from the Copernicus DEM GLO-30
// public bucket (one 1 deg x 1 deg tile per file: N45/N46 E006/E007, N46 E008, N47 E011; N42 E000/E001 for the Pyrenees
// resorts).
//
// Output (committed):
//  - public/terrain/<id>.bin : one 9.6 km window, 401 x 401 heights every 24 m (row-major, z = south, x = east) in
//    decimetres above the window minimum: a 16-byte header ("PKT2", u16 n, u16 cell m, i32 min dm, u32 reserved) then
//    the gzip of the planar-prediction residuals (W + N - NW, zigzag, low bytes then high bytes). ~150 KB each; the
//    game fetches only the window of the current game (src/world/dem.js) and plays it at a 2/3 model scale (16 m
//    game cells, horizontal AND vertical: slopes unchanged, displayed lengths / altitudes converted back).
//  - src/config/demZones.js : the index (generated): DEM_ZONES (the seeded pool of "Uncharted Valley") and DEM_RESORTS
//    (the famous ski areas, bare terrain), with real min / max altitude, lat / lon, region; resort village position.
//
// Cleanup (here, once, not in the game): Copernicus is a SURFACE model, forests / towns / dams add 10-30 m bumps and
// steps (forest edges, ski runs cut through the trees). Below ~2300 m and on ground that is not steep at the large
// scale, the crop gets an opening + closing (removes narrow bumps and grooves, ~100 m) and a light gaussian; rock
// faces, crests and everything high stay as they are.
//
// Zone selection for "Uncharted Valley" (PLAYABILITY, not just slopes): relief 900-1900 GAME m (x 2/3 of the real one),
// most of the map 12-35 deg, a low edge where a road can enter with little low ground, little ground below the real
// snow line (~1250 m), at least two gentle base sites at different altitudes, few flat lakes / towns, not mostly cliffs
// or glaciers; >= 6.5 km apart, spread over the tiles and altitude bands (forested low valleys to high bowls).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { readTiff } from './tiff.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const RAW = args[0];
if (!RAW || !fs.existsSync(RAW)) {
  console.error('usage: node tools/dem/build.mjs <raw tile dir> [--sheets <dir>] [--zones 50]');
  process.exit(1);
}
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const SHEETS = opt('--sheets', null);
const CACHE = opt('--cache', null); // scan results (JSON) reused when the file exists: re-run the selection only
const NZONES = +opt('--zones', 50);
const RESORTS_ONLY = args.includes('--resorts-only'); // keep the zone assets + DEM_ZONES, rebuild the resorts only

export const N = 401, CELL = 24, SIZE = (N - 1) * CELL; // 9600 m
const GS = 2 / 3;                    // model scale the zones were picked at (6400 m map, the game scale again after a 3/4 trial): keep
                                     // it so a re-run picks the same zones; relief criteria in game metres
const SCAN_N = 201, SCAN_CELL = 48;  // quick scan on a coarser grid (same window)
const PAD = 6;                       // margin cells around a crop for the filters
const M = N + 2 * PAD;

// ------------------------------------------------------------------ tiles
const tiles = new Map();
function tile(lat, lon) {
  const la = Math.floor(lat), lo = Math.floor(lon);
  const key = `N${la}_00_E${String(lo).padStart(3, '0')}_00`;
  if (!tiles.has(key)) {
    const f = path.join(RAW, `Copernicus_DSM_COG_10_${key}_DEM.tif`);
    tiles.set(key, fs.existsSync(f) ? readTiff(f) : null);
  }
  return tiles.get(key);
}
/** bilinear sample (lat, lon) across tile borders; NaN outside the available tiles */
function at(lat, lon) {
  const t = tile(lat, lon);
  if (!t) return NaN;
  const { W, H, data, tie } = t;
  const c = (lon - tie[3]) * 3600 - 0.5, r = (tie[4] - lat) * 3600 - 0.5;
  const ci = Math.max(0, Math.min(W - 2, Math.floor(c))), ri = Math.max(0, Math.min(H - 2, Math.floor(r)));
  const fx = Math.min(1, Math.max(0, c - ci)), fy = Math.min(1, Math.max(0, r - ri)), i = ri * W + ci;
  return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + W] * (1 - fx) + data[i + W + 1] * fx) * fy;
}
const mPerDeg = (lat) => {
  const p = (lat * Math.PI) / 180;
  return [111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p), 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p)];
};
/** padded crop (M x M, real altitudes) centred on lat / lon, north up, +x east, +z south */
function cropPadded(lat, lon, cell = CELL, n = N) {
  const [mLat, mLon] = mPerDeg(lat), half = ((n - 1) * cell) / 2, m = n + 2 * PAD;
  const h = new Float64Array(m * m);
  for (let z = 0; z < m; z++) for (let x = 0; x < m; x++) {
    const ex = (x - PAD) * cell - half, sz = (z - PAD) * cell - half;
    h[z * m + x] = at(lat - sz / mLat, lon + ex / mLon);
  }
  return h;
}
const inner = (h, n = N) => { const m = n + 2 * PAD, o = new Float64Array(n * n); for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) o[z * n + x] = h[(z + PAD) * m + x + PAD]; return o; };

// ------------------------------------------------------------------ cleanup (DSM -> ground-ish)
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function morph(h, m, r, isMax) {
  const o = new Float64Array(m * m), offs = [];
  for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dz * dz <= r * r + r) offs.push([dx, dz]);
  for (let z = 0; z < m; z++) for (let x = 0; x < m; x++) {
    let v = isMax ? -Infinity : Infinity;
    for (const [dx, dz] of offs) {
      const xx = Math.min(m - 1, Math.max(0, x + dx)), zz = Math.min(m - 1, Math.max(0, z + dz)), w = h[zz * m + xx];
      if (isMax ? w > v : w < v) v = w;
    }
    o[z * m + x] = v;
  }
  return o;
}
function blur(h, m, sigma) {
  const r = Math.ceil(sigma * 2.5), k = [];
  let s = 0;
  for (let i = -r; i <= r; i++) { const w = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(w); s += w; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const t = new Float64Array(m * m), o = new Float64Array(m * m);
  for (let z = 0; z < m; z++) for (let x = 0; x < m; x++) { let a = 0; for (let i = -r; i <= r; i++) a += k[i + r] * h[z * m + Math.min(m - 1, Math.max(0, x + i))]; t[z * m + x] = a; }
  for (let z = 0; z < m; z++) for (let x = 0; x < m; x++) { let a = 0; for (let i = -r; i <= r; i++) a += k[i + r] * t[Math.min(m - 1, Math.max(0, z + i)) * m + x]; o[z * m + x] = a; }
  return o;
}
function slopeOf(h, m, cell) {
  const s = new Float64Array(m * m);
  for (let z = 0; z < m; z++) for (let x = 0; x < m; x++) {
    const xm = Math.max(0, x - 1), xp = Math.min(m - 1, x + 1), zm = Math.max(0, z - 1), zp = Math.min(m - 1, z + 1);
    const gx = (h[z * m + xp] - h[z * m + xm]) / ((xp - xm) * cell), gz = (h[zp * m + x] - h[zm * m + x]) / ((zp - zm) * cell);
    s[z * m + x] = Math.sqrt(gx * gx + gz * gz);
  }
  return s;
}
export function cleanup(h, m = M, cell = CELL) {
  const big = slopeOf(blur(h, m, 3), m, cell);
  const w = new Float64Array(m * m);
  for (let i = 0; i < m * m; i++) w[i] = (1 - sm(2150, 2450, h[i])) * (1 - sm(0.5, 0.85, big[i]));
  const oc = morph(morph(morph(morph(h, m, 2, false), m, 2, true), m, 2, true), m, 2, false); // open, then close
  const h1 = new Float64Array(m * m);
  for (let i = 0; i < m * m; i++) h1[i] = h[i] + w[i] * (oc[i] - h[i]);
  const g = blur(h1, m, 1.2);
  for (let i = 0; i < m * m; i++) h1[i] += w[i] * (g[i] - h1[i]);
  return h1;
}

// ------------------------------------------------------------------ metrics / score
/** quick metrics on an N x N crop (real altitudes) */
function metrics(h, cell = CELL, n = N) {
  let mn = Infinity, mx = -Infinity;
  for (const v of h) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const rel = mx - mn, s = slopeOf(h, n, cell);
  let ski = 0, steep = 0, flat = 0, lake = 0, low = 0, ice = 0, mid = 0, easy = 0, red = 0, black = 0, bare = 0;
  for (let i = 0; i < n * n; i++) {
    const v = s[i];
    if (v <= 0.4) easy++; else if (v <= 0.6) red++; else if (v <= 1) black++;
    if (v >= 0.213 && v <= 0.7) ski++;
    if (v > 1.0) steep++;
    if (v < 0.05) flat++;
    if (v < 0.004) lake++;
    if (h[i] < mn + 150 / GS) low++;
    if (h[i] < 1250) bare++;
    if (h[i] > 2900 && v < 0.45) ice++;
    if (h[i] > mn + 0.25 * rel && h[i] < mn + 0.75 * rel) mid++;
  }
  // low edge: border vertices within 150 m of the minimum (a valley leaving the map), and the minimum on the border
  let edgeLow = 0, edgeMin = Infinity;
  for (let k = 0; k < n; k++) for (const i of [k, (n - 1) * n + k, k * n, k * n + n - 1]) { if (h[i] < mn + 150 / GS) edgeLow++; if (h[i] < edgeMin) edgeMin = h[i]; }
  const A = n * n;
  return { mn, mx, rel, ski: ski / A, easy: easy / A, red: red / A, black: black / A, steep: steep / A, flat: flat / A, lake: lake / A, low: low / A, bare: bare / A, ice: ice / A, mid: mid / A, edgeLow: (edgeLow * (N - 1)) / (n - 1), edgeMinGap: edgeMin - mn, s };
}
/** gentle base sites (footprint ~70 m: mean slope <= 0.14, max <= 0.3), >= 600 m apart, in the lower 70 % of the relief */
function sites(h, m, cell = CELL) {
  const n = N, s = m.s, r = 3, out = [];
  const cand = [];
  for (let z = 8; z < n - 8; z++) for (let x = 8; x < n - 8; x++) {
    const i = z * n + x;
    if (s[i] > 0.16 || h[i] > m.mn + 0.7 * m.rel || h[i] < m.mn + 30) continue;
    let sum = 0, c = 0, mxs = 0, lakeN = 0;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dz * dz > r * r) continue;
      const v = s[i + dz * n + dx]; sum += v; c++; if (v > mxs) mxs = v; if (v < 0.004) lakeN++;
    }
    if (sum / c > 0.14 || mxs > 0.3 || lakeN > c * 0.3) continue;
    cand.push({ x, z, y: h[i], q: sum / c });
  }
  cand.sort((a, b) => a.q - b.q);
  for (const c of cand) if (out.every((o) => Math.hypot(o.x - c.x, o.z - c.z) * cell > 600)) out.push(c);
  return out;
}
/** playability score from the metrics (game piste classes: green / blue <= 40 %, red <= 60 %, black <= 100 %) */
function scoreM(m) {
  let sc = 100 * (m.easy - m.flat * 0.6) + 70 * m.red + 25 * m.black;
  const rg = m.rel * GS;                                    // relief in GAME metres
  sc -= rg < 900 ? (900 - rg) / 8 : rg > 1900 ? (rg - 1900) / 8 : 0;
  sc -= m.mx < 2400 ? (2400 - m.mx) / 12 : 0;              // ski areas reach the alpine level
  sc -= m.mn < 1000 ? (1000 - m.mn) / 15 : 0;              // and do not start in the lowland
  sc -= 3 * Math.max(0, 100 * m.steep - 8);
  sc += m.steep >= 0.015 && m.steep <= 0.08 ? 4 : 0;       // a few rock faces: alpine look
  sc -= 2 * Math.max(0, 100 * m.flat - 6) + 8 * Math.max(0, 100 * m.lake - 0.5);
  sc -= 3 * Math.max(0, 100 * m.low - 10);
  sc -= 1.5 * Math.max(0, 100 * m.bare - 8);                // below the real snow line (~1250 m): bare in early season
  if (m.edgeMinGap > 60 || m.edgeLow < 8) sc -= 25;         // the valley must leave the map (road in)
  sc -= 2 * Math.max(0, 100 * m.ice - 10);
  return sc;
}
function score(h) {
  const m = metrics(h);
  return { sc: scoreM(m), m };
}
function fullScore(h) {
  const { sc, m } = score(h);
  const st = sites(h, m);
  let pairs = 0;
  for (let a = 0; a < st.length; a++) for (let b = a + 1; b < st.length; b++) if (Math.abs(st[a].y - st[b].y) >= 80 && Math.hypot(st[a].x - st[b].x, st[a].z - st[b].z) * CELL >= 700) pairs++;
  let s2 = sc + Math.min(4, st.length) * 3;
  if (st.length < 2 || pairs < 1) s2 -= 40;
  const { s: _s, ...mm } = m;
  return { sc: s2, m: mm, sites: st.length, pairs };
}

// ------------------------------------------------------------------ resorts. Centres chosen so the 9.6 km window holds as
// much as possible of the resort's own ski area (length of its OpenStreetMap pistes and lifts), the main base at least
// 1.3 km and the others 1 km inside. bases = the real departure villages at the foot of the pistes, [name, lat, lon], on a
// real lift bottom; the first is the start village. ids are never reused for another framing (saves refer to them): a new
// framing or other bases = a new id ("-2" = the January 2027 framing) and the old entry moves to DEM_RESORTS_OLD.
const RESORTS = [
  { id: 'tignes-2', name: "Tignes", region: 'Tarentaise', lat: 45.455, lon: 6.925, bases: [["Tignes Le Lac", 45.469, 6.9075], ["Val Claret", 45.4544, 6.9008]] },
  { id: 'valthorens-2', name: "Val Thorens", region: 'Tarentaise', lat: 45.289, lon: 6.562, bases: [["Val Thorens", 45.2955, 6.5785], ["Les Menuires", 45.3222, 6.5386]] },
  { id: 'meribel-2', name: "Méribel", region: 'Tarentaise', lat: 45.3715, lon: 6.585, bases: [["Méribel", 45.3914, 6.5673], ["Méribel-Mottaret", 45.3727, 6.5802]] },
  { id: 'courchevel-2', name: "Courchevel", region: 'Tarentaise', lat: 45.4, lon: 6.628, bases: [["Courchevel 1850", 45.4147, 6.6335], ["Courchevel Moriond", 45.417, 6.6522], ["Le Praz", 45.4316, 6.6192], ["La Tania", 45.4316, 6.5977]] },
  { id: 'valdisere-2', name: "Val d'Isère", region: 'Tarentaise', lat: 45.447, lon: 6.981, bases: [["Val d’Isère", 45.447, 6.9773], ["La Daille", 45.4606, 6.964], ["Le Fornet", 45.4504, 7.0114]] },
  { id: 'lesarcs-2', name: "Les Arcs", region: 'Tarentaise', lat: 45.565, lon: 6.8115, bases: [["Arc 1800", 45.5726, 6.779], ["Arc 2000", 45.5718, 6.829], ["Arc 1600", 45.5958, 6.794], ["Vallandry", 45.5562, 6.763]] },
  { id: 'laplagne-2', name: "La Plagne", region: 'Tarentaise', lat: 45.5165, lon: 6.685, bases: [["Plagne Centre", 45.5063, 6.6772], ["Montalbert", 45.5347, 6.6371], ["Belle Plagne", 45.5075, 6.7076]] },
  { id: 'alpedhuez-2', name: "Alpe d'Huez", region: 'Oisans', lat: 45.097, lon: 6.081, bases: [["L’Alpe d’Huez", 45.0912, 6.075], ["Oz-en-Oisans", 45.1292, 6.072], ["Villard-Reculas", 45.096, 6.0358]] },
  { id: 'verbier-2', name: "Verbier", region: 'Valais', lat: 46.112, lon: 7.2655, bases: [["Verbier", 46.0937, 7.2336], ["La Tzoumaz", 46.1446, 7.2333], ["Siviez", 46.1353, 7.3144], ["Le Châble", 46.079, 7.2166]] },
  { id: 'zermatt-2', name: "Zermatt", region: 'Valais', lat: 45.986, lon: 7.749, bases: [["Zermatt", 46.0147, 7.743]] },
  { id: 'ax3domaines-2', name: "Ax 3 Domaines", region: 'Ariège (Pyrénées)', lat: 42.69, lon: 1.8, bases: [["Bonascre", 42.6995, 1.8128], ["Ax-les-Thermes", 42.7186, 1.837]] },
  { id: 'grandvalira-2', name: "Grandvalira", region: 'Andorre (Pyrénées)', lat: 42.555, lon: 1.688, bases: [["Soldeu", 42.5763, 1.6682], ["Pas de la Casa", 42.5424, 1.7332], ["El Tarter", 42.5784, 1.6466], ["Grau Roig", 42.5326, 1.6991]] },
  { id: 'saintlary-2', name: "Saint-Lary-Soulan", region: 'Hautes-Pyrénées', lat: 42.838, lon: 0.2508, bases: [["Pla d’Adet", 42.812, 0.2921], ["Espiaube", 42.8257, 0.2585], ["Les Merlans", 42.8279, 0.2215]] },
];

/** coarse massif / region name of a point (index metadata, place names only) */
function region(lat, lon) {
  if (lat < 44) return 'Pyrénées';
  if (lat >= 47) return lon < 11.5 ? 'Tyrol (Stubai / Wipptal)' : 'Tyrol (Zillertal)';
  if (lat >= 46) {
    if (lon >= 8) return lat > 46.5 ? 'Alpes uranaises / Tessin' : 'Tessin / Alpes lépontines';
    if (lon >= 7) return lat > 46.3 ? 'Alpes bernoises / Vaud' : 'Valais';
    return lat > 46.4 ? 'Chablais / Léman' : 'Mont-Blanc / Faucigny';
  }
  if (lon >= 7) return lat > 45.6 ? 'Val d\'Aoste' : 'Grand Paradis / Haute-Maurienne';
  if (lat > 45.6) return lon > 6.5 ? 'Beaufortain / Tarentaise' : 'Bauges / Aravis';
  if (lat > 45.3) return lon > 6.5 ? 'Vanoise / Tarentaise' : 'Belledonne / Maurienne';
  if (lat > 45.15) return lon > 6.5 ? 'Maurienne / Cerces' : 'Belledonne / Grandes Rousses';
  return lon > 6.4 ? 'Écrins / Briançonnais' : 'Oisans / Écrins';
}

// ------------------------------------------------------------------ output
function quantize(h) {
  let mn = Infinity;
  for (const v of h) if (v < mn) mn = v;
  const minDm = Math.floor(mn * 10), q = new Int32Array(N * N);
  let mx = 0;
  for (let i = 0; i < N * N; i++) { q[i] = Math.min(65535, Math.max(0, Math.round(h[i] * 10 - minDm))); if (q[i] > mx) mx = q[i]; }
  return { q, minDm, mx };
}
/** PKT2: header + gzip(planar residuals, zigzag, low byte plane then high byte plane); src/world/dem.js decodes it */
function encode(h) {
  const { q, minDm, mx } = quantize(h);
  const body = Buffer.alloc(N * N * 2), A = N * N;
  for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
    const i = z * N + x;
    const p = z === 0 ? (x === 0 ? 0 : q[i - 1]) : x === 0 ? q[i - N] : q[i - 1] + q[i - N] - q[i - N - 1];
    const r = q[i] - p, zz = r >= 0 ? 2 * r : -2 * r - 1;
    body[i] = zz & 255; body[A + i] = (zz >>> 8) & 255;
  }
  const head = Buffer.alloc(16);
  head.write('PKT2', 0, 'latin1');
  head.writeUInt16LE(N, 4); head.writeUInt16LE(CELL, 6); head.writeInt32LE(minDm, 8); head.writeUInt32LE(0, 12);
  const buf = Buffer.concat([head, zlib.gzipSync(body, { level: 9 })]);
  return { buf, min: minDm / 10, max: (minDm + mx) / 10 };
}
function decodeTo(h) { const { q, minDm } = quantize(h); const o = new Float64Array(N * N); for (let i = 0; i < N * N; i++) o[i] = (minDm + q[i]) / 10; return o; }

// ------------------------------------------------------------------ sheet rendering (hillshade, slope classes, 50 m contours)
function png(w, hh, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * hh);
  for (let y = 0; y < hh; y++) { raw[y * (w * 3 + 1)] = 0; rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3); }
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(hh, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
export function renderRaw(h, px = 300, mark = null) {
  const n = N, buf = Buffer.alloc(px * px * 3);
  let mn = Infinity, mx = -Infinity; for (const v of h) { if (v < mn) mn = v; if (v > mx) mx = v; }
  for (let py = 0; py < px; py++) for (let qx = 0; qx < px; qx++) {
    const x = Math.min(n - 2, Math.max(1, Math.round((qx / (px - 1)) * (n - 1)))), y = Math.min(n - 2, Math.max(1, Math.round((py / (px - 1)) * (n - 1))));
    const i = y * n + x, gx = (h[i + 1] - h[i - 1]) / (2 * CELL), gz = (h[i + n] - h[i - n]) / (2 * CELL), s = Math.hypot(gx, gz);
    const shade = Math.max(0, (gx * 0.6 + 0.7 + gz * 0.4) / Math.hypot(gx, 1, gz));
    const a = (h[i] - mn) / (mx - mn + 1e-9);
    let c = s < 0.25 ? [130, 190, 120] : s < 0.4 ? [110, 150, 220] : s < 0.6 ? [220, 110, 110] : s < 1 ? [90, 90, 100] : [150, 130, 120];
    if (h[i] > 2900 && s < 0.45) c = [225, 235, 250];
    const k = (0.45 + 0.7 * shade) * (0.85 + 0.3 * a);
    let [r, g, b] = c.map((v) => v * k);
    const fr = ((h[i] / 50) % 1 + 1) % 1, ww = (s * CELL * (n - 1) / px) / 50;
    if (Math.min(fr, 1 - fr) < Math.max(0.03, ww * 0.6)) { r *= 0.55; g *= 0.55; b *= 0.6; }
    const o = (py * px + qx) * 3; buf[o] = Math.min(255, r); buf[o + 1] = Math.min(255, g); buf[o + 2] = Math.min(255, b);
  }
  if (mark) for (const [mxp, mzp] of mark) {
    const cx = Math.round((mxp / SIZE) * (px - 1)), cz = Math.round((mzp / SIZE) * (px - 1));
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) { const X = cx + dx, Z = cz + dz; if (X < 0 || Z < 0 || X >= px || Z >= px) continue; const o = (Z * px + X) * 3; buf[o] = 255; buf[o + 1] = 140; buf[o + 2] = 0; }
  }
  return buf;
}
export function sheet(imgs, px, cols, file) {
  const rows = Math.ceil(imgs.length / cols), W = cols * (px + 6), H = rows * (px + 6), big = Buffer.alloc(W * H * 3, 255);
  imgs.forEach((t, k) => { const ox = (k % cols) * (px + 6), oy = Math.floor(k / cols) * (px + 6); for (let y = 0; y < px; y++) t.copy(big, ((oy + y) * W + ox) * 3, y * px * 3, (y + 1) * px * 3); });
  fs.writeFileSync(file, png(W, H, big));
}

// ------------------------------------------------------------------ main
const TILES = fs.readdirSync(RAW).map((f) => /N(\d+)_00_E(\d+)_00_DEM\.tif$/.exec(f)).filter(Boolean).map((m) => [+m[1], +m[2]]);
console.log('tiles:', TILES.map((t) => `N${t[0]} E${t[1]}`).join(', '));
const outDir = path.join(ROOT, 'public', 'terrain');
fs.mkdirSync(outDir, { recursive: true });
for (const f of fs.readdirSync(outDir)) if (f.endsWith('.bin') && (f.startsWith('r-') ? RESORTS.some((r) => f === `r-${r.id}.bin`) : !RESORTS_ONLY)) fs.unlinkSync(path.join(outDir, f));

const t0 = Date.now();
let zones = [];
const previous = await import(pathToFileURL(path.join(ROOT, 'src', 'config', 'demZones.js')).href);
const keptZones = RESORTS_ONLY ? previous.DEM_ZONES : null;
const oldResorts = previous.DEM_RESORTS_OLD || []; // frozen: copied as they are, assets never rebuilt
if (!RESORTS_ONLY) {
// 1. scan: a window every 2 km (48 m grid) (quick metrics on the raw surface; cached with --cache)
let scan = [];
if (CACHE && fs.existsSync(CACHE)) scan = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
else {
  for (const [la, lo] of TILES) {
    const step = 2000, margLat = 0.045, margLon = 0.068;
    for (let lat = la + margLat; lat <= la + 1 - margLat; lat += step / mPerDeg(lat)[0]) {
      for (let lon = lo + margLon; lon <= lo + 1 - margLon; lon += step / mPerDeg(lat)[1]) {
        const h = inner(cropPadded(lat, lon, SCAN_CELL, SCAN_N), SCAN_N);
        if (h.some((v) => !(v > -100))) continue;
        const { s: _s, ...m } = metrics(h, SCAN_CELL, SCAN_N);
        scan.push({ lat: +lat.toFixed(4), lon: +lon.toFixed(4), tile: `${la}/${lo}`, m });
      }
    }
    console.log(`  scanned N${la} E${lo}: ${scan.length} crops (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  }
  if (CACHE) fs.writeFileSync(CACHE, JSON.stringify(scan));
}
for (const c of scan) { c.sc = scoreM(c.m); c.mn = c.m.mn; c.mx = c.m.mx; }
scan.sort((a, b) => b.sc - a.sc);
// 2. full score (cleaned surface + base sites, 24 m) on the best ~450 distinct ones
const pre = [];
for (const c of scan) {
  if (pre.length >= 450) break;
  if (pre.every((k) => Math.hypot((k.lat - c.lat) * 111, (k.lon - c.lon) * 78) > 3.5)) pre.push(c);
}
for (const c of pre) {
  const h = inner(cleanup(cropPadded(c.lat, c.lon)));
  Object.assign(c, fullScore(h));
}
pre.sort((a, b) => b.sc - a.sc);
// 3. selection: >= 6.5 km apart, variety over tiles and altitude bands of the valley floor
const band = (c) => { const a = (c.mn + c.mx) / 2; return a < 1800 ? 0 : a < 2100 ? 1 : a < 2400 ? 2 : 3; };
const perTile = {}, perBand = [0, 0, 0, 0];
const maxTile = Math.ceil(NZONES * 0.26), maxBand = Math.ceil(NZONES * 0.3);
for (const c of pre) {
  if (zones.length >= NZONES) break;
  if (c.sc < 40) break;
  const b = band(c);
  if ((perTile[c.tile] || 0) >= maxTile || perBand[b] >= maxBand) continue;
  if (!zones.every((k) => Math.hypot((k.lat - c.lat) * 111, (k.lon - c.lon) * 78) >= 6.5)) continue;
  zones.push(c); perTile[c.tile] = (perTile[c.tile] || 0) + 1; perBand[b]++;
}
console.log(`selected ${zones.length} zones (per tile ${JSON.stringify(perTile)}, per band of mean altitude <1800/<2100/<2400/+ ${perBand.join('/')})`);

}
// 4. write the assets
const idx = { zones: [], resorts: [] };
const imgsZ = [], imgsR = [];
let total = 0;
if (RESORTS_ONLY) for (const z of keptZones) { idx.zones.push(z); total += fs.statSync(path.join(outDir, `${z.id}.bin`)).size; }
zones.forEach((c, k) => {
  const id = `z${String(k + 1).padStart(2, '0')}`;
  const h = inner(cleanup(cropPadded(c.lat, c.lon)));
  const e = encode(h);
  fs.writeFileSync(path.join(outDir, `${id}.bin`), e.buf);
  total += e.buf.length;
  idx.zones.push({ id, lat: c.lat, lon: c.lon, min: Math.round(e.min), max: Math.round(e.max), region: region(c.lat, c.lon) });
  console.log(`  ${id} ${c.lat.toFixed(3)} ${c.lon.toFixed(3)} ${Math.round(e.min)}-${Math.round(e.max)} m  score ${c.sc.toFixed(1)} sites ${c.sites} easy/red/black ${(c.m.easy * 100).toFixed(0)}/${(c.m.red * 100).toFixed(0)}/${(c.m.black * 100).toFixed(0)}% steep ${(c.m.steep * 100).toFixed(0)}% low ${(c.m.low * 100).toFixed(0)}% ${region(c.lat, c.lon)}`);
  if (SHEETS) imgsZ.push(renderRaw(decodeTo(h)));
});
for (const r of RESORTS) {
  const h = inner(cleanup(cropPadded(r.lat, r.lon)));
  const e = encode(h);
  const id = `r-${r.id}`;
  fs.writeFileSync(path.join(outDir, `${id}.bin`), e.buf);
  total += e.buf.length;
  const [mLat, mLon] = mPerDeg(r.lat);
  const bases = r.bases.map(([name, la, lo]) => ({ name, x: Math.round(SIZE / 2 + (lo - r.lon) * mLon), z: Math.round(SIZE / 2 - (la - r.lat) * mLat) }));
  const { x: vx, z: vz } = bases[0];
  idx.resorts.push({ id: r.id, name: r.name, region: r.region, lat: r.lat, lon: r.lon, min: Math.round(e.min), max: Math.round(e.max), village: { x: vx, z: vz }, bases });
  const m = metrics(decodeTo(h));
  console.log(`  ${id} ${Math.round(e.min)}-${Math.round(e.max)} m, village (${vx}, ${vz}) ~${Math.round(at(r.bases[0][1], r.bases[0][2]))} m, ski ${(m.ski * 100).toFixed(0)}% steep ${(m.steep * 100).toFixed(0)}% low ${(m.low * 100).toFixed(0)}%`);
  if (SHEETS) imgsR.push(renderRaw(decodeTo(h), 300, bases.map((b) => [b.x, b.z])));
}
console.log(`assets: ${idx.zones.length + RESORTS.length} files, ${(total / 1024).toFixed(0)} KB`);

const js = `// GENERATED by tools/dem/build.mjs from Copernicus DEM GLO-30 (do not edit by hand; re-run the tool).
// produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided
// under COPERNICUS by the European Union and ESA; all rights reserved.
// One entry per 9.6 km window in public/terrain/<id>.bin (see src/world/dem.js): real min / max altitude (m), centre
// lat / lon, coarse region. Re-running the tool with other zones changes the seeded maps: bump terrainVersion.
export const DEM_GRID = { n: ${N}, cell: ${CELL}, size: ${SIZE} };

/** "Uncharted Valley": the seed picks one of these + one of 8 orientations */
export const DEM_ZONES = [
${idx.zones.map((z) => `  ${JSON.stringify(z)},`).join('\n')}
];

/** "Real Resorts": famous ski areas of the Alps and Pyrenees (bare terrain, north up); village = the main base (window metres),
 * bases = the real departure villages, the main one first */
export const DEM_RESORTS = [
${idx.resorts.map((z) => `  ${JSON.stringify(z)},`).join('\n')}
];

/** former framings of the same resorts: no longer offered, kept for the games saved on them (never change or remove) */
export const DEM_RESORTS_OLD = [
${oldResorts.map((z) => `  ${JSON.stringify(z)},`).join('\n')}
];
`;
fs.writeFileSync(path.join(ROOT, 'src', 'config', 'demZones.js'), js);
if (SHEETS) {
  fs.mkdirSync(SHEETS, { recursive: true });
  if (imgsZ.length) sheet(imgsZ, 300, 8, path.join(SHEETS, 'dem-zones-raw.png'));
  sheet(imgsR, 300, 5, path.join(SHEETS, 'dem-resorts-raw.png'));
}
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
