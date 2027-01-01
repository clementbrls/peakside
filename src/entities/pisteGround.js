// Ground shaping under the pistes: across its width a piste is levelled part of the way towards the height of its centre
// line (a real piste is earthworked), with a soft bank on each side. Greens the most, blacks not at all (PISTE.LEVEL).
// Derived from the pistes, never saved, and for drawing only: terrain.base keeps the ground without it, from which piste
// length, slope, colour, snow and speed are computed. So a saved game keeps its pistes as they were.
import { PISTE, BUILDINGS } from '../config/balance.js';
import { smoothstep } from '../core/rng.js';

const TILE = 32;          // vertices per side of a work tile
const BANK_MIN = 6;       // width of the side bank: this + half the half-width (m)...
const BANK_CELLS = 1.5;   // ... and at least this many ground cells
const MAX_MOVE = 5;       // the ground never moves by more than this (m), approached softly
const FORK = 0.7;         // where ribbons overlap and ask for heights this far apart (m), half the levelling only: no step at a fork
const FORK_EASE = 8;      // ... eased over this many centre line samples (2 m each) on both sides
const INFLUENCE = 95;     // how far from its centre line a piste can change the ground, through its neighbours (m)
const GRID = 24;          // spatial grid of the centre line samples (m)
const ROAD_FREE = [2, 10]; // distance to the road corridor / a lake (m): untouched ... fully shaped
const SOLID_FREE = [2, 9]; // same around buildings and lift stations
const STATION_HALF = 5;   // half size of a lift station

/** reach (m) of a piste's shaping from its centre line: [fully shaped, end of the bank]. The ground triangles under the
 *  edge must be level too, or they hide it: wider where the drawn mesh is coarser than the ground (T.rs, phones) */
export function shapeReach(hw, T) {
  const flat = hw + (T.rs > 1 ? T.cell * T.rs * 1.25 : T.cell * 0.5);
  return [flat, flat + Math.max(BANK_MIN + hw * 0.5, T.cell * T.rs * BANK_CELLS)];
}

export class PisteGround {
  constructor(game, pistes) {
    this.game = game;
    this.pistes = pistes;
    this._dirty = new Set(); // tiles to compute again
    this._solids = new Map(); // signature -> solid, as last used
    this._free = null;       // static: 0..255 per vertex, 0 = road or lake
    const t = game.terrain;
    this._nt = Math.ceil(t.V / TILE);
  }

  get dirty() { return this._dirty.size > 0; }

  /** mark the tiles of a world rectangle */
  mark(x0, x1, z0, z1) {
    const s = TILE * this.game.terrain.cell, m = this._nt - 1;
    const c = (v) => Math.max(0, Math.min(m, Math.floor(v / s)));
    for (let tz = c(z0); tz <= c(z1); tz++) for (let tx = c(x0); tx <= c(x1); tx++) this._dirty.add(tz * this._nt + tx);
  }

  markPiste(rt) {
    const r = INFLUENCE - rt.width / 2;
    this.mark(rt.minX - r, rt.maxX + r, rt.minZ - r, rt.maxZ + r);
  }

  /** buildings and stations that appeared, moved or went away: the ground around them again */
  checkSolids() {
    const now = new Map(), st = this.game.state;
    for (const b of st.buildings) {
      const d = BUILDINGS[b.type];
      if (d) now.set(`${b.x},${b.z},${b.rot || 0},${b.type}`, { x: b.x, z: b.z, hw: d.w / 2 + 1, hd: d.d / 2 + 1, cs: Math.cos(b.rot || 0), sn: Math.sin(b.rot || 0) });
    }
    for (const l of st.lifts) for (const p of [l.a, l.b]) now.set(`${p.x},${p.z}`, { x: p.x, z: p.z, hw: STATION_HALF, hd: STATION_HALF, cs: 1, sn: 0 });
    const touch = (o) => { const r = Math.hypot(o.hw, o.hd) + SOLID_FREE[1]; this.mark(o.x - r, o.x + r, o.z - r, o.z + r); };
    for (const [k, o] of now) if (!this._solids.has(k)) touch(o);
    for (const [k, o] of this._solids) if (!now.has(k)) touch(o);
    this._solids = now;
  }

