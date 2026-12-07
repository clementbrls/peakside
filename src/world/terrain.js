// Terrain: heightmap, mesh, sampling, raycast, flatten, overlays.
// World coords: x,z in [0,size], y up. Rotation convention for rectangles (rot, radians) is three.js
// rotation.y: local (lx,lz) -> world x = cx + lx*cos + lz*sin ; z = cz - lx*sin + lz*cos.
import * as THREE from 'three';
import { generateHeights, gridFor, VILLAGE_FLAT, ROCK_HOME_CLEAR } from './heightgen.js';
import { smoothstep, clamp, createSimplex } from '../core/rng.js';
import { PISTE } from '../config/balance.js';
import { getHomes } from '../config/maps.js';
import { addContours, setContours } from './contours.js';
import { naturalDepthAt, aspectShift, SNOW_FULL_CM, SNOW_BARE_CM, glacierDepth } from '../sim/snow.js';

const SKIRT_DEPTH = 46;
const FLATTEN_FALLOFF = 3; // meters of smooth blend around a flattened rectangle

// palette (THREE.Color converts sRGB hex to linear working space, which is what vertex colors need)
const C = {
  snow: new THREE.Color('#f4f7fb'),
  shade: new THREE.Color('#cfdcf2'),
  coolShade: new THREE.Color('#b9cdee'),
  rock: new THREE.Color('#8f90a6'),
  rockDark: new THREE.Color('#767891'),
  rockLight: new THREE.Color('#a6a9c0'),
  rockStrata: new THREE.Color('#696b86'),
  boulder: new THREE.Color('#878aa2'),
  plaza: new THREE.Color('#e9e3dc'),
  green: new THREE.Color('#5cb85c'),
  blue: new THREE.Color('#4a86e8'),
  red: new THREE.Color('#e05a5a'),
  black: new THREE.Color('#2b2b33'),
  skirtTop: new THREE.Color('#e3eaf5'),
  ice: new THREE.Color('#bfe0f4'),         // glacier: blue-white ice
  iceDeep: new THREE.Color('#8fc2e6'),     // crevasses / seracs
  moraine: new THREE.Color('#9a8f86'),     // grey-brown moraine at the snout
  skirtMid: new THREE.Color('#8f90a6'),
  skirtLow: new THREE.Color('#5a6285'),
  depthLow: new THREE.Color('#e06b6b'),
  depthMid: new THREE.Color('#f2c15e'),
  depthGood: new THREE.Color('#8fd08f'),
  depthDeep: new THREE.Color('#6fb0f0'),
  // bare ground when the snow is thin / gone (warm muted low-poly tones)
  meadow: new THREE.Color('#a4ad78'),     // dormant alpine grass
  straw: new THREE.Color('#c4b58a'),      // dry winter grass
  earth: new THREE.Color('#a68b6d'),      // brown earth (steep / sunny banks)
  earthDark: new THREE.Color('#8a7360'),
  plazaBare: new THREE.Color('#cbbfae'),  // village square without snow (gravel)
  forestSnow: new THREE.Color('#aebdc2'),  // snow under the firs (shaded, needles): forests read as masses from afar
  forestFloor: new THREE.Color('#68704f'), // bare forest floor (needles, moss)
};

/**
 * Colour of the 'snow' overlay scale for a depth (cm): red < 15, yellow 35, green 60, blue 100+
 * (same as the toolbar legend; also used by the piste ribbons).
 * @param {number} depth
 * @param {THREE.Color} out
 */
export function snowOverlayColor(depth, out) {
  if (depth < PISTE.CLOSE_BELOW_CM) return out.copy(C.depthLow);
  if (depth < PISTE.POOR_BELOW_CM) return out.copy(C.depthLow).lerp(C.depthMid, (depth - PISTE.CLOSE_BELOW_CM) / (PISTE.POOR_BELOW_CM - PISTE.CLOSE_BELOW_CM));
  if (depth < 60) return out.copy(C.depthMid).lerp(C.depthGood, (depth - PISTE.POOR_BELOW_CM) / (60 - PISTE.POOR_BELOW_CM));
  return out.copy(C.depthGood).lerp(C.depthDeep, clamp((depth - 60) / 40, 0, 1));
}
const SUN_DIR = new THREE.Vector3(0.28, 0.72, 0.64).normalize(); // baked "shade" light direction

const _c = new THREE.Color();
const C_ALT_PAPER = new THREE.Color(0xf4f1ea); // the "alt" overlay lightens the ground toward map paper

