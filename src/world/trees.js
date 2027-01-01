// Instanced low-poly trees (spruce, fir, arolla / mountain pine): placement in src/world/forest.js (forest fields on
// the natural ground + clumped sampling at the real density of a forest), removal API, snow on the tips by altitude,
// a light forest floor tint under dense stands, and two levels of detail:
//  - FAR: every tree as a 4-triangle pyramid (one static InstancedMesh per species, slots ordered by species and by
//    256 m chunk, instance colour = snow tint); a removed tree gets a zero matrix (slot kept);
//  - NEAR: the detailed species meshes, refilled from the far buffers (a copy of the chunks around the camera) when
//    the camera has moved NEAR_MARGIN since the last fill; bounded by NEAR_CAP instances (the radius shrinks).
// Both vertex shaders run the same test (instance origin to the camera, uniform uLod = camera xyz, R^2): each tree
// switches at its own distance R x (1 - LOD_BAND x hash(tree position)), so the change of level is a dithered band
// [R (1 - LOD_BAND), R] instead of a line; far collapses its instance closer than that, near beyond it, so the two
// levels stay exact complements (no double drawing, no gap). R eases towards the refill's radius (never above it: the
// near meshes only hold the trees within it). The far silhouette is sized and coloured to cover the ground like the
// detailed model does (same green mass from afar). Only the near level casts shadows.
// The full tree list is generated once per map (independent of quality) so tree indices are stable across sessions;
// the quality preset only hides a stable random fraction of them (rank).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { smoothstep as sm, clamp } from '../core/rng.js';
import { naturalDepthAt, aspectVersion } from '../sim/snow.js';
import { BUILDINGS, PISTE, LIFT_TREE_CORRIDOR } from '../config/balance.js';
import { placeForest, KINDS } from './forest.js';

const GRID_CELL = 16;      // spatial index cell (m)
const TREE_RADIUS = 1.5;   // collision margin used by removal tests
// Bump whenever the placement rules change: tree indices then mean other trees, so a save made with another
// generation gets its clearings rebuilt from its pistes / lifts / buildings (state.removedTrees is index-based).
// 2: treeline relative to the relief (dense low, none on summits / crests).
// 3: dense forest cores low on the mountain (extra candidates inside the forest masses).
// 4: real-terrain maps: forest by REAL altitude (map.treeAlt), denser, cores in most of the low forest.
// 5: real-terrain maps on a finer mesh (map.meshDetail).
// 6: src/world/forest.js: forest fields on the natural ground (terrain edits no longer shift indices), landform-driven
//    forest on the real maps (gentle ground cleared, avalanche paths, aspect-dependent ecotone), clumped sampling at a
//    budget-driven spacing, 4 species.
// 7: real density (closed canopy at map.treeSpacing, no instance budget: far / near levels of detail), 3 species
//    (no bare larch), rotation / quality rank hashed from the index.
const TREE_GEN = 7;
// hard cap on the tree count of a map: past it src/world/forest.js widens the spacing (thins the whole map)
const TREE_CAP = 400000;
const CHUNK = 256;         // near-level chunks (m): the near meshes are refilled chunk by chunk
const NEAR_R = 1200;       // near-level radius (m, 3D distance to the camera), shrunk to keep NEAR_CAP
const NEAR_MARGIN = 64;    // refill when the camera has moved that far since the last fill
const NEAR_CAP = { high: 60000, medium: 40000, low: 24000 };
const LOD_BAND = 0.4;      // width of the dithered switch band, fraction of R (trees switch between 0.6 R and R)
const LOD_EASE = 2.5;      // R eases towards a larger refill radius at this rate (1/s); a smaller one applies at once
const MASK_CELL = 10;      // forest floor mask: density grid spacing target (m), upsampled to the terrain vertices

const COL = {
  trunk: new THREE.Color('#6e5444'),
  snow: new THREE.Color('#eef3f9'),
  // Norway spruce: the dark mass of the Alpine forest
  spruceLow: new THREE.Color('#2f5a4a'), spruceTip: new THREE.Color('#5f8a74'),
  // silver fir / young spruce: a little lighter
  firLow: new THREE.Color('#44735c'), firTip: new THREE.Color('#7ea58b'),
  // arolla / mountain pine: deep, slightly blue green, blunt columnar crown
  pineLow: new THREE.Color('#2d4f4a'), pineTip: new THREE.Color('#557868'),
};

/**
 * Tree kinds of src/world/forest.js (SPRUCE, FIR, PINE): near model and far silhouette (sizes x the per-tree scale,
 * ~0.6-1.6). The far pyramid covers the near crown: base at the lowest tier, apex at the top.
 */
const KIND_DEFS = [
  { height: 10, radius: 2.45, low: COL.spruceLow, tip: COL.spruceTip, tiers: 3 },
  { height: 7, radius: 2.15, low: COL.firLow, tip: COL.firTip, tiers: 2 },
  { height: 7.5, radius: 2.1, low: COL.pineLow, tip: COL.pineTip, tiers: 3, taper: 0.3, snowTip: 0.4 },
];

