// Deterministic heightmap generation for the maps (pure functions, Node-compatible).
// Output: Float32Array of (n+1)^2 heights, row-major: index = iz * (n + 1) + ix.
// y = 0 is the (primary) village floor; all heights are >= 0 and the village area is flat and lowest.
// Maps with several base areas (map.homes) get a flat terrace at each secondary village (its local low).
//
// Maps are *designed*, not random: each map is a list of large landforms (see DESIGNS below):
//  - ridge : a crest polyline [[x, z, crestHeight], ...]; the ground falls away from the crest following a
//            slope profile (rise/run as a function of horizontal distance from the crest, integrated), so the
//            difficulty zoning is explicit: steep near crests, gentler further down (concave, like real
//            mountains). A second profile can be used on one compass side (e.g. steep shady faces).
//  - ridges/peaks are merged with a smooth max (rounded valley floors, no creases).
//  - carve : a groove along a polyline [[x, z, depth, halfWidth], ...] (combes, side valleys, couloirs).
//            Depth must decrease downhill so the groove floor keeps descending.
//  - bench : flattens the ground towards a gently tilted plane inside a soft ellipse (plateaus, shelves).
//  - rocks : rock bands / cliffs (see applyRocks): a contour of the macro surface turned into a rocky step much
//            steeper than 100 %, with optional gaps (couloirs). They also produce the rock mask (generateHeights().rock).
// Then: low-frequency domain warp (organic outlines), detail noise whose amplitude grows with the local
// slope (smooth meadows, rougher steep ground), a few craggy accents on very steep ground, the rock bands, the
// village flats and a pit-filling pass (every point can be skied down to the map edge or a village without climbing).
// Tools: node tools/terrain-stats.mjs, node tools/terrain-preview.mjs (PNG previews in tools/previews/).
import { createSimplex, fbm, ridged, smoothstep as sm, clamp } from '../core/rng.js';
import { getHomes } from '../config/maps.js';
import { generateProceduralHeights } from './procgen.js';
import { buildRoads } from './roads.js';
import { glacierMask } from './glaciers.js';

/**
 * Radii (m) around every base area (getHomes(map)): exactly flat inside VILLAGE_FLAT, blends to natural terrain
 * by VILLAGE_BLEND. The primary village (map.home) is flat at y = 0 (lowest point of the map); secondary
 * villages are flat at the lowest natural ground inside their flat disk (a terrace in their own valley).
 */
export const VILLAGE_FLAT = 48;
export const VILLAGE_BLEND = 135;
/** rock bands fade out before this distance (m) from every base area: villages and their surroundings stay rock-free */
export const ROCK_HOME_CLEAR = 270;

/** number of cells per side and actual cell size for a map */
export function gridFor(map) {
  // real-terrain maps: map.meshDetail x finer than the DEM samples (map.cell), see procgen.generateProceduralHeights
  const n = Math.max(8, Math.round(map.size / map.cell)) * (map.meshDetail || 1);
  return { n, cell: map.size / n };
}

/**
 * Build G(t) = integral of a piecewise-linear slope curve from 0 to t.
 * @param {number[][]} knots [[t, slope], ...] increasing t; slope is held constant outside the range.
 */
function makeProfile(knots) {
  const tMax = knots[knots.length - 1][0];
  const table = new Float32Array(Math.ceil(tMax) + 2);
  const slopeAt = (t) => {
    if (t <= knots[0][0]) return knots[0][1];
    for (let i = 1; i < knots.length; i++) {
      if (t <= knots[i][0]) {
        const [t0, s0] = knots[i - 1], [t1, s1] = knots[i];
        return s0 + ((s1 - s0) * (t - t0)) / (t1 - t0);
      }
    }
    return knots[knots.length - 1][1];
  };
  for (let i = 1; i < table.length; i++) table[i] = table[i - 1] + slopeAt(i - 0.5);
  const last = table.length - 1;
  const endSlope = knots[knots.length - 1][1];
  return (t) => {
    if (t <= 0) return 0;
    if (t >= last) return table[last] + (t - last) * endSlope;
    const i = Math.floor(t);
    return table[i] + (table[i + 1] - table[i]) * (t - i);
  };
}

/** polynomial smooth max (k = blend width in meters) */
function smax(a, b, k) {
  const h = clamp(0.5 + (0.5 * (a - b)) / k, 0, 1);
  return b + (a - b) * h + k * h * (1 - h);
}

/** split a polyline [[x, z, v0, v1?], ...] into segments (a single point = a degenerate segment) */
function segments(pts) {
  if (pts.length === 1) return [{ ax: pts[0][0], az: pts[0][1], dx: 0, dz: 0, l2: 0, a: pts[0], b: pts[0] }];
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    out.push({ ax: a[0], az: a[1], dx, dz, l2: dx * dx + dz * dz, a, b });
  }
  return out;
}

/** project (x,z) on a segment; writes d, t, ux, uz (unit vector segment -> sample) into _np */
function project(g, x, z) {
  const t = g.l2 > 0 ? clamp(((x - g.ax) * g.dx + (z - g.az) * g.dz) / g.l2, 0, 1) : 0;
  const px = g.ax + g.dx * t, pz = g.az + g.dz * t;
  const d = Math.hypot(x - px, z - pz);
  _np.d = d; _np.t = t;
  _np.ux = d > 1e-6 ? (x - px) / d : 0;
  _np.uz = d > 1e-6 ? (z - pz) / d : 0;
  return _np;
}

const _np = { d: 0, t: 0, ux: 0, uz: 0 };

/**
 * Distance field of a polyline: minimum distance, plus the polyline value (index 2) blended over the nearest
 * segments with weights exp(-(d_i - d_min) / tau), tau growing with distance — continuous at bends, and a
 * far, higher/lower segment can never override the nearest one. Results in _pl.
 */
function polyField(segs, x, z) {
  let dmin = Infinity, best = 0;
  for (let i = 0; i < segs.length; i++) {
    const np = project(segs[i], x, z);
    _vd[i] = np.d; _vt[i] = np.t;
    if (np.d < dmin) { dmin = np.d; best = i; _pl.ux = np.ux; _pl.uz = np.uz; }
  }
  const tau = 20 + 0.25 * dmin;
  let fw = 0, fs = 0;
  for (let i = 0; i < segs.length; i++) {
    const w = Math.exp(-(_vd[i] - dmin) / tau);
    if (w < 1e-4) continue;
    const g = segs[i];
    fs += w * (g.a[2] + (g.b[2] - g.a[2]) * _vt[i]);
    fw += w;
  }
  _pl.d = dmin; _pl.v = fs / fw; _pl.best = best; _pl.t = _vt[best];
  return _pl;
}
const _pl = { d: 0, v: 0, best: 0, t: 0, ux: 0, uz: 0 };
const _vd = new Float64Array(64), _vt = new Float64Array(64);

/**
 * Compile a design into a raw macro height function (x, z) -> h (not yet calibrated to the village).
 * Each ridge segment is its own surface (crest height - profile(distance)); all are merged by smooth max,
 * so polyline bends make rounded bowls instead of creases.
 */
