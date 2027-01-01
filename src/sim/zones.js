// Land ownership for maps with a `zones` block (the real-terrain maps). The map is a grid of square tiles; the player
// owns the start tiles around the village. Building a piste, a lift or a building on land not owned yet BUYS the tiles
// it needs (automatic purchase: the build previews show a "Land" line included in the total, src/input/tools/*);
// decorations stay on owned land. Some tiles need stars (named sectors: around the village 1, far 2, remote 3,
// glacier 4): they are dimmed on the terrain and the previews say why.
//
// State: `state.zones = { grid, owned: [tileIndex, ...], released?: [...] }` (tile index = row * grid + col, row 0 =
// north; `released` = tiles given back by an undo, so a multiplayer merge does not re-add them: src/net/sync.js).
// No `state.zones` (other maps, sandbox, saves made before zones) = everything owned, no zone UI.
// Prices: basePrice x interest(vertical drop of the tile) x snow factor (mean snow reliability of the tile: altitude +
// exposure; land that never gets snow is almost free), rounded to 1 k€. Never depends on the land already owned.
// Stars: by ring distance from the start area (starGate), glacier tiles at least glacierStars. Numbers: map.zones in
// src/config/maps.js. Pure rules (startTiles, tilePrice, tileSector...) live in src/sim/zoneRules.js (Node-compatible).
import { t } from '../core/i18n.js';
import { fmtMoney } from '../ui/dom.js';
import { startTiles, ringDistance, tileStars, tileSector, tilePrice, skiableVert, snowReliability } from './zoneRules.js';
import { aspectShift, startDepthAt } from './snow.js';

export { initialZones } from './zoneRules.js';