/** build a merged fir geometry with baked vertex colors (stacked open cones on a trunk) */
function buildFir({ height, radius, low, tip, tiers, sides = 6, snowTip = 0.55, snowTiers = 0.25, taper = 0.55 }) {
  const parts = [];
  const trunkH = height * 0.2;
  parts.push(trunkGeo(radius * 0.09, radius * 0.13, trunkH));
  const foliageH = height - trunkH * 0.6;
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    const r = radius * (1 - t * taper);
    const h = (foliageH / tiers) * 1.55;
    const y0 = trunkH * 0.6 + foliageH * t * 0.82;
    const cone = new THREE.ConeGeometry(r, h, sides, 1, true);
    cone.translate(0, y0 + h / 2, 0);
    // vertex gradient: dark base -> lighter tip; the topmost tier gets a snowy tip
    const tipCol = tip.clone().lerp(COL.snow, i === tiers - 1 ? snowTip : snowTiers);
    paint(cone, low, tipCol, y0, y0 + h);
    parts.push(cone);
  }
  return merge(parts);
}

/**
 * far silhouette: one open 4-sided pyramid (4 triangles), no trunk. Matched to the near model as seen from the game
 * camera, so the switch band does not show: a 4-sided pyramid is narrower on screen than the 6-sided flared tiers,
 * hence a base wider than the lowest tier (blunt crowns, pine, wider still); its steep faces catch more light, hence
 * the darker colours (dark base, only a hint of the snowy tip: from afar the near model shows mostly its dark skirts).
 * Tuned on rendered frames: same mean colour over a forest with either level.
 */
function buildFar({ height, radius, low, tip, tiers, snowTip = 0.55, taper = 0.55 }) {
  const trunkH = height * 0.2, foliageH = height - trunkH * 0.6;
  const y0 = trunkH * 0.3; // a little lower than the crown: no gap under it on a slope
  const top = trunkH * 0.6 + foliageH * ((tiers - 1) / tiers) * 0.82 + (foliageH / tiers) * 1.55;
  const r = radius * (1.08 + 0.5 * (0.55 - taper));
  const geo = new THREE.ConeGeometry(r, top - y0, 4, 1, true);
  geo.translate(0, y0 + (top - y0) / 2, 0);
  paint(geo, low, tip.clone().lerp(COL.snow, snowTip * 0.4), y0, top);
  return merge([geo]);
}

function trunkGeo(rTop, rBottom, h) {
  // open 4-sided trunk (8 triangles): its ends are in the ground and in the crown
  const trunk = new THREE.CylinderGeometry(rTop, rBottom, h, 4, 1, true);
  trunk.translate(0, h / 2, 0);
  paint(trunk, COL.trunk, COL.trunk, 0, h);
  return trunk;
}

function merge(parts) {
  const geo = mergeGeometries(parts.map((g) => g.index ? g.toNonIndexed() : g), false);
  parts.forEach((g) => g.dispose());
  return geo;
}

function paint(geo, c0, c1, y0, y1) {
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const k = clamp((pos.getY(i) - y0) / Math.max(1e-6, y1 - y0), 0, 1);
    tmp.copy(c0).lerp(c1, k);
    col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  // keep attribute sets identical for merging
  if (geo.attributes.uv) geo.deleteAttribute('uv');
}

/**
 * Level-of-detail test injected in a material's vertex shader (also the near level's shadow depth material): the
 * SAME expression on both levels, `near` keeps the instances closer than their switch distance, the far level the
 * others. Switch distance = R x (1 - LOD_BAND x h), h a stable hash of the tree's position in [0, 1) (no sin: the
 * same value on every GPU whatever the coordinates), so the levels mix gradually across the band.
 */
function lodShader(mat, near, uLod) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uLod = uLod;
    sh.vertexShader = 'uniform vec4 uLod;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
	{ vec3 lodD = instanceMatrix[3].xyz - uLod.xyz;
	  vec3 lodH = fract(instanceMatrix[3].xzx * 0.1031); lodH += dot(lodH, lodH.yzx + 33.33);
	  float lodK = 1.0 - ${LOD_BAND.toFixed(3)} * fract((lodH.x + lodH.y) * lodH.z);
	  float lodIn = step(dot(lodD, lodD), uLod.w * lodK * lodK); transformed *= ${near ? 'lodIn' : '1.0 - lodIn'}; }
#endif`);
  };
  mat.customProgramCacheKey = () => (near ? 'trees-lod-near' : 'trees-lod-far');
  return mat;
}

export class Trees {
  constructor(game) {
    this.game = game;
    this.map = game.map;
    this.count = 0; // total trees (stable ids)
    this.meshes = [];   // near level, one per kind
    this.far = [];      // far level, one per kind
    this.group = new THREE.Group();
    this.group.name = 'trees';
    this._removed = null;
    this._stamp = null;
    this._stampId = 0;
    this._uLod = { value: new THREE.Vector4(0, 1e9, 0, 0) };
    this._near = { x: 0, y: 1e9, z: 0, r: 0, dirty: true, n: 0, ms: 0 };
    this._lodR = -1; // R in use (eased towards _near.r); < 0 until the first refill
    this._lodT = 0;
  }