function compile(design, scale, vz = scale) {
  // horizontal coordinates / distances are scaled by `scale`, heights by `vz` (uniform 3D scaling by default:
  // slopes, hence the difficulty zoning, are unchanged); profile slopes are rescaled by vz / scale.
  const S = (v) => v * scale;
  const Z = (v) => v * vz;
  const ks = vz / scale;
  const prof = (knots) => makeProfile(knots.map(([d, s]) => [S(d), s * ks]));
  const ridges = design.ridges.map((r) => ({
    pts: r.pts.map((p) => [S(p[0]), S(p[1]), Z(p[2])]),
    rel: !!r.rel, // crest heights are relative to the valley surface below them
    segs: null,
    P: prof(r.prof),
    alt: r.alt ? { dx: r.alt.dir[0], dz: r.alt.dir[1], spread: r.alt.spread ?? 0.6, P: prof(r.alt.prof) } : null,
    k: S(r.k ?? design.k ?? 40),
  }));
  const valleys = (design.valleys || []).map((r) => ({
    segs: segments(r.pts.map((p) => [S(p[0]), S(p[1]), Z(p[2])])),
    P: prof(r.prof),
    alt: r.alt ? { dx: r.alt.dir[0], dz: r.alt.dir[1], spread: r.alt.spread ?? 0.6, P: prof(r.alt.prof) } : null,
    head: r.head ? prof(r.head) : null, // cirque wall beyond the upper end
    k: S(r.k ?? design.kv ?? 50),
  }));
  const carves = (design.carves || []).map((c) => ({ segs: segments(c.pts.map((p) => [S(p[0]), S(p[1]), Z(p[2]), S(p[3])])), pow: c.pow ?? 1 }));
  const benches = (design.benches || []).map((b) => ({
    ...b, x: S(b.x), z: S(b.z), rx: S(b.rx), rz: S(b.rz), edge: S(b.edge ?? 80), rot: b.rot || 0,
    dl: Z(b.dl || 0), tilt: b.tilt ? [b.tilt[0] * ks, b.tilt[1] * ks] : null,
  }));
  for (const r of ridges) r.segs = segments(r.pts);
  const valleyAt = (x, z) => {
    // valleys: floor height + rising lateral profile of the distance to the thalweg. The floor height is a
    // distance-weighted blend of the nearest segments (continuous at bends). Valleys merge with smooth min.
    let hv = 1e5;
    for (const r of valleys) {
      const segs = r.segs;
      const pf = polyField(segs, x, z);
      const dmin = pf.d;
      let rise = r.P(dmin);
      if (r.alt) {
        const w = sm(-r.alt.spread, r.alt.spread, pf.ux * r.alt.dx + pf.uz * r.alt.dz);
        if (w > 0) rise += (r.alt.P(dmin) - rise) * w;
      }
      const g = segs[pf.best];
      if (r.head && pf.best === segs.length - 1 && pf.t >= 1) {
        const wh = sm(0, 0.7, (pf.ux * g.dx + pf.uz * g.dz) / Math.sqrt(g.l2));
        if (wh > 0) rise += (r.head(dmin) - rise) * wh;
      }
      const v = pf.v + rise;
      hv = hv > 9e4 ? v : -smax(-hv, -v, r.k);
    }
    // ridges / peaks: crest height - falling profile, merged with smooth max (and over the valleys)
    return hv;
  };
  const ridgeAt = (x, z, h, onlyAbs) => {
    for (const r of ridges) {
      if (onlyAbs && r.rel) continue;
      const pf = polyField(r.segs, x, z);
      let drop = r.P(pf.d);
      if (r.alt) {
        const w = sm(-r.alt.spread, r.alt.spread, pf.ux * r.alt.dx + pf.uz * r.alt.dz);
        if (w > 0) drop += (r.alt.P(pf.d) - drop) * w;
      }
      const v = pf.v - drop;
      h = h < -9e4 ? v : smax(h, v, r.k);
    }
    return h;
  };
  // relative ridges (spurs, shoulders, knolls): crest heights are offsets above the valleys + absolute ridges
  const base = (x, z) => ridgeAt(x, z, valleys.length ? valleyAt(x, z) : -1e5, true);
  const relOff = ridges.filter((r) => r.rel).map((r) => r.pts.map((p) => base(p[0], p[1])));
  ridges.filter((r) => r.rel).forEach((r, i) => r.pts.forEach((p, j) => { p[2] += relOff[i][j]; }));
  const landforms = (x, z) => {
    let h = ridgeAt(x, z, valleys.length ? valleyAt(x, z) : -1e5, false);
    for (const c of carves) {
      let cut = 0;
      for (const g of c.segs) {
        const np = project(g, x, z);
        const w = g.a[3] + (g.b[3] - g.a[3]) * np.t;
        if (np.d >= w) continue;
        const q = 0.5 + 0.5 * Math.cos(Math.PI * (np.d / w));
        const v = (g.a[2] + (g.b[2] - g.a[2]) * np.t) * Math.pow(q, c.pow);
        if (v > cut) cut = v;
      }
      h -= cut;
    }
    return h;
  };
  // bench level: the landform height at its centre + dl, tilted by `tilt` (rise/run along x and z)
  for (const b of benches) b.level = landforms(b.x, b.z) + (b.dl || 0);
  return (x, z) => {
    let h = landforms(x, z);
    for (const b of benches) {
      const cs = Math.cos(b.rot), sn = Math.sin(b.rot);
      const lx = (x - b.x) * cs + (z - b.z) * sn, lz = -(x - b.x) * sn + (z - b.z) * cs;
      const e = Math.hypot(lx / b.rx, lz / b.rz); // 1 at the ellipse border
      const m = 1 - sm(1, 1 + b.edge / Math.min(b.rx, b.rz), e);
      if (m <= 0) continue;
      const level = b.level + (b.tilt ? b.tilt[0] * (x - b.x) + b.tilt[1] * (z - b.z) : 0);
      h += (level + (h - level) * (b.keep ?? 0.15) - h) * m * (b.strength ?? 1);
    }
    return h;
  };
}

// ------------------------------------------------------------------ rock bands
/** bilinear sampler over a vertex grid */
function gridSampler(H, n, cell) {
  const V = n + 1;
  return (x, z) => {
    let fx = clamp(x / cell, 0, n - 1e-6), fz = clamp(z / cell, 0, n - 1e-6);
    const ix = fx | 0, iz = fz | 0;
    fx -= ix; fz -= iz;
    const i = iz * V + ix;
    return (H[i] * (1 - fx) + H[i + 1] * fx) * (1 - fz) + (H[i + V] * (1 - fx) + H[i + V + 1] * fx) * fz;
  };
}

/**
 * Trace a band along a contour of the (smooth) surface `at`, centred on (x, z), `len` m long, climbing `slant` m
 * per m on one side (diagonal bands). Returns polyline arrays: x, z, uphill unit normal (nx, nz) and the
 * along-band distance s from the centre.
 */