export class Terrain {
  constructor(game) {
    this.game = game;
    const map = game.map;
    this.map = map;
    this.size = map.size;
    const { n, cell } = gridFor(map);
    this.n = n;
    this.cell = cell;
    this.V = n + 1;
    this.heights = new Float32Array(this.V * this.V);
    this.maxHeight = 0;
    this.overlay = 'none';
    setContours(false); // the contour uniform is shared: a new game starts without the 'alt' overlay
    this.tint = null;   // optional per-vertex colour hook (x, z, THREE.Color) set by src/sim/zones.js
    this.version = 0; // increments whenever heights change
    this.group = new THREE.Group();
    this.group.name = 'terrain';
    this.mesh = null;
    this.skirt = null;
    this.boulders = null;
    // rock: band mask from heightgen (static) and the combined rock grid (mask x slope, + very steep ground),
    // one value 0..1 per heightmap vertex; recomputed locally on flatten. See rockAt / isRock.
    this.rockMask = new Float32Array(this.V * this.V);
    this.rock = new Float32Array(this.V * this.V);
    // glaciers (maps with `glaciers`, src/world/glaciers.js) and roads (real-terrain maps, src/world/roads.js)
    this.glacier = null; this.moraine = null;
    this._genIce = !!(map && map.glaciers && map.glaciers.generated); // real-terrain maps: masked glaciers (see _colorize)
    this.road = null;      // {valley: [[x,z,y]...], access: [[x,z,y]...]|null, junction, hairpins, mask}
    this._ix0 = 0; this._ix1 = 0; this._iz0 = 0; this._iz1 = 0; // scratch
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    this._generate();
    this._buildMesh();
    this._buildSkirt();
    this._buildBoulders();
    this.game.scene.add(this.group);
    // snow by altitude: recolour when the natural snow profile changes (night, new season, load)
    this._offSnow = this.game.events?.on('snow:changed', (e) => { if (!e || e.bands !== false) this.recolorSnow(); });
  }

  /** full recolour after a snow change (cost: see docs/ARCHITECTURE.md "Amendment: snow by altitude") */
  recolorSnow() {
    if (this.mesh) this._recolor(0, this.n, 0, this.n);
  }

  /** recolour the world rectangle [x0, x1] x [z0, z1] (land-ownership tint changes, src/sim/zones.js) */
  recolorArea(x0, z0, x1, z1) {
    if (!this.mesh) return;
    const inv = 1 / this.cell, n = this.n;
    this._recolor(Math.max(0, Math.floor(x0 * inv)), Math.min(n, Math.ceil(x1 * inv)), Math.max(0, Math.floor(z0 * inv)), Math.min(n, Math.ceil(z1 * inv)));
  }

  /** Regenerate from seed and replay state.terrainEdits. */
  rebuildFromState() {
    this._generate();
    this._recolor(0, this.n, 0, this.n);
    this._writePositions(0, this.n, 0, this.n);
    this._updateSkirtTop();
    this._placeBoulders();
    this.version++;
  }

  dispose() {
    this._offSnow?.();
    this.group.removeFromParent();
    for (const m of [this.mesh, this.skirt, this.boulders]) {
      if (m) { m.geometry.dispose(); m.material.dispose(); m.dispose?.(); }
    }
    this.mesh = this.skirt = this.boulders = null;
  }

  _generate() {
    const g = generateHeights(this.map);
    this.heights.set(g.heights);
    this.rockMask.set(g.rock);
    this.glacier = g.glacier || null; this.moraine = g.moraine || null;
    this.road = g.road || null;
    this.maxHeight = g.maxHeight;
    for (const e of this.game.state.terrainEdits || []) this._applyFlatten(e);
    this._recomputeMax();
    this._computeRock(0, this.n, 0, this.n);
  }

  // ------------------------------------------------------------------ rock
  /**
   * Rock grid for a vertex rectangle (inclusive): rock-band faces (heightgen mask) where the ground is still
   * steep, plus any ground steeper than ~100 % (cliffs, needles: too steep for a piste anyway). Never within ROCK_HOME_CLEAR of a village.
   */
  _computeRock(ix0, ix1, iz0, iz1) {
    const V = this.V, n = this.n, H = this.heights, cell = this.cell, M = this.rockMask, R = this.rock;
    const homes = getHomes(this.map);
    for (let iz = Math.max(0, iz0); iz <= Math.min(n, iz1); iz++) {
      for (let ix = Math.max(0, ix0); ix <= Math.min(n, ix1); ix++) {
        const i = iz * V + ix;
        const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i;
        const zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
        const gx = (H[xp] - H[xm]) / ((xp - xm || 1) * cell);
        const gz = (H[zp] - H[zm]) / (((zp - zm) / V || 1) * cell);
        const s = Math.sqrt(gx * gx + gz * gz);
        let r = Math.max(M[i] * smoothstep(0.5, 0.8, s), smoothstep(0.95, 1.1, s));
        if (this.glacier && this.glacier[i] > 0) r *= 1 - this.glacier[i]; // ice covers the rock
        if (r > 0) {
          let dh = Infinity;
          for (const hm of homes) dh = Math.min(dh, Math.hypot(ix * cell - hm.x, iz * cell - hm.z));
          r *= smoothstep(ROCK_HOME_CLEAR - 30, ROCK_HOME_CLEAR, dh);
        }
        R[i] = r;
      }
    }
  }

  /** Rock amount 0..1 at world (x,z) (bilinear on the precomputed rock grid; cheap). */
  rockAt(x, z) {
    const n = this.n, V = this.V, inv = 1 / this.cell;
    let fx = x * inv, fz = z * inv;
    if (fx < 0) fx = 0; else if (fx > n - 1e-6) fx = n - 1e-6;
    if (fz < 0) fz = 0; else if (fz > n - 1e-6) fz = n - 1e-6;
    const ix = fx | 0, iz = fz | 0;
    fx -= ix; fz -= iz;
    const R = this.rock, i = iz * V + ix;
    return (R[i] * (1 - fx) + R[i + 1] * fx) * (1 - fz) + (R[i + V] * (1 - fx) + R[i + V + 1] * fx) * fz;
  }

