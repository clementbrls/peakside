// Piste junctions: where pistes overlap (a fork, a crossing, several pistes arriving at a lift, a tight hairpin), one sheet
// of snow is drawn instead of ribbons lying on each other. Its outline goes around all of them: rounded corners where two
// borders meet, no sliver of ground between two pistes, a border where a piste ends in the open. Drawing only, derived
// from the pistes and never saved; away from the overlaps the ribbons are drawn as they are and the outlines line up.
//
// How: a grid aligned on the ground holds D = distance to the nearest ribbon (< 0 inside). The outline is the
// morphological closing of the ribbons by a disc of radius ROUND (what such a disc cannot reach from outside is snow):
// f(p) = max over q of D(q) - |p - q|, for the q with D(q) >= ROUND. A straight border is left untouched (f = D).
import * as THREE from 'three';

const ROUND = 3;          // radius of the rounded corners (m): gaps narrower than twice this are filled ...
const NEAR = [12, 34];    // ... near an overlap only: full radius up to this far from it, none beyond (m)
const CELL = 2.7;         // largest grid step (m); a divisor of the ground cell, so the sheet lies flat on the ground
const TILE = 32;          // grid nodes per side of a tile
const MARGIN = 2;         // the sheet goes on this many cells around what it repairs
const LIFT = 0.34;        // height above the ground (m), a little more than a ribbon
const BLEND = 8;          // the snow of two pistes blends over this width (m)
const EPS = 0.12;         // accuracy of the grid (m)
const HOLE = [220, 45];   // an island of ground between pistes smaller than this (m2, longest side m) is filled
const TREE = 3;           // ground kept around a tree that stands between two pistes (m)
const CHUNK = 8;          // tiles per side of a mesh
const AROUND = NEAR[1] + HOLE[1] + 3 * ROUND; // what is this near (m) can change the sheet

const borderWidth = (hw) => Math.min(0.7, hw * 0.12); // same as ribbonLat (pistes.js)

class Tile {
  constructor(reach) {
    const n = TILE * TILE;
    this.D = new Float32Array(n).fill(reach); this.D2 = new Float32Array(n).fill(reach); // nearest ribbon, second nearest
    this.a = new Int16Array(n).fill(-1); this.b = new Int16Array(n).fill(-1);            // their index
    this.sa = new Int32Array(n); this.sb = new Int32Array(n);                            // and sample
    this.c = new Float32Array(n).fill(Infinity); this.sc = new Int32Array(n);            // ribbon being added
    this.f = null;                                                                       // the outline (null = D)
    this.seen = null; this.tree = null; this.near = null;                                                               // steps to the nearest overlap
    this.cell = null;                                                                    // 1 = cell of the sheet
  }
}

export class PisteJunctions {
  constructor(game, pistes) {
    this.game = game; this.pistes = pistes;
    const T = game.terrain;
    this.k = Math.max(1, Math.ceil(T.cell / CELL - 1e-6));
    this.h = T.cell / this.k;
    this.N = T.n * this.k + 1;                 // nodes per side
    this.nt = Math.ceil(this.N / TILE);
    this.reach = ROUND + 2.5 * this.h;
    this.tiles = new Map();                    // working set of a rebuild
    this.kept = new Map();                     // tile -> {f, cell, pos, src}: the sheet as drawn
    this.meshes = new Map();                   // chunk -> mesh
    this.slots = []; this._slot = new Map();   // piste id <-> number used by the tiles
    this._dirty = new Set();                   // tiles to do again
    this._mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  }

  _tile(ix, iz) { return this.tiles.get((iz >> 5) * this.nt + (ix >> 5)); }
  _at(name, ix, iz, none) {
    const t = this._tile(ix, iz);
    return t && t[name] ? t[name][(iz & 31) * TILE + (ix & 31)] : none;
  }

  /** ground, bridge or piste changed in this rectangle (m) */
  mark(x0, x1, z0, z1) {
    const q = TILE * this.h, c = (v) => Math.max(0, Math.min(this.nt - 1, Math.floor(v / q)));
    for (let z = c(z0); z <= c(z1); z++) for (let x = c(x0); x <= c(x1); x++) this._dirty.add(z * this.nt + x);
  }

