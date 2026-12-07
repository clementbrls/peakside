// Roads of the real-terrain maps (pure, Node-compatible; called by heightgen.generateHeights on the final heights):
//  - the VALLEY road along the low valley floor (map.proc.road, 2D, from procgen.js);
//  - the ACCESS road: leaves the valley road, climbs the step in switchbacks (hairpins, grade <= ~11 %), reaches
//    the lip of the start valley and follows its floor to the start base (map.proc.access);
//  - "Stations réelles": both are the REAL roads when src/config/resortRoads.js has them (OpenStreetMap; the access
//    path is given, map.proc.access.path), laid the same way.
// The terrain is then cut / filled along both (flat road bed, banks blended over a few metres) and a per-vertex
// mask marks the road corridor (no trees, no buildings).
import { clamp } from '../core/rng.js';
import { dhypot, dsin, dcos } from './detmath.js'; // deterministic (the terrain is regenerated from the seed on load)

export const ROAD_HALF = 3.6;   // half width of the asphalt (m)
const BED = 5.2;                // flat road bed half width (m)
const BLEND = 12;               // banks: blended back to the natural ground over this distance (m)
const CUT = 3;                  // max cut / fill (m): the road lies on the ground, never on an embankment or in a trench
const TUNNEL_GRADE = 0.11;      // grade of a tunnel through a hump
const TUNNEL_MIN = 8;           // a hump needing more cut than this gets a tunnel (if short enough)...
const TUNNEL_MAX = 480;         // ... at most this long (m); longer: the road follows the ground (steeper)
const STEP = 8;                 // path sampling (m)
const GRADE = 0.105;            // target grade of the switchbacks
const MAX_GRADE = 0.13;
const HAIRPIN_R = 14;           // hairpin turn radius (m)
const PROFILE_GRADE = 0.12;     // the profile is evened toward this grade, within the cut / fill limit (the ground wins)

const sm = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function sampler(H, n, cell) {
  const V = n + 1, max = n * cell - 1e-3;
  return (x, z) => {
    let fx = clamp(x, 0, max) / cell, fz = clamp(z, 0, max) / cell;
    const ix = fx | 0, iz = fz | 0;
    fx -= ix; fz -= iz;
    const i = iz * V + ix;
    return (H[i] * (1 - fx) + H[i + 1] * fx) * (1 - fz) + (H[i + V] * (1 - fx) + H[i + V + 1] * fx) * fz;
  };
}

/** resample a 2D polyline every `step` m */
function resample(pts, step) {
  const out = [pts[0].slice(0, 2)];
  let carry = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], l = dhypot(b[0] - a[0], b[1] - a[1]);
    let s = step - carry;
    while (s <= l) { out.push([a[0] + ((b[0] - a[0]) * s) / l, a[1] + ((b[1] - a[1]) * s) / l]); s += step; }
    carry = l - (s - step);
  }
  const last = pts[pts.length - 1];
  if (dhypot(last[0] - out[out.length - 1][0], last[1] - out[out.length - 1][1]) > step * 0.3) out.push(last.slice(0, 2));
  return out;
}

/**
 * Switchbacks from `from` (on the valley road) up to `to` (the lip): walks in steps of STEP m, each step choosing
 * the direction (between "along the slope" and "straight up") whose grade is closest to GRADE; turns back (hairpin)
 * when it strays more than `W` m sideways from the from->to line or nears the map edge.
 */
