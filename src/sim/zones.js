// Land ownership (Cities: Skylines style) for maps with a `zones` block (the procedural map).
// The map is a grid of square tiles; the player owns the start tiles around the village and buys tiles adjacent
// to owned land. Building (pistes, lifts, buildings, decorations, investors) is only allowed on owned land.
//
// State: `state.zones = { grid, owned: [tileIndex, ...] }` (tile index = row * grid + col, row 0 = north).
// No `state.zones` (other maps, sandbox, saves made before zones) = everything owned, no zone UI.
// Prices: basePrice x (1 + growth x tiles already bought) x interest(vertical drop of the tile) x snow factor (mean snow
// reliability of the tile: altitude + exposure; land that never gets snow is almost free), rounded to 1 k€;
// tiles far from the start area need stars (starGate by ring distance). Numbers: map.zones in src/config/maps.js.
// Pure rules (startTiles, tilePrice, ringDistance...) live in src/sim/zoneRules.js (Node-compatible).
import { t } from '../core/i18n.js';
import { startTiles, ringDistance, tileStars, tilePrice, skiableVert, snowReliability } from './zoneRules.js';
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
    this.hover = -1;         // tile highlighted by the zones tool
    this.toolActive = false; // the zones tool is active (buyable tiles get a lighter tint)
    this._offs = [];
    this._sync();
    // the tint hook is installed before Terrain.init() builds (and colours) the mesh
    if (this.enabled) this._installTint();
  }

  /** zones are in play (map with zones, not sandbox, state has zones) */
  get enabled() { return !!this._owned; }

  init() {
    const g = this.game;
    this._offs.push(g.events.on('terrain:changed', () => { this._vert = null; }));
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

  /** a rotated rectangle (three.js rotation.y convention) lies on owned land (corners, edge midpoints, centre) */
  rectOwned(x, z, w, d, rot = 0) {
    if (!this._owned) return true;
    const cs = Math.cos(rot), sn = Math.sin(rot);
    for (const fx of [-0.5, 0, 0.5]) {
      for (const fz of [-0.5, 0, 0.5]) {
        const lx = w * fx, lz = d * fz;
        if (!this.ownedAt(x + lx * cs + lz * sn, z - lx * sn + lz * cs)) return false;
      }
    }
    return true;
  }

  ownedCount() {
    if (!this._owned) return this.grid * this.grid;
    let n = 0;
    for (let i = 0; i < this._owned.length; i++) n += this._owned[i];
    return n;
  }

  /** tiles bought so far (owned minus the start area) */
  boughtCount() { return this._owned ? this.ownedCount() - this._start.length : 0; }

  /** shares an edge with owned land */
  isAdjacent(i) {
    if (!this._owned) return false;
    const g = this.grid, c = i % g, r = (i / g) | 0;
    return (c > 0 && this._owned[i - 1]) || (c < g - 1 && this._owned[i + 1]) || (r > 0 && this._owned[i - g]) || (r < g - 1 && this._owned[i + g]);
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
          const h = terr.heightAt(x, z);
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
          const h = terr.heightAt(x, z);
          const gx = (terr.heightAt(x + d, z) - terr.heightAt(x - d, z)) / (2 * d);
          const gz = (terr.heightAt(x, z + d) - terr.heightAt(x, z - d)) / (2 * d);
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
  starsNeeded(i) { return this.Z ? tileStars(this.Z, this.ring(i)) : 0; }

  price(i) {
    if (!this.Z) return 0;
    const [lo, hi] = this.tileHeights(i);
    return tilePrice(this.Z, this.boughtCount(), skiableVert(this.game.map, lo, hi), this.tileSnow(i));
  }

  /**
   * Can tile i be bought now?
   * @returns {{ok:boolean, reason:null|'disabled'|'owned'|'notAdjacent'|'stars'|'money', price:number, stars:number}}
   */
  canBuy(i) {
    const res = { ok: false, reason: 'disabled', price: 0, stars: 0 };
    if (!this._owned || i < 0 || i >= this._owned.length) return res;
    res.price = this.price(i);
    res.stars = this.starsNeeded(i);
    const s = this.game.state;
    if (this._owned[i]) { res.reason = 'owned'; return res; }
    if (!this.isAdjacent(i)) { res.reason = 'notAdjacent'; return res; }
    if (res.stars > (s.stars | 0)) { res.reason = 'stars'; return res; }
    if (!(s.money >= res.price)) { res.reason = 'money'; return res; }
    res.ok = true; res.reason = null;
    return res;
  }

  /** full description of a tile for the UI */
  info(i) {
    const [lo, hi] = this.tileHeights(i);
    const cb = this.canBuy(i);
    return {
      i, name: this.tileName(i), owned: this.isOwned(i), adjacent: this.isAdjacent(i), ring: this.ring(i),
      minH: lo, maxH: hi, vert: skiableVert(this.game.map, lo, hi), snow: this.tileSnow(i), price: cb.price, stars: cb.stars, ok: cb.ok, reason: cb.reason, ...this.tileRect(i),
    };
  }

  /**
   * Buys tile i (land is a capital expense, booked as construction: economy 'build').
   * @returns {boolean}
   */
  buy(i) {
    const g = this.game, cb = this.canBuy(i);
    if (!cb.ok) {
      if (cb.reason && cb.reason !== 'owned') {
        g.events.emit('toast', { text: t(`zones.reason.${cb.reason}`, { stars: cb.stars, price: cb.price }), kind: 'bad' });
        g.events.emit('sfx', { name: 'error' });
      }
      return false;
    }
    if (!g.economy.spend(cb.price, 'build')) return false;
    this._owned[i] = 1;
    const z = g.state.zones;
    if (!z.owned.includes(i)) z.owned.push(i);
    g.events.emit('zones:changed', { tile: i, price: cb.price });
    g.events.emit('toast', { text: t('zones.bought', { name: this.tileName(i), price: Math.round(cb.price / 1000) }), kind: 'money' });
    g.events.emit('sfx', { name: 'build' });
    this.refreshTint(i);
    for (const j of this._neighbours(i)) this.refreshTint(j);
    return true;
  }

  _neighbours(i) {
    const g = this.grid, c = i % g, r = (i / g) | 0, out = [];
    if (c > 0) out.push(i - 1);
    if (c < g - 1) out.push(i + 1);
    if (r > 0) out.push(i - g);
    if (r < g - 1) out.push(i + g);
    return out;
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
    if (i < 0) return;
    const hov = i === this.hover && this.toolActive;
    if (this._owned[i] === 1) {
      if (hov) { c.r *= 0.96; c.g *= 0.98; c.b *= 1.04; }
      return;
    }
    // unowned: desaturated and darker (buyable tiles a little lighter while the zones tool is active)
    const l = 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
    const buyable = this.toolActive && this.isAdjacent(i);
    const k = hov ? 0.15 : buyable ? 0.35 : 0.5;
    const dim = hov ? 0.97 : buyable ? 0.86 : 0.76;
    c.r = (c.r + (l - c.r) * k) * dim;
    c.g = (c.g + (l - c.g) * k) * dim;
    c.b = (c.b + (l - c.b) * k) * dim * 1.04;
    if (hov) { c.r = c.r * 0.82 + 0.06; c.g = c.g * 0.88 + 0.1; c.b = c.b * 0.8 + 0.2; } // soft accent highlight
  }

  /** recolour one tile (or everything with i < 0) after an ownership / hover / tool change */
  refreshTint(i = -1) {
    const terr = this.game.terrain;
    if (!terr || !terr.recolorArea) return;
    if (i < 0) { terr.recolorArea(0, 0, this.game.map.size, this.game.map.size); return; }
    const r = this.tileRect(i);
    terr.recolorArea(r.x0, r.z0, r.x1, r.z1);
  }

  setHover(i) {
    if (i === this.hover) return;
    const old = this.hover;
    this.hover = i;
    if (old >= 0) this.refreshTint(old);
    if (i >= 0) this.refreshTint(i);
  }

  setToolActive(on) {
    if (this.toolActive === !!on) return;
    this.toolActive = !!on;
    const old = this.hover;
    if (!on) this.hover = -1;
    if (!this._owned) return;
    // only the buyable tiles (and the hovered one) change colour with the tool
    for (let i = 0; i < this._owned.length; i++) if ((!this._owned[i] && this.isAdjacent(i)) || i === old) this.refreshTint(i);
  }
}
