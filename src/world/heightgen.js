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
  const n = Math.max(8, Math.round(map.size / map.cell));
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
function compile(design, scale) {
  const S = (v) => v * scale;
  const ridges = design.ridges.map((r) => ({
    pts: r.pts.map((p) => [S(p[0]), S(p[1]), p[2]]),
    rel: !!r.rel, // crest heights are relative to the valley surface below them
    segs: null,
    P: makeProfile(r.prof.map(([d, s]) => [S(d), s])),
    alt: r.alt ? { dx: r.alt.dir[0], dz: r.alt.dir[1], spread: r.alt.spread ?? 0.6, P: makeProfile(r.alt.prof.map(([d, s]) => [S(d), s])) } : null,
    k: S(r.k ?? design.k ?? 40),
  }));
  const valleys = (design.valleys || []).map((r) => ({
    segs: segments(r.pts.map((p) => [S(p[0]), S(p[1]), p[2]])),
    P: makeProfile(r.prof.map(([d, s]) => [S(d), s])),
    alt: r.alt ? { dx: r.alt.dir[0], dz: r.alt.dir[1], spread: r.alt.spread ?? 0.6, P: makeProfile(r.alt.prof.map(([d, s]) => [S(d), s])) } : null,
    head: r.head ? makeProfile(r.head.map(([d, s]) => [S(d), s])) : null, // cirque wall beyond the upper end
    k: S(r.k ?? design.kv ?? 50),
  }));
  const carves = (design.carves || []).map((c) => ({ segs: segments(c.pts.map((p) => [S(p[0]), S(p[1]), p[2], S(p[3])])), pow: c.pow ?? 1 }));
  const benches = (design.benches || []).map((b) => ({ ...b, x: S(b.x), z: S(b.z), rx: S(b.rx), rz: S(b.rz), edge: S(b.edge ?? 80), rot: b.rot || 0 }));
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
function applyRocks(out, mask, smooth, n, cell, map, rocks, scale, noise) {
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
    if (r0.crag) { applyCrag(out, mask, smooth, n, cell, r0, bi, scale, noise, homeFade); return; }
    const h = r0.h;
    const r = {
      x: r0.x * scale, z: r0.z * scale, len: r0.len * scale, slant: r0.slant || 0,
      pts: r0.pts ? r0.pts.map(([x, z]) => [x * scale, z * scale]) : null,
      w: (r0.w ?? clamp(h / 2.4, 8, 24)) * scale,
    };
    const L = (r0.L ?? clamp(h * 2.6, 50, 110)) * scale;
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

/** Le Petit Bois — rolling forested hill, beginner meadows under the village, small summit dome. */
function designHill() {
  // main crest: steep-ish top (red/black), long concave blue then green apron down to the village
  const main = [[0, 0.03], [20, 0.42], [60, 0.56], [130, 0.46], [220, 0.33], [320, 0.23], [430, 0.15], [560, 0.09], [700, 0.06]];
  // side hills / spurs: rounded, mostly blue
  const side = [[0, 0.02], [25, 0.3], [80, 0.38], [170, 0.3], [270, 0.2], [380, 0.12], [520, 0.08]];
  const edge = [[0, 0.02], [25, 0.25], [80, 0.3], [200, 0.25]];
  const back = [[0, 0.03], [15, 0.5], [50, 0.7], [130, 0.6], [220, 0.4]];
  return {
    size: 960, k: 55,
    ridges: [
      // north crest arc, summit dome "Tête du Bois"
      { pts: [[300, 230, 200], [420, 150, 228], [520, 118, 245], [640, 150, 232], [760, 215, 210]], prof: main, alt: { dir: [0, -1], prof: back, spread: 0.55 } },
      { pts: [[522, 112, 258]], prof: [[0, 0.04], [12, 0.4], [35, 0.72], [80, 0.6], [140, 0.5]] },
      // west hills along the map edge
      { pts: [[300, 230, 200], [170, 300, 202], [60, 420, 188], [30, 600, 150], [40, 800, 105]], prof: side, alt: { dir: [-1, 0], prof: edge, spread: 0.5 } },
      // east hills along the map edge
      { pts: [[760, 215, 210], [880, 330, 216], [930, 500, 178], [935, 700, 120], [930, 880, 70]], prof: side, alt: { dir: [1, 0], prof: edge, spread: 0.5 } },
      // spurs splitting the amphitheatre into three combes (west combe, central bowl, east combe)
      { pts: [[520, 125, 240], [460, 330, 165], [430, 480, 105]], prof: side },
      { pts: [[760, 215, 210], [700, 420, 150], [680, 570, 95]], prof: side },
    ],
    carves: [],
    benches: [],
    // two small rock steps: an outcrop at the east end of the summit's black face (its west part stays a
    // black slope), and a step across the west hills' red flank with a couloir in the middle
    rocks: [
      { x: 665, z: 228, len: 130, h: 26 },
      { x: 150, z: 470, len: 280, h: 25, gaps: [[10, 22]] },
    ],
  };
}

/**
 * Val Mélèze — a north-south valley: gentle sunny east flank with broad shoulders and a hanging combe,
 * steep shady west face (couloirs, rock bands), a cirque at the valley head under the Pointe de Mélèze.
 */
function designValley() {
  // lateral profiles: rise (rise/run) as a function of distance from the valley axis
  // west flank (faces east, shady): short blue foot, red, then a long black face; rocky crest near the edge
  const west = [[0, 0.02], [50, 0.05], [100, 0.25], [170, 0.48], [260, 0.68], [340, 0.84], [400, 0.9], [430, 0.5], [450, 0.0], [470, -0.4]];
  // east flank (faces west, sunny): green foot, long blue slopes and shoulders, red, black top near the edge
  const east = [[0, 0.02], [60, 0.06], [150, 0.2], [260, 0.27], [340, 0.2], [430, 0.22], [530, 0.32], [610, 0.42], [690, 0.5], [740, 0.52], [770, 0.2], [790, -0.3]];
  // cirque at the valley head
  const head = [[0, 0.03], [50, 0.15], [120, 0.4], [200, 0.7], [270, 0.88], [320, 0.8], [340, 0.3]];
  // Combe d'Or: side valley on the sunny flank
  const combe = [[0, 0.03], [30, 0.1], [80, 0.35], [140, 0.5], [200, 0.45], [240, 1.2]];
  const combeHead = [[0, 0.05], [50, 0.35], [120, 0.75], [180, 0.8]];
  const spur = [[0, 0.03], [25, 0.25], [70, 0.38], [140, 0.45]];
  const knoll = [[0, 0.0], [50, 0.06], [110, 0.22], [180, 0.32], [260, 0.4]];
  return {
    size: 1400, k: 45, kv: 55,
    valleys: [
      // main valley: village at the mouth (south), floor rising north to a cirque
      { pts: [[530, 1420, -4], [540, 1300, 0], [555, 1100, 24], [575, 850, 60], [595, 620, 102], [620, 440, 145], [645, 340, 172]], prof: east, alt: { dir: [-1, 0], prof: west, spread: 0.35 }, head },
      { pts: [[660, 700, 95], [780, 660, 102], [960, 600, 118], [1110, 540, 150], [1220, 490, 205]], prof: combe, head: combeHead, k: 45 },
    ],
    ridges: [
      // spur splitting the lower sunny flank
      { pts: [[1240, 1010, 22], [1080, 1090, 26], [940, 1160, 24], [800, 1230, 14]], prof: spur, rel: true },
      // sunny shoulder above the combe: summit-restaurant site
      { pts: [[1090, 760, 16], [1170, 730, 10]], prof: knoll, rel: true, k: 40 },
      // Pointe de Mélèze, a horn on the cirque rim
      { pts: [[420, 70, 420]], prof: [[0, 0.05], [12, 0.55], [40, 0.95], [90, 0.85], [140, 1.0]] },
    ],
    carves: [],
    benches: [],
    rocks: [
      // rock band across the shady west face, one couloir
      { x: 240, z: 760, len: 420, h: 42, gaps: [[-60, 28]] },
      // band around the cirque head under the Pointe de Melèze, a gap toward the valley axis
      { x: 640, z: 240, len: 380, h: 38, gaps: [[40, 30]] },
      // cliff wall on the north side of the Combe d'Or
      { x: 1080, z: 330, len: 300, h: 34 },
      // small outcrop high on the sunny flank
      { x: 1190, z: 1000, len: 140, h: 22 },
      // crags under the Pointe de Melèze and along the rocky crest of the west face
      { crag: true, x: 420, z: 120, rx: 150, rz: 110, h: 12 },
      { crag: true, x: 110, z: 450, rx: 80, rz: 220, h: 10 },
    ],
  };
}

/**
 * Aiguille Blanche — big alpine massif. Village low in an east-west valley at the south-west; three arêtes come
 * down from the summit crest: the west spur (long forested ridge), the central spur carrying the mid-mountain
 * plateau (gondola top), the east ridge. Between them: the west combe (main sector) and the Vallon (east
 * sector) with a glacier shelf at its head under the Aiguille.
 */
function designMassif() {
  // main crest: only shapes the top (steep tail so the arêtes and combe floors define the lower mountain)
  const crest = [[0, 0.05], [15, 0.75], [60, 0.9], [150, 0.8], [260, 0.75], [400, 0.8], [600, 0.9]];
  const back = [[0, 0.05], [15, 0.8], [60, 1.0], [150, 0.8]];
  const needle = [[0, 0.05], [10, 0.7], [35, 1.2], [80, 1.05], [150, 1.0]];
  // arêtes: rounded crest, red/black flanks
  const arete = [[0, 0.03], [25, 0.3], [70, 0.58], [140, 0.64], [250, 0.6]];
  // central spur: broad flat-topped crest (plateau where the crest is level)
  const broad = [[0, 0.02], [80, 0.06], [150, 0.38], [260, 0.52], [400, 0.55]];
  // combe floors: broad, gently cambered, steep tail so the arête flanks frame them
  const floor = [[0, 0.03], [90, 0.07], [170, 0.22], [250, 0.45], [400, 0.7]];
  const shelf = [[0, 0.02], [110, 0.06], [170, 0.4], [240, 0.7], [320, 1.0]];
  const southRim = [[0, 0.02], [40, 0.2], [120, 0.3], [250, 0.3]];
  // outer flanks of the west spur / east ridge: long rolling shoulders toward the map edges
  const outer = [[0, 0.03], [40, 0.18], [120, 0.27], [250, 0.3], [400, 0.34]];
  return {
    size: 1920, k: 60,
    ridges: [
      { pts: [[-40, 200, 520], [300, 150, 570], [620, 190, 590], [960, 100, 640], [1250, 160, 610], [1640, 120, 580], [1960, 200, 520]], prof: crest, alt: { dir: [0, -1], prof: back, spread: 0.5 } },
      // the Aiguille
      { pts: [[960, 85, 710]], prof: needle },
      // west spur (long forested ridge)
      { pts: [[300, 160, 560], [350, 420, 450], [390, 720, 350], [415, 1020, 250], [435, 1320, 140], [450, 1580, 45]], prof: arete, alt: { dir: [-1, 0], prof: outer, spread: 0.45 } },
      // central spur with the mid-mountain plateau (level crest z 620..950)
      { pts: [[960, 110, 640], [935, 330, 480], [905, 520, 415], [875, 700, 402], [840, 870, 390], [790, 1080, 300], [730, 1350, 150], [690, 1600, 35]], prof: broad },
      // east ridge
      { pts: [[1640, 130, 580], [1710, 440, 460], [1750, 780, 350], [1775, 1150, 235], [1795, 1550, 95]], prof: arete, alt: { dir: [1, 0], prof: outer, spread: 0.45 } },
      // Grande Combe floor (west combe, falls straight to the village)
      { pts: [[640, 290, 470], [650, 500, 370], [635, 800, 265], [610, 1100, 170], [585, 1400, 85], [570, 1650, 15]], prof: floor, k: 50 },
      // Vallon floor (east sector) under the glacier shelf
      { pts: [[1330, 440, 450], [1320, 680, 350], [1290, 950, 260], [1220, 1230, 170], [1100, 1480, 80], [950, 1690, 15]], prof: floor, k: 50 },
      // glacier shelf under the crest, at the head of the Vallon
      { pts: [[1220, 300, 500], [1460, 330, 490]], prof: shelf, k: 50 },
      // low rim along the south edge closing the village valley
      { pts: [[-40, 1990, 40], [700, 1985, 50], [1400, 1975, 65], [1960, 1960, 80]], prof: southRim, rel: true },
    ],
    carves: [
      // couloirs on the south face of the Aiguille
      { pts: [[900, 120, 15, 34], [880, 210, 7, 30], [870, 285, 0, 26]], pow: 1.4 },
      { pts: [[1030, 120, 15, 34], [1060, 210, 7, 30], [1080, 285, 0, 26]], pow: 1.4 },
      { pts: [[760, 180, 12, 32], [740, 260, 5, 28], [730, 320, 0, 24]], pow: 1.4 },
    ],
    benches: [],
    rocks: [
      // long band across the crest's south face (west part), two couloirs
      { x: 450, z: 290, len: 520, h: 62, gaps: [[-120, 30], [110, 30]] },
      // seracs / rock step at the edge of the glacier shelf, one passage
      { x: 1330, z: 490, len: 440, h: 50, gaps: [[30, 32]] },
      // band across the upper Grande Combe, couloir near the axis
      { pts: [[525, 548], [640, 505], [755, 538]], h: 42, gaps: [[0, 30]] },
      // cliff walls on the sides of the combes
      { x: 520, z: 800, len: 360, h: 50 },
      { x: 1620, z: 900, len: 380, h: 50 },
      { x: 800, z: 420, len: 260, h: 45 },
      // band on the central spur's lower east flank, a couloir down to the Vallon
      { x: 1000, z: 1180, len: 320, h: 45, gaps: [[20, 30]] },
      // crags: the Aiguille and the summit crest, west and east ends of the crest
      { crag: true, x: 960, z: 170, rx: 260, rz: 120, h: 14 },
      { crag: true, x: 200, z: 230, rx: 200, rz: 100, h: 12 },
      { crag: true, x: 1760, z: 230, rx: 200, rz: 110, h: 12 },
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

const DESIGNS = { hill: designHill, valley: designValley, massif: designMassif, hameaux: designHameaux };

/**
 * Generate the heightmap of a map definition.
 * @returns {{heights: Float32Array, n: number, cell: number, maxHeight: number, rock: Float32Array}}
 *   rock = rock-band face mask per vertex (0..1); Terrain combines it with the local slope (rockAt / isRock).
 */
export function generateHeights(map) {
  const { n, cell } = gridFor(map);
  const V = n + 1;
  const noise = createSimplex(map.seed);
  const T = map.terrain;
  const design = (DESIGNS[T.shape] || designHill)();
  const scale = map.size / design.size;
  const macro = compile(design, scale);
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
  applyRocks(out, rock, heights, n, cell, map, design.rocks, scale, noise);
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
  let maxH = 0;
  for (let i = 0; i < out.length; i++) if (out[i] > maxH) maxH = out[i];
  return { heights: out, n, cell, maxHeight: maxH, rock };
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
