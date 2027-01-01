// Piste bridges (real-terrain maps): where a piste crosses the road, the piste climbs on a snow ramp, passes over the road
// on a deck (the cars drive underneath) and comes back to the ground. Derived from the pistes and the road, never saved,
// and visual only: length, slope, difficulty and the skiers' speed still come from the ground.
//   surfaceAt(x, z): height of the snow surface = the ground, or the ramp / deck above it. Everything drawn on a piste
//   (ribbon, poles, nets, skiers, patrollers, glow) asks PisteSystem.surfaceAt instead of terrain.heightAt.
import * as THREE from 'three';
import { BUILDINGS } from '../config/balance.js';
import { ROAD_HALF } from '../world/roads.js';

const CLEAR = 3.0;          // free height above the road (m); the cars are 1.6 m high
const DECK = 0.6;           // deck thickness
const GAP = 1.6;            // free width beside the asphalt, each side
const EDGE = 0.5;           // the deck / ramp is this much wider than the ribbon, each side
const UP = [0.1, 0.15, 0.2, 0.25, 0.3];       // ramp grades toward the deck: the gentlest that fits before the piste end...
const DOWN = [0.12, 0.2, 0.3, 0.45, 0.6];     // ... and leaving it (added to the slope). None fits: level crossing, no bridge
const BANK = 0.8;           // side banks of the ramps: metres out per metre of height...
const BANK_JOIN = 2.5;      // ... gentler where another piste joins the ramp from the side
const STATION_R = 6;        // half size of a lift station (no bridge through it)
const CELL = 16;            // spatial grid (m)
const RAIL_H = 1.1;

const col = (h) => new THREE.Color(h);
const sm = (x) => { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); };
const key = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);

/** closest points of the 2D segments p (a -> b) and q (c -> d): out.d distance, out.t parameter on q, out.hit crossing */
function segSeg(ax, az, bx, bz, cx, cz, dx, dz, out) {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) > 1e-9) {
    const t = ((cx - ax) * sz - (cz - az) * sx) / den, u = ((cx - ax) * rz - (cz - az) * rx) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) { out.d = 0; out.t = u; out.hit = true; return out; }
  }
  out.d = Infinity; out.hit = false;
  const end = (px, pz, ex, ez, fx, fz, onQ, tq) => {
    const vx = fx - ex, vz = fz - ez, l2 = vx * vx + vz * vz || 1;
    const k = Math.max(0, Math.min(1, ((px - ex) * vx + (pz - ez) * vz) / l2));
    const d = Math.hypot(px - ex - vx * k, pz - ez - vz * k);
    if (d < out.d) { out.d = d; out.t = onQ ? k : tq; }
  };
  end(ax, az, cx, cz, dx, dz, true, 0); end(bx, bz, cx, cz, dx, dz, true, 0);
  end(cx, cz, ax, az, bx, bz, false, 0); end(dx, dz, ax, az, bx, bz, false, 1);
  return out;
}
const _ss = { d: 0, t: 0, hit: false };

/**
 * Profile of the bridges of one piste. Pure (Node friendly).
 * @param {{polyline: Float32Array, cumLen: Float32Array, n: number, width: number}} rt piste runtime
 * @param {number[][]} segs road segments [ax, az, ay, bx, bz, by] near the piste
 * @param {(x: number, z: number, reach: number) => boolean} [blocked] something is built there: no raised piste
 * @returns {null | {Y: Float32Array, e: Float32Array, over: Uint8Array, i0: number, i1: number}} per sample: surface height
 *   at the centre, height above the ground, 1 = deck over the road; i0..i1 = samples off the ground
 */
