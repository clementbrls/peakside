// Instanced low-poly firs: deterministic placement, forest clustering, removal API. Never on rock (terrain.rockAt).
// The full candidate list is generated once per map (independent of quality) so tree indices are stable
// across sessions; the quality preset only hides a stable random fraction of them.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createSimplex, fbm, mulberry32, smoothstep as sm, clamp } from '../core/rng.js';
import { VILLAGE_FLAT } from './heightgen.js';
import { getHomes } from '../config/maps.js';
import { naturalDepthAt, aspectVersion } from '../sim/snow.js';
import { BUILDINGS, PISTE, LIFT_TREE_CORRIDOR } from '../config/balance.js';

const SPACING = 4.4;       // jittered grid spacing of candidate positions (m)
const GRID_CELL = 16;      // spatial index cell (m)
const TREE_RADIUS = 1.5;   // collision margin used by removal tests
// Bump whenever the placement rules change: tree indices then mean other trees, so a save made with another
// generation gets its clearings rebuilt from its pistes / lifts / buildings (state.removedTrees is index-based).
// 2: treeline relative to the relief (dense low, none on summits / crests).
// 3: dense forest cores low on the mountain (extra candidates inside the forest masses).
// 4: real-terrain maps: forest by REAL altitude (map.treeAlt), denser, cores in most of the low forest.
// 5: real-terrain maps on a finer mesh (map.meshDetail).
const TREE_GEN = 5;
const DENSE_SPACING = 5;   // target spacing (m) of the firs inside a low forest core
const DENSE_EXTRA = 6;     // max extra candidates per grid cell in a core (big maps have a coarse grid)
const DENSE_FILL = 0.85;   // acceptance of an extra candidate (x forest density x core strength)
// instance budget (high quality): past it a random share of the firs is not drawn (the forest floor tint still counts
// them all, so a thinned forest keeps its dark mass); low / medium quality draw their usual share of the budget
const MAX_DRAWN = 50000;

const COL = {
  trunk: new THREE.Color('#7a5a48'),
  darkLow: new THREE.Color('#3f6e5a'),
  darkTip: new THREE.Color('#6c9a82'),
  lightLow: new THREE.Color('#5b8c6e'),
  lightTip: new THREE.Color('#8fb89a'),
  snow: new THREE.Color('#eef3f9'),
};

/** build a merged fir geometry with baked vertex colors */
function buildFir({ height, radius, low, tip, tiers }) {
  const parts = [];
  const trunkH = height * 0.2;
  const trunk = new THREE.CylinderGeometry(radius * 0.09, radius * 0.13, trunkH, 5, 1);
  trunk.translate(0, trunkH / 2, 0);
  paint(trunk, COL.trunk, COL.trunk, 0, trunkH);
  parts.push(trunk);
  const foliageH = height - trunkH * 0.6;
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    const r = radius * (1 - t * 0.55);
    const h = (foliageH / tiers) * 1.55;
    const y0 = trunkH * 0.6 + foliageH * t * 0.82;
    const cone = new THREE.ConeGeometry(r, h, 6, 1, true);
    cone.translate(0, y0 + h / 2, 0);
    // vertex gradient: dark base -> lighter tip; the topmost tier gets a snowy tip
    const tipCol = i === tiers - 1 ? tip.clone().lerp(COL.snow, 0.55) : tip.clone().lerp(COL.snow, 0.25);
    paint(cone, low, tipCol, y0, y0 + h);
    parts.push(cone);
  }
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

export class Trees {
  constructor(game) {
    this.game = game;
    this.map = game.map;
    this.count = 0; // total candidates (stable ids)
    this.meshes = [];
    this.group = new THREE.Group();
    this.group.name = 'trees';
    this._removed = null;
    this._stamp = null;
    this._stampId = 0;
  }