  /** how freely the ground may move next to the road and the lakes (static) */
  _freeMap() {
    if (this._free) return this._free;
    const T = this.game.terrain, V = T.V, n = T.n, cell = T.cell;
    const rm = T.road && T.road.mask, lm = T.lakes && T.lakes.mask;
    const F = (this._free = new Uint8Array(V * V).fill(255));
    if (!rm && !lm) return F;
    const r = Math.ceil(ROAD_FREE[1] / cell), K = [];
    for (let z = -r; z <= r; z++) for (let x = -r; x <= r; x++) K.push([x, z, Math.round(255 * smoothstep(ROAD_FREE[0], ROAD_FREE[1], Math.hypot(x, z) * cell))]);
    const solid = (i) => (rm && rm[i] === 1) || (lm && lm[i] !== 0);
    for (let iz = 0; iz <= n; iz++) for (let ix = 0; ix <= n; ix++) {
      const i = iz * V + ix;
      if (!solid(i)) continue;
      if (ix > 0 && ix < n && iz > 0 && iz < n && solid(i - 1) && solid(i + 1) && solid(i - V) && solid(i + V)) { F[i] = 0; continue; } // inside
      for (const [x, z, f] of K) {
        const jx = ix + x, jz = iz + z;
        if (jx >= 0 && jz >= 0 && jx <= n && jz <= n && f < F[jz * V + jx]) F[jz * V + jx] = f;
      }
    }
    return F;
  }