function traceBand(at, r, size) {
  const step = 4, e = 6;
  const grad = (x, z) => { _gr[0] = (at(x + e, z) - at(x - e, z)) / (2 * e); _gr[1] = (at(x, z + e) - at(x, z - e)) / (2 * e); return _gr; };
  if (r.pts) return explicitBand(r.pts, grad, step);
  const h0 = at(r.x, r.z);
  const m = Math.ceil(r.len / 2 / step);
  const sides = [[], []];
  for (let k = 0; k < 2; k++) {
    const dir = k === 0 ? 1 : -1;
    let x = r.x, z = r.z, target = h0;
    for (let j = 0; j < m; j++) {
      let g = grad(x, z);
      let gl = Math.hypot(g[0], g[1]);
      if (gl < 1e-3) break;
      x += (-g[1] / gl) * dir * step; z += (g[0] / gl) * dir * step;
      target += r.slant * step * dir;
      for (let it = 0; it < 3; it++) { // pull back onto the contour (Newton along the gradient, clamped)
        g = grad(x, z);
        const g2 = g[0] * g[0] + g[1] * g[1];
        if (g2 < 1e-6) break;
        let c = (target - at(x, z)) / g2;
        const mv = Math.abs(c) * Math.sqrt(g2);
        if (mv > step) c *= step / mv;
        x += g[0] * c; z += g[1] * c;
      }
      if (x < 0 || z < 0 || x > size || z > size) break;
      sides[k].push([x, z]);
    }
  }
  const pts = [...sides[1].reverse(), [r.x, r.z], ...sides[0]];
  const c0 = sides[1].length;
  const N = pts.length;
  const out = { x: new Float64Array(N), z: new Float64Array(N), nx: new Float64Array(N), nz: new Float64Array(N), s: new Float64Array(N), n: N };
  let acc = 0;
  for (let i = 0; i < N; i++) {
    out.x[i] = pts[i][0]; out.z[i] = pts[i][1];
    if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    out.s[i] = acc;
    const g = grad(pts[i][0], pts[i][1]);
    const gl = Math.hypot(g[0], g[1]) || 1;
    out.nx[i] = g[0] / gl; out.nz[i] = g[1] / gl;
  }
  const sc = out.s[c0];
  for (let i = 0; i < N; i++) out.s[i] -= sc;
  return out;
}
const _gr = [0, 0];

/**
 * Band along an explicit polyline (e.g. a riegel crossing a combe floor, where a contour would fold into a U):
 * resampled every `step` m; normals perpendicular to the line, all oriented toward the uphill side on average.
 */
function explicitBand(pts, grad, step) {
  const xs = [], zs = [];
  for (let k = 0; k < pts.length - 1; k++) {
    const [ax, az] = pts[k], [bx, bz] = pts[k + 1];
    const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let j = 0; j < m; j++) { xs.push(ax + ((bx - ax) * j) / m); zs.push(az + ((bz - az) * j) / m); }
  }
  xs.push(pts[pts.length - 1][0]); zs.push(pts[pts.length - 1][1]);
  const N = xs.length;
  const out = { x: Float64Array.from(xs), z: Float64Array.from(zs), nx: new Float64Array(N), nz: new Float64Array(N), s: new Float64Array(N), n: N };
  let up = 0;
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - 1), b = Math.min(N - 1, i + 1);
    const tx = xs[b] - xs[a], tz = zs[b] - zs[a], tl = Math.hypot(tx, tz) || 1;
    out.nx[i] = -tz / tl; out.nz[i] = tx / tl;
    const g = grad(xs[i], zs[i]);
    up += g[0] * out.nx[i] + g[1] * out.nz[i];
    if (i > 0) out.s[i] = out.s[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  }
  const flip = up < 0 ? -1 : 1, mid = out.s[N - 1] / 2;
  for (let i = 0; i < N; i++) { out.nx[i] *= flip; out.nz[i] *= flip; out.s[i] -= mid; }
  return out;
}

/**
 * Rock bands / cliffs. Each design rock `{x, z, len, h, w?, L?, gaps?, slant?}` (meters, design coordinates):
 * a contour traced from (x, z) over `len` m becomes a rocky step `h` m tall (or `{pts: [[x, z], ...], h, ...}`
 * for an explicit line, e.g. a riegel across a combe floor; `{crag: true, ...}` = outcrop patch, see applyCrag). The face (half-width `w`, default
 * h/3 clamped 7..20) is far steeper than 100 %; the step is compensated by a gentler ledge above and apron below
 * over `L` m (default 2.6 h, 50..110 m: a bench above, an apron below), so the ground away from the band keeps its height. `gaps: [[s, halfWidth], ...]`
 * (s = along-band distance from the centre, + = one end) leave couloirs where the slope is untouched (pistes go
 * through). Height and outline are jittered by noise; the amplitude fades at both ends and near every village.
 * Writes the heights into `out` and the face mask (0..1) into `mask`.
 */
function applyRocks(out, mask, smooth, n, cell, map, rocks, scale, noise, vz = scale) {
  rockDebug.paths = [];
  if (!rocks || !rocks.length) return;
  const V = n + 1;
  const at = gridSampler(smooth, n, cell);
  const homes = getHomes(map);
  const homeFade = (x, z) => {
    let dh = Infinity;
    for (const hm of homes) dh = Math.min(dh, Math.hypot(x - hm.x, z - hm.z));
    return sm(ROCK_HOME_CLEAR, ROCK_HOME_CLEAR + 70, dh);
  };
  const S1 = (u) => sm(-1, 1, u) - 0.5;
  rocks.forEach((r0, bi) => {
    if (r0.crag) { applyCrag(out, mask, smooth, n, cell, { ...r0, h: r0.h * vz }, bi, scale, noise, homeFade); return; }
    const h = r0.h * vz;
    const r = {
      x: r0.x * scale, z: r0.z * scale, len: r0.len * scale, slant: r0.slant || 0,
      pts: r0.pts ? r0.pts.map(([x, z]) => [x * scale, z * scale]) : null,
      w: r0.w != null ? r0.w * scale : clamp(h / 2.4, 8, 24) * Math.min(scale, vz),
    };
    const L = r0.L != null ? r0.L * scale : clamp(h * 2.6, 50, 110) * Math.min(scale, vz);
    const gaps = (r0.gaps || []).map(([s, hw]) => [s * scale, hw * scale]);
    const P = traceBand(at, r, map.size);
    rockDebug.paths.push({ x: Array.from(P.x), z: Array.from(P.z), s: Array.from(P.s) });
    if (P.n < 2) return;
    const s0 = P.s[0], s1 = P.s[P.n - 1];
    const taper = Math.max(40 * scale, Math.min((s1 - s0) * 0.3, h * 2.2));
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < P.n; i++) {
      x0 = Math.min(x0, P.x[i]); x1 = Math.max(x1, P.x[i]); z0 = Math.min(z0, P.z[i]); z1 = Math.max(z1, P.z[i]);
    }
    const pad = L + 2 * cell;
    // chunks of 8 segments with a bounding circle: cheap culling of the nearest-segment search
    const chunks = [];
    for (let k0 = 0; k0 < P.n - 1; k0 += 8) {
      const k1 = Math.min(P.n - 1, k0 + 8);
      let cx = 0, cz = 0, rad = 0;
      for (let j = k0; j <= k1; j++) { cx += P.x[j]; cz += P.z[j]; }
      cx /= k1 - k0 + 1; cz /= k1 - k0 + 1;
      for (let j = k0; j <= k1; j++) rad = Math.max(rad, Math.hypot(P.x[j] - cx, P.z[j] - cz));
      chunks.push(k0, k1, cx, cz, rad);
    }
    const ix0 = Math.max(0, Math.floor((x0 - pad) / cell)), ix1 = Math.min(n, Math.ceil((x1 + pad) / cell));
    const iz0 = Math.max(0, Math.floor((z0 - pad) / cell)), iz1 = Math.min(n, Math.ceil((z1 + pad) / cell));
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = ix * cell, z = iz * cell;
        // nearest point of the band polyline
        let d2 = pad * pad, bk = -1, bt = 0;
        for (let c = 0; c < chunks.length; c += 5) {
          const lb = Math.hypot(x - chunks[c + 2], z - chunks[c + 3]) - chunks[c + 4];
          if (lb > 0 && lb * lb > d2) continue;
          for (let k = chunks[c]; k < chunks[c + 1]; k++) {
            const dx = P.x[k + 1] - P.x[k], dz = P.z[k + 1] - P.z[k];
            const l2 = dx * dx + dz * dz || 1e-9;
            const t = clamp(((x - P.x[k]) * dx + (z - P.z[k]) * dz) / l2, 0, 1);
            const ex = x - P.x[k] - dx * t, ez = z - P.z[k] - dz * t;
            const q = ex * ex + ez * ez;
            if (q < d2) { d2 = q; bk = k; bt = t; }
          }
        }
        if (bk < 0) continue;
        const dist = Math.sqrt(d2);
        const s = P.s[bk] + (P.s[bk + 1] - P.s[bk]) * bt;
        // amplitude along the band: end tapers, couloirs, villages, noise
        let amp = sm(s0, s0 + taper, s) * (1 - sm(s1 - taper, s1, s));
        for (const [gs, ghw] of gaps) amp *= sm(ghw, ghw + 22 * scale, Math.abs(s - gs));
        if (amp <= 0) continue;
        amp *= homeFade(x, z);
        if (amp <= 0) continue;
        amp *= 0.78 + 0.32 * noise(s * 0.012 + bi * 17.3, 3.7 + bi);
        // signed distance (+ = uphill side), face line wobbling along the band
        const px = P.x[bk] + (P.x[bk + 1] - P.x[bk]) * bt, pz = P.z[bk] + (P.z[bk + 1] - P.z[bk]) * bt;
        const nx = P.nx[bk] + (P.nx[bk + 1] - P.nx[bk]) * bt, nz = P.nz[bk] + (P.nz[bk + 1] - P.nz[bk]) * bt;
        const side = (x - px) * nx + (z - pz) * nz >= 0 ? 1 : -1;
        const d0 = side * dist;
        const d = d0 + r.w * 0.6 * noise(s * 0.03 + 5.1, bi * 3.3 - 8); // ragged face line (face only)
        let off = h * amp * (S1(d / r.w) - S1(d0 / L));
        // knobbly face (low-poly strata / buttresses)
        const face = 1 - sm(r.w * 0.9, r.w * 1.7, Math.abs(d));
        off += face * amp * h * 0.07 * noise(x * 0.06 + bi, z * 0.06 - bi);
        const i = iz * V + ix;
        out[i] += off;
        const mk = face * sm(0.15, 0.55, amp);
        if (mk > mask[i]) mask[i] = mk;
      }
    }
  });
}