// ------------------------------------------------------------------ runtime system
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export class ZoneSystem {
  constructor(game) {
    this.game = game;
    this.Z = game.map.zones || null;
    this.grid = this.Z ? this.Z.grid : 1;
    this.tile = game.map.size / this.grid;
    this._owned = null;      // Uint8Array per tile, or null = everything owned
    this._start = [];
    this._ring = null;
    this._vert = null;       // [min, max] heights per tile (lazy)
    this._offs = [];
    this._sync();
    // the tint hook is installed before Terrain.init() builds (and colours) the mesh
    if (this.enabled) this._installTint();
  }

  /** zones are in play (map with zones, not sandbox, state has zones) */
  get enabled() { return !!this._owned; }

  init() {
    const g = this.game;
    this._offs.push(
      g.events.on('terrain:changed', (e) => { if (!e?.shaped) this._vert = null; }),
      // a new star unlocks sectors: they lose their dim tint
      g.events.on('stars:changed', () => { if (this.enabled) this.refreshTint(); }),
    );
  }

  rebuildFromState() {
    this._sync();
    if (this.enabled) this._installTint();
    this.game.terrain?.recolorArea?.(0, 0, this.game.map.size, this.game.map.size);
  }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    if (this.game.terrain && this.game.terrain.tint === this._tint) this.game.terrain.tint = null;
  }

  _sync() {
    const s = this.game.state, Z = this.Z;
    const z = s.zones;
    if (!Z || s.sandbox || !z || !Array.isArray(z.owned) || (z.grid | 0) !== Z.grid) { this._owned = null; return; }
    const n = Z.grid * Z.grid;
    this._owned = new Uint8Array(n);
    for (const i of z.owned) if (i >= 0 && i < n) this._owned[i | 0] = 1;
    this._start = startTiles(this.game.map);
    for (const i of this._start) this._owned[i] = 1; // the start area is always owned
    this._need = null;
    this._ring = new Int16Array(n);
    for (let i = 0; i < n; i++) this._ring[i] = ringDistance(Z.grid, this._start, i);
  }

  // ------------------------------------------------------------------ queries
  /** tile index under world (x, z), -1 outside the map */
  tileAt(x, z) {
    const size = this.game.map.size;
    if (!(x >= 0 && z >= 0 && x <= size && z <= size)) return -1;
    const g = this.grid;
    const c = Math.min(g - 1, Math.floor(x / this.tile)), r = Math.min(g - 1, Math.floor(z / this.tile));
    return r * g + c;
  }

  isOwned(i) { return !this._owned || (i >= 0 && this._owned[i] === 1); }

  /** true if the land at (x, z) is owned (always true when zones are off) */
  ownedAt(x, z) {
    if (!this._owned) return true;
    return this.isOwned(this.tileAt(x, z));
  }

  /**
   * First unowned point along a segment (sampled every `step` m), or null if all owned.
   * @returns {{x:number, z:number, d:number}|null} d = distance from (ax, az)
   */
  firstUnownedOnSegment(ax, az, bx, bz, step = 8) {
    if (!this._owned) return null;
    const L = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k <= n; k++) {
      const f = k / n, x = ax + (bx - ax) * f, z = az + (bz - az) * f;
      if (!this.ownedAt(x, z)) return { x, z, d: L * f };
    }
    return null;
  }

  ownedCount() {
    if (!this._owned) return this.grid * this.grid;
    let n = 0;
    for (let i = 0; i < this._owned.length; i++) n += this._owned[i];
    return n;
  }

  /** tile rectangle in world meters */
  tileRect(i) {
    const g = this.grid, c = i % g, r = (i / g) | 0, T = this.tile;
    return { x0: c * T, z0: r * T, x1: (c + 1) * T, z1: (r + 1) * T, cx: (c + 0.5) * T, cz: (r + 0.5) * T, col: c, row: r };
  }

  /** "D7"-style label (column letter, row number from the north) */
  tileName(i) {
    const g = this.grid;
    return `${LETTERS[i % g] || '?'}${((i / g) | 0) + 1}`;
  }

  /** [minH, maxH] heights of a tile (sampled on the terrain grid, cached) */
  tileHeights(i) {
    if (!this._vert) this._computeVert();
    return [this._vert[i * 2], this._vert[i * 2 + 1]];
  }

  _computeVert() {
    const g = this.grid, T = this.tile, terr = this.game.terrain;
    const v = new Float32Array(g * g * 2);
    const step = Math.max(6, T / 40);
    for (let i = 0; i < g * g; i++) {
      const c = i % g, r = (i / g) | 0;
      let lo = Infinity, hi = -Infinity;
      for (let z = r * T; z <= (r + 1) * T + 0.01; z += step) {
        for (let x = c * T; x <= (c + 1) * T + 0.01; x += step) {
          const h = terr.baseHeightAt(x, z);
          if (h < lo) lo = h;
          if (h > hi) hi = h;
        }
      }
      v[i * 2] = lo; v[i * 2 + 1] = hi;
    }
    this._vert = v;
    // snow reliability per tile: start-of-season depth at each sample's altitude + exposure (mid-season sun), mean
    const snow = new Float32Array(g * g), ss = T / 12, d = 12;
    for (let i = 0; i < g * g; i++) {
      const c = i % g, r = (i / g) | 0;
      let sum = 0, n = 0;
      for (let z = r * T + ss / 2; z < (r + 1) * T; z += ss) {
        for (let x = c * T + ss / 2; x < (c + 1) * T; x += ss) {
          const h = terr.baseHeightAt(x, z);
          const gx = (terr.baseHeightAt(x + d, z) - terr.baseHeightAt(x - d, z)) / (2 * d);
          const gz = (terr.baseHeightAt(x, z + d) - terr.baseHeightAt(x, z - d)) / (2 * d);
          sum += snowReliability(startDepthAt(h + aspectShift(gx, gz, 0.5))); n++;
        }
      }
      snow[i] = n ? sum / n : 1;
    }
    this._snow = snow;
  }

  /** mean snow reliability 0..1 of a tile (altitude + exposure; prices: low / sunny land is cheap) */
  tileSnow(i) {
    if (!this._vert) this._computeVert();
    return this._snow[i];
  }

  ring(i) { return this._ring ? this._ring[i] : 0; }

  /** the tile is mostly glacier ice (share of samples, computed once: the ice never moves) */
  isGlacier(i) {
    if (!this._ice) this._computeIce();
    return this._ice[i] === 1;
  }

  _computeIce() {
    const g = this.grid, T = this.tile, terr = this.game.terrain, Z = this.Z || {};
    const ice = new Uint8Array(g * g), ss = T / 10, share = Z.glacierShare ?? 0.3;
    if (terr && terr.glacier) {
      for (let i = 0; i < g * g; i++) {
        const c = i % g, r = (i / g) | 0;
        let n = 0, k = 0;
        for (let z = r * T + ss / 2; z < (r + 1) * T; z += ss) {
          for (let x = c * T + ss / 2; x < (c + 1) * T; x += ss) { n++; if (terr.glacierAt(x, z) > 0.5) k++; }
        }
        ice[i] = n && k / n >= share ? 1 : 0;
      }
    }
    this._ice = ice;
  }

  /** stars needed to build on tile i (cached per tile: rings and ice never change during a game) */
  starsNeeded(i) {
    if (!this.Z) return 0;
    if (!this._need) {
      const n = this.grid * this.grid;
      this._need = new Uint8Array(n);
      for (let k = 0; k < n; k++) this._need[k] = tileStars(this.Z, this.ring(k), this.isGlacier(k));
    }
    return this._need[i] ?? 0;
  }

  /** named star sector of a tile ({key, stars}, null when free): see zoneRules.tileSector */
  sector(i) { return this.Z ? tileSector(this.Z, this.ring(i), this.isGlacier(i)) : null; }

  /** the tile cannot be bought yet (not enough stars; never for owned tiles or in sandbox) */
  isLocked(i) {
    if (!this._owned || i < 0 || this._owned[i] === 1) return false;
    return this.starsNeeded(i) > (this.game.state.stars | 0);
  }

  /** price of a tile: the place only (skiable drop + snow), never the land already owned */
  price(i) {
    if (!this.Z) return 0;
    const [lo, hi] = this.tileHeights(i);
    return tilePrice(this.Z, skiableVert(this.game.map, lo, hi), this.tileSnow(i));
  }

  /** "Glacier — 4 ★"-style text of a locked tile */
  lockText(i) {
    const sec = this.sector(i);
    return t('zones.locked', { sector: t(`zones.sector.${sec ? sec.key : 'far'}`), stars: sec ? sec.stars : this.starsNeeded(i) });
  }

  // ------------------------------------------------------------------ land under a construction (automatic purchase)
  /**
   * Quote for a set of tiles touched by a construction.
   * @param {Iterable<number>} tiles @param {{x:number, z:number, d?:number}|null} [lockAt] first locked point (previews)
   * @returns {{tiles:number[], cost:number, locked:null|{tile:number, stars:number, text:string, x:number, z:number, d:number}}}
   *   tiles = the ones still to buy (unowned, not locked); cost = their total price
   */
  quote(tiles, lockAt = null) {
    const out = { tiles: [], cost: 0, locked: null };
    if (!this._owned) return out;
    const seen = new Set();
    for (const i of tiles) {
      if (i < 0 || seen.has(i) || this._owned[i] === 1) continue;
      seen.add(i);
      if (this.isLocked(i)) {
        if (!out.locked) {
          const r = this.tileRect(i);
          out.locked = { tile: i, stars: this.starsNeeded(i), text: this.lockText(i), x: lockAt ? lockAt.x : r.cx, z: lockAt ? lockAt.z : r.cz, d: lockAt?.d ?? 0 };
        }
        continue;
      }
      out.tiles.push(i);
      out.cost += this.price(i);
    }
    return out;
  }

  /**
   * Land under a piste: centreline + both edges of the polyline (xyz every ~2 m). Points on locked land mark their
   * segments in `segBad` (red in the preview).
   */
  landForPolyline(poly, n, hw, segBad = null) {
    if (!this._owned) return this.quote([]);
    const tiles = new Set();
    let lockAt = null;
    const e = Math.max(0, hw * 0.9);
    for (let i = 0; i < n; i++) {
      const x = poly[i * 3], z = poly[i * 3 + 2];
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      let tx = poly[b * 3] - poly[a * 3], tz = poly[b * 3 + 2] - poly[a * 3 + 2];
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      let bad = false;
      for (const k of [0, -1, 1]) {
        const ti = this.tileAt(x - tz * e * k, z + tx * e * k);
        if (ti < 0 || this._owned[ti] === 1) continue;
        tiles.add(ti);
        if (this.isLocked(ti)) bad = true;
      }
      if (bad) {
        if (!lockAt) lockAt = { x, z };
        if (segBad) { if (i > 0) segBad[i - 1] = 1; if (i < n - 1) segBad[i] = 1; }
      }
    }
    return this.quote(tiles, lockAt);
  }

  /** land under a lift line a-b (corridor of half-width hw, sampled every 4 m); locked.d = distance from a */
  landForSegment(a, b, hw = 6) {
    if (!this._owned || !a || !b) return this.quote([]);
    const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const ux = (b.x - a.x) / L, uz = (b.z - a.z) / L;
    const n = Math.max(1, Math.ceil(L / 4));
    const tiles = new Set();
    let lockAt = null;
    for (let k = 0; k <= n; k++) {
      const f = k / n, x = a.x + (b.x - a.x) * f, z = a.z + (b.z - a.z) * f;
      for (const s of [0, -1, 1]) {
        const ti = this.tileAt(x - uz * hw * s, z + ux * hw * s);
        if (ti < 0 || this._owned[ti] === 1) continue;
        tiles.add(ti);
        if (!lockAt && this.isLocked(ti)) lockAt = { x, z, d: L * f };
      }
    }
    return this.quote(tiles, lockAt);
  }

  /** land under a rotated rectangle (three.js rotation.y convention): corners, edge midpoints, centre */
  landForRect(x, z, w, d, rot = 0) {
    if (!this._owned) return this.quote([]);
    const cs = Math.cos(rot), sn = Math.sin(rot), tiles = new Set();
    let lockAt = null;
    for (const fx of [-0.5, 0, 0.5]) {
      for (const fz of [-0.5, 0, 0.5]) {
        const lx = w * fx, lz = d * fz, px = x + lx * cs + lz * sn, pz = z - lx * sn + lz * cs;
        const ti = this.tileAt(px, pz);
        if (ti < 0 || this._owned[ti] === 1) continue;
        tiles.add(ti);
        if (!lockAt && this.isLocked(ti)) lockAt = { x: px, z: pz };
      }
    }
    return this.quote(tiles, lockAt);
  }

  /**
   * Pays the land of a quote before a construction of `otherCost` (both must be affordable together). Refused (toast,
   * null) when part of it is locked or the total is too dear. Call settle() once the construction is done (or failed).
   * @returns {{tiles:number[], cost:number, top:object|null}|null} receipt (empty when there is nothing to buy)
   */
  reserve(q, otherCost = 0) {
    const g = this.game, top = g.undo?.stack?.[g.undo.stack.length - 1] || null;
    if (!this._owned || !q) return { tiles: [], cost: 0, top };
    if (q.locked) {
      g.events.emit('toast', { text: q.locked.text, kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return null;
    }
    if (!q.tiles.length) return { tiles: [], cost: 0, top };
    const total = q.cost + Math.max(0, otherCost || 0);
    if (!g.economy.canAfford(total)) { g.economy.spend(total, 'build'); return null; } // toast + sfx (cannot pay)
    if (!g.economy.spend(q.cost, 'build')) return null;
    this._own(q.tiles, true);
    return { tiles: q.tiles.slice(), cost: q.cost, top };
  }

  /**
   * After the construction paid with reserve(): on failure the land is given back (refund); on success the purchase
   * joins the construction's undo entry (undo = full refund of the land too, the tiles go back on sale).
   */
  settle(rc, ok) {
    if (!rc || !rc.tiles.length) return;
    const g = this.game;
    if (!ok) {
      this._own(rc.tiles, false, false);
      g.economy.earn(rc.cost, 'refund');
      return;
    }
    const st = g.undo?.stack, e = st && st[st.length - 1];
    if (e && e !== rc.top) {
      const base = e.amount, orig = e.undo, tiles = rc.tiles.slice();
      e.amount = base + rc.cost;
      e.undo = () => {
        const r = orig();
        if (r === false) return false;
        e.amount = base + this.release(tiles);
        return r;
      };
    }
    g.events.emit('toast', { text: t('zones.bought', { n: rc.tiles.length, price: fmtMoney(rc.cost) }), kind: 'money' });
  }

  /** reserve + build() + settle in one action (multiplayer: one delta, src/net/sync.js); returns build()'s result */
  withLand(q, otherCost, build) {
    const rc = this.reserve(q, otherCost);
    if (!rc) return null;
    let res = null;
    try { res = build(); } finally { this.settle(rc, res !== null && res !== undefined && res !== false); }
    return res;
  }

  /**
   * Undo of a purchase: the tiles that no construction uses any more go back on sale.
   * @returns {number} price of the tiles released (what the undo refunds)
   */
  release(tiles) {
    const free = tiles.filter((i) => this._owned && this._owned[i] === 1 && !this._start.includes(i) && !this._inUse(i));
    let cost = 0;
    for (const i of free) cost += this.price(i);
    if (free.length) this._own(free, false);
    return cost;
  }

  /** some piste, lift or building stands on tile i */
  _inUse(i) {
    const s = this.game.state, g = this.game;
    for (const b of s.buildings || []) if (this.tileAt(b.x, b.z) === i) return true;
    for (const l of s.lifts || []) {
      if (!l.a || !l.b) continue;
      const L = Math.hypot(l.b.x - l.a.x, l.b.z - l.a.z), n = Math.max(1, Math.ceil(L / 8));
      for (let k = 0; k <= n; k++) if (this.tileAt(l.a.x + (l.b.x - l.a.x) * k / n, l.a.z + (l.b.z - l.a.z) * k / n) === i) return true;
    }
    for (const p of s.pistes || []) {
      const poly = g.pistes?.getRuntime?.(p.id)?.polyline;
      if (poly) { for (let k = 0; k < poly.length; k += 6) if (this.tileAt(poly[k], poly[k + 2]) === i) return true; }
      else for (const q of p.points || []) if (this.tileAt(q.x, q.z) === i) return true;
    }
    return false;
  }

  /**
   * Marks tiles owned / not owned in the runtime grid and the state. `released` lists the tiles given back by the last
   * undo (track): sent with that action's delta so a multiplayer merge (a union) drops them; any other change clears it.
   */
  _own(tiles, on, track = true) {
    const g = this.game, z = g.state.zones;
    const set = new Set(z.owned);
    for (const i of tiles) {
      this._owned[i] = on ? 1 : 0;
      if (on) set.add(i); else set.delete(i);
    }
    z.owned = [...set];
    if (!on && track) z.released = tiles.slice(); else delete z.released;
    for (const i of tiles) this.refreshTint(i);
    g.events.emit('zones:changed', { tiles: tiles.slice(), owned: !!on });
  }

  // ------------------------------------------------------------------ terrain tint (unowned land dimmed)
  _installTint() {
    const terr = this.game.terrain;
    if (!terr) return;
    if (!this._tint) this._tint = (x, z, c) => this._tintAt(x, z, c);
    terr.tint = this._tint;
  }

  /** per-vertex colour hook called by Terrain._recolorVertices (c = THREE.Color, linear) */
  _tintAt(x, z, c) {
    if (!this._owned) return;
    const i = this.tileAt(Math.min(this.game.map.size - 0.01, x), Math.min(this.game.map.size - 0.01, z));
    if (i < 0 || this._owned[i] === 1) return;
    // not owned: barely muted (it is bought on the fly); locked by stars: desaturated and darker, a little blue
    const l = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
    const locked = this.isLocked(i);
    const k = locked ? 0.55 : 0.12, dim = locked ? 0.72 : 0.96;
    c.r = (c.r + (l - c.r) * k) * dim;
    c.g = (c.g + (l - c.g) * k) * dim;
    c.b = (c.b + (l - c.b) * k) * dim * (locked ? 1.06 : 1);
  }

  /** recolour one tile (or everything with i < 0) after an ownership / stars change */
  refreshTint(i = -1) {
    const terr = this.game.terrain;
    if (!terr || !terr.recolorArea) return;
    if (i < 0) { terr.recolorArea(0, 0, this.game.map.size, this.game.map.size); return; }
    const r = this.tileRect(i);
    terr.recolorArea(r.x0, r.z0, r.x1, r.z1);
  }
}