  /** glacier amount 0..1 at world (x, z) (nearest vertex; 0 on maps without glaciers) */
  glacierAt(x, z) {
    if (!this.glacier) return 0;
    const ix = clamp(Math.round(x / this.cell), 0, this.n), iz = clamp(Math.round(z / this.cell), 0, this.n);
    return this.glacier[iz * this.V + ix];
  }

  /** true within the road corridor (real-terrain maps): no trees, no buildings there. `wide`: any of the 4 vertices
   *  around the point (a wider margin, used to clear the trees). */
  onRoad(x, z, wide = false) {
    const m = this.road && this.road.mask;
    if (!m) return false;
    if (!wide) {
      const ix = clamp(Math.round(x / this.cell), 0, this.n), iz = clamp(Math.round(z / this.cell), 0, this.n);
      return m[iz * this.V + ix] === 1;
    }
    const fx = clamp(Math.floor(x / this.cell), 0, this.n - 1), fz = clamp(Math.floor(z / this.cell), 0, this.n - 1);
    const i = fz * this.V + fx;
    return m[i] === 1 || m[i + 1] === 1 || m[i + this.V] === 1 || m[i + this.V + 1] === 1;
  }

  /** true on rock bands / cliffs: pistes may not cross them, lift stations / trees not stand on them. */
  isRock(x, z) { return this.rockAt(x, z) > 0.5; }

  /** fraction (0..1) of the map area that is rock (dev / stats) */
  rockFraction() {
    let c = 0;
    const R = this.rock;
    for (let i = 0; i < R.length; i++) if (R[i] > 0.5) c++;
    return c / R.length;
  }