/**
 * Crag patch `{crag: true, x, z, rx, rz, rot?, h}`: rock outcrops (below summits, on steep faces) inside a soft
 * ellipse: ridged-noise buttresses and gullies `h` m high on the steep ground only (macro slope > ~45 %), and a
 * patchy rock mask (only the steep parts end up as rock, see Terrain._computeRock).
 */
function applyCrag(out, mask, smooth, n, cell, r, bi, scale, noise, homeFade) {
  const V = n + 1;
  const cx = r.x * scale, cz = r.z * scale, rx = r.rx * scale, rz = r.rz * scale;
  const cs = Math.cos(r.rot || 0), sn = Math.sin(r.rot || 0);
  const ext = Math.max(rx, rz) + cell;
  const ix0 = Math.max(0, Math.floor((cx - ext) / cell)), ix1 = Math.min(n, Math.ceil((cx + ext) / cell));
  const iz0 = Math.max(0, Math.floor((cz - ext) / cell)), iz1 = Math.min(n, Math.ceil((cz + ext) / cell));
  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const x = ix * cell, z = iz * cell;
      const lx = (x - cx) * cs + (z - cz) * sn, lz = -(x - cx) * sn + (z - cz) * cs;
      const e = Math.hypot(lx / rx, lz / rz);
      if (e >= 1) continue;
      const i = iz * V + ix;
      // only the steep ground of the patch gets crags (flat summits, cols and benches stay smooth)
      const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i, zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
      const ms = Math.hypot((smooth[xp] - smooth[xm]) / ((xp - xm) * cell), (smooth[zp] - smooth[zm]) / (((zp - zm) / V) * cell));
      const wgt = (1 - sm(0.55, 1, e)) * sm(0.3, 0.65, ms) * homeFade(x, z);
      if (wgt <= 0) continue;
      out[i] += wgt * r.h * (ridged(noise, x * 0.021 + bi * 7.1, z * 0.021 - bi * 3.7, 3) - 0.42);
      const patch = sm(-0.35, 0.1, noise(x * 0.011 + bi * 13.7, z * 0.011 + 2.2));
      const mk = wgt * patch;
      if (mk > mask[i]) mask[i] = mk;
    }
  }
}

/** dev tools only: traced band polylines of the last generateHeights() call */
export const rockDebug = { paths: [] };

// ------------------------------------------------------------------ designs
// Coordinates in meters for the nominal design size (`size`); scaled if map.size differs.
// x grows east, z grows south (the village is at the south, the camera starts looking north).

/**
 * Le Petit Bois — a rounded wooded hill, the Tête du Bois, skiable on both sides. Front (south): an amphitheatre
 * of three combes with broad green meadows above the village, blue combes, a red/black summit. Back (north): the
 * Combe de l'Envers, a shady bowl between two arms, reachable over the top, whose flat bottom (~100 m above the
 * village) is the start of a lift back up. The flanks of the arms (west and east) give side slopes.
 */
function designHill() {
  // south face: steep-ish top (red/black), long concave blue then green apron down to the village
  const main = [[0, 0.03], [25, 0.46], [70, 0.55], [150, 0.48], [250, 0.4], [360, 0.31], [470, 0.22], [580, 0.12], [680, 0.06], [800, 0.03]];
  // north face (Combe de l'Envers): red top, blue middle, flat bowl bottom
  const back = [[0, 0.03], [20, 0.45], [60, 0.6], [140, 0.48], [240, 0.32], [330, 0.16], [420, 0.06], [600, 0.03]];
  // spurs / arms / edge hills (relative to the surface below): rounded crests, flanks merge into the combes
  const spur = [[0, 0.02], [25, 0.25], [80, 0.36], [160, 0.4], [240, 0.7], [330, 1.2]];
  return {
    size: 1500, k: 50,
    ridges: [
      // main crest arc, summit dome "Tête du Bois"
      { pts: [[300, 780, 180], [520, 645, 228], [750, 585, 256], [980, 645, 228], [1200, 780, 180]], prof: main, alt: { dir: [0, -1], prof: back, spread: 0.55 } },
      { pts: [[750, 575, 266]], prof: [[0, 0.04], [14, 0.4], [40, 0.66], [90, 0.58], [160, 0.5], [260, 0.8]] },
      // west and east hills along the map edges (close the amphitheatre; outer flanks to the map edges)
      { pts: [[300, 780, 30], [150, 900, 40], [70, 1100, 40], [60, 1350, 30], [60, 1540, 20]], prof: spur, rel: true },
      { pts: [[1200, 780, 30], [1350, 900, 40], [1430, 1100, 40], [1440, 1350, 30], [1440, 1540, 20]], prof: spur, rel: true },
      // spurs splitting the amphitheatre into three combes (west combe, central bowl, east combe)
      { pts: [[620, 640, 10], [540, 860, 28], [500, 1060, 20], [490, 1150, 4]], prof: spur, rel: true },
      { pts: [[890, 640, 10], [960, 860, 26], [1000, 1060, 18], [1010, 1150, 4]], prof: spur, rel: true },
      // north-west and north-east arms framing the Combe de l'Envers (back side)
      { pts: [[540, 640, 8], [420, 430, 30], [360, 200, 32], [340, -40, 25]], prof: spur, rel: true },
      { pts: [[960, 640, 8], [1080, 430, 30], [1140, 200, 32], [1160, -40, 25]], prof: spur, rel: true },
    ],
    carves: [],
    benches: [],
    // small rock steps: an outcrop at the east end of the summit's south face, a step across the west hills' red
    // flank (couloir in the middle), a short band on the shady side of the north-east arm
    rocks: [
      { x: 880, z: 680, len: 150, h: 24 },
      { x: 200, z: 960, len: 300, h: 24, gaps: [[10, 24]] },
      { x: 1050, z: 400, len: 200, h: 22 },
    ],
  };
}