export function bridgeProfile(rt, segs, blocked) {
  const P = rt.polyline, S = rt.cumLen, n = rt.n, hw = rt.width / 2 + EDGE;
  if (!segs.length || n < 4) return null;
  const over = new Uint8Array(n), cross = new Uint8Array(n), need = new Float32Array(n).fill(-Infinity);
  let any = false;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let tx = P[b * 3] - P[a * 3], tz = P[b * 3 + 2] - P[a * 3 + 2];
    const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    const x = P[i * 3], z = P[i * 3 + 2];
    for (const s of segs) {
      segSeg(x + tz * hw, z - tx * hw, x - tz * hw, z + tx * hw, s[0], s[1], s[3], s[4], _ss);
      if (_ss.d < ROAD_HALF + GAP) { over[i] = 1; need[i] = Math.max(need[i], s[2] + (s[5] - s[2]) * _ss.t + CLEAR + DECK); }
      if (i < n - 1 && segSeg(x, z, P[i * 3 + 3], P[i * 3 + 5], s[0], s[1], s[3], s[4], _ss).hit) { cross[i] = 1; any = true; }
    }
  }
  if (!any) return null;
  // decks: runs of `over` that the centre line really crosses (a piste that only brushes the road stays on the ground)
  const runs = [];
  for (let i = 0; i < n;) {
    if (!over[i]) { i++; continue; }
    let j = i, c = false;
    while (j < n && over[j]) { c = c || !!cross[j]; j++; }
    if (c && i > 0 && j < n) runs.push([i, j - 1]); else over.fill(0, i, j);
    i = j;
  }
  const ground = (i) => P[i * 3 + 1];
  const Y = new Float32Array(n), e = new Float32Array(n);
  for (let i = 0; i < n; i++) Y[i] = ground(i);
  let kept = false;
  /** ramp from sample i (height y) toward the end of the piste (dir -1 = its start): [[sample, height], ...], null = no room */
  const ramp = (i, y, dir, grades) => {
    for (const g of grades) {
      const out = [];
      let h = y - ground(i);
      for (let k = i + dir, prev = y; k >= 0 && k < n; k += dir) {
        const ds = Math.abs(S[k] - S[k - dir]);
        // back along the climb: at most `g` uphill; down the other side: `g` more than the slope, never uphill
        h = Math.min(h - g * ds, prev - (dir < 0 ? g : 0.02) * ds - ground(k));
        if (h <= 0) return out;
        prev = ground(k) + h;
        out.push([k, prev]);
      }
    }
    return null;
  };
  for (const [i0, i1] of runs) {
    // shorter (steeper) ramps when something stands beside the road
    let pts = null;
    const hit = ([i, y]) => y - ground(i) > 1.5 && blocked(P[i * 3], P[i * 3 + 2], hw);
    for (let k = 0; k < UP.length && !pts; k++) {
      const a = ramp(i0, need[i0], -1, UP.slice(k)), b = ramp(i1, need[i1], 1, DOWN.slice(k));
      if (!a || !b) break;
      pts = [...a, ...b];
      for (let i = i0; i <= i1; i++) pts.push([i, need[i]]);
      if (blocked && pts.some(hit)) pts = null;
    }
    if (!pts) { over.fill(0, i0, i1 + 1); continue; }
    kept = true;
    for (const [i, y] of pts) Y[i] = Math.max(Y[i], y);
  }
  if (!kept) return null;
  // round the corners (never below the ground nor the clearance, ends untouched)
  for (let pass = 0; pass < 3; pass++) {
    const c = Y.slice();
    for (let i = 2; i < n - 2; i++) {
      if (c[i] - ground(i) < 0.02 && c[i - 2] - ground(i - 2) < 0.02 && c[i + 2] - ground(i + 2) < 0.02) continue;
      const v = (c[i - 2] + c[i - 1] + c[i] + c[i + 1] + c[i + 2]) / 5;
      Y[i] = Math.max(ground(i), over[i] ? Math.max(need[i], v) : v);
    }
  }
  let a = n, b = -1;
  for (let i = 0; i < n; i++) { e[i] = Y[i] - ground(i); if (e[i] > 0.02) { a = Math.min(a, i); b = i; } else e[i] = 0; }
  return b < 0 ? null : { Y, e, over, i0: Math.max(0, a - 1), i1: Math.min(n - 1, b + 1) };
}

export class PisteBridges {
  constructor(game, pistes) {
    this.game = game;
    this.pistes = pistes;
    this.decks = [];          // {id, sig, rt, hw, Y, e, over, i0, i1, minX, maxX, minZ, maxZ}
    this._grid = new Map();   // cell -> [deck, i, ...]
    this.mesh = null;
    const r = game.terrain.road;
    this._segs = [];          // road segments in the open air [ax, az, ay, bx, bz, by]
    this._near = new WeakMap(); // piste runtime -> segments in its box
    for (const [name, Q] of [['valley', r.valley], ['access', r.access]]) {
      if (!Q) continue;
      const skip = new Set();
      for (const tn of r.tunnels || []) if (tn.path === name) for (let i = tn.i0; i < tn.i1; i++) skip.add(i);
      for (let i = 0; i < Q.length - 1; i++) if (!skip.has(i)) this._segs.push([Q[i][0], Q[i][1], Q[i][2], Q[i + 1][0], Q[i + 1][1], Q[i + 1][2]]);
    }
  }