  init() {
    this._generate();
    this._buildMeshes();
    this._applyState();
    this.game.scene.add(this.group);
    // snow by altitude: firs lose their snowy tips below the snowline (instance colour, recomputed on snow changes)
    this._offSnow = this.game.events?.on('snow:changed', (e) => { if (!e || e.bands !== false) this._refresh(); });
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
    for (const p of st.pistes || []) {
      const rt = g.pistes?.getRuntime?.(p.id);
      if (rt && rt.n >= 2 && g.pistes._treePts) this.removeInPolyline(g.pistes._treePts(rt.polyline, rt.n), (p.width || PISTE.WIDTH_DEFAULT) / 2);
    }
    for (const l of st.lifts || []) if (l.a && l.b) this.removeInSegment(l.a.x, l.a.z, l.b.x, l.b.z, LIFT_TREE_CORRIDOR);
    for (const b of st.buildings || []) {
      const def = BUILDINGS[b.type];
      if (def) this.removeInRect(b.x, b.z, def.w + 4, def.d + 4, b.rot || 0);
    }
    st.treeGen = TREE_GEN;
    this._refresh();
    this._forestMask();
  }

  rebuildFromState() {
    this._removed.fill(0);
    this._applyState();
  }

  dispose() {
    this._offSnow?.();
    this._offLoad?.();
    this.group.removeFromParent();
    for (const m of this.meshes) { m.geometry.dispose(); m.material.dispose(); m.dispose?.(); }
    this.meshes.length = 0;
  }