/**
 * Val Mélèze — two parallel valleys. The main valley (north-south, village at its mouth): gentle sunny east flank
 * with broad shoulders, steep shady west face (couloirs, rock bands), a cirque at its head under the Pointe de
 * Mélèze. Over the Col d'Or at the north-east of the cirque (and over the Crête d'Or that divides the valleys), a
 * second slope: the Combe d'Or, a smaller valley that drains south to the hamlet of Les Chalets d'Or.
 */
function designValley() {
  // main valley, lateral profiles (rise/run vs distance from the axis)
  // west flank (faces east, shady): short blue foot, red, then a long black face; rocky crest near the edge
  const west = [[0, 0.02], [80, 0.04], [160, 0.2], [260, 0.4], [380, 0.56], [500, 0.72], [600, 0.78], [640, 0.4], [670, 0.0], [700, -0.4]];
  // east flank (faces west, sunny): green foot, long blue slopes and shoulders, red near the crest
  const east = [[0, 0.02], [80, 0.05], [180, 0.18], [300, 0.27], [420, 0.22], [520, 0.3], [620, 0.42], [720, 0.5]];
  // cirque at the valley head (back wall then the far side falls to the north edge)
  const head = [[0, 0.03], [70, 0.12], [160, 0.38], [260, 0.65], [360, 0.8], [420, 0.6], [460, 0.1], [520, -0.4]];
  // Combe d'Or: west side (faces east, under the Crête d'Or), east side (faces west, to the map edge), head (col)
  const combeW = [[0, 0.02], [80, 0.05], [170, 0.22], [270, 0.38], [370, 0.5], [450, 0.55]];
  const combeE = [[0, 0.02], [60, 0.06], [140, 0.25], [220, 0.45], [300, 0.6]];
  const combeHead = [[0, 0.03], [60, 0.15], [150, 0.38], [250, 0.5]];
  // Crête d'Or (divide): rounded crest, red flanks; steep tail so it only shapes the divide
  const arete = [[0, 0.03], [25, 0.28], [70, 0.45], [140, 0.5], [220, 0.8], [320, 1.4]];
  const knoll = [[0, 0.0], [60, 0.06], [130, 0.22], [210, 0.32], [300, 0.45]];
  return {
    size: 2100, k: 55, kv: 60,
    valleys: [
      // main valley: village at the mouth (south), floor rising north to the cirque
      { pts: [[800, 2160, -6], [820, 1950, 0], [850, 1700, 22], [890, 1400, 55], [930, 1100, 100], [960, 850, 152], [985, 700, 190]], prof: east, alt: { dir: [-1, 0], prof: west, spread: 0.35 }, head },
      // Combe d'Or: head under the Col d'Or (north), drains south past the hamlet to the south edge
      { pts: [[1680, 560, 262], [1730, 800, 225], [1770, 1100, 190], [1795, 1400, 162], [1805, 1700, 142], [1805, 1830, 135], [1795, 2160, 112]], prof: combeW, alt: { dir: [1, 0], prof: combeE, spread: 0.4 }, head: combeHead, k: 50 },
    ],
    ridges: [
      // Crête d'Or between the two valleys, from the Col d'Or shoulder down to the south
      { pts: [[1400, 760, 335], [1440, 1100, 300], [1450, 1400, 245], [1440, 1700, 185], [1420, 2000, 140]], prof: arete },
      // spur splitting the lower sunny flank of the main valley
      { pts: [[1300, 1560, 20], [1160, 1640, 26], [1020, 1720, 16]], prof: knoll, rel: true },
      // sunny shoulder on the upper east flank: summit-restaurant site
      { pts: [[1230, 1000, 18], [1300, 960, 12]], prof: knoll, rel: true, k: 40 },
      // Pointe de Mélèze, a horn on the cirque rim
      { pts: [[480, 420, 560]], prof: [[0, 0.05], [12, 0.55], [40, 0.95], [90, 0.85], [140, 1.0], [260, 1.2]] },
    ],
    carves: [],
    benches: [],
    rocks: [
      // rock band across the shady west face, one couloir
      { x: 360, z: 1150, len: 620, h: 52, gaps: [[-90, 34]] },
      // band around the cirque head under the Pointe de Mélèze, a gap toward the valley axis
      { x: 820, z: 470, len: 420, h: 44, gaps: [[40, 34]] },
      // cliff wall on the east side of the Combe d'Or, one couloir
      { x: 2010, z: 900, len: 440, h: 40, gaps: [[30, 30]] },
      // small outcrops: east side of the Crête d'Or, high on the sunny flank
      { x: 1560, z: 1250, len: 200, h: 26 },
      { x: 1290, z: 1300, len: 180, h: 22 },
      // crags under the Pointe de Mélèze and along the rocky crest of the west face
      { crag: true, x: 500, z: 470, rx: 170, rz: 120, h: 14 },
      { crag: true, x: 170, z: 900, rx: 110, rz: 330, h: 12 },
    ],
  };
}

/**
 * Aiguille Blanche — big alpine massif skiable on three faces, one village at the foot of each:
 *  - south-west: the Grande Combe falls from the summit crest to La Chapelle (primary village, y = 0);
 *  - south-east: the Vallon, between the central spur and the east ridge, ends at Les Granges (~150 m);
 *  - north: the shady north face of the crest, with the Glacier de l'Envers shelf halfway, drops into the
 *    Envers valley where the high hamlet of L'Envers (~400 m) sits, with sunny beginner slopes on the north rim.
 * The summit crest (Aiguille needle ~1000 m) links the faces; the central spur carries a mid-mountain plateau
 * (gondola top, summit restaurant) between the two southern valleys.
 */