  /**
   * Height of the snow surface at (x, z): the ground, or a ramp / deck above it.
   * @param {number} [only] the ribbon of this piste: its own bridge only (another piste's ramp lies over it)
   * @param {number} [not] every bridge but this piste's, banks left out
   */
  surfaceAt(x, z, only, not) {
    const g = this.game.terrain.heightAt(x, z);
    const L = this._grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!L) return g;
    let y = g;
    for (let j = 0; j < L.length;) {
      // nearest centre line segment of this deck
      const D = L[j], P = D.rt.polyline;
      let bd = Infinity, bi = 0, bt = 0, side = 0;
      for (; j < L.length && L[j] === D; j += 2) {
        const i = L[j + 1], ax = P[i * 3], az = P[i * 3 + 2], dx = P[i * 3 + 3] - ax, dz = P[i * 3 + 5] - az;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        const ex = x - ax - dx * t, ez = z - az - dz * t, d = Math.hypot(ex, ez);
        if (d < bd) { bd = d; bi = i; bt = t; side = ex * dz - ez * dx > 0 ? 0 : 1; }
      }
      if ((only !== undefined && D.id !== only) || D.id === not) continue;
      const e = D.e[bi] + (D.e[bi + 1] - D.e[bi]) * bt;
      if (e <= 0) continue;
      const Y = D.Y[bi] + (D.Y[bi + 1] - D.Y[bi]) * bt, u = sm(e / 2.2);
      let top = (g + e) * (1 - u) + Y * u;            // low ramp: follows the ground across; high: level across
      if (bd > D.hw + 0.05) {
        if (not !== undefined || (D.over[bi] && D.over[bi + 1])) continue;   // beside the deck: nothing
        const B = D.bank[side];
        top -= (bd - D.hw) / Math.max(0.03, B[bi] + (B[bi + 1] - B[bi]) * bt); // side bank of the ramp
      }
      if (top > y) y = top;
    }
    return y;
  }

  /** buildings and lift stations [x, z, radius] */
  _solids() {
    const st = this.game.state, out = [];
    for (const b of st.buildings) { const d = BUILDINGS[b.type]; if (d) out.push([b.x, b.z, Math.min(d.w, d.d) / 2 - 1]); }
    for (const l of st.lifts) out.push([l.a.x, l.a.z, STATION_R], [l.b.x, l.b.z, STATION_R]);
    return out;
  }

  /** a building or a lift station appeared, moved or went away since the last rebuild */
  solidsChanged() { return this._solids().join('|') !== this._solidSig; }

  /** recompute everything. `covered(x, z, id, lat)`: the point is inside another ribbon. @returns {object[]} boxes {minX, maxX, minZ, maxZ} of the bridges that appeared, moved or went away */
  rebuild(covered) {
    const solid = this._solids();
    this._solidSig = solid.join('|');
    const blocked = (x, z, reach) => solid.some((o) => Math.hypot(o[0] - x, o[1] - z) < reach + o[2]);
    const old = new Map(this.decks.map((d) => [d.sig, d]));
    const decks = [], changed = [];
    for (const [id, it] of this.pistes.items) {
      const rt = it.rt;
      let near = this._near.get(rt);                  // road near each piste: looked up once per drawing
      if (!near) {
        const m = ROAD_HALF + GAP;
        near = this._segs.filter((s) => Math.max(s[0], s[3]) > rt.minX - m && Math.min(s[0], s[3]) < rt.maxX + m
          && Math.max(s[1], s[4]) > rt.minZ - m && Math.min(s[1], s[4]) < rt.maxZ + m);
        this._near.set(rt, near);
      }
      if (!near.length) continue;
      const b = bridgeProfile(rt, near, blocked);
      if (!b) continue;
      const hw = rt.width / 2 + EDGE, P = rt.polyline;
      const D = { id, rt, hw, ...b, bank: [new Float32Array(rt.n), new Float32Array(rt.n)], join: [new Uint8Array(rt.n), new Uint8Array(rt.n)], minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, sig: '' };
      let h = 0;
      for (let i = b.i0; i <= b.i1; i++) {
        const x = P[i * 3], z = P[i * 3 + 2], r = hw + BANK_JOIN * b.e[i] + 4;
        D.minX = Math.min(D.minX, x - r); D.maxX = Math.max(D.maxX, x + r);
        D.minZ = Math.min(D.minZ, z - r); D.maxZ = Math.max(D.maxZ, z + r);
        h = (Math.imul(h, 31) + Math.round(b.Y[i] * 50) + Math.round(x * 20) * 7 + Math.round(z * 20) * 13) | 0;
      }
      D.sig = `${id}:${hw}:${b.i0}:${b.i1}:${h}`;
      if (!old.delete(D.sig)) changed.push(D);
      this._banks(D, covered);
      decks.push(D);
    }
    for (const d of old.values()) changed.push(d);
    this.decks = decks;
    this._grid.clear();
    for (const D of decks) {
      const P = D.rt.polyline;
      for (let i = D.i0; i < D.i1; i++) {
        if (D.e[i] <= 0 && D.e[i + 1] <= 0) continue;
        const r = D.hw + BANK_JOIN * Math.max(D.e[i], D.e[i + 1]) + 3;
        const x0 = Math.floor((Math.min(P[i * 3], P[i * 3 + 3]) - r) / CELL), x1 = Math.floor((Math.max(P[i * 3], P[i * 3 + 3]) + r) / CELL);
        const z0 = Math.floor((Math.min(P[i * 3 + 2], P[i * 3 + 5]) - r) / CELL), z1 = Math.floor((Math.max(P[i * 3 + 2], P[i * 3 + 5]) + r) / CELL);
        for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
          const k = key(cx, cz);
          let L = this._grid.get(k);
          if (!L) this._grid.set(k, (L = []));
          L.push(D, i);
        }
      }
    }
    return changed;
  }

  /** width of the side banks (metres out per metre of height): gentle where a piste joins, a wall beside the road */
  _banks(D, covered) {
    const P = D.rt.polyline, n = D.rt.n;
    for (let s = 0; s < 2; s++) {
      const B = D.bank[s], sg = s ? -1 : 1, lim = new Float32Array(n);
      for (let i = D.i0; i <= D.i1; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let tx = P[b * 3] - P[a * 3], tz = P[b * 3 + 2] - P[a * 3 + 2];
        const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        const x = P[i * 3] + tz * D.hw * sg, z = P[i * 3 + 2] - tx * D.hw * sg;
        if (D.e[i] <= 0) { B[i] = BANK; continue; }
        D.join[s][i] = covered(x, z, D.id, D.hw) ? 1 : 0;
        B[i] = D.join[s][i] ? BANK_JOIN : BANK;
        lim[i] = Math.max(0, this._roadDist(x, z) - ROAD_HALF - GAP * 0.5) / Math.max(0.5, D.e[i]);
      }
      for (let pass = 0; pass < 4; pass++) { const c = B.slice(); for (let i = D.i0 + 1; i < D.i1; i++) B[i] = (c[i - 1] + 2 * c[i] + c[i + 1]) / 4; }
      for (let i = D.i0; i <= D.i1; i++) if (D.e[i] > 0) B[i] = Math.min(B[i], lim[i]);
    }
  }

  _roadDist(x, z) {
    let best = Infinity;
    for (const s of this._segs) {
      const dx = s[3] - s[0], dz = s[4] - s[1];
      const t = Math.max(0, Math.min(1, ((x - s[0]) * dx + (z - s[1]) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(x - s[0] - dx * t, z - s[1] - dz * t));
    }
    return best;
  }

  /** decks, ramps, abutments and railings (one mesh) */
  buildMesh() {
    if (this.mesh) { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); }
    else this._mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
    this.mesh = null;
    if (!this.decks.length) return;
    const pos = [], cols = [], T = this.game.terrain;
    const snow = col('#f4f7fb'), stone = col('#c4c6d6'), under = col('#9a9cb0'), wood = col('#b07a52');
    const tri = (a, b, c, k) => { pos.push(...a, ...b, ...c); for (let i = 0; i < 3; i++) cols.push(k.r, k.g, k.b); };
    const quad = (a, b, c, d, k) => { tri(a, b, c, k); tri(a, c, d, k); };
    /** square beam from a to b (r = half thickness) */
    const beam = (a, b, r, k) => {
      const dx = b[0] - a[0], dz = b[2] - a[2], l = Math.hypot(dx, dz);
      const nx = l > 1e-3 ? (dz / l) * r : r, nz = l > 1e-3 ? (-dx / l) * r : 0;
      const o = l > 1e-3 ? [[nx, r, nz], [-nx, r, -nz], [-nx, -r, -nz], [nx, -r, nz]] : [[r, 0, r], [-r, 0, r], [-r, 0, -r], [r, 0, -r]];
      for (let i = 0; i < 4; i++) {
        const p = o[i], q = o[(i + 1) % 4];
        quad([a[0] + p[0], a[1] + p[1], a[2] + p[2]], [a[0] + q[0], a[1] + q[1], a[2] + q[2]], [b[0] + q[0], b[1] + q[1], b[2] + q[2]], [b[0] + p[0], b[1] + p[1], b[2] + p[2]], k);
      }
    };
    for (const D of this.decks) {
      const P = D.rt.polyline, n = D.rt.n;
      // both edges of every sample: top (snow), ground, foot of the bank
      const E = [];
      for (let i = D.i0; i <= D.i1; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let tx = P[b * 3] - P[a * 3], tz = P[b * 3 + 2] - P[a * 3 + 2];
        const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        E.push([1, -1].map((sg, s) => {
          const at = (lat) => [P[i * 3] + tz * lat * sg, P[i * 3 + 2] - tx * lat * sg];
          const [x, z] = at(D.hw), y = this.surfaceAt(x, z, D.id), g = T.heightAt(x, z);
          const [ix, iz] = at(D.hw - EDGE), B = D.bank[s][i];
          let foot = at(D.hw);
          for (let k = 0; k < 3; k++) foot = at(D.hw + 0.05 + Math.max(0, Math.min(14, (y - T.heightAt(foot[0], foot[1])) * B)));
          return {
            x, z, y: y + 0.22, h: y - g, wall: B < 0.3, ix, iz, iy: this.surfaceAt(ix, iz, D.id) + 0.28,
            fx: foot[0], fz: foot[1], fy: T.heightAt(foot[0], foot[1]) - 0.3,
            cov: this.surfaceAt(x, z, undefined, D.id) > y - 0.3 && y - g > 0.3, join: D.join[s][i],   // inside another deck; a piste joins
          };
        }));
      }
      for (let j = 0; j < E.length; j++) {
        const i = D.i0 + j, last = j === E.length - 1, deck = !last && D.over[i] && D.over[i + 1];
        for (let s = 0; s < 2; s++) {
          const a = E[j][s], A = [a.x, a.y, a.z];
          if (!last) {
            const b = E[j + 1][s], B = [b.x, b.y, b.z];
            if (!(a.cov && b.cov) && (a.h > 0.05 || b.h > 0.05)) {
              quad([a.ix, a.iy, a.iz], A, B, [b.ix, b.iy, b.iz], snow);      // snow strip beside the ribbon
              if (deck) quad(A, [a.x, a.y - DECK, a.z], [b.x, b.y - DECK, b.z], B, stone);
              else quad(A, [a.fx, Math.min(a.fy, a.y), a.fz], [b.fx, Math.min(b.fy, b.y), b.fz], B, a.wall || b.wall ? stone : snow);
            }
            // railing where the drop is real
            if (a.h > 1.3 && b.h > 1.3 && !a.cov && !b.cov && !a.join && !b.join) {
              for (const r of [0.55, RAIL_H]) beam([a.x, a.y + r, a.z], [b.x, b.y + r, b.z], 0.07, wood);
            }
          }
          if (a.h > 1.3 && !a.cov && !a.join && j % 2 === 0) beam([a.x, a.y - 0.1, a.z], [a.x, a.y + RAIL_H + 0.1, a.z], 0.1, wood);
          // pillars of a long deck
          if (D.over[i] && j % 5 === 0 && this._roadDist(a.x, a.z) > ROAD_HALF + 1) beam([a.x, a.y - DECK, a.z], [a.x, a.y - a.h - 1, a.z], 0.45, stone);
        }
        if (deck) {
          const [a, c] = E[j], [b, d] = E[j + 1];
          quad([a.x, a.y - DECK, a.z], [c.x, c.y - DECK, c.z], [d.x, d.y - DECK, d.z], [b.x, b.y - DECK, b.z], under);
        }
        // abutment: closes the ramp under each end of the deck
        if (D.over[i] && ((i > 0 && !D.over[i - 1]) || (i < n - 1 && !D.over[i + 1]))) {
          const [a, c] = E[j], low = Math.min(a.y - a.h, c.y - c.h) - 1.5;
          quad([a.x, a.y - DECK, a.z], [a.x, low, a.z], [c.x, low, c.z], [c.x, c.y - DECK, c.z], stone);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    this.mesh = new THREE.Mesh(geo, this._mat);
    this.mesh.name = 'piste-bridges';
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.pistes.group.add(this.mesh);
  }

  dispose() {
    if (this.mesh) { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh = null; }
    this._mat?.dispose();
    this._grid.clear(); this.decks = [];
  }
}