  // ------------------------------------------------------------------ generation
  _generate() {
    const { game, map } = this;
    const terrain = game.terrain;
    const noise = createSimplex(map.seed + 777);
    const rnd = mulberry32(map.seed * 31 + 5);
    const size = map.size;
    const maxH = Math.max(1, terrain.maxHeight);
    let minH = Infinity;
    for (const v of terrain.heights) if (v < minH) minH = v;
    if (!(minH < maxH)) minH = 0;
    // treeline (fraction of the relief): firs are densest in the valley / at the foot of the runs, thin out on the
    // way up and stop well below the summits (open alpine pastures + rock up there)
    const treeline = map.treeline ?? 0.58;
    const spacing = map.treeSpacing ?? SPACING; // bigger maps use a coarser grid (instance budget)
    const cover = map.forestCover ?? 0; // raises the forest-mass threshold: fewer, still dense forests
    const TA = map.treeAlt || null;     // real-terrain maps: forest limits in game y (src/world/procgen.js)
    const coreShare = map.forestCores ?? 0.5; // share of the low forest that gets a dense core
    // forest-mass noise: frequency of the masses, weight of the small clearings (real maps: km-wide masses)
    const FN = { f: 0.0045, w: 0.4, ...(map.forestNoise || {}) };
    const xs = [], zs = [], ys = [], scl = [], rot = [], variant = [], rank = [];
    const homes = getHomes(map); // every base area gets a tree-free village and open meadows around it
    const out = { d: 0, a: 0, h: 0 };
    /** forest density 0..1 at (x, z) into `out` (d = 0: no tree there); out.a = relative altitude, out.h = height */
    const dens = (x, z) => {
      out.d = 0;
      const edge = Math.min(x, z, size - x, size - z);
      if (edge < 9) return out;
      let dh = Infinity;
      for (const hm of homes) dh = Math.min(dh, Math.hypot(x - hm.x, z - hm.z));
      if (dh < VILLAGE_FLAT + 14) return out;
      const h = terrain.heightAt(x, z);
      const slope = terrain.slopeAt(x, z);
      if (slope > 0.85) return out;
      if (terrain.rockAt && terrain.rockAt(x, z) > 0.2) return out; // never on rock bands / cliffs
      if (terrain.onRoad && terrain.onRoad(x, z, true)) return out; // road corridor (procedural map) is cleared
      if (terrain.glacierAt && terrain.glacierAt(x, z) > 0.15) return out; // nor on glaciers
      // forest masses (large scale) broken by clearings; partial density at the edges makes glades
      const f = fbm(noise, x * FN.f, z * FN.f, 3) + FN.w * fbm(noise, x * 0.02 + 20, z * 0.02, 2);
      const a = (h - minH) / (maxH - minH); // 0 = valley floor, 1 = highest summit
      // near-continuous forest low down, few clearings: the lower third of the relief, or (real-terrain maps) up to
      // ~400 m under the real tree limit
      const low = TA ? 1 - sm(TA.dense, TA.full, h) : 1 - sm(0.12, 0.45, a);
      const thr = cover - 0.2 * low;
      let d = sm(-0.08 + thr, 0.28 + thr, f);
      // thins out above ~1/3 of the relief, none above the treeline (real maps: open forest up to the real tree limit,
      // scattered firs ~100 m above, out.a = 0 below the dense limit for the forest cores)
      if (TA) d *= 1 - 0.85 * sm(TA.full, TA.top - (TA.top - TA.full) * 0.25, h) - 0.15 * sm(TA.full, TA.top, h);
      else d *= 1 - sm(treeline - 0.3, treeline, a);
      if (d > 0) {
        // crests and secondary summits stay bare too: height above the mean of the surroundings (~90 m away)
        const R = 90;
        const m = (terrain.heightAt(x + R, z) + terrain.heightAt(x - R, z) + terrain.heightAt(x, z + R) + terrain.heightAt(x, z - R)) / 4;
        d *= 1 - sm(6, 30, h - m);
      }
      d *= sm(9, 30, edge);
      d *= 1 - sm(0.5, 0.85, slope) * 0.9;
      d *= sm(VILLAGE_FLAT + 14, VILLAGE_FLAT + 100, dh); // open meadows around the village
      out.d = d; out.a = TA ? sm(TA.dense, TA.full, h) * 0.5 : a; out.h = h;
      return out;
    };
    const push = (x, z, h, sR, vR, rR, qR) => {
      xs.push(x); zs.push(z); ys.push(h);
      scl.push((0.8 + sR * 0.65) * (map.treeScale ?? 1));
      rot.push(rR * Math.PI * 2);
      variant.push(vR < 0.55 ? 0 : 1);
      rank.push(qR);
    };
    // Dense forest cores (TREE_GEN 3): deep inside the low forest masses the candidate grid alone is too sparse to
    // read as a forest, so up to DENSE_EXTRA more candidates per cell are tried there (own random stream, so the
    // main grid's sequence is unchanged), aiming at a fir every ~DENSE_SPACING m.
    const rnd2 = mulberry32(map.seed * 97 + 11);
    const extraN = Math.max(0, Math.min(DENSE_EXTRA, Math.round((spacing / DENSE_SPACING) ** 2) - 1));
    const steps = Math.floor(size / spacing);
    for (let j = 1; j < steps; j++) {
      for (let i = 1; i < steps; i++) {
        // always consume the same random numbers so the sequence stays stable
        const jx = rnd(), jz = rnd(), pRand = rnd(), sRand = rnd(), vRand = rnd(), rRand = rnd(), qRand = rnd();
        const x = (i + jx - 0.5) * spacing;
        const z = (j + jz - 0.5) * spacing;
        const c = dens(x, z);
        const d0 = c.d, a0 = c.a;
        if (pRand < d0 * map.treeDensity * 2.1) push(x, z, c.h, sRand, vRand, rRand, qRand);
        // forest core: the cell is (nearly) full forest and low on the mountain
        if (!extraN || d0 < 0.7) continue;
        // only some forests become this dense: a broad noise picks the zones (about half of the low forest)
        const zone = fbm(noise, x * 0.0022 + 57, z * 0.0022 - 31, 2);
        const zc = 0.08 - 0.5 * (coreShare - 0.5); // zone noise threshold: 0.5 = about half of the low forest
        const core = sm(0.7, 0.95, d0) * (1 - sm(0.25, 0.42, a0)) * sm(zc - 0.1, zc + 0.1, zone);
        if (core <= 0) continue;
        for (let k = 0; k < extraN; k++) {
          const x2 = (i - 0.5 + rnd2()) * spacing, z2 = (j - 0.5 + rnd2()) * spacing;
          const p2 = rnd2(), s2 = rnd2(), v2 = rnd2(), r2 = rnd2(), q2 = rnd2();
          const c2 = dens(x2, z2);
          if (p2 < c2.d * core * DENSE_FILL) push(x2, z2, c2.h, s2 * 0.85, v2, r2, q2);
        }
      }
    }
    this.count = xs.length;
    this.x = Float32Array.from(xs);
    this.z = Float32Array.from(zs);
    this.y = Float32Array.from(ys);
    // altitude the snow "sees" at each tree: + on north faces, - on south faces (src/sim/snow.js aspectShift)
    this.snowY = new Float32Array(this.count);
    this._snowAlt(terrain);
    this.scale = Float32Array.from(scl);
    this.rot = Float32Array.from(rot);
    this.variant = Uint8Array.from(variant);
    this.rank = Float32Array.from(rank);
    this._budget = Math.min(1, MAX_DRAWN / Math.max(1, this.count));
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

  _buildMeshes() {
    const q = this.game.quality;
    const geos = [
      buildFir({ height: 9, radius: 2.6, low: COL.darkLow, tip: COL.darkTip, tiers: 3 }),
      buildFir({ height: 6.4, radius: 2.2, low: COL.lightLow, tip: COL.lightTip, tiers: 2 }),
    ];
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    for (let v = 0; v < 2; v++) {
      let cap = 0;
      for (let i = 0; i < this.count; i++) if (this.variant[i] === v) cap++;
      const m = new THREE.InstancedMesh(geos[v], v === 0 ? mat : mat.clone(), Math.max(1, cap));
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = q.shadows > 0;
      m.receiveShadow = false;
      m.name = `firs-${v}`;
      this.meshes.push(m);
      this.group.add(m);
    }
  }

  // ------------------------------------------------------------------ state / instances
  _applyState() {
    for (const idx of this.game.state.removedTrees) if (idx >= 0 && idx < this.count) this._removed[idx] = 1;
    this._refresh();
    this._forestMask();
  }

  /**
   * Forest mask 0..1 per terrain vertex (terrain.forest: darker forest floor under the firs, src/world/terrain.js):
   * standing firs (all of them, whatever the quality setting) splatted on the vertex grid, blurred twice. Recoloured
   * in [x0, x1] x [z0, z1] (default: everywhere).
   */
  _forestMask(rect = null) {
    const ter = this.game.terrain;
    if (!ter || !ter.heights) return;
    const V = ter.V, n = ter.n, cell = ter.cell, inv = 1 / cell;
    let a = new Float32Array(V * V);
    for (let i = 0; i < this.count; i++) {
      if (this._removed[i]) continue;
      const ix = Math.round(this.x[i] * inv), iz = Math.round(this.z[i] * inv);
      if (ix >= 0 && iz >= 0 && ix <= n && iz <= n) a[iz * V + ix] += 1;
    }
    // trees per (16 m) cell -> scale-independent density: firs per 100 m2
    const per = 100 / (cell * cell);
    for (let pass = 0; pass < 2; pass++) {
      const b = new Float32Array(V * V);
      for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) {
        let s = 0, c = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, zz = z + dz;
          if (xx < 0 || zz < 0 || xx > n || zz > n) continue;
          s += a[zz * V + xx] * (dx || dz ? (dx && dz ? 0.5 : 0.75) : 1); c += dx || dz ? (dx && dz ? 0.5 : 0.75) : 1;
        }
        b[z * V + x] = s / c;
      }
      a = b;
    }
    // ~1 fir / 100 m2 (a 10 m spacing) = full forest; a few scattered firs barely tint the ground
    for (let i = 0; i < a.length; i++) { const d = a[i] * per; a[i] = d <= 0.15 ? 0 : sm(0.15, 1.0, d); }
    ter.forest = a;
    if (rect) ter.recolorArea(rect[0], rect[1], rect[2], rect[3]);
    else ter.recolorSnow();
  }

  _visible(i) {
    return this.rank[i] < this.game.quality.treeDensity * (this._budget ?? 1);
  }

  /** rewrite instance matrices (compacting removed / quality-hidden trees) */
  /** altitude the snow "sees" at each tree (rebuilt when the exposure changes: real maps, towards spring) */
  _snowAlt(terrain = this.game.terrain) {
    if (!this.snowY) return;
    for (let i = 0; i < this.count; i++) this.snowY[i] = this.y[i] + (terrain && terrain.aspectShiftAt ? terrain.aspectShiftAt(this.x[i], this.z[i]) : 0);
    this._snowAltV = aspectVersion();
  }

  _refresh() {
    if (this.snowY && this._snowAltV !== aspectVersion()) this._snowAlt();
    const m4 = _m4, pos = _v3, quat = _q, scl = _s;
    const up = _up;
    const counts = [0, 0];
    const w = this.game.state?.weather;
    for (let i = 0; i < this.count; i++) {
      if (this._removed[i] || !this._visible(i)) continue;
      const v = this.variant[i];
      const k = this.scale[i];
      pos.set(this.x[i], this.y[i] - 0.15, this.z[i]);
      quat.setFromAxisAngle(up, this.rot[i]);
      scl.set(k, k * (0.9 + 0.2 * ((i * 7919) % 13) / 13), k);
      m4.compose(pos, quat, scl);
      // snowy (white = baked colours) above the snowline, plain green below it (a few trees keep some snow)
      const d = naturalDepthAt(w, this.snowY ? this.snowY[i] : this.y[i]) + (((i * 2654435761) >>> 0) % 100) * 0.2 - 10;
      _tint.copy(BARE_TINT).lerp(_white, sm(18, 45, d));
      this.meshes[v].setColorAt(counts[v], _tint);
      this.meshes[v].setMatrixAt(counts[v]++, m4);
    }
    for (let v = 0; v < 2; v++) {
      this.meshes[v].count = counts[v];
      this.meshes[v].instanceMatrix.needsUpdate = true;
      if (this.meshes[v].instanceColor) this.meshes[v].instanceColor.needsUpdate = true;
    }
    this.visibleCount = counts[0] + counts[1];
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

  _count(collect) {
    let c = 0;
    collect((i) => { if (this._visible(i)) c++; });
    return c;
  }

  _remove(collect) {
    const ids = [];
    collect((i) => ids.push(i));
    if (!ids.length) return 0;
    let visible = 0;
    const rec = this.game.state.removedTrees;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const i of ids) {
      this._removed[i] = 1;
      rec.push(i);
      if (this._visible(i)) visible++;
      x0 = Math.min(x0, this.x[i]); x1 = Math.max(x1, this.x[i]); z0 = Math.min(z0, this.z[i]); z1 = Math.max(z1, this.z[i]);
    }
    this._refresh();
    const m = 4 * (this.game.terrain?.cell || 16); // the blur reaches 2 cells
    this._forestMask([x0 - m, z0 - m, x1 + m, z1 + m]);
    this.game.events.emit('trees:changed', { removed: visible });
    return visible;
  }

  /** multiplayer (src/net/sync.js): remove trees by index (another player's clearing), appended to state.removedTrees */
  removeIndices(list) {
    let i = 0;
    return this._remove((fn) => { for (; i < list.length; i++) if (list[i] >= 0 && list[i] < this.count) fn(list[i]); });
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

const _m4 = new THREE.Matrix4();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
// snow tint (instance colour multiplies the baked vertex colours): white keeps the snowy tips, BARE_TINT greens them
const _tint = new THREE.Color();
const _white = new THREE.Color(1, 1, 1);
const BARE_TINT = new THREE.Color(0.8, 0.93, 0.8);