function designMassif() {
  // summit crest: only shapes the top (steep tail so the valleys and arêtes define the lower mountain)
  const crest = [[0, 0.05], [15, 0.7], [60, 0.85], [150, 0.75], [260, 0.75], [400, 0.9], [600, 1.2]];
  const crestN = [[0, 0.05], [15, 0.7], [60, 0.85], [150, 0.74], [260, 0.7], [400, 0.6], [560, 0.5], [640, 1.0]];
  const needle = [[0, 0.05], [10, 0.7], [35, 1.2], [80, 1.05], [150, 1.3], [230, 2.0]];
  // arêtes and spurs: rounded crest, red/black flanks, steep tails
  const arete = [[0, 0.03], [25, 0.3], [70, 0.55], [140, 0.62], [260, 0.7], [400, 1.1]];
  // central spur: broad flat-topped crest (plateau where the crest is level)
  const broad = [[0, 0.02], [90, 0.06], [170, 0.36], [280, 0.5], [420, 0.6], [560, 1.0]];
  // southern valleys: broad gently cambered floors, steeper walls; beyond the spurs the surface falls away (the
  // spurs' outer flanks then shape the ground toward the map edges)
  const floor = [[0, 0.02], [130, 0.04], [240, 0.17], [340, 0.33], [450, 0.5], [560, 0.66], [700, 0.8]];
  const floorOut = [[0, 0.02], [130, 0.04], [240, 0.17], [340, 0.33], [450, 0.48], [540, 0.52], [620, 0.2], [680, -0.3], [800, -0.6]];
  const cirque = [[0, 0.03], [80, 0.12], [180, 0.4], [300, 0.7], [420, 0.85]];
  // Envers valley: north face side (toward the crest) and sunny north rim (toward the map edge)
  const nface = [[0, 0.02], [80, 0.05], [170, 0.24], [270, 0.5], [380, 0.68], [480, 0.75], [600, 0.85]];
  const nrim = [[0, 0.02], [90, 0.05], [190, 0.2], [300, 0.3], [400, 0.34]];
  const outer = [[0, 0.03], [40, 0.18], [120, 0.28], [250, 0.32], [400, 0.36]];
  return {
    size: 2900, k: 70, kv: 70,
    valleys: [
      // Grande Combe: La Chapelle at its foot, floor rising north to a cirque under the crest
      { pts: [[860, 2960, -8], [900, 2650, 0], [950, 2350, 30], [1000, 2050, 92], [1050, 1750, 200], [1100, 1450, 330], [1140, 1200, 470], [1160, 1030, 560], [1170, 930, 615]], prof: floor, alt: { dir: [-1, 0], prof: floorOut, spread: 0.4 }, head: cirque },
      // Vallon: Les Granges at its mouth, floor rising north-west to the cirque under the crest east of the Aiguille
      { pts: [[2300, 2960, 120], [2160, 2450, 150], [2070, 2150, 192], [1990, 1850, 290], [1930, 1550, 400], [1890, 1260, 520], [1870, 1090, 590], [1860, 980, 640]], prof: floor, alt: { dir: [1, 0], prof: floorOut, spread: 0.4 }, head: cirque },
      // Envers valley (north): drains west to the map edge; L'Envers on its floor
      { pts: [[-40, 300, 420], [500, 275, 455], [1000, 265, 485], [1500, 265, 520], [2000, 275, 555], [2500, 285, 595], [2960, 300, 640]], prof: nface, alt: { dir: [0, -1], prof: nrim, spread: 0.5 } },
    ],
    ridges: [
      // summit crest (west-east), steeper on the north side; low west of the Aiguille (Col de l'Envers ~700 m:
      // red link between the Grande Combe and the north valley)
      { pts: [[-60, 860, 650], [300, 800, 680], [720, 770, 705], [1050, 748, 780], [1250, 740, 850], [1500, 720, 885], [1850, 740, 860], [2300, 780, 810], [2700, 850, 740], [2960, 950, 680]], prof: crest, alt: { dir: [0, -1], prof: crestN, spread: 0.5 } },
      // the Aiguille
      { pts: [[1500, 712, 945]], prof: needle },
      // west spur (long forested ridge) and outer west flank
      { pts: [[480, 800, 690], [560, 1100, 600], [570, 1450, 450], [560, 1800, 300], [540, 2200, 160], [520, 2960, 60]], prof: arete, alt: { dir: [-1, 0], prof: outer, spread: 0.45 } },
      // central spur with the mid-mountain plateau (level crest z 1350..1650)
      { pts: [[1503, 880, 760], [1505, 950, 700], [1510, 1150, 600], [1520, 1380, 560], [1530, 1650, 545], [1550, 1950, 420], [1570, 2250, 290], [1590, 2600, 200], [1600, 2960, 160]], prof: broad },
      // east ridge and outer east flank
      { pts: [[2380, 800, 790], [2470, 1150, 650], [2560, 1550, 500], [2630, 1950, 370], [2680, 2400, 260], [2700, 2960, 200]], prof: arete, alt: { dir: [1, 0], prof: outer, spread: 0.45 } },
    ],
    carves: [
      // couloirs on the south face of the Aiguille
      { pts: [[1420, 760, 18, 40], [1390, 870, 8, 34], [1370, 970, 0, 30]], pow: 1.4 },
      { pts: [[1590, 760, 18, 40], [1630, 870, 8, 34], [1650, 970, 0, 30]], pow: 1.4 },
    ],
    benches: [
      // Glacier de l'Envers: shelf halfway down the north face, under the Aiguille
      { x: 1500, z: 520, rx: 320, rz: 50, edge: 150, dl: 0, keep: 0.5, strength: 0.4 },
    ],
    rocks: [
      // band across the crest's south face (west part), two couloirs
      { x: 1050, z: 930, len: 440, h: 60, gaps: [[60, 36]] },
      // band across the crest's south face east of the Aiguille, one couloir
      { x: 2200, z: 1000, len: 520, h: 56, gaps: [[40, 36]] },
      // seracs above the Glacier de l'Envers, one passage
      { x: 1500, z: 610, len: 420, h: 40, gaps: [[90, 36]] },
      // band across the upper Grande Combe, couloir near the axis
      { pts: [[1000, 1330], [1130, 1290], [1260, 1330]], h: 44, gaps: [[0, 36]] },
      // cliff walls on the sides of the southern valleys
      { x: 800, z: 1550, len: 420, h: 50 },
      { x: 2330, z: 1450, len: 440, h: 50 },
      { x: 1720, z: 2000, len: 320, h: 42, gaps: [[20, 32]] },
      // crags: the Aiguille and the summit crest, its west and east ends
      { crag: true, x: 1500, z: 730, rx: 340, rz: 170, h: 16 },
      { crag: true, x: 250, z: 810, rx: 200, rz: 100, h: 12 },
      { crag: true, x: 2350, z: 810, rx: 240, rz: 110, h: 13 },
    ],
  };
}

/**
 * Les Trois Hameaux — three valleys around a central summit (the Roc des Trois), one village ("pied de pistes")
 * each: Saint-Ours low in the main south valley (primary, y = 0, ~150 m below the others), Le Villard on the
 * floor of the east valley (~150 m), Les Arolles, a high hamlet on the shelf of the hanging north-west valley
 * (~280 m). Crest arms divide the valleys: the Col du Villard (~250 m) links the main combe and the east
 * valley; the Balcon des Arolles (plateau edge, ~315 m) drops in long red/blue slopes to Saint-Ours. The Plan du
 * Roc, a high bowl under the summit (~415 m, summit restaurant), is the hub: blue descents from it reach all
 * three valleys. High rolling plateau (Plateau de la Lauze) behind the summit, north rims as back-country.
 */