  /** a piste that appeared, changed or went away: everything its ribbon can change */
  _markPiste(rt) {
    const P = rt.polyline, r = rt.width / 2 + AROUND;
    for (let i = 0; i < rt.n; i += 8) this.mark(P[i * 3] - r, P[i * 3] + r, P[i * 3 + 2] - r, P[i * 3 + 2] + r);
  }

  /** the sheet again where something changed, and the ribbon parts it replaces */
  rebuild() {
    const items = this.pistes.items, fresh = new Set();
    for (const [id, r] of this._slot) {
      const old = this.slots[r], it = items.get(id);
      if (it === old) continue;
      this._markPiste(old.rt);
      if (!it) { this._slot.delete(id); this.slots[r] = null; }
    }
    for (const [id, it] of items) {
      let r = this._slot.get(id);
      if (r !== undefined && this.slots[r] === it) continue;
      if (r === undefined) { r = this.slots.indexOf(null); if (r < 0) r = this.slots.length; this._slot.set(id, r); }
      this.slots[r] = it; fresh.add(it);
      this._markPiste(it.rt);
    }
    if (!this._dirty.size) return;
    // working set: the dirty tiles and what is around them
    const D = this._dirty, nt = this.nt, m = Math.ceil(AROUND / (TILE * this.h)), work = (this._work = new Uint8Array(nt * nt));
    for (const key of D) {
      const x = key % nt, z = Math.floor(key / nt);
      for (let j = Math.max(0, z - m); j <= Math.min(nt - 1, z + m); j++) work.fill(1, j * nt + Math.max(0, x - m), j * nt + Math.min(nt - 1, x + m) + 1);
    }
    this.tiles.clear();
    const used = [];
    this.slots.forEach((it, r) => { if (it && this._splat(it.rt, r)) used.push(it); });
    const seeds = this._overlaps(used);
    if (seeds.length) { this._near(seeds); this._close(seeds); this._trees(); this._fill(seeds); this._caps(used, seeds); this._cells(seeds); }
    const chunks = new Set();
    for (const key of D) {
      const t = this.tiles.get(key), had = this.kept.get(key);
      if (had && had.pos) chunks.add(this._chunk(key));
      if (!t || !t.f) { this.kept.delete(key); continue; }
      const k = { f: t.f, cell: t.cell, pos: null, src: null };
      if (t.cell && this._sheet(key, t, k)) chunks.add(this._chunk(key));
      this.kept.set(key, k);
    }
    D.clear(); this.tiles.clear(); this._work = null;
    for (const c of chunks) this._mesh(c);
    for (const it of new Set([...used, ...fresh])) this._cut(it);
  }

  _chunk(key) { return Math.floor(Math.floor(key / this.nt) / CHUNK) * 4096 + Math.floor((key % this.nt) / CHUNK); }