function switchbacks(h, from, to, S, W, sense0) {
  const ax = to.x - from.x, az = to.z - from.z, al = dhypot(ax, az) || 1;
  const A = [ax / al, az / al], Lr = [-A[1], A[0]];
  let x = from.x, z = from.z, sense = sense0, hair = 0, turnLeft = 0;
  const pts = [[x, z]];
  const top = h(to.x, to.z) - 4;
  let done = false;
  const inside = (px, pz) => px > 20 && pz > 20 && px < S - 20 && pz < S - 20;
  /** hairpin: a half circle (radius HAIRPIN_R) turning toward the uphill side, then the next leg the other way */
  const turn = () => {
    sense = -sense; hair++; turnLeft = 2;
    const n0 = pts.length;
    if (n0 < 2) return;
    const p0 = pts[n0 - 2];
    let dx = x - p0[0], dz = z - p0[1];
    const l = dhypot(dx, dz) || 1; dx /= l; dz /= l;
    let nx = -dz, nz = dx;
    if (h(x + nx * 20, z + nz * 20) < h(x - nx * 20, z - nz * 20)) { nx = -nx; nz = -nz; }
    const arc = [];
    for (let k = 1; k <= 6; k++) {
      const ph = (k / 6) * Math.PI;
      const px = x + nx * HAIRPIN_R * (1 - dcos(ph)) + dx * HAIRPIN_R * dsin(ph);
      const pz = z + nz * HAIRPIN_R * (1 - dcos(ph)) + dz * HAIRPIN_R * dsin(ph);
      if (!inside(px, pz)) return; // no room: plain reversal
      arc.push([px, pz]);
    }
    for (const q of arc) pts.push(q);
    [x, z] = arc[arc.length - 1];
  };
  for (let k = 0; k < 900; k++) {
    const y = h(x, z);
    if (y >= top || dhypot(to.x - x, to.z - z) < 50) { done = true; break; }
    let best = null, bestErr = Infinity;
    for (let th = -0.15; th <= 1.5; th += 0.05) {
      const dx = dcos(th) * Lr[0] * sense + dsin(th) * A[0], dz = dcos(th) * Lr[1] * sense + dsin(th) * A[1];
      const nx = x + dx * STEP, nz = z + dz * STEP;
      const ne = Math.min(nx, nz, S - nx, S - nz);
      if (ne < 25 && ne < Math.min(x, z, S - x, S - z)) continue; // never toward the map edge
      const gr = (h(nx, nz) - y) / STEP;
      const err = Math.abs(gr - GRADE) + (gr > MAX_GRADE ? 2 * (gr - MAX_GRADE) : 0) + (gr < 0.02 ? 0.5 : 0);
      if (err < bestErr) { bestErr = err; best = [nx, nz]; }
    }
    if (!best) { if (turnLeft > 0) break; turn(); continue; }
    const e0 = Math.min(x, z, S - x, S - z);
    [x, z] = best;
    pts.push([x, z]);
    if (turnLeft > 0) turnLeft--;
    const lat = (x - from.x) * Lr[0] + (z - from.z) * Lr[1];
    const e1 = Math.min(x, z, S - x, S - z);
    const edge = e1 < 60 && e1 < e0; // heading into the map edge (the valley road itself may run close to it)
    if (turnLeft === 0 && ((lat * sense > W) || edge)) turn();
  }
  if (!done || hair > 40) {
    // no believable zigzag found (should not happen): a direct climb rather than a broken road
    return { pts: [[from.x, from.z], [to.x, to.z]], hairpins: 0 };
  }
  pts.push([to.x, to.z]);
  return { pts, hairpins: hair };
}

/** hairpins of a path sampled every STEP m: the heading turns back (> ~150 deg) within ~64 m */
function countHairpins(P) {
  let c = 0;
  for (let i = 1; i + 8 < P.length;) {
    const ax = P[i][0] - P[i - 1][0], az = P[i][1] - P[i - 1][1], bx = P[i + 8][0] - P[i + 7][0], bz = P[i + 8][1] - P[i + 7][1];
    const d = (ax * bx + az * bz) / ((dhypot(ax, az) * dhypot(bx, bz)) || 1);
    if (d < -0.85) { c++; i += 8; } else i++;
  }
  return c;
}

/**
 * Heights along a path + its tunnels. The road lies on the ground: lightly smoothed and evened toward
 * PROFILE_GRADE, but never more than CUT m above or below it (where the ground is steeper than the grade cap the road
 * follows it: no embankment, no trench). A hump the road cannot climb over within the grade cap (it would need more
 * than TUNNEL_MIN m of cut) and that is short (<= TUNNEL_MAX m) gets a TUNNEL instead: the road runs under the
 * ground at the grade-limited line, the terrain above is left untouched.
 * @returns {{y: number[], tunnels: {i0: number, i1: number, len: number}[]}} (i0, i1: portal point indices)
 */
function profile(h, pts) {
  const g = pts.map((p) => h(p[0], p[1]));
  const n = g.length;
  const dist = (i) => dhypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + dist(i));
  // lower grade-limited envelope (the line a road could keep by cutting only): humps stand above it
  const yl = g.slice();
  for (let i = 1; i < n; i++) yl[i] = Math.min(yl[i], yl[i - 1] + TUNNEL_GRADE * dist(i));
  for (let i = n - 2; i >= 0; i--) yl[i] = Math.min(yl[i], yl[i + 1] + TUNNEL_GRADE * dist(i + 1));
  const tunnels = [];
  const inT = new Uint8Array(n);
  for (let i = 0; i < n;) {
    if (g[i] - yl[i] <= CUT) { i++; continue; }
    let j = i, mx = 0;
    while (j < n && g[j] - yl[j] > CUT) { mx = Math.max(mx, g[j] - yl[j]); j++; }
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, j);
    const len = cum[i1] - cum[i0];
    if (mx >= TUNNEL_MIN && len <= TUNNEL_MAX && i0 > 0 && i1 < n - 1) {
      tunnels.push({ i0, i1, len });
      for (let k = i0 + 1; k < i1; k++) inT[k] = 1;
    }
    i = j;
  }
  const lo = g.map((v, i) => (inT[i] ? yl[i] : v - CUT)), hi = g.map((v, i) => (inT[i] ? yl[i] : v + CUT));
  const y = g.slice();
  const band = () => { for (let i = 0; i < n; i++) y[i] = Math.min(hi[i], Math.max(lo[i], y[i])); };
  band();
  for (let pass = 0; pass < 3; pass++) {
    const c = y.slice();
    for (let i = 1; i < n - 1; i++) y[i] = (c[i - 1] + 2 * c[i] + c[i + 1]) / 4;
  }
  band();
  for (let i = 1; i < n; i++) { const d = PROFILE_GRADE * dist(i); y[i] = Math.min(y[i - 1] + d, Math.max(y[i - 1] - d, y[i])); }
  band();
  for (let i = n - 2; i >= 0; i--) { const d = PROFILE_GRADE * dist(i + 1); y[i] = Math.min(y[i + 1] + d, Math.max(y[i + 1] - d, y[i])); }
  band();
  y[0] = g[0]; y[n - 1] = g[n - 1];
  return { y, tunnels };
}