  // ------------------------------------------------------------------ boulders (cliff feet)
  _buildBoulders() {
    const geo = new THREE.IcosahedronGeometry(1, 0);
    geo.translate(0, 0.35, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
    this.boulders = new THREE.InstancedMesh(geo, mat, MAX_BOULDERS);
    this.boulders.name = 'boulders';
    this.boulders.count = 0;
    this.boulders.frustumCulled = false;
    this.boulders.castShadow = (this.game.quality?.shadows ?? 0) > 0;
    this.group.add(this.boulders);
    this._placeBoulders();
  }

  /** deterministic boulders at the foot of rock faces (still inside the rock area, so never on a piste) */
  _placeBoulders() {
    const B = this.boulders;
    if (!B) return;
    const V = this.V, n = this.n, cell = this.cell, R = this.rock, H = this.heights;
    let k = 0;
    for (let iz = 2; iz <= n - 2 && k < MAX_BOULDERS; iz++) {
      for (let ix = 2; ix <= n - 2 && k < MAX_BOULDERS; ix++) {
        const i = iz * V + ix;
        if (R[i] < 0.6) continue;
        const hr = hash2(ix * 3 + 11, iz * 5 - 7);
        if (hr > 0.4) continue;
        const gx = (H[i + 1] - H[i - 1]) / (2 * cell), gz = (H[i + V] - H[i - V]) / (2 * cell);
        const gl = Math.hypot(gx, gz);
        if (gl < 0.3) continue;
        const ux = -gx / gl, uz = -gz / gl; // downhill
        const x = ix * cell, z = iz * cell;
        const fx = x + ux * cell * 2, fz = z + uz * cell * 2;
        if (this.rockAt(fx, fz) > 0.3 || this.slopeAt(fx, fz) > 0.8) continue; // not a cliff foot
        const bx = x + ux * cell * 0.5, bz = z + uz * cell * 0.5;
        if (this.rockAt(bx, bz) < 0.5) continue;
        const sc = 1.1 + 2.2 * hash2(ix + 101, iz - 33);
        _bp.set(bx, this.heightAt(bx, bz) - sc * 0.25, bz);
        _bq.setFromEuler(_be.set(hash2(ix, iz + 5) * 0.6, hash2(ix + 9, iz) * 6.28, hash2(ix - 4, iz) * 0.6));
        _bs.set(sc * (0.9 + 0.5 * hash2(ix + 3, iz + 3)), sc * (0.55 + 0.3 * hash2(ix + 7, iz)), sc);
        _bm.compose(_bp, _bq, _bs);
        B.setMatrixAt(k, _bm);
        _c.copy(C.boulder).lerp(C.rockDark, hash2(ix + 13, iz + 2) * 0.6).lerp(C.rockLight, hash2(ix - 21, iz + 8) * 0.35);
        B.setColorAt(k, _c);
        k++;
      }
    }
    B.count = k;
    B.instanceMatrix.needsUpdate = true;
    if (B.instanceColor) B.instanceColor.needsUpdate = true;
  }

  _recomputeMax() {
    let m = 0;
    const h = this.heights;
    for (let i = 0; i < h.length; i++) if (h[i] > m) m = h[i];
    this.maxHeight = m;
  }

  // ------------------------------------------------------------------ sampling
  /** Height at world (x,z). Interpolates on the same triangulation as the rendered mesh. */
  heightAt(x, z) {
    const n = this.n, V = this.V, inv = 1 / this.cell;
    let fx = x * inv, fz = z * inv;
    if (fx < 0) fx = 0; else if (fx > n - 1e-6) fx = n - 1e-6;
    if (fz < 0) fz = 0; else if (fz > n - 1e-6) fz = n - 1e-6;
    const ix = fx | 0, iz = fz | 0;
    fx -= ix; fz -= iz;
    const H = this.heights;
    const i = iz * V + ix;
    const h00 = H[i], h10 = H[i + 1], h01 = H[i + V], h11 = H[i + V + 1];
    if (((ix + iz) & 1) === 0) {
      // diagonal between (1,0) and (0,1)
      if (fx + fz <= 1) return h00 + fx * (h10 - h00) + fz * (h01 - h00);
      return h11 + (1 - fx) * (h01 - h11) + (1 - fz) * (h10 - h11);
    }
    // diagonal between (0,0) and (1,1)
    if (fx >= fz) return h00 + fx * (h10 - h00) + fz * (h11 - h10);
    return h00 + fz * (h01 - h00) + fx * (h11 - h01);
  }

  /** Unit normal into `out` (THREE.Vector3). */
  normalAt(x, z, out = new THREE.Vector3()) {
    const e = this.cell;
    const dx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const dz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return out.set(-dx, 1, -dz).normalize();
  }

  /** exposure altitude shift (m) of the slope around (x, z), measured over +-r meters (the face, not the bumps) */
  aspectShiftAt(x, z, r = 10) {
    const gx = (this.heightAt(x + r, z) - this.heightAt(x - r, z)) / (2 * r);
    const gz = (this.heightAt(x, z + r) - this.heightAt(x, z - r)) / (2 * r);
    return aspectShift(gx, gz);
  }

  /** rise/run (>= 0). */
  slopeAt(x, z) {
    const e = this.cell;
    const dx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const dz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return Math.sqrt(dx * dx + dz * dz);
  }

  isInside(x, z, margin = 0) {
    return x >= margin && z >= margin && x <= this.size - margin && z <= this.size - margin;
  }

  /**
   * Intersect a THREE.Raycaster with the heightfield (ray-march + bisection).
   * @returns {{x:number,y:number,z:number}|null}
   */
  raycast(raycaster, out) {
    const o = raycaster.ray.origin, d = raycaster.ray.direction;
    const size = this.size;
    const yTop = this.maxHeight + 2, yBot = -2;
    // slab clip against the map's bounding box
    let t0 = 0, t1 = Math.min(raycaster.far || 1e9, 8000);
    const clip = (oo, dd, lo, hi) => {
      if (Math.abs(dd) < 1e-9) return oo >= lo && oo <= hi;
      let a = (lo - oo) / dd, b = (hi - oo) / dd;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      return t0 <= t1;
    };
    if (!clip(o.x, d.x, 0, size) || !clip(o.y, d.y, yBot, yTop) || !clip(o.z, d.z, 0, size)) return null;
    const step = this.cell * 0.6;
    let tPrev = t0;
    let prevAbove = o.y + d.y * t0 - this.heightAt(o.x + d.x * t0, o.z + d.z * t0) >= 0;
    if (!prevAbove) return null; // ray starts underground
    for (let t = t0 + step; ; t += step) {
      if (t > t1) t = t1;
      const px = o.x + d.x * t, pz = o.z + d.z * t;
      const diff = o.y + d.y * t - this.heightAt(px, pz);
      if (diff < 0) {
        let a = tPrev, b = t;
        for (let k = 0; k < 12; k++) {
          const m = (a + b) * 0.5;
          const df = o.y + d.y * m - this.heightAt(o.x + d.x * m, o.z + d.z * m);
          if (df >= 0) a = m; else b = m;
        }
        const tt = (a + b) * 0.5;
        const x = o.x + d.x * tt, z = o.z + d.z * tt;
        const r = out || {};
        r.x = x; r.z = z; r.y = this.heightAt(x, z);
        return r;
      }
      if (t >= t1) return null;
      tPrev = t;
    }
  }

  // ------------------------------------------------------------------ rectangles
  /** iterate sample points of a rotated rectangle. fn(wx, wz) */
  _forRect(x, z, w, d, rot, fn, step = this.cell) {
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const nx = Math.max(1, Math.ceil(w / step)), nz = Math.max(1, Math.ceil(d / step));
    for (let i = 0; i <= nx; i++) {
      const lx = -w / 2 + (w * i) / nx;
      for (let j = 0; j <= nz; j++) {
        const lz = -d / 2 + (d * j) / nz;
        fn(x + lx * cs + lz * sn, z - lx * sn + lz * cs);
      }
    }
  }

  averageHeight(x, z, w, d, rot = 0) {
    let sum = 0, cnt = 0;
    this._forRect(x, z, w, d, rot, (wx, wz) => { sum += this.heightAt(wx, wz); cnt++; });
    return cnt ? sum / cnt : 0;
  }

  heightRange(x, z, w, d, rot = 0) {
    let min = Infinity, max = -Infinity;
    this._forRect(x, z, w, d, rot, (wx, wz) => {
      const h = this.heightAt(wx, wz);
      if (h < min) min = h;
      if (h > max) max = h;
    });
    return { min, max };
  }

  /**
   * Set heights under the rotated rectangle to h with a smooth 3 m falloff, update mesh + colors.
   * Does NOT write to state (the caller pushes into state.terrainEdits).
   */
  flatten(edit) {
    const r = this._applyFlatten(edit);
    if (!r) return;
    this._computeRock(r.ix0 - 1, r.ix1 + 1, r.iz0 - 1, r.iz1 + 1);
    this._writePositions(r.ix0, r.ix1, r.iz0, r.iz1);
    this._recolor(Math.max(0, r.ix0 - 1), Math.min(this.n, r.ix1 + 1), Math.max(0, r.iz0 - 1), Math.min(this.n, r.iz1 + 1));
    if (r.ix0 <= 0 || r.iz0 <= 0 || r.ix1 >= this.n || r.iz1 >= this.n) this._updateSkirtTop();
    this._recomputeMax();
    if (this.boulders?.count) this._placeBoulders();
    this.version++;
    this.game.events.emit('terrain:changed', { x: edit.x, z: edit.z, w: edit.w, d: edit.d });
  }

  /** modifies this.heights only; returns affected vertex bounds */
  _applyFlatten({ x, z, w, d, rot = 0, h }) {
    const R = FLATTEN_FALLOFF;
    const ext = Math.hypot(w, d) / 2 + R + 1;
    const ix0 = Math.max(0, Math.floor((x - ext) / this.cell)), ix1 = Math.min(this.n, Math.ceil((x + ext) / this.cell));
    const iz0 = Math.max(0, Math.floor((z - ext) / this.cell)), iz1 = Math.min(this.n, Math.ceil((z + ext) / this.cell));
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const hw = w / 2, hd = d / 2, V = this.V;
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const dx = ix * this.cell - x, dz = iz * this.cell - z;
        const lx = dx * cs - dz * sn;
        const lz = dx * sn + dz * cs;
        const ox = Math.max(Math.abs(lx) - hw, 0), oz = Math.max(Math.abs(lz) - hd, 0);
        const dist = Math.hypot(ox, oz);
        if (dist >= R) continue;
        const k = dist <= 0 ? 1 : 1 - smoothstep(0, R, dist);
        const i = iz * V + ix;
        this.heights[i] += (h - this.heights[i]) * k;
      }
    }
    return { ix0, ix1, iz0, iz1 };
  }

  // ------------------------------------------------------------------ mesh
  // Non-indexed "low-poly" mesh: every triangle owns its 3 vertices so each facet gets its own colour
  // (average of its corners + a face-normal cool tint + a tiny per-face brightness noise). Quad (ix,iz) = 6 vertices
  // at offset (iz*n+ix)*6; the triangulation matches heightAt().
  _buildMesh() {
    const n = this.n, V = this.V;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * n * 18), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * n * 18), 3));
    this.vcol = new Float32Array(V * V * 3);
    this.vcov = new Float32Array(V * V); // snow cover 0..1 per vertex (facet shading: cool tint on snow only)
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    addContours(mat); // 'alt' overlay: contour lines in the shader (src/world/contours.js)
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'terrain-mesh';
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);
    this._writePositions(0, n, 0, n);
    this._recolor(0, n, 0, n);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(this.size / 2, this.maxHeight / 2, this.size / 2), this.size * 0.85);
  }

  /** vertex index rectangle (inclusive) -> affected quad rectangle */
  _quadRect(ix0, ix1, iz0, iz1) {
    const n = this.n;
    return [Math.max(0, ix0 - 1), Math.min(n - 1, ix1), Math.max(0, iz0 - 1), Math.min(n - 1, iz1)];
  }

  _markRows(attr, qz0, qz1) {
    attr.clearUpdateRanges();
    if (qz0 === 0 && qz1 >= this.n - 1) { attr.needsUpdate = true; return; }
    attr.addUpdateRange(qz0 * this.n * 18, (qz1 - qz0 + 1) * this.n * 18);
    attr.needsUpdate = true;
  }

  _writePositions(ix0, ix1, iz0, iz1) {
    const pos = this.mesh.geometry.attributes.position;
    const a = pos.array, V = this.V, n = this.n, H = this.heights, cell = this.cell;
    const [qx0, qx1, qz0, qz1] = this._quadRect(ix0, ix1, iz0, iz1);
    for (let iz = qz0; iz <= qz1; iz++) {
      for (let ix = qx0; ix <= qx1; ix++) {
        const i00 = iz * V + ix;
        const i10 = i00 + 1, i01 = i00 + V, i11 = i01 + 1;
        const x0 = ix * cell, x1 = x0 + cell, z0 = iz * cell, z1 = z0 + cell;
        let o = (iz * n + ix) * 18;
        const put = (x, h, z) => { a[o++] = x; a[o++] = h; a[o++] = z; };
        if (((ix + iz) & 1) === 0) {
          put(x0, H[i00], z0); put(x0, H[i01], z1); put(x1, H[i10], z0);
          put(x1, H[i10], z0); put(x0, H[i01], z1); put(x1, H[i11], z1);
        } else {
          put(x0, H[i00], z0); put(x0, H[i01], z1); put(x1, H[i11], z1);
          put(x0, H[i00], z0); put(x1, H[i11], z1); put(x1, H[i10], z0);
        }
      }
    }
    this._markRows(pos, qz0, qz1);
  }

  /** Recompute colours for a vertex index rectangle (inclusive): per-vertex base colour, then per-facet colour. */
  _recolor(ix0, ix1, iz0, iz1) {
    this._recolorVertices(ix0, ix1, iz0, iz1);
    const col = this.mesh.geometry.attributes.color;
    const a = col.array, V = this.V, n = this.n, H = this.heights, cell = this.cell, vc = this.vcol, vv = this.vcov;
    const [qx0, qx1, qz0, qz1] = this._quadRect(ix0, ix1, iz0, iz1);
    const noiseAmt = this.overlay === 'none' ? 1 : 0.35;
    for (let iz = qz0; iz <= qz1; iz++) {
      for (let ix = qx0; ix <= qx1; ix++) {
        const i00 = iz * V + ix;
        const i10 = i00 + 1, i01 = i00 + V, i11 = i01 + 1;
        const even = ((ix + iz) & 1) === 0;
        // triangle corner vertex ids (same winding as _writePositions)
        const t0 = even ? [i00, i01, i10] : [i00, i01, i11];
        const t1 = even ? [i10, i01, i11] : [i00, i11, i10];
        let o = (iz * n + ix) * 18;
        for (let k = 0; k < 2; k++) {
          const tv = k === 0 ? t0 : t1;
          // face normal from the three corner heights (cell-sized right triangle legs)
          const ha = H[tv[0]], hb = H[tv[1]], hc = H[tv[2]];
          const ax = ((tv[1] % V) - (tv[0] % V)) * cell, az = (((tv[1] / V) | 0) - ((tv[0] / V) | 0)) * cell, ay = hb - ha;
          const bx = ((tv[2] % V) - (tv[0] % V)) * cell, bz = (((tv[2] / V) | 0) - ((tv[0] / V) | 0)) * cell, by = hc - ha;
          let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
          if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
          const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          const fl = (nx * SUN_DIR.x + ny * SUN_DIR.y + nz * SUN_DIR.z) / nl;      // facing the baked sun (-1..1)
          const away = 1 - smoothstep(0.25, 0.85, fl);                              // 0 lit .. 1 turned away
          const fh = hash2(ix * 2 + k, iz * 2 + 17) - 0.5;
          const r = (vc[tv[0] * 3] + vc[tv[1] * 3] + vc[tv[2] * 3]) / 3;
          const g = (vc[tv[0] * 3 + 1] + vc[tv[1] * 3 + 1] + vc[tv[2] * 3 + 1]) / 3;
          const b = (vc[tv[0] * 3 + 2] + vc[tv[1] * 3 + 2] + vc[tv[2] * 3 + 2]) / 3;
          _c.setRGB(r, g, b);
          if (this.overlay === 'none') {
            // snow faces turned away get the cool blue tint; bare ground just darkens a little
            const cov = vv ? (vv[tv[0]] + vv[tv[1]] + vv[tv[2]]) / 3 : 1;
            _c.lerp(C.coolShade, away * 0.4 * cov);
            if (cov < 1) _c.multiplyScalar(1 - away * 0.16 * (1 - cov));
          }
          const br = 1 + fh * 0.1 * noiseAmt;
          _c.r *= br; _c.g *= br * (1 + fh * 0.01); _c.b *= br * (1 - fh * 0.02);
          for (let v = 0; v < 3; v++) { a[o++] = _c.r; a[o++] = _c.g; a[o++] = _c.b; }
        }
      }
    }
    this._markRows(col, qz0, qz1);
  }

  /**
   * Snow cover 0..1 of a ground vertex (snow by altitude, see src/sim/snow.js): natural depth at its height, minus
   * exposure (sunny faces and steep banks lose their snow first), plus a two-scale noise so thin snow breaks into
   * patches instead of fading uniformly. Deep snow (>= ~SNOW_FULL_CM + exposure) is fully white everywhere.
   */
  _snowCover(depth, px, pz, nl, s, jitter) {
    if (depth >= SNOW_FULL_CM + 36) return 1;
    if (depth <= 0) return 0;
    const N = this._snowNoise || (this._snowNoise = createSimplex(((this.map.seed || 1) * 7 + 4242) | 0));
    const nz = N(px * 0.021, pz * 0.021) * 0.65 + N(px * 0.083 + 31, pz * 0.083 - 17) * 0.35;
    const sunny = smoothstep(0.62, 0.97, nl), steep = smoothstep(0.3, 0.85, s);
    const eff = depth - 12 * sunny - 10 * steep + nz * 14 + (jitter - 0.5) * 5;
    const k = smoothstep(SNOW_BARE_CM, SNOW_FULL_CM, eff);
    return smoothstep(0.3, 0.7, k); // crisp patches (low-poly facets average their corners)
  }

  /** per-vertex base colour (snow or bare ground by altitude / baked shade / plaza / rock / overlays) into this.vcol */
  _recolorVertices(ix0, ix1, iz0, iz1) {
    const a = this.vcol, V = this.V, H = this.heights, cell = this.cell, n = this.n;
    const cov = this.vcov;
    const mode = this.overlay;
    const homes = getHomes(this.map);
    const wst = this.game.state?.weather;
    for (let iz = Math.max(0, iz0 - 1); iz <= Math.min(n, iz1 + 1); iz++) {
      for (let ix = Math.max(0, ix0 - 1); ix <= Math.min(n, ix1 + 1); ix++) {
        const i = iz * V + ix;
        const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i;
        const zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
        const gx = (H[xp] - H[xm]) / ((xp - xm || 1) * cell);
        const gz = (H[zp] - H[zm]) / (((zp - zm) / V || 1) * cell);
        const s = Math.sqrt(gx * gx + gz * gz);
        // baked shading: lit sides are snow white, shaded sides get a cool blue tint
        const nl = clamp((-gx * SUN_DIR.x + SUN_DIR.y - gz * SUN_DIR.z) / Math.sqrt(1 + s * s), 0, 1);
        const jitter = hash2(ix, iz);
        _c.copy(C.shade).lerp(C.snow, smoothstep(0.45, 0.95, nl));
        const px = ix * cell, pz = iz * cell;
        // snow by altitude: thin snow breaks into patches, bare = alpine meadow / dry grass / brown earth
        const gl = this.glacier ? this.glacier[i] : 0;
        const depth = glacierDepth(naturalDepthAt(wst, H[i] + aspectShift(gx, gz)), gl); // north faces keep their snow; glaciers never bare
        const sc = this._snowCover(depth, px, pz, nl, s, jitter);
        if (cov) cov[i] = sc;
        if (sc < 1) {
          const g = _tmpG;
          const N = this._snowNoise;
          const tone = N ? N(px * 0.009 + 57, pz * 0.009 - 23) * 0.5 + 0.5 : 0.5; // soft patchwork of grass tones
          g.copy(C.meadow).lerp(C.straw, clamp(tone * 0.8 + nl * 0.3 - 0.2 + (jitter - 0.5) * 0.15, 0, 1));
          const dirt = clamp(smoothstep(0.32, 0.75, s) + (jitter - 0.5) * 0.3, 0, 1);
          if (dirt > 0) g.lerp(C.earth, dirt * 0.85);
          if (s > 0.6) g.lerp(C.earthDark, smoothstep(0.6, 0.95, s) * 0.5);
          g.multiplyScalar(0.86 + 0.18 * nl);      // baked light on the ground
          // the edge of a snow patch is a little grey (old, wet snow)
          if (sc > 0) _c.lerp(_tmpRock.copy(C.shade).lerp(C.rockLight, 0.25), (1 - sc) * sc * 0.6);
          _c.lerp(g, 1 - sc);
        }
        // forest floor under the firs (src/world/trees.js forest mask): greyer snow / dark needles, so a forest reads
        // as one mass even where the instances are sparse
        const fm = this.forest ? this.forest[i] : 0;
        if (fm > 0) _c.lerp(_tmpD.copy(C.forestFloor).lerp(C.forestSnow, sc), fm * 0.55);
        let dh = Infinity;
        for (const hm of homes) dh = Math.min(dh, Math.hypot(px - hm.x, pz - hm.z));
        const plaza = (1 - smoothstep(VILLAGE_FLAT - 14, VILLAGE_FLAT + 6, dh)) * 0.45;
        if (plaza > 0) _c.lerp(sc >= 1 ? C.plaza : _tmpD.copy(C.plazaBare).lerp(C.plaza, sc), plaza);
        // rock: the rock grid (bands / cliffs) is fully rock-coloured; very steep snow gets a light grey hint
        const rk = this.rock[i];
        const rockK = Math.max(smoothstep(0.3, 0.55, rk), 0.45 * smoothstep(0.78 + jitter * 0.12, 1.05 + jitter * 0.12, s));
        if (rockK > 0) {
          const rc = _tmpRock.copy(C.rock).lerp(C.rockDark, clamp(0.5 - nl * 0.6 + jitter * 0.3, 0, 1));
          if (nl > 0.7) rc.lerp(C.rockLight, (nl - 0.7) * 1.2);
          // darker strata, slightly tilted
          const st = Math.sin(H[i] * 0.62 + px * 0.011 - pz * 0.008 + jitter * 1.4);
          if (st > 0.3) rc.lerp(C.rockStrata, (st - 0.3) * 0.6);
          _c.lerp(rc, rockK);
        }
        // glacier: blue-white ice under the snow, crevasse stripes across the flow; moraine (grey-brown) at the snout
        if (gl > 0.02) {
          const u = -(px * gx + pz * gz) / Math.max(0.05, s); // distance along the flow (downhill)
          const st = Math.sin(u * 0.09 + jitter * 0.8);
          // generated glaciers (real-terrain maps: smooth ice surface) crack only where the ice steepens (icefalls)
          const crev = this._genIce ? smoothstep(0.3, 0.5, s) : smoothstep(0.12, 0.35, s);
          const ice = _tmpD.copy(C.ice).lerp(C.iceDeep, smoothstep(0.55, 0.95, st) * crev * 0.8 + (1 - nl) * 0.25);
          _c.lerp(ice, smoothstep(0.05, 0.55, gl) * 0.62);
        }
        const mo = this.moraine ? this.moraine[i] : 0;
        if (mo > 0.02) _c.lerp(_tmpRock.copy(C.moraine).lerp(C.rockDark, jitter * 0.4), smoothstep(0.05, 0.6, mo) * 0.7);
        // subtle per-vertex brightness variation (hand-painted feel)
        const v = 1 + (jitter - 0.5) * 0.03;
        _c.r *= v; _c.g *= v; _c.b *= v;
        if (mode === 'slope') {
          const t = rk > 0.5 ? C.rock : s <= PISTE.DIFFICULTY_THRESHOLDS[0] ? C.green : s <= PISTE.DIFFICULTY_THRESHOLDS[1] ? C.blue : s <= PISTE.DIFFICULTY_THRESHOLDS[2] ? C.red : s <= PISTE.MAX_SLOPE ? C.black : C.rock;
          _c.lerp(t, 0.68);
        } else if (mode === 'alt') {
          _c.lerp(C_ALT_PAPER, 0.3); // lighter, map-like ground so the contour lines read
        } else if (mode === 'patrol') {
          _c.lerp(C_ALT_PAPER, 0.5); // ski patrol coverage: plain light ground, the pistes carry the colours
        } else if (mode === 'snow') {
          // the real band model: natural depth at this altitude (pistes show their own depth, machine snow included)
          _c.lerp(snowOverlayColor(depth, _tmpD), 0.6);
        }
        if (this.tint) this.tint(px, pz, _c); // optional hook: land ownership (src/sim/zones.js dims unowned land)
        a[i * 3] = _c.r; a[i * 3 + 1] = _c.g; a[i * 3 + 2] = _c.b;
      }
    }
  }

  /** 'none' | 'slope' | 'snow' | 'alt' (contour lines + lighter ground) | 'patrol' (ski patrol coverage on the pistes) */
  setOverlay(mode) {
    if (mode !== 'slope' && mode !== 'snow' && mode !== 'alt' && mode !== 'patrol') mode = 'none';
    if (mode === this.overlay) return;
    this.overlay = mode;
    setContours(mode === 'alt');
    this._recolor(0, this.n, 0, this.n);
    this.game.events.emit('overlay:changed', { mode });
  }

  // ------------------------------------------------------------------ skirt (diorama edge)
  _buildSkirt() {
    const V = this.V;
    // 4 edges x V columns x 3 rings (top, mid, bottom) + bottom cap
    const cols = 4 * V;
    const pos = new Float32Array((cols * 3 + 4) * 3);
    const colr = new Float32Array((cols * 3 + 4) * 3);
    const idx = [];
    const ringColor = [C.skirtTop, C.skirtMid, C.skirtLow];
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < 3; r++) {
        const vi = c * 3 + r;
        const cc = ringColor[r];
        const shade = 1 + (hash2(c, r + 7) - 0.5) * 0.08;
        colr[vi * 3] = cc.r * shade; colr[vi * 3 + 1] = cc.g * shade; colr[vi * 3 + 2] = cc.b * shade;
      }
    }
    for (let e = 0; e < 4; e++) {
      for (let i = 0; i < V - 1; i++) {
        const c0 = e * V + i, c1 = c0 + 1;
        for (let r = 0; r < 2; r++) {
          const a = c0 * 3 + r, b = c1 * 3 + r, c = c0 * 3 + r + 1, d = c1 * 3 + r + 1;
          idx.push(a, c, b, b, c, d);
        }
      }
    }
    // bottom cap
    const cap = cols * 3;
    const S = this.size;
    const capPts = [[0, 0], [S, 0], [S, S], [0, S]];
    for (let k = 0; k < 4; k++) {
      pos[(cap + k) * 3] = capPts[k][0]; pos[(cap + k) * 3 + 1] = -SKIRT_DEPTH; pos[(cap + k) * 3 + 2] = capPts[k][1];
      colr[(cap + k) * 3] = C.skirtLow.r * 0.85; colr[(cap + k) * 3 + 1] = C.skirtLow.g * 0.85; colr[(cap + k) * 3 + 2] = C.skirtLow.b * 0.9;
    }
    idx.push(cap, cap + 1, cap + 2, cap, cap + 2, cap + 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    geo.setIndex(idx);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
    this.skirt = new THREE.Mesh(geo, mat);
    this.skirt.name = 'terrain-skirt';
    this.skirt.frustumCulled = false;
    this.group.add(this.skirt);
    this._updateSkirtTop();
  }

  _updateSkirtTop() {
    if (!this.skirt) return;
    const V = this.V, n = this.n, H = this.heights, cell = this.cell;
    const p = this.skirt.geometry.attributes.position;
    const a = p.array;
    for (let e = 0; e < 4; e++) {
      for (let i = 0; i < V; i++) {
        let x, z, h;
        if (e === 0) { x = i * cell; z = 0; h = H[i]; }                       // north edge (z=0)
        else if (e === 1) { x = this.size; z = i * cell; h = H[i * V + n]; }  // east
        else if (e === 2) { x = i * cell; z = this.size; h = H[n * V + i]; }  // south
        else { x = 0; z = i * cell; h = H[i * V]; }                            // west
        const base = (e * V + i) * 3;
        const mid = h * 0.35 - 8;
        a[(base) * 3] = x; a[(base) * 3 + 1] = h - 0.4; a[(base) * 3 + 2] = z;
        a[(base + 1) * 3] = x; a[(base + 1) * 3 + 1] = Math.min(mid, h - 6); a[(base + 1) * 3 + 2] = z;
        a[(base + 2) * 3] = x; a[(base + 2) * 3 + 1] = -SKIRT_DEPTH; a[(base + 2) * 3 + 2] = z;
      }
    }
    p.needsUpdate = true;
  }
}

const _tmpRock = new THREE.Color();
const MAX_BOULDERS = 700;
const _bm = new THREE.Matrix4(), _bp = new THREE.Vector3(), _bq = new THREE.Quaternion(), _bs = new THREE.Vector3(), _be = new THREE.Euler();
const _tmpD = new THREE.Color();
const _tmpG = new THREE.Color();

/** cheap deterministic 2D hash in [0,1) */
function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