  init() {
    this._generate();
    if (this.game.terrain) this.game.terrain.naturalHeights = null; // only the placement needed the unedited ground
    this._buildMeshes();
    this._applyState();
    this.game.scene.add(this.group);
    // snow by altitude: firs lose their snowy tips below the snowline (instance colour, recomputed on snow changes)
    this._offSnow = this.game.events?.on('snow:changed', (e) => { if (!e || e.bands !== false) this._refreshColors(); });
    const st = this.game.state;
    if ((st.treeGen | 0) !== TREE_GEN) {
      const net = (st.pistes?.length || 0) + (st.lifts?.length || 0) + (st.removedTrees?.length || 0);
      if (!net) st.treeGen = TREE_GEN; // new game
      else this._offLoad = this.game.events?.on('game:loaded', () => this._regenClearings()); // once every system is up
    }
  }

  /** old save (other tree generation): forget the index-based clearings and cut them again from the network */
  _regenClearings() {
    this._offLoad?.(); this._offLoad = null;
    const g = this.game, st = g.state;
    st.removedTrees.length = 0;
    this._removed.fill(0);
    this._writeMatrices();
    this._countStanding();
    this._maskSplatAll();
    this._batch = true; // one mask / colour pass at the end
    for (const p of st.pistes || []) {
      const rt = g.pistes?.getRuntime?.(p.id);
      if (rt && rt.n >= 2 && g.pistes._treePts) this.removeInPolyline(g.pistes._treePts(rt.polyline, rt.n), (p.width || PISTE.WIDTH_DEFAULT) / 2);
    }
    for (const l of st.lifts || []) if (l.a && l.b) this.removeInSegment(l.a.x, l.a.z, l.b.x, l.b.z, LIFT_TREE_CORRIDOR);
    for (const b of st.buildings || []) {
      const def = BUILDINGS[b.type];
      if (def) this.removeInRect(b.x, b.z, def.w + 4, def.d + 4, b.rot || 0);
    }
    this._batch = false;
    st.treeGen = TREE_GEN;
    this._uploadFar();
    this._forestMask();
  }

  rebuildFromState() {
    this._removed.fill(0);
    this._writeMatrices();
    this._applyState();
  }

  /** quality changed in game (src/core/quality.js): instance meshes re-made at the new density / shadow setting */
  applyQuality() {
    if (!this.far.length) return;
    for (const m of [...this.meshes, ...this.far]) {
      m.removeFromParent(); m.geometry.dispose(); m.material.dispose(); m.customDepthMaterial?.dispose(); m.dispose?.();
    }
    this.meshes.length = 0;
    this.far.length = 0;
    this._buildMeshes(); // slots for the new density + matrices (removed trees stay removed)
    this._applyState();
    this._near.dirty = true;
    this._lodR = -1;
  }

  dispose() {
    this._offSnow?.();
    this._offLoad?.();
    this.group.removeFromParent();
    for (const m of [...this.meshes, ...this.far]) {
      m.geometry.dispose(); m.material.dispose(); m.customDepthMaterial?.dispose(); m.dispose?.();
    }
    this.meshes.length = 0;
    this.far.length = 0;
  }

  // ------------------------------------------------------------------ generation
  _generate() {
    const { game, map } = this;
    const terrain = game.terrain;
    const f = placeForest(terrain, map, TREE_CAP);
    this.count = f.count;
    this.x = f.x; this.z = f.z; this.y = f.y;
    this.scale = f.scale; this.rot = f.rot; this.variant = f.variant; this.rank = f.rank;
    this._fullDensity = f.fullDensity; // trees per m2 in a full forest (forest floor mask)
    this.spacing = f.spacing; this._fill = f.fill;
    // altitude the snow "sees" at each tree: + on north faces, - on south faces (src/sim/snow.js aspectShift)
    this.snowY = new Float32Array(this.count);
    this._snowAlt(terrain);
    this._removed = new Uint8Array(this.count);
    this._stamp = new Uint32Array(this.count);
    this._buildGrid();
  }