/**
 * Build the roads on the final heights and carve them in (mutates H). Returns null when the map has none.
 * @returns {{valley: number[][], access: number[][]|null, hairpins: number, mask: Uint8Array, tunnels: object[]}} paths [[x, z, y], ...]
 */
export function buildRoads(H, n, cell, map) {
  const L = map.proc;
  if (!L || !L.road || L.road.length < 2) return null;
  const S = n * cell;
  const h = sampler(H, n, cell);
  const valley2 = resample(L.road, STEP);
  const vp = profile(h, valley2), valleyY = vp.y;
  let access2 = null, hairpins = 0;
  if (L.access) {
    // junction: the valley road point nearest to the lip
    let j = 0, bd = Infinity;
    valley2.forEach((p, i) => { const d = dhypot(p[0] - L.access.lip.x, p[1] - L.access.lip.z); if (d < bd) { bd = d; j = i; } });
    const from = { x: valley2[j][0], z: valley2[j][1] };
    const W = 150 + ((map.seed * 7919) % 60);
    // a real access road (OpenStreetMap, procgen.js: L.access.path) or computed switchbacks
    const sb = L.access.path ? { pts: L.access.path, hairpins: countHairpins(resample(L.access.path, STEP)) }
      : switchbacks(h, from, L.access.lip, S, W, (map.seed & 1) ? 1 : -1);
    hairpins = sb.hairpins;
    // then up the start valley floor to the base (straight segments toward the base, stop 34 m short: the village)
    const B = L.access.base, last = sb.pts[sb.pts.length - 1];
    const dl = dhypot(B.x - last[0], B.z - last[1]);
    const tail = [];
    for (let s = STEP; s < dl - 34; s += STEP) tail.push([last[0] + ((B.x - last[0]) * s) / dl, last[1] + ((B.z - last[1]) * s) / dl]);
    access2 = resample([...sb.pts, ...tail], STEP);
    access2.junction = j;
    if (access2.length < 2) access2 = null; // a real valley road through the village: no access road
  }
  const ap = access2 ? profile(h, access2) : null, accessY = ap ? ap.y : null;
  if (accessY) accessY[0] = Math.min(accessY[0] + CUT, Math.max(accessY[0] - CUT, valleyY[access2.junction]));

  // carve: per vertex, the nearest road point (within BED + BLEND) sets a target height
  const V = n + 1, R = BED + BLEND;
  const best = new Float32Array(V * V).fill(Infinity), tgt = new Float32Array(V * V);
  const mask = new Uint8Array(V * V);
  const stamp = (P, Y, T) => {
    const skip = new Uint8Array(P.length);
    for (const t of T) for (let i = t.i0; i < t.i1; i++) skip[i] = 1; // tunnels: the ground above stays untouched
    for (let i = 0; i < P.length - 1; i++) {
      if (skip[i]) continue;
      const ax = P[i][0], az = P[i][1], bx = P[i + 1][0], bz = P[i + 1][1];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - R) / cell)), x1 = Math.min(n, Math.ceil((Math.max(ax, bx) + R) / cell));
      const z0 = Math.max(0, Math.floor((Math.min(az, bz) - R) / cell)), z1 = Math.min(n, Math.ceil((Math.max(az, bz) + R) / cell));
      for (let iz = z0; iz <= z1; iz++) {
        for (let ix = x0; ix <= x1; ix++) {
          const px = ix * cell, pz = iz * cell;
          const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
          const d = dhypot(px - ax - dx * t, pz - az - dz * t);
          const k = iz * V + ix;
          if (d < best[k]) { best[k] = d; tgt[k] = Y[i] + (Y[i + 1] - Y[i]) * t; }
        }
      }
    }
  };
  stamp(valley2, valleyY, vp.tunnels);
  if (access2) stamp(access2, accessY, ap.tunnels);
  for (let k = 0; k < V * V; k++) {
    const d = best[k];
    if (d >= R) continue;
    const w = 1 - sm(BED, R, d);
    const dh = (tgt[k] - H[k]) * w;
    H[k] = Math.max(0, H[k] + Math.min(CUT, Math.max(-CUT, dh))); // never more than CUT of cut / fill
    if (d < BED + 4) mask[k] = 1;
  }
  const z3 = (P, Y) => P.map((p, i) => [p[0], p[1], Y[i]]);
  // tunnels: {path: 'valley' | 'access', i0, i1 (portal point indices), len (m)}
  const tunnels = [...vp.tunnels.map((t) => ({ path: 'valley', ...t })), ...(ap ? ap.tunnels.map((t) => ({ path: 'access', ...t })) : [])];
  return { valley: z3(valley2, valleyY), access: access2 ? z3(access2, accessY) : null, junction: access2 ? access2.junction : -1, hairpins, mask, tunnels };
}