  /** every piste with the downhill slope vector of each sample, and the grid of all samples (this._grid) */
  _lines() {
    const G = (this._grid = new Map()), out = [];
    for (const it of this.pistes.items.values()) {
      const rt = it.rt, P = rt.polyline, n = rt.n;
      if (n < 2) continue;
      const S = { rt, k: PISTE.LEVEL[rt.difficulty] || 0, gx: new Float32Array(n), gz: new Float32Array(n) };
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2);
        const dx = P[b * 3] - P[a * 3], dz = P[b * 3 + 2] - P[a * 3 + 2], g = (P[b * 3 + 1] - P[a * 3 + 1]) / (dx * dx + dz * dz || 1);
        S.gx[i] = dx * g; S.gz[i] = dz * g;
        const key = Math.floor(P[i * 3] / GRID) * 65536 + Math.floor(P[i * 3 + 2] / GRID);
        const L = G.get(key);
        if (L) L.push(S, i); else G.set(key, [S, i]);
      }
      out.push(S);
    }
    return out;
  }

  /** share levelled at each sample of a piste: less where another arm (fork, junction, hairpin) overlaps it at another height */
  _ease(S) {
    const { rt, k } = S, P = rt.polyline, n = rt.n, raw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], m = rt.width / 2 + PISTE.WIDTH_MAX / 2 + 4;
      let gap = 0;
      for (let cx = Math.floor((x - m) / GRID); cx <= Math.floor((x + m) / GRID); cx++) for (let cz = Math.floor((z - m) / GRID); cz <= Math.floor((z + m) / GRID); cz++) {
        const L = this._grid.get(cx * 65536 + cz);
        if (!L) continue;
        for (let j = 0; j < L.length; j += 2) {
          const O = L[j], q = L[j + 1], lim = (rt.width + O.rt.width) / 2 + 4;
          if (O === S && Math.abs(q - i) < lim) continue; // the same arm (samples are 2 m apart)
          const dx = O.rt.polyline[q * 3] - x, dz = O.rt.polyline[q * 3 + 2] - z, d = Math.hypot(dx, dz);
          if (d >= lim) continue;
          const e = Math.abs(O.rt.polyline[q * 3 + 1] - y - S.gx[i] * dx - S.gz[i] * dz) * (1 - smoothstep(lim - 8, lim, d));
          if (e > gap) gap = e;
        }
      }
      raw[i] = k / (1 + (gap / FORK) * (gap / FORK));
    }
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, w = 0;
      for (let q = -FORK_EASE; q <= FORK_EASE; q++) { const f = FORK_EASE + 1 - Math.abs(q); s += f * raw[Math.max(0, Math.min(n - 1, i + q))]; w += f; }
      out[i] = s / w;
    }
    return out;
  }

  /**
   * Shape the ground of the dirty tiles again (always from terrain.base: the result only depends on what is built).
   * @returns {number[][]} vertex rectangles [ix0, ix1, iz0, iz1] whose heights changed
   */
  refresh() {
    const T = this.game.terrain, V = T.V, cell = T.cell, nt = this._nt, dirty = this._dirty;
    const out = [];
    if (!dirty.size) return out;
    if (!T.base) T.base = T.heights.slice();
    const B = T.base, H = T.heights, F = this._freeMap();
    // centre line samples per dirty tile
    const bins = new Map(), lines = this._lines();
    for (const S of lines) {
      const { rt, k } = S;
      if (k <= 0) continue;
      const P = rt.polyline, n = rt.n, [flat, R] = shapeReach(rt.width / 2, T);
      const reach = [];
      for (let i = 0; i < n; i++) {
        const x = P[i * 3], z = P[i * 3 + 2];
        const tx0 = Math.max(0, Math.floor((x - R) / cell / TILE)), tx1 = Math.min(nt - 1, Math.floor((x + R) / cell / TILE));
        const tz0 = Math.max(0, Math.floor((z - R) / cell / TILE)), tz1 = Math.min(nt - 1, Math.floor((z + R) / cell / TILE));
        for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) if (dirty.has(tz * nt + tx)) reach.push(i, tz * nt + tx);
      }
      if (!reach.length) continue;
      const K = this._ease(S);
      for (let q = 0; q < reach.length; q += 2) {
        const i = reach[q], key = reach[q + 1];
        let L = bins.get(key);
        if (!L) bins.set(key, (L = []));
        L.push([P[i * 3], P[i * 3 + 2], P[i * 3 + 1], S.gx[i], S.gz[i], flat, R, K[i]]);
      }
    }
    const solids = [...this._solids.values()];
    const sw = new Float64Array(TILE * TILE), sy = new Float64Array(TILE * TILE), sk = new Float64Array(TILE * TILE), mw = new Float64Array(TILE * TILE);
    for (const key of dirty) {
      const ox = (key % nt) * TILE, oz = Math.floor(key / nt) * TILE;
      const ex = Math.min(TILE, V - ox), ez = Math.min(TILE, V - oz);
      const L = bins.get(key);
      if (L) {
        sw.fill(0); sy.fill(0); sk.fill(0); mw.fill(0);
        for (const [x, z, y, gx, gz, flat, R, k] of L) {
          const x0 = Math.max(0, Math.ceil((x - R) / cell) - ox), x1 = Math.min(ex - 1, Math.floor((x + R) / cell) - ox);
          const z0 = Math.max(0, Math.ceil((z - R) / cell) - oz), z1 = Math.min(ez - 1, Math.floor((z + R) / cell) - oz);
          for (let jz = z0; jz <= z1; jz++) for (let jx = x0; jx <= x1; jx++) {
            const dx = (jx + ox) * cell - x, dz = (jz + oz) * cell - z, d2 = dx * dx + dz * dz;
            if (d2 >= R * R) continue;
            // each sample proposes its own slope; the nearest ones win, smoothly (bends and junctions blend)
            const q = 1 - d2 / (R * R), q2 = q * q, f = q2 * q2 * q2, j = jz * TILE + jx;
            sw[j] += f; sy[j] += f * (y + gx * dx + gz * dz); sk[j] += f * k;
            const w = 1 - smoothstep(flat, R, Math.sqrt(d2));
            if (w > mw[j]) mw[j] = w;
          }
        }
      }
      const x0w = ox * cell, z0w = oz * cell, span = TILE * cell;
      const near = L ? solids.filter((o) => { const r = Math.hypot(o.hw, o.hd) + SOLID_FREE[1]; return o.x > x0w - r && o.x < x0w + span + r && o.z > z0w - r && o.z < z0w + span + r; }) : solids;
      let a0 = Infinity, a1 = -1, c0 = Infinity, c1 = -1;
      for (let jz = 0; jz < ez; jz++) for (let jx = 0; jx < ex; jx++) {
        const i = (jz + oz) * V + jx + ox, j = jz * TILE + jx;
        let h = B[i];
        if (L && mw[j] > 0 && F[i] > 0 && sw[j] > 0) {
          let w = mw[j] * (F[i] / 255);
          for (const o of near) {
            const dx = (jx + ox) * cell - o.x, dz = (jz + oz) * cell - o.z;
            const d = Math.hypot(Math.max(0, Math.abs(dx * o.cs - dz * o.sn) - o.hw), Math.max(0, Math.abs(dx * o.sn + dz * o.cs) - o.hd));
            w = Math.min(w, mw[j] * smoothstep(SOLID_FREE[0], SOLID_FREE[1], d));
          }
          const m = (sy[j] / sw[j] - h) * (sk[j] / sw[j]);
          h = Math.fround(h + MAX_MOVE * Math.tanh(m / MAX_MOVE) * w);
        }
        if (H[i] === h) continue;
        H[i] = h;
        if (jx < a0) a0 = jx; if (jx > a1) a1 = jx;
        if (jz < c0) c0 = jz; if (jz > c1) c1 = jz;
      }
      if (a1 >= 0) out.push([ox + a0, ox + a1, oz + c0, oz + c1]);
    }
    dirty.clear();
    return out;
  }
}