  _buildGrid() {
    const gs = Math.ceil(this.map.size / GRID_CELL) + 1;
    this.gs = gs;
    const counts = new Int32Array(gs * gs + 1);
    const cellOf = new Int32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const c = Math.floor(this.z[i] / GRID_CELL) * gs + Math.floor(this.x[i] / GRID_CELL);
      cellOf[i] = c;
      counts[c + 1]++;
    }
    for (let i = 0; i < gs * gs; i++) counts[i + 1] += counts[i];
    this.gridStart = counts;
    this.gridItems = new Int32Array(this.count);
    const fill = counts.slice(0, gs * gs);
    for (let i = 0; i < this.count; i++) this.gridItems[fill[cellOf[i]]++] = i;
  }

  /**
   * Instance slots: the trees shown at this quality, per kind, ordered by chunk (so a chunk's trees are one
   * contiguous range of the far buffers: the near refill copies ranges). slot[i] = slot in far[variant[i]], or -1.
   */
  _buildSlots() {
    const nc = Math.ceil(this.map.size / CHUNK), NC = nc * nc;
    this.nc = nc;
    const dens = this.game.quality?.treeDensity ?? 1;
    const start = new Int32Array(KINDS * (NC + 1));
    const cid = new Int32Array(this.count);
    const ymin = new Float32Array(NC).fill(Infinity), ymax = new Float32Array(NC).fill(-Infinity);
    let shown = 0;
    for (let i = 0; i < this.count; i++) {
      if (!(this.rank[i] < dens)) { cid[i] = -1; continue; }
      const c = clamp(Math.floor(this.z[i] / CHUNK), 0, nc - 1) * nc + clamp(Math.floor(this.x[i] / CHUNK), 0, nc - 1);
      cid[i] = c;
      start[this.variant[i] * (NC + 1) + c + 1]++;
      const y = this.y[i] - 0.15; // the instance origin (the shader's distance test)
      if (y < ymin[c]) ymin[c] = y;
      if (y > ymax[c]) ymax[c] = y;
      shown++;
    }
    const kindN = new Int32Array(KINDS);
    for (let v = 0; v < KINDS; v++) {
      const o = v * (NC + 1);
      for (let c = 0; c < NC; c++) start[o + c + 1] += start[o + c];
      kindN[v] = start[o + NC];
    }
    const slot = new Int32Array(this.count), next = start.slice();
    for (let i = 0; i < this.count; i++) slot[i] = cid[i] < 0 ? -1 : next[this.variant[i] * (NC + 1) + cid[i]]++;
    this.slot = slot; this.chunkStart = start; this.chunkYmin = ymin; this.chunkYmax = ymax; this.kindN = kindN;
    this.shown = shown;
  }

  _buildMeshes() {
    const q = this.game.quality || {};
    this._buildSlots();
    const shadows = q.shadows > 0;
    const quality = q.treeDensity >= 1 ? 'high' : q.treeDensity >= 0.8 ? 'medium' : 'low';
    this._nearCap = NEAR_CAP[quality];
    const NC = this.nc * this.nc;
    let nearCap = 0; // the near meshes never hold more than the densest chunks within NEAR_CAP: size them on it
    for (let v = 0; v < KINDS; v++) {
      const o = v * (NC + 1);
      let best = 0;
      for (let c = 0; c < NC; c++) best = Math.max(best, this.chunkStart[o + c + 1] - this.chunkStart[o + c]);
      nearCap = Math.max(nearCap, best);
    }
    const farMat = lodShader(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), false, this._uLod);
    const nearMat = lodShader(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), true, this._uLod);
    const depthMat = lodShader(new THREE.MeshDepthMaterial(), true, this._uLod);
    for (let v = 0; v < KINDS; v++) {
      const def = KIND_DEFS[v], n = this.kindN[v];
      // buffers set directly (the constructor would write an identity matrix per instance)
      const far = new THREE.InstancedMesh(buildFar(def), farMat, 1);
      far.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 16), 16);
      far.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3);
      far.count = n;
      far.frustumCulled = false;
      far.castShadow = false;
      far.receiveShadow = false;
      far.name = `trees-far-${v}`;
      this.far.push(far);
      this.group.add(far);
      // near capacity: the near cap, or every shown tree of the kind if fewer
      const cap = Math.max(1, Math.min(n, this._nearCap + nearCap));
      const near = new THREE.InstancedMesh(buildFir(def), nearMat, 1);
      near.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage);
      near.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
      near.count = 0;
      near.frustumCulled = false;
      near.castShadow = shadows;
      if (shadows) near.customDepthMaterial = depthMat;
      near.receiveShadow = false;
      near.name = `trees-${v}`;
      this.meshes.push(near);
      this.group.add(near);
    }
    this._writeMatrices();
  }

  /** far instance matrices of every shown tree (T x Ry x S), a zero matrix for the removed ones */
  _writeMatrices() {
    if (!this.far.length) return;
    const arrs = this.far.map((m) => m.instanceMatrix.array);
    for (let i = 0; i < this.count; i++) {
      const s = this.slot[i];
      if (s < 0) continue;
      const a = arrs[this.variant[i]], o = s * 16;
      if (this._removed[i]) { a.fill(0, o, o + 16); continue; }
      const k = this.scale[i], ky = k * (0.9 + (0.2 * ((i * 7919) % 13)) / 13), r = this.rot[i];
      const c = Math.cos(r), sn = Math.sin(r);
      a[o] = c * k; a[o + 1] = 0; a[o + 2] = -sn * k; a[o + 3] = 0;
      a[o + 4] = 0; a[o + 5] = ky; a[o + 6] = 0; a[o + 7] = 0;
      a[o + 8] = sn * k; a[o + 9] = 0; a[o + 10] = c * k; a[o + 11] = 0;
      a[o + 12] = this.x[i]; a[o + 13] = this.y[i] - 0.15; a[o + 14] = this.z[i]; a[o + 15] = 1;
    }
    this._uploadFar();
  }

  /** the ground moved under the pistes (src/entities/pisteGround.js): the trees beside them stand on it */
  settle(rects) {
    const T = this.game.terrain, c = T.cell, arrs = this.far.map((m) => m.instanceMatrix.array);
    if (!this.count || !rects.length) return;
    const hit = new Uint8Array(T.V * T.V);
    for (const [x0, x1, z0, z1] of rects) for (let z = Math.max(0, z0 - 1); z <= z1; z++) hit.fill(1, z * T.V + Math.max(0, x0 - 1), z * T.V + x1 + 1);
    let any = false;
    for (let i = 0; i < this.count; i++) {
      if (!hit[Math.min(T.n, Math.floor(this.z[i] / c)) * T.V + Math.min(T.n, Math.floor(this.x[i] / c))]) continue;
      const y = T.heightAt(this.x[i], this.z[i]);
      if (Math.abs(y - this.y[i]) < 0.01) continue;
      this.y[i] = y; any = true;
      const s = this.slot ? this.slot[i] : -1;
      if (s >= 0 && arrs.length && !this._removed[i]) arrs[this.variant[i]][s * 16 + 13] = y - 0.15;
    }
    if (any && arrs.length) this._uploadFar();
  }

  _uploadFar() {
    for (const m of this.far) {
      m.instanceMatrix.clearUpdateRanges();
      m.instanceMatrix.needsUpdate = true;
    }
    this._near.dirty = true;
  }

  // ------------------------------------------------------------------ state / instances
  _applyState() {
    const st = this.game.state;
    for (const idx of st.removedTrees) if (idx >= 0 && idx < this.count && !this._removed[idx]) {
      this._removed[idx] = 1;
      const s = this.slot ? this.slot[idx] : -1;
      if (s >= 0) this.far[this.variant[idx]].instanceMatrix.array.fill(0, s * 16, s * 16 + 16);
    }
    if (this.far.length) this._uploadFar();
    this._countStanding();
    this._refreshColors();
    this._maskSplatAll();
    this._forestMask();
  }

  _countStanding() {
    let n = 0;
    if (this.slot) for (let i = 0; i < this.count; i++) if (this.slot[i] >= 0 && !this._removed[i]) n++;
    this.visibleCount = n;
  }

  /**
   * per-frame: level-of-detail uniform (camera position, R^2) and the near refill when the camera has moved
   * NEAR_MARGIN since the last one (or trees changed). R eases up towards the refill radius (a cap that loosens does
   * not jump the band outwards) and follows a smaller one at once (the near meshes hold nothing beyond it).
   */
  update() {
    const cam = this.game.camera;
    if (!cam || !this.far.length) return;
    const p = cam.position, N = this._near;
    const dx = p.x - N.x, dy = p.y - N.y, dz = p.z - N.z;
    if (N.dirty || dx * dx + dy * dy + dz * dz > NEAR_MARGIN * NEAR_MARGIN) this._refillNear(p.x, p.y, p.z);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dt = Math.min(0.1, Math.max(0, (now - this._lodT) / 1000));
    this._lodT = now;
    if (this._lodR < 0 || this._lodR > N.r) this._lodR = N.r;
    else this._lodR += (N.r - this._lodR) * (1 - Math.exp(-LOD_EASE * dt));
    this._uLod.value.set(p.x, p.y, p.z, this._lodR * this._lodR);
  }

  /** copy the chunks around (px, py, pz) from the far buffers into the near meshes; sets the near radius */
  _refillNear(px, py, pz) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const N = this._near, nc = this.nc, NC = nc * nc, st = this.chunkStart;
    N.x = px; N.y = py; N.z = pz; N.dirty = false;
    // chunks that may hold a tree within NEAR_R of the camera (+ the margin), nearest first
    const lim = NEAR_R + NEAR_MARGIN, cand = this._cand || (this._cand = []);
    cand.length = 0;
    for (let c = 0; c < NC; c++) {
      if (!(this.chunkYmax[c] >= this.chunkYmin[c])) continue; // empty
      const cx = (c % nc) * CHUNK, cz = Math.floor(c / nc) * CHUNK;
      const ex = px < cx ? cx - px : px > cx + CHUNK ? px - cx - CHUNK : 0;
      const ez = pz < cz ? cz - pz : pz > cz + CHUNK ? pz - cz - CHUNK : 0;
      const ey = py < this.chunkYmin[c] ? this.chunkYmin[c] - py : py > this.chunkYmax[c] ? py - this.chunkYmax[c] : 0;
      const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (d < lim) cand.push(d, c);
    }
    const order = [];
    for (let k = 0; k < cand.length; k += 2) order.push(k);
    order.sort((a, b) => cand[a] - cand[b]);
    // take the nearest chunks while the total stays under the cap; the radius then stops before the first one left
    let total = 0, r = NEAR_R;
    const take = [];
    for (const k of order) {
      const c = cand[k + 1];
      let n = 0;
      for (let v = 0; v < KINDS; v++) n += st[v * (NC + 1) + c + 1] - st[v * (NC + 1) + c];
      if (total + n > this._nearCap) { r = Math.min(r, cand[k] - NEAR_MARGIN); break; }
      total += n;
      take.push(c);
    }
    N.r = Math.max(0, r);
    let drawn = 0;
    for (let v = 0; v < KINDS; v++) {
      const far = this.far[v], near = this.meshes[v], o = v * (NC + 1);
      const fm = far.instanceMatrix.array, fc = far.instanceColor.array;
      const nm = near.instanceMatrix.array, ncol = near.instanceColor.array, cap = near.instanceMatrix.count;
      let n = 0;
      for (const c of take) {
        const a = st[o + c], b = Math.min(st[o + c + 1], a + cap - n);
        if (b <= a) continue;
        nm.set(fm.subarray(a * 16, b * 16), n * 16);
        ncol.set(fc.subarray(a * 3, b * 3), n * 3);
        n += b - a;
      }
      near.count = n;
      near.instanceMatrix.clearUpdateRanges(); near.instanceMatrix.addUpdateRange(0, n * 16); near.instanceMatrix.needsUpdate = true;
      near.instanceColor.clearUpdateRanges(); near.instanceColor.addUpdateRange(0, n * 3); near.instanceColor.needsUpdate = true;
      drawn += n;
    }
    N.n = drawn;
    N.ms = t0 ? performance.now() - t0 : 0;
  }

  /** level-of-detail numbers (dev / reports): trees, far instances, near instances and radius, triangles submitted */
  lodStats() {
    let farTris = 0, nearTris = 0, far = 0, near = 0;
    for (let v = 0; v < KINDS; v++) {
      const f = this.far[v], m = this.meshes[v];
      if (!f) continue;
      far += f.count; near += m.count;
      farTris += f.count * (f.geometry.attributes.position.count / 3);
      nearTris += m.count * (m.geometry.attributes.position.count / 3);
    }
    return { trees: this.count, shown: this.shown, standing: this.visibleCount, far, near, nearR: this._near.r, lodR: this._lodR, band: LOD_BAND, farTris, nearTris, refillMs: this._near.ms };
  }

  // ------------------------------------------------------------------ forest floor mask
  /** splat grid of the standing trees (bilinear, ~MASK_CELL), kept between removals */
  _maskSplatAll() {
    const ter = this.game.terrain;
    if (!ter || !ter.heights) return;
    const kc = Math.max(1, Math.round(MASK_CELL / ter.cell)), cc = ter.cell * kc, cn = Math.ceil(ter.n / kc), CV = cn + 1;
    this._mk = { kc, cc, cn, CV, inv: 1 / cc };
    this._ma = new Float32Array(CV * CV);
    this._mb = new Float32Array(CV * CV);
    this._mc = new Float32Array(CV * CV);
    for (let i = 0; i < this.count; i++) if (!this._removed[i]) this._maskSplat(i, 1);
  }

  _maskSplat(i, w) {
    const K = this._mk, a = this._ma;
    if (!K) return;
    let fx = this.x[i] * K.inv, fz = this.z[i] * K.inv;
    const ix = fx | 0, iz = fz | 0;
    if (ix < 0 || iz < 0 || ix >= K.cn || iz >= K.cn) return;
    fx -= ix; fz -= iz;
    const j = iz * K.CV + ix;
    a[j] += w * (1 - fx) * (1 - fz); a[j + 1] += w * fx * (1 - fz); a[j + K.CV] += w * (1 - fx) * fz; a[j + K.CV + 1] += w * fx * fz;
  }

  /**
   * Forest mask 0..1 per terrain vertex (terrain.forest: a light, smooth tint of the snow under DENSE stands only,
   * src/world/terrain.js): the splat grid blurred twice (~30 m), as a share of a full forest's density, upsampled to
   * the vertices. Recomputed in [x0, z0, x1, z1] (default: everywhere).
   */
  _forestMask(rect = null) {
    const ter = this.game.terrain;
    if (!ter || !ter.heights || !this._mk) return;
    const V = ter.V, n = ter.n, cell = ter.cell, { kc, cc, cn, CV } = this._mk;
    // node range to blur (+2 nodes: the two 3x3 passes), clamped
    const nr = (v, d) => clamp(Math.floor(v / cc) + d, 0, cn);
    const bx0 = rect ? nr(rect[0], -3) : 0, bx1 = rect ? nr(rect[2], 3) : cn, bz0 = rect ? nr(rect[1], -3) : 0, bz1 = rect ? nr(rect[3], 3) : cn;
    const blur = (src, dst, x0, x1, z0, z1) => {
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        let s = 0, c = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, zz = z + dz;
          if (xx < 0 || zz < 0 || xx > cn || zz > cn) continue;
          const w = dx || dz ? (dx && dz ? 0.5 : 0.75) : 1;
          s += src[zz * CV + xx] * w; c += w;
        }
        dst[z * CV + x] = s / c;
      }
    };
    blur(this._ma, this._mb, Math.max(0, bx0 - 1), Math.min(cn, bx1 + 1), Math.max(0, bz0 - 1), Math.min(cn, bz1 + 1));
    blur(this._mb, this._mc, bx0, bx1, bz0, bz1);
    const a = this._mc;
    // trees per node -> share of a full forest: only near-closed stands tint the ground
    const full = (this._fullDensity || 1 / 64) * cc * cc * (this.game.quality?.treeDensity ?? 1);
    let F = ter.forest;
    if (!F || F.length !== V * V) F = ter.forest = new Float32Array(V * V);
    const ix0 = rect ? Math.max(0, Math.floor(rect[0] / cell)) : 0, ix1 = rect ? Math.min(n, Math.ceil(rect[2] / cell)) : n;
    const iz0 = rect ? Math.max(0, Math.floor(rect[1] / cell)) : 0, iz1 = rect ? Math.min(n, Math.ceil(rect[3] / cell)) : n;
    const ik = 1 / kc, invFull = 1 / full;
    for (let iz = iz0; iz <= iz1; iz++) {
      let fz = iz * ik;
      const cz = Math.min(cn - 1, fz | 0);
      fz -= cz;
      for (let ix = ix0; ix <= ix1; ix++) {
        let fx = ix * ik;
        const cx = Math.min(cn - 1, fx | 0);
        fx -= cx;
        const j = cz * CV + cx;
        const v = ((a[j] * (1 - fx) + a[j + 1] * fx) * (1 - fz) + (a[j + CV] * (1 - fx) + a[j + CV + 1] * fx) * fz) * invFull;
        F[iz * V + ix] = sm(0.45, 0.85, v);
      }
    }
    if (rect) ter.recolorArea?.(rect[0], rect[1], rect[2], rect[3]);
    else ter.recolorSnow?.();
  }

  _visible(i) {
    return this.slot ? this.slot[i] >= 0 : this.rank[i] < (this.game.quality?.treeDensity ?? 1);
  }

  /** altitude the snow "sees" at each tree (rebuilt when the exposure changes: real maps, towards spring) */
  _snowAlt(terrain = this.game.terrain) {
    if (!this.snowY) return;
    for (let i = 0; i < this.count; i++) this.snowY[i] = this.y[i] + (terrain && terrain.aspectShiftAt ? terrain.aspectShiftAt(this.x[i], this.z[i]) : 0);
    this._snowAltV = aspectVersion();
  }

  /** instance colours (snow tint) of the far level; the near level copies them at its next refill */
  _refreshColors() {
    if (!this.far.length) return;
    if (this.snowY && this._snowAltV !== aspectVersion()) this._snowAlt();
    const w = this.game.state?.weather;
    const cols = this.far.map((m) => m.instanceColor.array);
    for (let i = 0; i < this.count; i++) {
      const s = this.slot[i];
      if (s < 0) continue;
      // snowy (white = baked colours) above the snowline, plain green below it (a few trees keep some snow); each
      // tree a little darker or lighter, so a stand has a texture instead of one flat green
      const hsh = ((i * 2654435761) >>> 0) % 100;
      const d = naturalDepthAt(w, this.snowY[i]) + hsh * 0.2 - 10;
      const k = sm(18, 45, d), br = 0.86 + 0.0019 * ((i * 40503) % 101), a = cols[this.variant[i]], o = s * 3;
      a[o] = (BARE_TINT.r + (1 - BARE_TINT.r) * k) * br;
      a[o + 1] = (BARE_TINT.g + (1 - BARE_TINT.g) * k) * br;
      a[o + 2] = (BARE_TINT.b + (1 - BARE_TINT.b) * k) * br;
    }
    for (const m of this.far) { m.instanceColor.clearUpdateRanges(); m.instanceColor.needsUpdate = true; }
    this._near.dirty = true;
  }

  /** number of trees currently standing (visible at this quality) */
  get standing() { return this.visibleCount || 0; }

  // ------------------------------------------------------------------ queries
  /** visit un-removed trees whose position lies within `r` of segment a->b. fn(i) ; ids de-duplicated via stamp */
  _eachNearSegment(ax, az, bx, bz, r, fn) {
    const pad = r + TREE_RADIUS;
    const gs = this.gs;
    const c0 = clamp(Math.floor((Math.min(ax, bx) - pad) / GRID_CELL), 0, gs - 1);
    const c1 = clamp(Math.floor((Math.max(ax, bx) + pad) / GRID_CELL), 0, gs - 1);
    const r0 = clamp(Math.floor((Math.min(az, bz) - pad) / GRID_CELL), 0, gs - 1);
    const r1 = clamp(Math.floor((Math.max(az, bz) + pad) / GRID_CELL), 0, gs - 1);
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz || 1e-9;
    const lim = pad * pad;
    for (let rz = r0; rz <= r1; rz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const cell = rz * gs + cx;
        for (let k = this.gridStart[cell]; k < this.gridStart[cell + 1]; k++) {
          const i = this.gridItems[k];
          if (this._removed[i] || this._stamp[i] === this._stampId) continue;
          const px = this.x[i] - ax, pz = this.z[i] - az;
          const t = clamp((px * dx + pz * dz) / len2, 0, 1);
          const ex = px - t * dx, ez = pz - t * dz;
          if (ex * ex + ez * ez <= lim) {
            this._stamp[i] = this._stampId;
            fn(i);
          }
        }
      }
    }
  }

  _collectPolyline(points, halfWidth, fn) {
    this._stampId++;
    if (points.length === 1) {
      this._eachNearSegment(points[0].x, points[0].z, points[0].x, points[0].z, halfWidth, fn);
      return;
    }
    for (let s = 0; s < points.length - 1; s++) {
      this._eachNearSegment(points[s].x, points[s].z, points[s + 1].x, points[s + 1].z, halfWidth, fn);
    }
  }

  _collectRect(x, z, w, d, rot, fn) {
    this._stampId++;
    const ext = Math.hypot(w, d) / 2 + TREE_RADIUS;
    const gs = this.gs;
    const c0 = clamp(Math.floor((x - ext) / GRID_CELL), 0, gs - 1), c1 = clamp(Math.floor((x + ext) / GRID_CELL), 0, gs - 1);
    const r0 = clamp(Math.floor((z - ext) / GRID_CELL), 0, gs - 1), r1 = clamp(Math.floor((z + ext) / GRID_CELL), 0, gs - 1);
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const hw = w / 2 + TREE_RADIUS, hd = d / 2 + TREE_RADIUS;
    for (let rz = r0; rz <= r1; rz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const cell = rz * gs + cx;
        for (let k = this.gridStart[cell]; k < this.gridStart[cell + 1]; k++) {
          const i = this.gridItems[k];
          if (this._removed[i]) continue;
          const dx = this.x[i] - x, dz = this.z[i] - z;
          const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
          if (Math.abs(lx) <= hw && Math.abs(lz) <= hd) fn(i);
        }
      }
    }
  }

  /** trees in an area, whatever the graphics quality shows: costs are the same for every player and quality */
  _count(collect) {
    let c = 0;
    collect(() => { c++; });
    return c;
  }

  /** clearing price of one tree: PISTE.CLEAR_COST_PER_M2 per m2 of closed forest, whatever the map's density */
  get costPerTree() {
    return this._fullDensity > 0 ? PISTE.CLEAR_COST_PER_M2 / this._fullDensity : 0;
  }

  _remove(collect) {
    const ids = [];
    collect((i) => ids.push(i));
    if (!ids.length) return 0;
    let visible = 0;
    const rec = this.game.state.removedTrees;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    const lo = new Array(KINDS).fill(Infinity), hi = new Array(KINDS).fill(-1);
    for (const i of ids) {
      this._removed[i] = 1;
      rec.push(i);
      this._maskSplat(i, -1);
      const s = this.slot ? this.slot[i] : -1;
      if (s >= 0) {
        visible++;
        const v = this.variant[i];
        if (this.far[v]) {
          this.far[v].instanceMatrix.array.fill(0, s * 16, s * 16 + 16);
          if (s < lo[v]) lo[v] = s;
          if (s > hi[v]) hi[v] = s;
        }
      } else if (!this.slot && this._visible(i)) visible++;
      x0 = Math.min(x0, this.x[i]); x1 = Math.max(x1, this.x[i]); z0 = Math.min(z0, this.z[i]); z1 = Math.max(z1, this.z[i]);
    }
    this.visibleCount = Math.max(0, (this.visibleCount || 0) - visible);
    if (!this._batch) {
      // upload only the touched slot range of each far buffer
      for (let v = 0; v < KINDS; v++) {
        const m = this.far[v];
        if (!m || hi[v] < 0) continue;
        m.instanceMatrix.clearUpdateRanges();
        m.instanceMatrix.addUpdateRange(lo[v] * 16, (hi[v] - lo[v] + 1) * 16);
        m.instanceMatrix.needsUpdate = true;
      }
      this._near.dirty = true;
      const m = 4 * MASK_CELL; // the blur reaches 2 coarse cells
      this._forestMask([x0 - m, z0 - m, x1 + m, z1 + m]);
    }
    this.game.events?.emit('trees:changed', { removed: visible });
    return visible;
  }

  /** multiplayer (src/net/sync.js): remove trees by index (another player's clearing), appended to state.removedTrees */
  removeIndices(list) {
    let i = 0;
    return this._remove((fn) => { for (; i < list.length; i++) if (list[i] >= 0 && list[i] < this.count && !this._removed[list[i]]) fn(list[i]); });
  }

  // ------------------------------------------------------------------ public API (contract)
  /** @returns {number} trees removed (visible ones) */
  removeInPolyline(points, halfWidth) { return this._remove((fn) => this._collectPolyline(points, halfWidth, fn)); }
  removeInRect(x, z, w, d, rot = 0) { return this._remove((fn) => this._collectRect(x, z, w, d, rot, fn)); }
  removeInSegment(ax, az, bx, bz, halfWidth) { return this._remove((fn) => { this._stampId++; this._eachNearSegment(ax, az, bx, bz, halfWidth, fn); }); }

  countInPolyline(points, halfWidth) { return this._count((fn) => this._collectPolyline(points, halfWidth, fn)); }
  countInRect(x, z, w, d, rot = 0) { return this._count((fn) => this._collectRect(x, z, w, d, rot, fn)); }
  countInSegment(ax, az, bx, bz, halfWidth) { return this._count((fn) => { this._stampId++; this._eachNearSegment(ax, az, bx, bz, halfWidth, fn); }); }
}

// snow tint (instance colour multiplies the baked vertex colours): white keeps the snowy tips, BARE_TINT greens them
const BARE_TINT = new THREE.Color(0.8, 0.93, 0.8);
