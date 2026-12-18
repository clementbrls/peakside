// Piste map, "unfolded" panorama (experimental view): like a painted Berann-style map, the mountain is bent so that
// several of its faces show at once.
//
// The warp is a fan around the domain's summit, on the ground plane (heights are kept): a point keeps its distance
// to the summit and its azimuth is remapped. The remap gives the sectors of azimuth that hold pistes / lifts /
// buildings (with a margin) their natural angle and squeezes the empty ones (x0.3, with soft transitions), then the whole turn fits in a fan
// of at most 130 deg facing the viewer: the faces of the mountain that hold pistes all turn towards the viewer, side
// by side, and the fan is cut behind the summit, in the widest empty sector. Normals are turned with the ground so the
// hillshade lights the bent faces as they appear (not made steeper where the fan squeezes: the slopes keep their
// look). Pistes, lifts, buildings and trees go through the same function, so the names stay on their pistes; heights
// are read back through the inverse warp (visibility ray march in the bent space).
// The map is no longer to scale: the footer says so.

const FAN = (130 * Math.PI) / 180; // the widest fan
const BINS = 144, DA = (2 * Math.PI) / BINS;
const EMPTY = 0.3;                 // the angle kept by a sector with nothing in it
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** the fan for this domain, or null (nothing to unfold around) */
export function makeUnfold(data, T) {
  // centre: the highest ground of the domain (over the box of its pistes and lifts), the summit the faces fall from
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const box = (x, z) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); };
  for (const p of data.pistes) for (let i = 0; i < p.P.length; i += 3) box(p.P[i], p.P[i + 2]);
  for (const l of data.lifts) { box(l.ax, l.az); box(l.bx, l.bz); }
  if (!(x0 <= x1)) return null;
  let S = null;
  for (let i = 0; i <= 64; i++) for (let j = 0; j <= 64; j++) {
    const x = x0 + ((x1 - x0) * j) / 64, z = z0 + ((z1 - z0) * i) / 64, y = T.heightAt(x, z);
    if (!S || y > S.y) S = { x, y, z };
  }
  // the azimuths that hold something (pistes, lifts, buildings), away from the summit itself
  const az = [];
  const add = (x, z) => { const dx = x - S.x, dz = z - S.z; if (dx * dx + dz * dz > 120 * 120) az.push(Math.atan2(dz, dx)); };
  for (const p of data.pistes) for (let i = 0; i < p.P.length; i += 9) add(p.P[i], p.P[i + 2]);
  for (const l of data.lifts) for (let f = 0; f <= 1; f += 0.125) add(l.ax + (l.bx - l.ax) * f, l.az + (l.bz - l.az) * f);
  for (const b of data.buildings) add(b.x, b.z);
  if (!az.length) return null;
  // the seam: the middle of the widest empty sector; the fan's axis is on the other side
  az.sort((a, b) => a - b);
  let seam = 0, gap = -1;
  for (let i = 0; i < az.length; i++) {
    const a = az[i], b = i + 1 < az.length ? az[i + 1] : az[0] + 2 * Math.PI;
    if (b - a > gap) { gap = b - a; seam = a + (b - a) / 2; }
  }
  const base = wrap(seam + Math.PI);
  // weights per sector of azimuth (theta from -pi at the seam to +pi): content (+-10 deg) keeps its angle
  const has = new Uint8Array(BINS);
  for (const a of az) {
    const i = Math.floor((wrap(a - base) + Math.PI) / DA);
    for (let d = -4; d <= 4; d++) has[Math.min(BINS - 1, Math.max(0, i + d))] = 1;
  }
  // soft transitions (a box blur over +-15 deg): no crease where a squeezed sector meets a kept one
  const wt = new Float64Array(BINS);
  for (let i = 0; i < BINS; i++) {
    let a = 0, n = 0;
    for (let d = -6; d <= 6; d++) { const j = i + d; if (j >= 0 && j < BINS) { a += has[j] ? 1 : EMPTY; n++; } }
    wt[i] = a / n;
  }
  const cum = new Float64Array(BINS + 1);
  for (let i = 0; i < BINS; i++) cum[i + 1] = cum[i] + wt[i] * DA;
  const span = Math.min(FAN, cum[BINS]);           // the fan's width (no sector is ever widened)
  const k = span / cum[BINS];
  // the fan's axis: the middle of the content (half the weight on each side)
  const mid = cum[BINS] / 2;
  const toOut = (c) => (c - mid) * k;               // cumulative weight -> azimuth from the axis
  const C = (th) => {                                // theta -> cumulative weight
    const u = (th + Math.PI) / DA, i = Math.max(0, Math.min(BINS - 1, Math.floor(u)));
    return cum[i] + (cum[i + 1] - cum[i]) * (u - i);
  };
  const Cinv = (c) => {                              // cumulative weight -> theta
    let lo = 0, hi = BINS;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= c) lo = m; else hi = m; }
    return -Math.PI + (lo + (c - cum[lo]) / Math.max(1e-9, cum[lo + 1] - cum[lo])) * DA;
  };

  /** world (x, z) -> bent {x, z, phi, phi2, theta, squeeze (sideways scale), fade (1, 0 on the seam)} */
  const fwd = (x, z) => {
    const dx = x - S.x, dz = z - S.z, r = Math.hypot(dx, dz);
    const phi = Math.atan2(dz, dx), th = wrap(phi - base), phi2 = base + toOut(C(th));
    const bi = Math.max(0, Math.min(BINS - 1, Math.floor((th + Math.PI) / DA)));
    return {
      x: S.x + r * Math.cos(phi2), z: S.z + r * Math.sin(phi2), phi, phi2, theta: th, squeeze: wt[bi] * k,
      fade: Math.min(1, Math.max(0, (Math.PI - Math.abs(th)) / 0.35)),
    };
  };
  /** bent (x, z) -> world [x, z], or null where the fan has no ground (behind the summit) */
  const lo = toOut(0), hi = toOut(cum[BINS]);
  const inv = (x, z) => {
    const dx = x - S.x, dz = z - S.z, r = Math.hypot(dx, dz);
    const o = wrap(Math.atan2(dz, dx) - base);
    if (o < lo || o > hi) return null;
    const phi = base + Cinv(o / k + mid);
    return [S.x + r * Math.cos(phi), S.z + r * Math.sin(phi)];
  };
  // camera yaw looking along the fan's axis towards the summit (forward on the ground = (-sin yaw, -cos yaw))
  const fx = -Math.cos(base), fz = -Math.sin(base);
  return { S, span, fwd, inv, yaw: Math.atan2(-fx, -fz) };
}