  // ------------------------------------------------------------------ distances
  _splat(rt, r) {
    const P = rt.polyline, n = rt.n, S = rt.cumLen, hw = rt.width / 2, h = this.h, N = this.N, R = hw + this.reach;
    const touched = [], W = this._work, nt = this.nt;
    let t = null, tk = -1;
    for (let i = 0; i < n - 1; i++) {
      const ax = P[i * 3], az = P[i * 3 + 2], dx = P[i * 3 + 3] - ax, dz = P[i * 3 + 5] - az, l2 = dx * dx + dz * dz || 1e-9;
      const x0 = Math.max(0, Math.ceil((Math.min(ax, ax + dx) - R) / h)), x1 = Math.min(N - 1, Math.floor((Math.max(ax, ax + dx) + R) / h));
      const z0 = Math.max(0, Math.ceil((Math.min(az, az + dz) - R) / h)), z1 = Math.min(N - 1, Math.floor((Math.max(az, az + dz) + R) / h));
      if (x1 < x0 || z1 < z0) continue;
      const k0 = (z0 >> 5) * nt, k1 = (z1 >> 5) * nt, tx0 = x0 >> 5, tx1 = x1 >> 5; // a segment reaches 4 tiles at most
      if (!W[k0 + tx0] && !W[k0 + tx1] && !W[k1 + tx0] && !W[k1 + tx1]) continue;
      for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
        const px = ix * h - ax, pz = iz * h - az;
        let u = (px * dx + pz * dz) / l2; u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = px - dx * u, ez = pz - dz * u, d2 = ex * ex + ez * ez;
        if (d2 >= R * R) continue;
        const key = (iz >> 5) * nt + (ix >> 5);
        if (!W[key]) continue;
        if (key !== tk) { tk = key; t = this.tiles.get(key); if (!t) this.tiles.set(key, (t = new Tile(this.reach))); }
        const j = (iz & 31) * TILE + (ix & 31), c = t.c[j];
        if (d2 >= c) continue;
        if (c === Infinity) touched.push(t, j, ix, iz);
        t.c[j] = d2; t.sc[j] = u > 0.5 ? i + 1 : i;
      }
    }
    if (!touched.length) return false;
    // square ends, as the ribbon is drawn
    const ends = [0, n - 1].map((e) => {
      const q = e ? n - 2 : 1, x = P[e * 3], z = P[e * 3 + 2], tx = x - P[q * 3], tz = z - P[q * 3 + 2], l = Math.hypot(tx, tz) || 1;
      return [x, z, tx / l, tz / l];
    });
    for (let q = 0; q < touched.length; q += 4) {
      const T = touched[q], j = touched[q + 1], x = touched[q + 2] * h, z = touched[q + 3] * h, s = T.sc[j];
      let d = Math.sqrt(T.c[j]) - hw;
      T.c[j] = Infinity;
      for (let e = 0; e < 2; e++) {
        if ((e ? S[n - 1] - S[s] : S[s]) > 6) continue;
        const E = ends[e], along = (x - E[0]) * E[2] + (z - E[1]) * E[3], lat = Math.abs((x - E[0]) * E[3] - (z - E[1]) * E[2]);
        if (along > 0) d = lat <= hw ? along : Math.hypot(lat - hw, along); else d = Math.max(d, along);
      }
      if (d < T.D[j]) { T.D2[j] = T.D[j]; T.b[j] = T.a[j]; T.sb[j] = T.sa[j]; T.D[j] = d; T.a[j] = r; T.sa[j] = s; }
      else if (d < T.D2[j]) { T.D2[j] = d; T.b[j] = r; T.sb[j] = s; }
    }
    return true;
  }

  /** nodes [ix, iz, ...] under two ribbons, or next to a border that runs inside a ribbon (a fold over itself) */
  _overlaps(items) {
    const out = [], h = this.h;
    for (const [key, t] of this.tiles) {
      const ox = (key % this.nt) * TILE, oz = Math.floor(key / this.nt) * TILE;
      for (let j = 0; j < TILE * TILE; j++) if (t.D2[j] < -EPS) out.push(ox + (j & 31), oz + (j >> 5));
    }
    for (const it of items) {
      const m = it.mask, rt = it.rt, P = rt.polyline, hw = rt.width / 2;
      if (!m) continue;
      for (let i = 0; i < rt.n; i++) for (let s = 0; s < 2; s++) {
        if (!m[i * 4 + (s ? 3 : 0)]) continue;
        const a = Math.max(0, i - 1), b = Math.min(rt.n - 1, i + 1), tx = P[b * 3] - P[a * 3], tz = P[b * 3 + 2] - P[a * 3 + 2], l = Math.hypot(tx, tz) || 1;
        const ix = Math.round((P[i * 3] + (tz / l) * hw * (s ? 1 : -1)) / h), iz = Math.round((P[i * 3 + 2] - (tx / l) * hw * (s ? 1 : -1)) / h);
        if (this._tile(ix, iz)) out.push(ix, iz);
      }
    }
    return out;
  }

  /** steps (grid cells, 4 directions then eased) from every node to the nearest overlap, up to NEAR */
  _near(seeds) {
    const max = Math.ceil(NEAR[1] / this.h);
    let front = [];
    const put = (ix, iz, v, list) => {
      const t = ix >= 0 && iz >= 0 ? this._tile(ix, iz) : null;
      if (!t) return;
      const N = t.near || (t.near = new Uint8Array(TILE * TILE)), j = (iz & 31) * TILE + (ix & 31);
      if (!N[j]) { N[j] = v; list.push(ix, iz); }
    };
    for (let i = 0; i < seeds.length; i += 2) put(seeds[i], seeds[i + 1], 1, front);
    for (let v = 2; v <= max && front.length; v++) {
      const next = [];
      for (let i = 0; i < front.length; i += 2) {
        const x = front[i], z = front[i + 1];
        put(x - 1, z, v, next); put(x + 1, z, v, next); put(x, z - 1, v, next); put(x, z + 1, v, next);
        if (v & 1) { put(x - 1, z - 1, v, next); put(x + 1, z - 1, v, next); put(x - 1, z + 1, v, next); put(x + 1, z + 1, v, next); } // octagon
      }
      front = next;
    }
  }

  // ------------------------------------------------------------------ outline
  _close(seeds) {
    const h = this.h, T = this.game.terrain, W = Math.ceil((ROUND + 3.2 * h) / h), K = [];
    for (let z = -W; z <= W; z++) for (let x = -W; x <= W; x++) K.push([x, z, Math.hypot(x, z) * h]);
    K.sort((a, b) => a[2] - b[2]);
    const D = (ix, iz) => this._at('D', ix, iz, this.reach);
    const lerpD = (x, z) => {
      const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
      return (D(ix, iz) * (1 - fx) + D(ix + 1, iz) * fx) * (1 - fz) + (D(ix, iz + 1) * (1 - fx) + D(ix + 1, iz + 1) * fx) * fz;
    };
    const road = T.road && T.road.mask, lake = T.lakes && T.lakes.mask, V = T.V, k = this.k;
    for (const [key, t] of this.tiles) {
      if (!t.near) continue;
      const ox = (key % this.nt) * TILE, oz = Math.floor(key / this.nt) * TILE;
      t.f = t.D.slice();
      for (let j = 0; j < TILE * TILE; j++) {
        const d = t.D[j];
        if (!t.near[j] || d <= -1.6 * h || d >= ROUND) continue;
        const ix = ox + (j & 31), iz = oz + (j >> 5);
        const e = Math.min(1, Math.max(0, (NEAR[1] - t.near[j] * h) / (NEAR[1] - NEAR[0]))), r = ROUND * e * e * (3 - 2 * e);
        if (r <= Math.max(0.3, d)) continue;
        // never over the road or a lake
        if (d > 0 && (road || lake)) { const q = Math.round(iz / k) * V + Math.round(ix / k); if ((road && road[q]) || (lake && lake[q])) continue; }
        // straight border (most nodes): a disc touches it here
        const gx = D(ix + 1, iz) - D(ix - 1, iz), gz = D(ix, iz + 1) - D(ix, iz - 1), gl = Math.hypot(gx, gz);
        if (gl > 1.9 * h) { const s = (r + 0.3 - d) / h / gl; if (lerpD(ix + gx * s, iz + gz * s) > r + 0.3 - EPS) continue; }
        let best = -3;
        for (const [x, z, l] of K) {
          if (this.reach - l <= best) break;
          const q = D(ix + x, iz + z);
          if (q >= r && q - l > best) best = q - l;
        }
        if (best + EPS < d) { t.f[j] = best + EPS; if (d > 0 || best + EPS < d - 0.3) seeds.push(ix, iz); }
      }
    }
  }

  /** a tree between two pistes keeps its ground */
  _trees() {
    const F = this.game.trees, h = this.h, q = TILE * h;
    if (!F || !F._collectRect) return;
    for (const [key, t] of this.tiles) {
      if (!t.near) continue;
      const ox = key % this.nt, oz = Math.floor(key / this.nt), r = TREE * 2;
      F._collectRect((ox + 0.5) * q, (oz + 0.5) * q, q + r, q + r, 0, (i) => {
        const x = F.x[i] / h - ox * TILE, z = F.z[i] / h - oz * TILE, n = TREE / h;
        for (let b = Math.max(0, Math.ceil(z - n)); b <= Math.min(TILE - 1, z + n); b++) for (let a = Math.max(0, Math.ceil(x - n)); a <= Math.min(TILE - 1, x + n); a++) {
          const j = b * TILE + a, v = Math.min(t.D[j], TREE - Math.hypot(a - x, b - z) * h);
          if (t.D[j] <= 0) continue;
          (t.tree || (t.tree = new Uint8Array(TILE * TILE)))[j] = 1;
          if (v > t.f[j]) t.f[j] = v;
        }
      });
    }
  }

  /** islands of ground too small to mean anything: snow (never a road, a lake or trees) */
  _fill(seeds) {
    const h = this.h, max = HOLE[0] / (h * h), side = HOLE[1] / h, T = this.game.terrain, k = this.k, V = T.V;
    const road = T.road && T.road.mask, lake = T.lakes && T.lakes.mask;
    for (const [key, t] of this.tiles) {
      if (!t.near) continue;
      const ox = (key % this.nt) * TILE, oz = Math.floor(key / this.nt) * TILE;
      for (let j = 0; j < TILE * TILE; j++) {
        if (t.f[j] <= 0 || !t.near[j] || (t.seen && t.seen[j])) continue;
        const L = [ox + (j & 31), oz + (j >> 5)];
        let ok = true, x0 = L[0], x1 = x0, z0 = L[1], z1 = z0;
        (t.seen || (t.seen = new Uint8Array(TILE * TILE)))[j] = 1;
        for (let i = 0; i < L.length && ok; i += 2) {
          const x = L[i], z = L[i + 1], q = Math.round(z / k) * V + Math.round(x / k);
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
          if (L.length > max * 2 || this._at('tree', x, z, 0) || x1 - x0 > side || z1 - z0 > side || (road && road[q]) || (lake && lake[q])) { ok = false; break; }
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const u = this._tile(x + dx, z + dz), i2 = ((z + dz) & 31) * TILE + ((x + dx) & 31);
            if (!u || !u.near || !u.near[i2]) { ok = false; break; }
            if (u.f[i2] <= 0) continue;
            const seen = u.seen || (u.seen = new Uint8Array(TILE * TILE));
            if (!seen[i2]) { seen[i2] = 1; L.push(x + dx, z + dz); }
          }
        }
        if (!ok) { this._flood(L); continue; }
        this._adopt(L);
        for (let i = 0; i < L.length; i += 2) {
          seeds.push(L[i], L[i + 1]);
          for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { // and no border around it
            const u = this._tile(L[i] + dx, L[i + 1] + dz);
            if (u && u.f) { const q = ((L[i + 1] + dz) & 31) * TILE + ((L[i] + dx) & 31); u.f[q] = Math.min(u.f[q], -1); }
          }
        }
      }
    }
  }

  /** nodes too far from any ribbon to know one take the ribbon of a neighbour (for the colour) */
  _adopt(L) {
    for (let left = true, pass = 0; left && pass < 30; pass++) {
      left = false;
      for (let i = 0; i < L.length; i += 2) {
        const t = this._tile(L[i], L[i + 1]), j = (L[i + 1] & 31) * TILE + (L[i] & 31);
        if (t.a[j] >= 0) continue;
        left = true;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const a = this._at('a', L[i] + dx, L[i + 1] + dz, -1);
          if (a >= 0) { t.a[j] = a; t.sa[j] = this._at('sa', L[i] + dx, L[i + 1] + dz, 0); break; }
        }
      }
    }
  }

  /** the rest of a region that is not an island: seen, so that it is not tried again from its other nodes */
  _flood(L) {
    for (let i = 0; i < L.length; i += 2) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = L[i] + dx, z = L[i + 1] + dz, u = this._tile(x, z), q = (z & 31) * TILE + (x & 31);
      if (!u || !u.near || !u.near[q] || u.f[q] <= 0) continue;
      const seen = u.seen || (u.seen = new Uint8Array(TILE * TILE));
      if (!seen[q]) { seen[q] = 1; L.push(x, z); }
    }
  }

  /** a piste that ends in a junction gets the border of its square end from one side to the other */
  _caps(items, seeds) {
    const h = this.h;
    for (const it of items) for (const e of [0, it.rt.n - 1]) {
      const rt = it.rt, P = rt.polyline, q = e ? e - 1 : 1, hw = rt.width / 2;
      const tx = P[e * 3] - P[q * 3], tz = P[e * 3 + 2] - P[q * 3 + 2], l = Math.hypot(tx, tz) || 1, L = [];
      let near = false;
      for (let d = -hw; d <= hw; d += h) {
        const ix = Math.round((P[e * 3] + (tz / l) * d) / h), iz = Math.round((P[e * 3 + 2] - (tx / l) * d) / h);
        L.push(ix, iz);
        const v = this._at('near', ix, iz, 0);
        if (v && v <= 3) near = true;
      }
      if (near) for (const v of L) seeds.push(v);
    }
  }

  _keptAt(name, ix, iz, none) {
    const t = this.kept.get((iz >> 5) * this.nt + (ix >> 5));
    return t && t[name] ? t[name][(iz & 31) * TILE + (ix & 31)] : none;
  }

  /** (x, z) is on the sheet of a junction, or closer to it than `margin` (no pole there) */
  covers(x, z, margin = 0) {
    const gx = x / this.h, gz = z / this.h, ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz;
    if (!this._keptAt('cell', ix, iz, 0)) return false;
    const f = (a, b) => this._keptAt('f', a, b, this.reach);
    return (f(ix, iz) * (1 - fx) + f(ix + 1, iz) * fx) * (1 - fz) + (f(ix, iz + 1) * (1 - fx) + f(ix + 1, iz + 1) * fx) * fz < margin;
  }

  // ------------------------------------------------------------------ sheet
  /** cells of the sheet: around the seeds; not on the ramps and decks of a bridge, drawn by the ribbons */
  _cells(seeds) {
    const B = this.pistes.bridges, decks = B ? B.decks : [], T = this.game.terrain, h = this.h;
    const raised = (x, z) => decks.some((d) => x > d.minX && x < d.maxX && z > d.minZ && z < d.maxZ) && B.surfaceAt(x, z) > T.heightAt(x, z) + 0.02;
    for (let i = 0; i < seeds.length; i += 2) {
      for (let z = seeds[i + 1] - MARGIN - 1; z <= seeds[i + 1] + MARGIN; z++) for (let x = seeds[i] - MARGIN - 1; x <= seeds[i] + MARGIN; x++) {
        if (x < 0 || z < 0 || x >= this.N - 1 || z >= this.N - 1) continue;
        const t = this._tile(x, z);
        if (!t) continue;
        const C = t.cell || (t.cell = new Uint8Array(TILE * TILE)), j = (z & 31) * TILE + (x & 31);
        if (C[j]) continue;
        C[j] = decks.length && (raised(x * h, z * h) || raised((x + 1) * h, z * h) || raised(x * h, (z + 1) * h) || raised((x + 1) * h, (z + 1) * h)) ? 2 : 1;
      }
    }
    for (const t of this.tiles.values()) if (t.cell) for (let j = 0; j < t.cell.length; j++) if (t.cell[j] === 2) t.cell[j] = 0;
  }

  /** the ground as drawn on phones, coarser than the real one: the sheet stays above it too */
  _drawn(x, z) {
    const T = this.game.terrain, c = T.cell * T.rs, m = T.n / T.rs, rs = T.rs;
    const gx = Math.min(x / c, m - 1e-6), gz = Math.min(z / c, m - 1e-6), ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz;
    const H = (a, b) => T._drawnH((ix + a) * rs, (iz + b) * rs), h00 = H(0, 0), h10 = H(1, 0), h01 = H(0, 1), h11 = H(1, 1);
    if (((ix + iz) & 1) === 0) return fx + fz <= 1 ? h00 + fx * (h10 - h00) + fz * (h01 - h00) : h11 + (1 - fx) * (h01 - h11) + (1 - fz) * (h10 - h11);
    return fx >= fz ? h00 + fx * (h10 - h00) + fz * (h11 - h10) : h00 + fz * (h01 - h00) + fx * (h11 - h01);
  }

  /** triangles of one tile */
  _sheet(key, t, out) {
    const T = this.game.terrain, h = this.h, k = this.k, ground = (x, z) => (T.rs > 1 ? Math.max(T.heightAt(x, z), this._drawn(x, z)) : T.heightAt(x, z));
    const pos = [], src = []; // src, per vertex: [ribbon a, sample a, ribbon b, sample b, weight of b x 100], b = -2: border of a
    const ox = (key % this.nt) * TILE, oz = Math.floor(key / this.nt) * TILE;
    const node = (ix, iz) => {
      const t = this._tile(ix, iz), j = (iz & 31) * TILE + (ix & 31), x = ix * h, z = iz * h, y = ground(x, z) + LIFT;
      if (!t) return { x, y, z, f: this.reach, a: -1, sa: 0, b: -1, sb: 0, w: 0 };
      return { x, y, z, f: (t.f || t.D)[j], a: t.a[j], sa: t.sa[j], b: t.b[j], sb: t.sb[j], w: t.b[j] < 0 ? 0 : Math.max(0, Math.round(50 - ((t.D2[j] - t.D[j]) / BLEND) * 100)) };
    };
    const cut = (p, q, v) => { const u = (v - p.f) / (q.f - p.f), n = p.f < q.f ? p : q; return { ...n, x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u, z: p.z + (q.z - p.z) * u, f: v }; };
    const clip = (poly, v, below) => { // part of a polygon with f <= v (or >= v)
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length], ip = below ? p.f <= v : p.f >= v, iq = below ? q.f <= v : q.f >= v;
        if (ip) out.push(p);
        if (ip !== iq && p.f !== v && q.f !== v) out.push(cut(p, q, v));
      }
      return out;
    };
    const emit = (poly, border) => {
      for (let i = 2; i < poly.length; i++) for (const p of [poly[0], poly[i - 1], poly[i]]) {
        pos.push(p.x, p.y, p.z);
        if (border) src.push(border.a, border.sa, -2, 0, 0); else src.push(p.a, p.sa, p.b, p.sb, p.w);
      }
    };
    // whole ground cells of plain snow (most of the sheet): two triangles, the surface is the same
    const done = k > 1 && T.rs === 1 ? new Uint8Array(TILE * TILE) : null;
    if (done) {
      const plain = -0.75;
      for (let cz = Math.ceil(oz / k) * k; cz + k <= oz + TILE; cz += k) for (let cx = Math.ceil(ox / k) * k; cx + k <= ox + TILE; cx += k) {
        let ok = true;
        for (let z = 0; z <= k && ok; z++) for (let x = 0; x <= k && ok; x++) {
          if (x < k && z < k && !t.cell[(cz + z - oz) * TILE + cx + x - ox]) ok = false;
          const u = this._tile(cx + x, cz + z);
          if (!u || (u.f || u.D)[((cz + z) & 31) * TILE + ((cx + x) & 31)] > plain) ok = false;
        }
        if (!ok) continue;
        for (let z = 0; z < k; z++) for (let x = 0; x < k; x++) done[(cz + z - oz) * TILE + cx + x - ox] = 1;
        const p00 = node(cx, cz), p10 = node(cx + k, cz), p01 = node(cx, cz + k), p11 = node(cx + k, cz + k);
        for (const tri of ((cx / k + cz / k) & 1) === 0 ? [[p00, p01, p10], [p11, p10, p01]] : [[p00, p11, p10], [p00, p01, p11]]) emit(tri, null);
      }
    }
    for (let j = 0; j < TILE * TILE; j++) {
      if (!t.cell[j] || (done && done[j])) continue;
      const ix = ox + (j & 31), iz = oz + (j >> 5);
      const p00 = node(ix, iz), p10 = node(ix + 1, iz), p01 = node(ix, iz + 1), p11 = node(ix + 1, iz + 1);
      if (p00.f >= 0 && p10.f >= 0 && p01.f >= 0 && p11.f >= 0) continue;
      // same diagonals as the ground (terrain._sample)
      const tris = ((Math.floor(ix / k) + Math.floor(iz / k)) & 1) === 0 ? [[p00, p01, p10], [p11, p10, p01]] : [[p00, p11, p10], [p00, p01, p11]];
      for (const tri of tris) {
        const lo = Math.min(tri[0].f, tri[1].f, tri[2].f), hi = Math.max(tri[0].f, tri[1].f, tri[2].f);
        if (lo >= 0) continue;
        const own = tri.reduce((m, p) => (p.a >= 0 && (m === null || Math.abs(p.f) < Math.abs(m.f)) ? p : m), null);
        if (!own) continue;
        const b = -borderWidth(this.slots[own.a].rt.width / 2);
        for (const p of tri) if (p.a < 0) { p.a = own.a; p.sa = own.sa; p.b = -1; p.w = 0; }
        if (hi <= b) { emit(tri, null); continue; }
        const inside = hi > 0 ? clip(tri, 0, true) : tri;
        if (lo < b) emit(clip(inside, b, true), null);
        emit(lo < b ? clip(inside, b, false) : inside, own);
      }
    }
    if (!pos.length) return false;
    out.pos = new Float32Array(pos); out.src = new Int16Array(src);
    return true;
  }

  /** one mesh per chunk of tiles */
  _mesh(c) {
    const old = this.meshes.get(c);
    if (old) { old.removeFromParent(); old.geometry.dispose(); this.meshes.delete(c); }
    const cx = (c % 4096) * CHUNK, cz = Math.floor(c / 4096) * CHUNK, L = [];
    let n = 0;
    for (let z = cz; z < cz + CHUNK; z++) for (let x = cx; x < Math.min(this.nt, cx + CHUNK); x++) {
      const t = this.kept.get(z * this.nt + x);
      if (t && t.pos) { L.push(t); n += t.pos.length; }
    }
    if (!n) return;
    const pos = new Float32Array(n);
    let o = 0;
    for (const t of L) { pos.set(t.pos, o); o += t.pos.length; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n), 3));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this._mat);
    mesh.name = 'piste-junctions';
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.userData.tiles = L;
    this.meshes.set(c, mesh);
    this.pistes.group.add(mesh);
    this._paintMesh(mesh);
  }

  /** colours from the ribbons (snow depth, grooming, closed pistes, overlays: whatever pistes._paint wrote) */
  paint() {
    this.stale = false;
    for (const m of this.meshes.values()) this._paintMesh(m);
  }

  _paintMesh(mesh) {
    const col = mesh.geometry.attributes.color, C = col.array, L = this.slots;
    const arr = L.map((it) => it && it.mesh.geometry.attributes.color.array);
    const snow = (r, s, e) => { // mean of the 4 snow columns (no grooming stripes: they would cross)
      const o = Math.min(s, L[r].rt.n - 2) * 72 + 12, A = arr[r];
      return (A[o + e] + A[o + 12 + e] + A[o + 24 + e] + A[o + 36 + e]) / 4;
    };
    let o = 0;
    for (const { src: S } of mesh.userData.tiles) for (let v = 0; v < S.length; v += 5, o += 3) {
      const a = S[v], sa = S[v + 1], b = S[v + 2], w = S[v + 4] / 100;
      for (let e = 0; e < 3; e++) C[o + e] = b === -2 ? L[a].border[e] : w > 0 ? snow(a, sa, e) * (1 - w) + snow(b, S[v + 3], e) * w : snow(a, sa, e);
    }
    col.needsUpdate = true;
  }

  /** leave out the parts of a ribbon that lie under the sheet */
  _cut(it) {
    const geo = it.mesh.geometry, P = geo.attributes.position.array, I = geo.index.array, h = this.h;
    const under = (x, z) => this._keptAt('cell', Math.floor(x / h), Math.floor(z / h), 0) === 1;
    let n = 0;
    for (let q = 0, Q = P.length / 12; q < Q; q++) {
      const o = q * 12, v = q * 4;
      const ax = P[o], az = P[o + 2], bx = P[o + 3], bz = P[o + 5], cx = P[o + 6], cz = P[o + 8], dx = P[o + 9], dz = P[o + 11];
      if (under(ax, az) && under(bx, bz) && under(cx, cz) && under(dx, dz) && under((ax + cx) / 2, (az + cz) / 2) && under((ax * 3 + bx) / 4, (az * 3 + bz) / 4) && under((ax + bx * 3) / 4, (az + bz * 3) / 4)) continue;
      I[n++] = v; I[n++] = v + 1; I[n++] = v + 2; I[n++] = v; I[n++] = v + 2; I[n++] = v + 3;
    }
    geo.index.needsUpdate = true;
    geo.setDrawRange(0, n);
  }

  dispose() {
    for (const m of this.meshes.values()) { m.removeFromParent(); m.geometry.dispose(); }
    this.meshes.clear(); this.kept.clear(); this.slots = []; this._slot.clear();
    this._mat.dispose();
  }
}
