// Terrain: heightmap, mesh, sampling, raycast, flatten, overlays.
// World coords: x,z in [0,size], y up. Rotation convention for rectangles (rot, radians) is three.js
// rotation.y: local (lx,lz) -> world x = cx + lx*cos + lz*sin ; z = cz - lx*sin + lz*cos.
import * as THREE from 'three';
import { generateHeights, gridFor, VILLAGE_FLAT, ROCK_HOME_CLEAR } from './heightgen.js';
import { smoothstep, clamp, createSimplex } from '../core/rng.js';
import { PISTE } from '../config/balance.js';
import { getHomes } from '../config/maps.js';
import { DAM } from './lakes.js';
import { buildLakeMeshes, tintLakes } from './lakeMesh.js';
import { addContours, setContours } from './contours.js';
import { naturalDepthAt, aspectShift, aspectVersion, SNOW_FULL_CM, SNOW_BARE_CM, glacierDepth } from '../sim/snow.js';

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
  // under DENSE stands only (src/world/trees.js forest mask, smooth ~30 m): a light tint, the trees make the mass
  forestSnow: new THREE.Color('#b2bec3'),  // shaded snow with needles under the crowns
  forestFloor: new THREE.Color('#6f7458'), // bare forest floor (needles, moss)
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

const OVERLAY_ID = { none: 0, slope: 1, snow: 2, alt: 3, patrol: 4, mood: 4 }; // mood: lighter ground (as patrol), the skiers carry the colours
const OVERLAY_GLSL = `varying vec3 vOvl;
uniform float uOverlay;
uniform vec4 uSlopeT, uDepthT;
uniform vec3 uGreen, uBlue, uRed, uBlack, uRock, uDLow, uDMid, uDGood, uDDeep, uPaper;
vec3 snowScale(float d) {
  if (d < uDepthT.x) return uDLow;
  if (d < uDepthT.y) return mix(uDLow, uDMid, (d - uDepthT.x) / (uDepthT.y - uDepthT.x));
  if (d < uDepthT.z) return mix(uDMid, uDGood, (d - uDepthT.y) / (uDepthT.z - uDepthT.y));
  return mix(uDGood, uDDeep, clamp((d - uDepthT.z) / (uDepthT.w - uDepthT.z), 0.0, 1.0));
}`;
const OVERLAY_FRAG = `
  if (uOverlay > 0.5) {
    if (uOverlay < 1.5) {
      float s = vOvl.x * 2.0;
      vec3 t = vOvl.z > 0.5 ? uRock : s <= uSlopeT.x ? uGreen : s <= uSlopeT.y ? uBlue : s <= uSlopeT.z ? uRed : s <= uSlopeT.w ? uBlack : uRock;
      diffuseColor.rgb = mix(diffuseColor.rgb, t, 0.68);
    } else if (uOverlay < 2.5) diffuseColor.rgb = mix(diffuseColor.rgb, snowScale(vOvl.y * 250.0), 0.6);
    else diffuseColor.rgb = mix(diffuseColor.rgb, uPaper, uOverlay < 3.5 ? 0.3 : 0.5);
  }`;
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
    // render stride: the drawn mesh samples every rs-th heightmap vertex (quality preset terrainStride, big grids only:
    // phones). Heights, picking, slopes and every placement keep the full grid; only the drawn triangles get coarser.
    const rs = (game.quality && game.quality.terrainStride) | 0;
    this.rs = rs > 1 && n >= 800 && n % rs === 0 ? rs : 1;
    this.m = n / this.rs; // drawn quads per side
    this.heights = new Float32Array(this.V * this.V);
    this.base = null; // the ground without the shaping under the pistes (src/entities/pisteGround.js); null = same as heights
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
    this.lakes = null;     // real resorts: {mask, lakes: [...]} (src/world/lakes.js), or null
    this.lakeMeshes = [];
    this._ix0 = 0; this._ix1 = 0; this._iz0 = 0; this._iz1 = 0; // scratch
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    this._generate();
    this._buildMesh();
    this._buildSkirt();
    this._buildBoulders();
    this._buildLakes();
    this.game.scene.add(this.group);
    // snow by altitude: recolour when the natural snow profile changes (night, new season, load)
    this._offSnow = this.game.events?.on('snow:changed', (e) => { if (!e || e.bands !== false) this.recolorSnow(); this._tintLakes(); });
    this._offIce = this.game.events?.on('weather:changed', () => this._tintLakes()); // guests: snapshots, no snow:changed
  }

  /** full recolour after a snow change (cost: see docs/ARCHITECTURE.md "Amendment: snow by altitude") */
  recolorSnow() {
    if (this.mesh) this._recolor(0, this.n, 0, this.n, true);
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
    this.naturalHeights = null; // the trees are already placed (only Trees.init reads it)
    this._writePositions(0, this.n, 0, this.n);
    this._recolor(0, this.n, 0, this.n);
    this._updateSkirtTop();
    this._placeBoulders();
    this._buildLakes();
    this.version++;
  }

  dispose() {
    this._offSnow?.(); this._offIce?.();
    this._baseN?.value.dispose();
    this.group.removeFromParent();
    for (const m of [this.mesh, this.skirt, this.boulders, ...this.lakeMeshes]) {
      if (m) { m.geometry.dispose(); m.material.dispose(); m.dispose?.(); }
    }
    this.mesh = this.skirt = this.boulders = null;
  }

  _generate() {
    const g = generateHeights(this.map);
    this.heights.set(g.heights);
    this.base = null;
    this.rockMask.set(g.rock);
    this.glacier = g.glacier || null; this.moraine = g.moraine || null;
    this.road = g.road || null;
    this.lakes = g.lakes || null;
    this.maxHeight = g.maxHeight;
    // the unedited ground, kept only while it differs: the trees are placed on it (src/world/forest.js), so a
    // flattened building site never moves a tree index; src/world/trees.js drops it once placed
    const edits = this.game.state.terrainEdits || [];
    this.naturalHeights = edits.length ? g.heights : null;
    for (const e of edits) this._applyFlatten(e);
    this._recomputeMax();
    this._computeRock(0, this.n, 0, this.n);
  }

  // ------------------------------------------------------------------ rock
  /**
   * Rock grid for a vertex rectangle (inclusive): rock-band faces (heightgen mask) where the ground is still
   * steep, plus any ground steeper than ~100 % (cliffs, needles: too steep for a piste anyway). Never within ROCK_HOME_CLEAR of a village.
   */
  _computeRock(ix0, ix1, iz0, iz1) {
    const V = this.V, n = this.n, H = this.base || this.heights, cell = this.cell, M = this.rockMask, R = this.rock;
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

  /** true on a lake or a dam: nothing is built there, cable lifts fly over it */
  isWater(x, z) { return this.lakes !== null && this._lakeCode(x, z) !== 0; }

  /** the lake at (x, z) ({name, level, ...}) or null; dams are not lakes */
  lakeAt(x, z) {
    if (!this.lakes) return null;
    const c = this._lakeCode(x, z);
    return c && c !== DAM ? this.lakes.lakes[c - 1] : null;
  }

  _lakeCode(x, z) {
    const ix = clamp(Math.round(x / this.cell), 0, this.n), iz = clamp(Math.round(z / this.cell), 0, this.n);
    return this.lakes.mask[iz * this.V + ix];
  }

  _buildLakes() {
    for (const m of this.lakeMeshes) { m.removeFromParent(); m.geometry.dispose(); m.material.dispose(); }
    this.lakeMeshes = this.lakes && !this.game.headless ? buildLakeMeshes(this) : [];
    for (const m of this.lakeMeshes) this.group.add(m);
    this._iceSig = '';
    this._tintLakes();
  }

  /** lakes freeze and thaw with the weather (src/sim/lakeIce.js); cheap when nothing changed */
  _tintLakes() {
    const m = this.lakeMeshes[0], w = this.game.state.weather;
    if (!m || m.name !== 'lakes') return;
    const sig = `${w.iceBands}|${w.snowBands}`;
    if (sig === this._iceSig) return;
    this._iceSig = sig;
    tintLakes(m, this.lakes.lakes, w, this.game.state.time.day || 1, this.maxHeight);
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
    this.boulders.castShadow = true; // shadow caster whatever the quality: renderer.shadowMap.enabled decides (src/core/quality.js)
    this.group.add(this.boulders);
    this._placeBoulders();
  }

  /** deterministic boulders at the foot of rock faces (still inside the rock area, so never on a piste) */
  _placeBoulders() {
    if (this.game.headless) return; // props only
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
    const h = (this.base || this.heights);
    for (let i = 0; i < h.length; i++) if (h[i] > m) m = h[i];
    this.maxHeight = m;
  }

  // ------------------------------------------------------------------ sampling
  /** Height at world (x,z). Interpolates on the same triangulation as the rendered mesh. */
  heightAt(x, z) { return this._sample(this.heights, x, z); }

  /** ground without the shaping under the pistes: everything the simulation computes from the ground (slopes, colours, snow) */
  baseHeightAt(x, z) { return this._sample(this.base || this.heights, x, z); }

  _sample(H, x, z) {
    const n = this.n, V = this.V, inv = 1 / this.cell;
    let fx = x * inv, fz = z * inv;
    if (fx < 0) fx = 0; else if (fx > n - 1e-6) fx = n - 1e-6;
    if (fz < 0) fz = 0; else if (fz > n - 1e-6) fz = n - 1e-6;
    const ix = fx | 0, iz = fz | 0;
    fx -= ix; fz -= iz;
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
    const gx = (this.baseHeightAt(x + r, z) - this.baseHeightAt(x - r, z)) / (2 * r);
    const gz = (this.baseHeightAt(x, z + r) - this.baseHeightAt(x, z - r)) / (2 * r);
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
    if (this.mesh) this._lightShaped([[r.ix0, r.ix1, r.iz0, r.iz1]]);
    this._recomputeMax();
    if (this.boulders?.count) this._placeBoulders();
    this.version++;
    this.game.events.emit('terrain:changed', { x: edit.x, z: edit.z, w: edit.w, d: edit.d });
  }

  /** heights changed under the pistes (src/entities/pisteGround.js): redraw these vertex rectangles [ix0, ix1, iz0, iz1] */
  redraw(rects) {
    if (!rects.length || !this.mesh) return;
    let z0 = Infinity, z1 = -1, edge = false;
    const n = this.n;
    for (const [ix0, ix1, iz0, iz1] of rects) {
      this._writePositions(ix0, ix1, iz0, iz1);
      this._recolor(Math.max(0, ix0 - 1), Math.min(n, ix1 + 1), Math.max(0, iz0 - 1), Math.min(n, iz1 + 1));
      z0 = Math.min(z0, iz0); z1 = Math.max(z1, iz1);
      edge = edge || ix0 <= 0 || iz0 <= 0 || ix1 >= n || iz1 >= n;
    }
    const q = this._quadRect(0, n, Math.max(0, z0 - 1), Math.min(n, z1 + 1)), A = this.mesh.geometry.attributes; // one upload for all of them
    for (const k of ['position', 'color', 'ovl']) this._markRows(A[k], q[2], q[3]);
    if (edge) this._updateSkirtTop();
    this._lightShaped(rects);
    this.version++;
  }

  /**
   * Light of the shaped ground: near the pistes it is lit mostly like the natural ground, so the banks stay discreet.
   * Texture, one texel per vertex: normal of this.base (x, z) and how much to use it. Rewritten in the given rectangles.
   */
  _lightShaped(rects) {
    const V = this.V, n = this.n, H = this.heights, B = this.base, c2 = 2 * this.cell;
    if (!B) return;
    let tex = this._baseN.value;
    if (tex.image.width !== V) {
      tex.dispose();
      tex = new THREE.DataTexture(new Uint8Array(V * V * 4), V, V);
      tex.magFilter = tex.minFilter = THREE.LinearFilter;
      this._baseN.value = tex;
    }
    const a = tex.image.data;
    for (const [x0, x1, z0, z1] of rects) for (let iz = Math.max(1, z0 - 1); iz <= Math.min(n - 1, z1 + 1); iz++) for (let ix = Math.max(1, x0 - 1); ix <= Math.min(n - 1, x1 + 1); ix++) {
      const i = iz * V + ix, o = i * 4;
      const on = H[i] !== B[i] || H[i - 1] !== B[i - 1] || H[i + 1] !== B[i + 1] || H[i - V] !== B[i - V] || H[i + V] !== B[i + V];
      const gx = (B[i + 1] - B[i - 1]) / c2, gz = (B[i + V] - B[i - V]) / c2, l = Math.sqrt(1 + gx * gx + gz * gz);
      a[o] = 127.5 - (gx / l) * 127.5; a[o + 1] = 127.5 - (gz / l) * 127.5; a[o + 2] = on ? 255 : 0; a[o + 3] = 255;
    }
    tex.needsUpdate = true;
  }

  /** modifies the heights only; returns affected vertex bounds */
  _applyFlatten({ x, z, w, d, rot = 0, h, fall }) {
    const R = fall || FLATTEN_FALLOFF; // fall: wider bank for a terrace on steep ground (saved with the edit)
    const ext = Math.hypot(w, d) / 2 + R + 1;
    const ix0 = Math.max(0, Math.floor((x - ext) / this.cell)), ix1 = Math.min(this.n, Math.ceil((x + ext) / this.cell));
    const iz0 = Math.max(0, Math.floor((z - ext) / this.cell)), iz1 = Math.min(this.n, Math.ceil((z + ext) / this.cell));
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const hw = w / 2, hd = d / 2, V = this.V, B = this.base;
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
        if (B) this.heights[i] = B[i] += (h - B[i]) * k; // the pistes around shape it again (PisteSystem)
        else this.heights[i] += (h - this.heights[i]) * k;
      }
    }
    return { ix0, ix1, iz0, iz1 };
  }

  // ------------------------------------------------------------------ mesh
  // Non-indexed "low-poly" mesh: every triangle owns its 3 vertices so each facet gets its own colour
  // (average of its corners + a face-normal cool tint + a tiny per-face brightness noise). Quad (ix,iz) = 6 vertices
  // at offset (iz*n+ix)*6; the triangulation matches heightAt().
  _buildMesh() {
    const n = this.n, V = this.V, m = this.m;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m * m * 18), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Uint8ClampedArray(m * m * 18), 3, true)); // normalized 8-bit (clamps and rounds on write): 4x less memory / upload
    // per-face data for the GPU overlays (slope / snow depth / rock, flat per face; see _overlayShader)
    geo.setAttribute('ovl', new THREE.BufferAttribute(new Uint8ClampedArray(m * m * 18), 3, true));
    this.vcol = new Float32Array(V * V * 3);   // per-vertex colour (the 'none' look, land tint included)
    this.vslope = new Float32Array(V * V);     // slope per vertex
    this.vdepth = new Float32Array(V * V);     // natural snow depth per vertex (cm)
    this.fAway = new Uint8Array(m * m * 2);    // per face: turned away from the baked sun 0..1 (x255; depends on heights only)
    this.fHash = new Uint8Array(m * m * 2);    // per face: brightness noise 0..1 (x255; -0.5 applied when painting)
    this._nzC = new Float32Array(V * V).fill(NaN);   // cached snow-patch noise (depends on the position only)
    this._toneC = new Float32Array(V * V).fill(NaN); // cached grass-tone noise
    this._offC = new Float32Array(V * V).fill(NaN);  // cached exposure offset of the snow cover (depends on the terrain only)
    this._dirty = new Uint8Array(V * V);       // vertices changed by a snow-only recolour (facets to redo)
    this.vcov = new Float32Array(V * V); // snow cover 0..1 per vertex (facet shading: cool tint on snow only)
    // render stride: drawn vertices within one stride of a road (cut banks would cover the road between two coarse
    // vertices) are drawn no higher than the road next to them, see _drawnH
    this._roadNear = null;
    const rm = this.road && this.road.mask, rs = this.rs;
    if (rm && rs > 1) {
      const near = (this._roadNear = new Uint8Array(V * V));
      for (let iz = 0; iz <= n; iz++) for (let ix = 0; ix <= n; ix++) {
        if (rm[iz * V + ix] !== 1) continue;
        for (let z = Math.max(0, iz - rs); z <= Math.min(n, iz + rs); z++) for (let x = Math.max(0, ix - rs); x <= Math.min(n, ix + rs); x++) near[z * V + x] = 1;
      }
    }
    this._baseN = { value: noShade() };
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    addContours(mat); // 'alt' overlay: contour lines in the shader (src/world/contours.js)
    this._overlayShader(mat); // 'slope' / 'snow' / 'alt' / 'patrol' ground tints in the shader (no CPU recolour on a switch)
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
    const m = this.m, rs = this.rs;
    return [Math.max(0, Math.floor(ix0 / rs) - 1), Math.min(m - 1, Math.floor(ix1 / rs)), Math.max(0, Math.floor(iz0 / rs) - 1), Math.min(m - 1, Math.floor(iz1 / rs))];
  }

  _markRows(attr, qz0, qz1) {
    attr.clearUpdateRanges();
    if (qz0 === 0 && qz1 >= this.m - 1) { attr.needsUpdate = true; return; }
    attr.addUpdateRange(qz0 * this.m * 18, (qz1 - qz0 + 1) * this.m * 18);
    attr.needsUpdate = true;
  }

  /** height of a drawn vertex: the heightmap, but never above a road within one render stride (see _buildMesh) */
  _drawnH(ix, iz) {
    const V = this.V, i = iz * V + ix, H = this.heights;
    if (!this._roadNear || !this._roadNear[i]) return H[i];
    const rm = this.road.mask, rs = this.rs, n = this.n;
    let h = H[i];
    for (let z = Math.max(0, iz - rs); z <= Math.min(n, iz + rs); z++) for (let x = Math.max(0, ix - rs); x <= Math.min(n, ix + rs); x++) {
      const j = z * V + x;
      if (rm[j] === 1 && H[j] < h) h = H[j];
    }
    return h;
  }

  _writePositions(ix0, ix1, iz0, iz1) {
    const pos = this.mesh.geometry.attributes.position;
    const a = pos.array, V = this.V, n = this.m, H = this.heights, B = this.base || H, rs = this.rs, cell = this.cell * rs;
    const [qx0, qx1, qz0, qz1] = this._quadRect(ix0, ix1, iz0, iz1);
    const away = this.fAway, fhash = this.fHash;
    for (let iz = qz0; iz <= qz1; iz++) {
      for (let ix = qx0; ix <= qx1; ix++) {
        const f = (iz * n + ix) * 2;
        let h00, h10, h01, h11;
        if (rs === 1) {
          const i00 = iz * V + ix;
          h00 = H[i00]; h10 = H[i00 + 1]; h01 = H[i00 + V]; h11 = H[i00 + V + 1];
        } else {
          const gx = ix * rs, gz = iz * rs;
          h00 = this._drawnH(gx, gz); h10 = this._drawnH(gx + rs, gz); h01 = this._drawnH(gx, gz + rs); h11 = this._drawnH(gx + rs, gz + rs);
        }
        // baked shade: from the ground without the shaping under the pistes, or its banks would look like dirty edges
        const k00 = iz * rs * V + ix * rs, k10 = k00 + rs, k01 = k00 + rs * V, k11 = k01 + rs;
        const b00 = h00 + B[k00] - H[k00], b10 = h10 + B[k10] - H[k10], b01 = h01 + B[k01] - H[k01], b11 = h11 + B[k11] - H[k11];
        if (((ix + iz) & 1) === 0) { // triangles (00 01 10) and (10 01 11)
          away[f] = faceAway(b00, b01, b10, 0, 1, 1, 0, cell) * 255 + 0.5;
          away[f + 1] = faceAway(b10, b01, b11, -1, 1, 0, 1, cell) * 255 + 0.5;
        } else {                      // (00 01 11) and (00 11 10)
          away[f] = faceAway(b00, b01, b11, 0, 1, 1, 1, cell) * 255 + 0.5;
          away[f + 1] = faceAway(b00, b11, b10, 1, 1, 1, 0, cell) * 255 + 0.5;
        }
        fhash[f] = hash2(ix * 2, iz * 2 + 17) * 255 + 0.5; fhash[f + 1] = hash2(ix * 2 + 1, iz * 2 + 17) * 255 + 0.5;
        const x0 = ix * cell, x1 = x0 + cell, z0 = iz * cell, z1 = z0 + cell;
        let o = (iz * n + ix) * 18;
        const put = (x, h, z) => { a[o++] = x; a[o++] = h; a[o++] = z; };
        if (((ix + iz) & 1) === 0) {
          put(x0, h00, z0); put(x0, h01, z1); put(x1, h10, z0);
          put(x1, h10, z0); put(x0, h01, z1); put(x1, h11, z1);
        } else {
          put(x0, h00, z0); put(x0, h01, z1); put(x1, h11, z1);
          put(x0, h00, z0); put(x1, h11, z1); put(x1, h10, z0);
        }
      }
    }
    this._markRows(pos, qz0, qz1);
  }

  /**
   * Recompute colours for a vertex index rectangle (inclusive): per-vertex colour (heavy pass), then per-facet colour
   * and overlay data. snowOnly: only the snow changed (recolorSnow), so vertices whose snow cover cannot have changed
   * (same depth, or deep snow / bare ground before and after) and the facets around them are skipped. The overlays themselves are drawn by the shader (setOverlay does not recolour).
   */
  _recolor(ix0, ix1, iz0, iz1, snowOnly = false) {
    if (this.game.headless) return; // colours only draw (headless playtests, src/core/game.js)
    this._recolorVertices(ix0, ix1, iz0, iz1, snowOnly);
    const [qx0, qx1, qz0, qz1] = this._quadRect(ix0, ix1, iz0, iz1);
    this._facets(qx0, qx1, qz0, qz1, snowOnly);
  }

  /** per-facet colour + overlay data of the quad rectangle (inclusive) from the vertex data and the cached face data */
  _facets(qx0, qx1, qz0, qz1, dirtyOnly = false) {
    const geo = this.mesh.geometry, col = geo.attributes.color, ov = geo.attributes.ovl;
    const a = col.array, w = ov.array, V = this.V, n = this.m, rs = this.rs, vc = this.vcol, vv = this.vcov, away = this.fAway, fhash = this.fHash;
    const vs = this.vslope, vd = this.vdepth, rk = this.rock, dirty = this._dirty;
    let rz0 = qz1 + 1, rz1 = qz0 - 1;
    const cs = C.coolShade, csr = cs.r, csg = cs.g, csb = cs.b, k3 = 1 / 3, kA = 0.4 / 255, kH = 0.1 / 255;
    const kS = 255 / 2 / 3, kD = 255 / 250 / 3, kR = 255 / 3; // slope / 2, depth / 250 cm, rock: averaged over 3 corners
    for (let iz = qz0; iz <= qz1; iz++) {
      for (let ix = qx0; ix <= qx1; ix++) {
        const i00 = iz * rs * V + ix * rs, i10 = i00 + rs, i01 = i00 + rs * V, i11 = i01 + rs;
        if (dirtyOnly) {
          if (!(dirty[i00] | dirty[i10] | dirty[i01] | dirty[i11])) continue;
          if (iz < rz0) rz0 = iz;
          rz1 = iz;
        }
        const e00 = i00 * 3, e10 = i10 * 3, e01 = i01 * 3, e11 = i11 * 3;
        const r00 = vc[e00], g00 = vc[e00 + 1], b00 = vc[e00 + 2], r10 = vc[e10], g10 = vc[e10 + 1], b10 = vc[e10 + 2];
        const r01 = vc[e01], g01 = vc[e01 + 1], b01 = vc[e01 + 2], r11 = vc[e11], g11 = vc[e11 + 1], b11 = vc[e11 + 2];
        const even = ((ix + iz) & 1) === 0;
        let o = (iz * n + ix) * 18, f = (iz * n + ix) * 2;
        for (let k = 0; k < 2; k++, f++) {
          // triangle corners (same winding as _writePositions): even (00 01 10) (10 01 11), odd (00 01 11) (00 11 10)
          const u = k === 0 || !even ? i00 : i10;
          const m = k === 0 || even ? i01 : i11;
          const x = k === 0 ? (even ? i10 : i11) : even ? i11 : i10;
          let r, g, b;
          if (k === 0) {
            if (even) { r = r00 + r01 + r10; g = g00 + g01 + g10; b = b00 + b01 + b10; }
            else { r = r00 + r01 + r11; g = g00 + g01 + g11; b = b00 + b01 + b11; }
          } else if (even) { r = r10 + r01 + r11; g = g10 + g01 + g11; b = b10 + b01 + b11; }
          else { r = r00 + r11 + r10; g = g00 + g11 + g10; b = b00 + b11 + b10; }
          r *= k3; g *= k3; b *= k3;
          // snow faces turned away get the cool blue tint; bare ground just darkens a little
          const cov = vv[u] + vv[m] + vv[x];
          const covA = cov * k3, t = away[f] * kA * covA;
          r += (csr - r) * t; g += (csg - g) * t; b += (csb - b) * t;
          if (covA < 1) { const q = 1 - away[f] * (0.16 / 255) * (1 - covA); r *= q; g *= q; b *= q; }
          const fh = fhash[f] / 255 - 0.5, br = 1 + fh * 0.1;
          r *= br; g *= br * (1 + fh * 0.01); b *= br * (1 - fh * 0.02);
          const R = r * 255, G = g * 255, B = b * 255; // Uint8ClampedArray clamps + rounds
          a[o] = R; a[o + 1] = G; a[o + 2] = B; a[o + 3] = R; a[o + 4] = G; a[o + 5] = B; a[o + 6] = R; a[o + 7] = G; a[o + 8] = B;
          const S = (vs[u] + vs[m] + vs[x]) * kS, D = (vd[u] + vd[m] + vd[x]) * kD, K = (rk[u] + rk[m] + rk[x]) * kR;
          w[o] = S; w[o + 1] = D; w[o + 2] = K; w[o + 3] = S; w[o + 4] = D; w[o + 5] = K; w[o + 6] = S; w[o + 7] = D; w[o + 8] = K;
          o += 9;
        }
      }
    }
    if (dirtyOnly) {
      dirty.fill(0, qz0 * rs * V, Math.min(dirty.length, ((qz1 + 1) * rs + 1) * V));
      if (rz1 < rz0) return;
      qz0 = rz0; qz1 = rz1;
    }
    this._markRows(col, qz0, qz1);
    this._markRows(ov, qz0, qz1);
  }

  /**
   * Snow cover 0..1 of a ground vertex (snow by altitude, see src/sim/snow.js): natural depth at its height, minus
   * exposure (sunny faces and steep banks lose their snow first), plus a two-scale noise so thin snow breaks into
   * patches instead of fading uniformly. Deep snow (>= ~SNOW_FULL_CM + exposure) is fully white everywhere.
   */
  _snowCover(depth, nz, nl, s, jitter) {
    if (depth >= SNOW_FULL_CM + 36) return 1;
    if (depth <= 0) return 0;
    return this._coverAt(depth, this._snowOffset(nz, nl, s, jitter));
  }

  /** depth offset (cm) of a vertex: exposure (sunny faces, steep banks) and patch noise; static between two terrain edits */
  _snowOffset(nz, nl, s, jitter) {
    const sunny = smoothstep(0.62, 0.97, nl), steep = smoothstep(0.3, 0.85, s);
    return -12 * sunny - 10 * steep + nz * 14 + (jitter - 0.5) * 5;
  }

  /** snow cover from a depth strictly between 0 and SNOW_FULL_CM + 36 and the vertex offset */
  _coverAt(depth, off) {
    const k = smoothstep(SNOW_BARE_CM, SNOW_FULL_CM, depth + off);
    return smoothstep(0.3, 0.7, k); // crisp patches (low-poly facets average their corners)
  }

  /**
   * Per-vertex altitude seen by the snow (terrain height + exposure shift, see aspectShift), cached: it only changes with
   * the terrain (a full recolour of the edited area refreshes it) or with the season's exposure (aspectVersion).
   */
  _altCache() {
    const ver = aspectVersion();
    if (this._alt && this._altV === ver) return this._alt;
    const V = this.V, n = this.n, H = this.base || this.heights, cell = this.cell, rs = this.rs;
    const alt = this._alt || (this._alt = new Float32Array(V * V));
    for (let iz = 0; iz <= n; iz += rs) {
      for (let ix = 0; ix <= n; ix += rs) {
        const i = iz * V + ix;
        const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i;
        const zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
        const gx = (H[xp] - H[xm]) / ((xp - xm || 1) * cell);
        const gz = (H[zp] - H[zm]) / (((zp - zm) / V || 1) * cell);
        alt[i] = H[i] + aspectShift(gx, gz);
      }
    }
    this._altV = ver;
    return alt;
  }

  /** per-vertex base colour (snow or bare ground by altitude / baked shade / plaza / rock / overlays) into this.vcol */
  _recolorVertices(ix0, ix1, iz0, iz1, snowOnly = false) {
    const dirty = this._dirty, full = SNOW_FULL_CM + 36, nzC = this._nzC, toneC = this._toneC;
    const N = this._snowNoise || (this._snowNoise = createSimplex(((this.map.seed || 1) * 7 + 4242) | 0));
    const a = this.vcol, vs = this.vslope, vd = this.vdepth, V = this.V, H = this.base || this.heights, cell = this.cell, n = this.n, rs = this.rs;
    const cov = this.vcov, offC = this._offC;
    const homes = getHomes(this.map), plazaR2 = (VILLAGE_FLAT + 6) * (VILLAGE_FLAT + 6);
    const wst = this.game.state?.weather;
    // snow-only pass: the altitude seen by the snow (height + exposure shift) is static between two exposure changes,
    // so it is cached and the gradient is only computed for the vertices that really get recoloured
    const alt = snowOnly ? this._altCache() : this._alt;
    for (let iz = Math.max(0, iz0 - 1); iz <= Math.min(n, iz1 + 1); iz++) {
      for (let ix = Math.max(0, ix0 - 1); ix <= Math.min(n, ix1 + 1); ix++) {
        if (rs > 1 && (ix % rs || iz % rs)) continue; // not a drawn vertex (render stride)
        const i = iz * V + ix;
        const gl = this.glacier ? this.glacier[i] : 0;
        let depth;
        if (snowOnly) {
          depth = glacierDepth(naturalDepthAt(wst, alt[i]), gl);
          const od = vd[i];
          const fd = Math.fround(depth); // vd is a Float32Array: compare what is stored
          vd[i] = depth;
          if (od === fd || (od >= full && depth >= full) || (od <= 0 && depth <= 0)) { if ((od * 1.02 | 0) !== (depth * 1.02 | 0)) dirty[i] = 1; continue; } // same cover (the depth byte of the snow overlay may still move)
          // the cover is a function of the depth and of a static offset: same cover = same colour, whatever the depth did
          let sc0 = -1;
          if (depth >= full) sc0 = 1;
          else if (depth <= 0) sc0 = 0;
          else { const off = offC[i]; if (off === off) sc0 = this._coverAt(depth, off); }
          if (sc0 >= 0 && Math.fround(sc0) === cov[i]) { if ((od * 1.02 | 0) !== (depth * 1.02 | 0)) dirty[i] = 1; continue; }
          dirty[i] = 1;
        }
        const xm = ix > 0 ? i - 1 : i, xp = ix < n ? i + 1 : i;
        const zm = iz > 0 ? i - V : i, zp = iz < n ? i + V : i;
        const gx = (H[xp] - H[xm]) / ((xp - xm || 1) * cell);
        const gz = (H[zp] - H[zm]) / (((zp - zm) / V || 1) * cell);
        const s = Math.sqrt(gx * gx + gz * gz);
        const ay = H[i] + aspectShift(gx, gz);
        if (alt) alt[i] = ay;
        if (!snowOnly) depth = glacierDepth(naturalDepthAt(wst, ay), gl); // north faces keep their snow; glaciers never bare
        // baked shading: lit sides are snow white, shaded sides get a cool blue tint
        const nl = clamp((-gx * SUN_DIR.x + SUN_DIR.y - gz * SUN_DIR.z) / Math.sqrt(1 + s * s), 0, 1);
        const jitter = hash2(ix, iz);
        _c.copy(C.shade).lerp(C.snow, smoothstep(0.45, 0.95, nl));
        const px = ix * cell, pz = iz * cell;
        // snow by altitude: thin snow breaks into patches, bare = alpine meadow / dry grass / brown earth
        let nz = nzC[i];
        if (nz !== nz && depth > 0 && depth < full) nz = nzC[i] = N(px * 0.021, pz * 0.021) * 0.65 + N(px * 0.083 + 31, pz * 0.083 - 17) * 0.35; // cached: position only
        let sc;
        if (depth >= full) { sc = 1; offC[i] = NaN; }
        else if (depth <= 0) { sc = 0; offC[i] = NaN; }
        else { const off = offC[i] = this._snowOffset(nz, nl, s, jitter); sc = this._coverAt(depth, off); }
        if (cov) cov[i] = sc;
        if (sc < 1) {
          const g = _tmpG;
          let tone = toneC[i];
          if (tone !== tone) tone = toneC[i] = N(px * 0.009 + 57, pz * 0.009 - 23) * 0.5 + 0.5; // soft patchwork of grass tones (cached)
          g.copy(C.meadow).lerp(C.straw, clamp(tone * 0.8 + nl * 0.3 - 0.2 + (jitter - 0.5) * 0.15, 0, 1));
          const dirt = clamp(smoothstep(0.32, 0.75, s) + (jitter - 0.5) * 0.3, 0, 1);
          if (dirt > 0) g.lerp(C.earth, dirt * 0.85);
          if (s > 0.6) g.lerp(C.earthDark, smoothstep(0.6, 0.95, s) * 0.5);
          g.multiplyScalar(0.86 + 0.18 * nl);      // baked light on the ground
          // the edge of a snow patch is a little grey (old, wet snow)
          if (sc > 0) _c.lerp(_tmpRock.copy(C.shade).lerp(C.rockLight, 0.25), (1 - sc) * sc * 0.6);
          _c.lerp(g, 1 - sc);
        }
        // shaded snow / forest floor under dense stands (src/world/trees.js forest mask): light and smooth
        const fm = this.forest ? this.forest[i] : 0;
        if (fm > 0) _c.lerp(_tmpD.copy(C.forestFloor).lerp(C.forestSnow, sc), fm * 0.5);
        let dh2 = Infinity; // squared distance to the nearest base area (Math.hypot is slow in this hot loop)
        for (let h = 0; h < homes.length; h++) { const dx = px - homes[h].x, dz = pz - homes[h].z, d2 = dx * dx + dz * dz; if (d2 < dh2) dh2 = d2; }
        const plaza = dh2 >= plazaR2 ? 0 : (1 - smoothstep(VILLAGE_FLAT - 14, VILLAGE_FLAT + 6, Math.sqrt(dh2))) * 0.45;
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
        if (this.tint) this.tint(px, pz, _c); // optional hook: land ownership (src/sim/zones.js dims unowned land)
        const o = i * 3;
        a[o] = _c.r; a[o + 1] = _c.g; a[o + 2] = _c.b;
        vs[i] = s; vd[i] = depth;
      }
    }
  }

  /** 'none' | 'slope' | 'snow' | 'alt' (contour lines + lighter ground) | 'patrol' (ski patrol coverage on the pistes)
   *  | 'mood' (skiers coloured by mood, src/sim/skiers.js) */
  setOverlay(mode) {
    if (mode !== 'slope' && mode !== 'snow' && mode !== 'alt' && mode !== 'patrol' && mode !== 'mood') mode = 'none';
    if (mode === this.overlay) return;
    this.overlay = mode;
    setContours(mode === 'alt');
    if (this._ovlU) this._ovlU.uOverlay.value = OVERLAY_ID[mode]; // the shader tints the ground: nothing to recolour on the CPU
    this.game.events.emit('overlay:changed', { mode });
  }

  /**
   * Terrain-only shader patch (on top of the contour patch): the overlay tints are drawn per face from the 'ovl'
   * attribute (x = slope / 2, y = natural snow depth / 250 cm, z = rock), same formulas as the old CPU recolour.
   */
  _overlayShader(mat) {
    const th = PISTE.DIFFICULTY_THRESHOLDS;
    const U = this._ovlU = {
      uOverlay: { value: OVERLAY_ID[this.overlay] || 0 },
      uSlopeT: { value: new THREE.Vector4(th[0], th[1], th[2], PISTE.MAX_SLOPE) },
      uDepthT: { value: new THREE.Vector4(PISTE.CLOSE_BELOW_CM, PISTE.POOR_BELOW_CM, 60, 100) },
      uGreen: { value: C.green }, uBlue: { value: C.blue }, uRed: { value: C.red }, uBlack: { value: C.black }, uRock: { value: C.rock },
      uDLow: { value: C.depthLow }, uDMid: { value: C.depthMid }, uDGood: { value: C.depthGood }, uDDeep: { value: C.depthDeep },
      uPaper: { value: C_ALT_PAPER },
    };
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (sh, r) => {
      prev(sh, r);
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 ovl;\nvarying vec3 vOvl;')
        .replace('#include <color_vertex>', '#include <color_vertex>\n  vOvl = ovl;');
      sh.uniforms.uBaseN = this._baseN;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uBaseN;\n' + OVERLAY_GLSL)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' + BASE_NORMAL_FRAG(this.cell, this.V))
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + OVERLAY_FRAG);
    };
    mat.customProgramCacheKey = () => `peakside-terrain-overlay-v2:${this.cell}:${this.V}`;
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
    const V = this.V, n = this.n, H = this.heights, cell = this.cell, rs = this.rs;
    const p = this.skirt.geometry.attributes.position;
    // edge height at column i, on the drawn mesh's edge (linear between drawn vertices with a render stride)
    const edgeH = (e, i) => (e === 0 ? H[i] : e === 1 ? H[i * V + n] : e === 2 ? H[n * V + i] : H[i * V]);
    const hOf = (e, i) => {
      const r = i % rs;
      if (!r) return edgeH(e, i);
      const t = r / rs;
      return edgeH(e, i - r) * (1 - t) + edgeH(e, i - r + rs) * t;
    };
    const a = p.array;
    for (let e = 0; e < 4; e++) {
      for (let i = 0; i < V; i++) {
        let x, z, h;
        h = hOf(e, i);
        if (e === 0) { x = i * cell; z = 0; }                 // north edge (z=0)
        else if (e === 1) { x = this.size; z = i * cell; }    // east
        else if (e === 2) { x = i * cell; z = this.size; }    // south
        else { x = 0; z = i * cell; }                         // west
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

const noShade = () => { const t = new THREE.DataTexture(new Uint8Array([128, 128, 0, 255]), 1, 1); t.needsUpdate = true; return t; };
/** see Terrain._lightShaped; the rest of the real normal keeps a hint of relief */
const BASE_NORMAL_FRAG = (cell, V) => `
  {
    vec3 bn = texture2D(uBaseN, (vAltW.xz / ${cell.toFixed(6)} + 0.5) / ${V.toFixed(1)}).xyz;
    vec2 bxz = bn.xy * 2.0 - 1.0;
    vec3 bw = vec3(bxz.x, sqrt(max(0.0, 1.0 - dot(bxz, bxz))), bxz.y);
    normal = normalize(mix(normal, (viewMatrix * vec4(bw, 0.0)).xyz, bn.z * 0.85));
  }`;

/** how much a triangle faces away from the baked sun, 0 lit .. 1 away; b, c given by index offsets (dx, dz) from a */
function faceAway(ha, hb, hc, dbx, dbz, dcx, dcz, cell) {
  const ax = dbx * cell, az = dbz * cell, ay = hb - ha, bx = dcx * cell, bz = dcz * cell, by = hc - ha;
  let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  return 1 - smoothstep(0.25, 0.85, (nx * SUN_DIR.x + ny * SUN_DIR.y + nz * SUN_DIR.z) / nl);
}

/** cheap deterministic 2D hash in [0,1) */
function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