function designHameaux() {
  // valley flanks: green floor, long blue slopes, red higher up (the crest arms add the steep tops)
  // (profiles level off then fall far from the axis, so the back-country beyond the rims stays below the summit)
  const vmain = [[0, 0.02], [90, 0.04], [190, 0.2], [300, 0.3], [450, 0.34], [800, 0.34], [950, 0.1], [1100, -0.2]];
  const vprof = [[0, 0.02], [80, 0.04], [170, 0.12], [280, 0.22], [400, 0.3], [550, 0.36], [650, 0.3], [800, 0.0]];
  const vsteep = [[0, 0.02], [60, 0.05], [130, 0.2], [210, 0.36], [300, 0.48], [420, 0.5], [520, 0.2], [600, -0.3]];
  const vhead = [[0, 0.03], [70, 0.1], [150, 0.3], [240, 0.55], [330, 0.7], [430, 0.6], [550, 0.1], [700, -0.3]];
  // crest arms: rounded crest, red/black near the top; steep tails so that far from their crest the arms
  // sink below the valley surfaces, which shape the lower slopes.
  const arm = [[0, 0.03], [25, 0.26], [60, 0.46], [130, 0.56], [220, 0.75], [320, 1.1], [450, 1.4]];
  const rim = [[0, 0.04], [20, 0.35], [60, 0.6], [140, 0.65], [260, 0.8], [400, 1.1]];
  const peak = [[0, 0.04], [12, 0.45], [40, 0.8], [90, 0.75], [160, 0.9], [300, 1.3]];
  return {
    size: 1920, k: 55, kv: 60,
    valleys: [
      // main valley (south): Saint-Ours at its foot, floor rising north-north-east to the high bowl
      { pts: [[600, 1990, -6], [620, 1760, 0], [660, 1540, 18], [740, 1300, 62], [830, 1080, 145], [900, 880, 230], [950, 720, 300]], prof: vmain, head: vhead },
      // east valley: Le Villard on its floor, the valley drains east to the map edge
      { pts: [[1990, 1360, 128], [1790, 1270, 150], [1600, 1200, 162], [1470, 1100, 185], [1360, 960, 240], [1250, 830, 310]], prof: vprof, alt: { dir: [0, -1], prof: vsteep, spread: 0.5 }, head: vhead },
      // north-west hanging valley: Les Arolles high on its floor, a steeper gorge below it to the west edge
      { pts: [[-20, 360, 200], [140, 410, 252], [300, 460, 283], [380, 475, 289], [540, 490, 310], [680, 480, 350], [770, 450, 395]], prof: vprof, alt: { dir: [0, -1], prof: vsteep, spread: 0.5 }, head: vhead },
    ],
    ridges: [
      // Roc des Trois, the central summit (short NE-SW crest)
      { pts: [[930, 440, 565], [985, 405, 575]], prof: peak },
      // south-east arm (main / east valleys) with the Col du Villard
      { pts: [[1000, 470, 470], [1110, 640, 390], [1210, 900, 300], [1270, 1130, 245], [1320, 1350, 225], [1360, 1650, 170], [1380, 1990, 110]], prof: arm },
      // south-west arm (main / north-west valleys): the Balcon des Arolles, edge of the hamlet's shelf
      { pts: [[900, 480, 470], [780, 570, 400], [600, 700, 345], [450, 800, 322], [260, 900, 320], [60, 1010, 285], [-40, 1070, 265]], prof: arm },
      // north arm (north-west / east valleys) across the Plateau de la Lauze
      { pts: [[980, 380, 470], [1000, 260, 440], [1060, 150, 415], [1150, 30, 460], [1180, -40, 470]], prof: arm },
      // north rim of the hanging valley
      { pts: [[1150, 30, 460], [800, 90, 460], [500, 80, 445], [200, 70, 420], [-40, 70, 390]], prof: rim, alt: { dir: [0, -1], prof: arm, spread: 0.5 } },
      // north rim of the east valley
      { pts: [[1150, 30, 460], [1450, 260, 470], [1720, 500, 430], [1990, 740, 390]], prof: rim, alt: { dir: [1, -1], prof: arm, spread: 0.5 } },
    ],
    carves: [],
    benches: [
      // Plan du Roc: high bowl under the summit (summit restaurant / lift top), reachable from the three valleys
      { x: 980, z: 620, rx: 90, rz: 60, edge: 110, dl: -4, keep: 0.4, strength: 0.85 },
    ],
    rocks: [
      // north rim above Les Arolles (well away from the hamlet), one couloir
      { x: 150, z: 190, len: 320, h: 50, gaps: [[40, 28]] },
      // rock pyramid on the north side of the Roc des Trois (Plan du Roc side stays open)
      { x: 860, z: 330, len: 300, h: 50 },
      // north wall of the east valley, one couloir
      { x: 1800, z: 860, len: 360, h: 50, gaps: [[-40, 30]] },
      // band across the western drop of the Balcon des Arolles toward Saint-Ours, two couloirs
      { x: 330, z: 1120, len: 360, h: 50, gaps: [[-60, 30], [90, 30]] },
      // back-country outcrop beyond the east rim
      { x: 1770, z: 300, len: 220, h: 40 },
      // crags: Roc des Trois (the Plan du Roc stays clear), north rim of the hanging valley, east back-country
      { crag: true, x: 960, z: 360, rx: 170, rz: 110, h: 12 },
      { crag: true, x: 560, z: 120, rx: 300, rz: 90, h: 12 },
      { crag: true, x: 1720, z: 380, rx: 200, rz: 170, h: 12 },
      { crag: true, x: 1780, z: 840, rx: 220, rz: 90, rot: 0.35, h: 12 },
    ],
  };
}

// designs receive the map definition (the real-terrain maps have their own path: src/world/procgen.js + dem.js)
const DESIGNS = { hill: designHill, valley: designValley, massif: designMassif, hameaux: designHameaux };
/** dev tools only: raw macro height function of a map design (no warp, no detail, not calibrated) */
export function _macroOf(map) {
  const design = (DESIGNS[map.terrain.shape] || designHill)(map);
  const scale = map.size / design.size;
  return compile(design, scale, map.terrain.vscale ?? scale);
}

/**
 * Generate the heightmap of a map definition.
 * @returns {{heights: Float32Array, n: number, cell: number, maxHeight: number, rock: Float32Array}}
 *   rock = rock-band face mask per vertex (0..1); Terrain combines it with the local slope (rockAt / isRock).
 */