/** the map data moved into the bent space (pistes, lifts, buildings, villages) */
export function warpData(data, Wp) {
  const P2 = (P) => {
    const out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
      const w = Wp.fwd(P[i], P[i + 2]);
      out[i] = w.x; out[i + 1] = P[i + 1]; out[i + 2] = w.z;
    }
    return out;
  };
  const xz = (o) => { const w = Wp.fwd(o.x, o.z); return { ...o, x: w.x, z: w.z }; };
  return {
    ...data,
    pistes: data.pistes.map((p) => ({ ...p, P: P2(p.P) })),
    lifts: data.lifts.map((l) => {
      const a = Wp.fwd(l.ax, l.az), b = Wp.fwd(l.bx, l.bz);
      return { ...l, ax: a.x, az: a.z, bx: b.x, bz: b.z };
    }),
    buildings: data.buildings.map(xz),
    homes: data.homes.map(xz),
  };
}

/** heights in the bent space (through the inverse warp; nothing behind the summit) */
export function warpExaggerator(E, Wp) {
  return { ...E, hAt: (x, z) => { const w = Wp.inv(x, z); return w ? E.hAt(w[0], w[1]) : -1e9; } };
}

/**
 * Bends the relief mesh in place: positions, normals (turned with the ground), the seam fade in
 * the `orig` attribute (z), and drops the triangles that straddle the seam.
 */
export function warpRelief(geo, Wp) {
  const pos = geo.attributes.position.array, nor = geo.attributes.normal.array, orig = geo.attributes.orig.array;
  const n = pos.length / 3, theta = new Float32Array(n), fade = new Float32Array(n);
  for (let q = 0; q < n; q++) {
    const w = Wp.fwd(pos[q * 3], pos[q * 3 + 2]);
    pos[q * 3] = w.x; pos[q * 3 + 2] = w.z;
    theta[q] = w.theta; fade[q] = w.fade; orig[q * 3 + 2] = w.fade;
    // normal: turned with the ground (not made steeper where the fan squeezes: the slopes keep their look)
    const cr = Math.cos(w.phi), sr = Math.sin(w.phi);
    const nx = nor[q * 3], ny = nor[q * 3 + 1], nz = nor[q * 3 + 2];
    const nr = nx * cr + nz * sr, nt = -nx * sr + nz * cr;
    const c2 = Math.cos(w.phi2), s2 = Math.sin(w.phi2);
    const x2 = nr * c2 - nt * s2, z2 = nr * s2 + nt * c2, l = Math.hypot(x2, ny, z2) || 1;
    nor[q * 3] = x2 / l; nor[q * 3 + 1] = ny / l; nor[q * 3 + 2] = z2 / l;
  }
  const idx = geo.index.array, keep = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    if (!fade[a] && !fade[b] && !fade[c]) continue;
    const ta = theta[a], tb = theta[b], tc = theta[c];
    const far = Math.abs(ta) > Math.PI / 2 || Math.abs(tb) > Math.PI / 2 || Math.abs(tc) > Math.PI / 2;
    if (far && (Math.sign(ta) !== Math.sign(tb) || Math.sign(ta) !== Math.sign(tc))) continue; // across the seam
    keep.push(a, b, c);
  }
  geo.setIndex(keep);
  geo.attributes.position.needsUpdate = true;
  geo.attributes.normal.needsUpdate = true;
  geo.attributes.orig.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}