export function generateHeights(map) {
  // real-terrain maps (resolved by procgen.resolveMap): a Copernicus DEM crop, bases placed on it
  if (map.dem && map.proc) return generateProceduralHeights(map);
  const { n, cell } = gridFor(map);
  const V = n + 1;
  const noise = createSimplex(map.seed);
  const T = map.terrain;
  const design = (DESIGNS[T.shape] || designHill)(map);
  const scale = map.size / design.size;
  const vz = T.vscale ?? scale; // vertical scale of the design (default: uniform with the horizontal one)
  const macro = compile(design, scale, vz);
  const warp = (T.warp ?? 36) * scale;
  const wf = 0.0016 / scale; // warp frequency (~620 m wavelength): bends outlines without squeezing slopes much
  const rough = T.roughness ?? 0.4;
  const crag = T.cliffs ?? 0;

  // 1. macro landforms (domain-warped), shifted so the natural ground at the village is 0; anything
  //    lower (beyond the village) becomes a flat valley floor.
  const macroAt = (x, z) => macro(
    x + warp * noise(x * wf + 11.3, z * wf - 4.1),
    z + warp * noise(x * wf - 7.7, z * wf + 21.9));
  const offset = macroAt(map.home.x, map.home.z);
  const heights = new Float32Array(V * V);
  for (let iz = 0; iz < V; iz++) {
    for (let ix = 0; ix < V; ix++) {
      const h = macroAt(ix * cell, iz * cell) - offset;
      heights[iz * V + ix] = Math.max(0, smax(h, 0, 14) - 3.5);
    }
  }
  // 2. detail proportional to the macro slope (meadows stay smooth, steep ground gets texture)
  const out = new Float32Array(V * V);
  for (let iz = 0; iz < V; iz++) {
    for (let ix = 0; ix < V; ix++) {
      const i = iz * V + ix;
      const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i;
      const zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
      const gx = (heights[xp] - heights[xm]) / ((xp - xm) * cell || 1);
      const gz = (heights[zp] - heights[zm]) / (((zp - zm) / V) * cell || 1);
      const s = Math.hypot(gx, gz);
      const x = ix * cell, z = iz * cell;
      let h = heights[i];
      const a = rough * clamp(s, 0.02, 1.1);
      h += a * 7 * fbm(noise, x * 0.006 + 3.1, z * 0.006 + 8.4, 3);
      h += a * 1.2 * fbm(noise, x * 0.03 - 9.2, z * 0.03 + 1.7, 2);
      if (crag > 0) h += crag * 9 * sm(0.75, 1.2, s) * (ridged(noise, x * 0.02 + 40, z * 0.02 - 13, 3) - 0.45);
      out[i] = h;
    }
  }
  // 2b. rock bands / cliffs (contours of the smooth macro surface), face mask for Terrain.rockAt
  const rock = new Float32Array(V * V);
  applyRocks(out, rock, heights, n, cell, map, design.rocks, scale, noise, vz);
  // 3. village: exactly flat at 0 inside VILLAGE_FLAT, blended to the natural ground by VILLAGE_BLEND
  for (let iz = 0; iz < V; iz++) {
    for (let ix = 0; ix < V; ix++) {
      const i = iz * V + ix;
      const d = Math.hypot(ix * cell - map.home.x, iz * cell - map.home.z);
      out[i] = Math.max(0, out[i] * sm(VILLAGE_FLAT, VILLAGE_BLEND, d));
    }
  }
  // 3b. secondary villages (several "pieds de pistes"): flat at the lowest ground of their flat disk
  const homes = getHomes(map).filter((h) => h !== map.home && (h.x !== map.home.x || h.z !== map.home.z));
  for (const h of homes) {
    const blend = VILLAGE_BLEND * 1.4; // wider blend: secondary villages sit on valley floors, not in a basin
    const r = Math.ceil(blend / cell);
    const cx = Math.round(h.x / cell), cz = Math.round(h.z / cell);
    let level = Infinity;
    for (let iz = Math.max(0, cz - r); iz <= Math.min(n, cz + r); iz++) {
      for (let ix = Math.max(0, cx - r); ix <= Math.min(n, cx + r); ix++) {
        if (Math.hypot(ix * cell - h.x, iz * cell - h.z) < VILLAGE_FLAT) level = Math.min(level, out[iz * V + ix]);
      }
    }
    if (!Number.isFinite(level)) continue;
    for (let iz = Math.max(0, cz - r); iz <= Math.min(n, cz + r); iz++) {
      for (let ix = Math.max(0, cx - r); ix <= Math.min(n, cx + r); ix++) {
        const i = iz * V + ix;
        const d = Math.hypot(ix * cell - h.x, iz * cell - h.z);
        if (d >= blend) continue;
        out[i] = Math.max(0, level + (out[i] - level) * sm(VILLAGE_FLAT, blend, d));
      }
    }
  }
  // 4. fill pits (priority flood from the map border and every village, tiny drain gradient)
  fillPits(out, n, cell, map);
  // 5. roads (procedural map: valley road + switchbacks to the start base), cut / filled into the ground
  const road = map.proc ? buildRoads(out, n, cell, map) : null;
  // 6. glaciers (maps with `glaciers`): accumulation hollows high up + tongues; never on roads / villages
  let glacier = null, moraine = null;
  if (map.glaciers) {
    const homes2 = getHomes(map);
    const gm = glacierMask(out, n, cell, {
      start: map.glaciers.start, top: map.glaciers.top, tongue: map.glaciers.tongue,
      exclude: (x, z) => homes2.some((h) => Math.hypot(x - h.x, z - h.z) < VILLAGE_BLEND + 40),
    });
    glacier = gm.glacier; moraine = gm.moraine;
    if (road) for (let i = 0; i < glacier.length; i++) if (road.mask[i]) { glacier[i] = 0; moraine[i] = 0; }
  }
  let maxH = 0;
  for (let i = 0; i < out.length; i++) if (out[i] > maxH) maxH = out[i];
  return { heights: out, n, cell, maxHeight: maxH, rock, road, glacier, moraine };
}

/** Priority-flood (Barnes 2014) with epsilon: removes closed depressions. */
function fillPits(h, n, cell, map) {
  const V = n + 1, N = V * V;
  const homes = getHomes(map);
  const done = new Uint8Array(N);
  // binary heap of indices keyed by h
  const heap = new Int32Array(N);
  let size = 0;
  const push = (i) => {
    let c = size++;
    heap[c] = i;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (h[heap[p]] <= h[heap[c]]) break;
      const t = heap[p]; heap[p] = heap[c]; heap[c] = t; c = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    heap[0] = heap[--size];
    let c = 0;
    for (;;) {
      const l = 2 * c + 1, r = l + 1;
      let m = c;
      if (l < size && h[heap[l]] < h[heap[m]]) m = l;
      if (r < size && h[heap[r]] < h[heap[m]]) m = r;
      if (m === c) break;
      const t = heap[m]; heap[m] = heap[c]; heap[c] = t; c = m;
    }
    return top;
  };
  for (let iz = 0; iz <= n; iz++) {
    for (let ix = 0; ix <= n; ix++) {
      const i = iz * V + ix;
      const border = ix === 0 || iz === 0 || ix === n || iz === n;
      let village = false;
      for (const h of homes) if (Math.hypot(ix * cell - h.x, iz * cell - h.z) < VILLAGE_FLAT) village = true;
      if (border || village) { done[i] = 1; push(i); }
    }
  }
  const eps = 0.012 * cell;
  while (size > 0) {
    const i = pop();
    const ix = i % V, iz = (i / V) | 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const jx = ix + dx, jz = iz + dz;
        if ((dx === 0 && dz === 0) || jx < 0 || jz < 0 || jx > n || jz > n) continue;
        const j = jz * V + jx;
        if (done[j]) continue;
        done[j] = 1;
        const minH = h[i] + eps * (dx && dz ? 1.414 : 1);
        if (h[j] < minH) h[j] = minH;
        push(j);
      }
    }
  }
}
