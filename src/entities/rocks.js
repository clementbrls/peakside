// RockSystem: rock outcrops of the real-terrain maps (map.rockSites from src/world/procgen.js placeRocks): chunky
// low-poly boulders / slabs, flat-shaded brown-grey, one InstancedMesh per shape variant. The ground under them
// stays smooth (the terrain's rock colour is for the rare true cliffs only). Like the trees, rocks give way to the
// player's network: a rock under a piste, a lift line or a building is hidden (recomputed when they change).
// Display only: no state, no gameplay effect. Per-frame hook: none.
import * as THREE from 'three';
import { BUILDINGS, PISTE, LIFT_TREE_CORRIDOR } from '../config/balance.js';
import { mulberry32 } from '../core/rng.js';

const VARIANTS = 5;
const CELL = 64;             // spatial grid cell (m)
const COLORS = [0x8a8178, 0x7a736c, 0x958a7d, 0x6f6a66, 0x837a70];

/** a chunky rock: a low icosahedron, squashed, its vertices pushed in / out (seeded), flat shaded */
function rockGeometry(seed) {
  const r = mulberry32(seed);
  const g = new THREE.IcosahedronGeometry(1, 0).toNonIndexed();
  const pos = g.attributes.position;
  // same displacement for the copies of a vertex (keyed by its original position): closed, faceted
  const disp = new Map();
  const sx = 0.85 + 0.4 * r(), sy = 0.45 + 0.3 * r(), sz = 0.8 + 0.35 * r();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    if (!disp.has(k)) disp.set(k, 0.72 + 0.5 * r());
    const d = disp.get(k);
    // flat-ish base: the lower half is pressed into the ground
    pos.setXYZ(i, x * d * sx, (y < 0 ? y * 0.35 : y) * d * sy + 0.1, z * d * sz);
  }
  g.computeVertexNormals();
  // per-face colour: brown-grey with a lighter top
  const base = new THREE.Color(COLORS[seed % COLORS.length]);
  const col = new Float32Array(pos.count * 3), c = new THREE.Color();
  for (let f = 0; f < pos.count; f += 3) {
    const ny = (pos.getY(f) + pos.getY(f + 1) + pos.getY(f + 2)) / 3;
    c.copy(base).multiplyScalar(0.86 + 0.22 * Math.max(0, Math.min(1, ny + 0.3)) + 0.08 * (r() - 0.5));
    for (let k = 0; k < 3; k++) { col[(f + k) * 3] = c.r; col[(f + k) * 3 + 1] = c.g; col[(f + k) * 3 + 2] = c.b; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class RockSystem {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'rocks';
    this.sites = (game.map && game.map.rockSites) || [];
    this.hidden = new Uint8Array(this.sites.length);
    this.meshes = [];
    this._grid = new Map();
    this._offs = [];
    this._dirty = false;
  }

  init() {
    if (!this.sites.length) return;
    this.game.scene.add(this.group);
    this.sites.forEach((s, i) => {
      const k = this._key(Math.floor(s.x / CELL), Math.floor(s.z / CELL));
      if (!this._grid.has(k)) this._grid.set(k, []);
      this._grid.get(k).push(i);
    });
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const shadows = true; // shadow caster whatever the quality: renderer.shadowMap.enabled decides (src/core/quality.js)
    for (let v = 0; v < VARIANTS; v++) {
      let cap = 0;
      for (const s of this.sites) if (s.seed % VARIANTS === v) cap++;
      const m = new THREE.InstancedMesh(rockGeometry(1013 + v * 7919), mat, Math.max(1, cap));
      m.count = 0;
      m.castShadow = shadows;
      m.receiveShadow = true;
      m.name = `rocks-${v}`;
      this.meshes.push(m);
      this.group.add(m);
    }
    const mark = () => { this._dirty = true; };
    for (const ev of ['pistes:changed', 'lifts:changed', 'buildings:changed', 'terrain:changed', 'game:loaded']) {
      this._offs.push(this.game.events.on(ev, mark));
    }
    this._refresh();
  }

  rebuildFromState() { if (this.sites.length) this._refresh(); }

  tick() { if (this._dirty) this._refresh(); }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    for (const m of this.meshes) m.geometry.dispose();
    if (this.meshes[0]) this.meshes[0].material.dispose();
    this.meshes.length = 0;
    this.group.removeFromParent();
  }

  _key(ix, iz) { return ix * 8192 + iz; }

  /** calls fn(i) for the rocks whose cell is within r of the segment a-b */
  _nearSegment(ax, az, bx, bz, r, fn) {
    const x0 = Math.floor((Math.min(ax, bx) - r) / CELL), x1 = Math.floor((Math.max(ax, bx) + r) / CELL);
    const z0 = Math.floor((Math.min(az, bz) - r) / CELL), z1 = Math.floor((Math.max(az, bz) + r) / CELL);
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const list = this._grid.get(this._key(ix, iz));
      if (!list) continue;
      for (const i of list) {
        const s = this.sites[i];
        const t = Math.max(0, Math.min(1, ((s.x - ax) * dx + (s.z - az) * dz) / L2));
        const ex = ax + dx * t - s.x, ez = az + dz * t - s.z;
        if (ex * ex + ez * ez < (r + s.size) * (r + s.size)) fn(i);
      }
    }
  }

  /** hide the rocks under the network (pistes, lift lines, buildings), then repack the instances */
  _refresh() {
    this._dirty = false;
    const g = this.game, st = g.state, hide = this.hidden;
    hide.fill(0);
    const set = (i) => { hide[i] = 1; };
    for (const p of st.pistes || []) {
      const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
      const A = rt && rt.polyline, n = rt ? rt.n : 0;
      if (!A || n < 2) continue;
      const half = (p.width || PISTE.WIDTH_DEFAULT) / 2 + 2;
      for (let k = 0; k + 1 < n; k++) this._nearSegment(A[k * 3], A[k * 3 + 2], A[k * 3 + 3], A[k * 3 + 5], half, set);
    }
    for (const l of st.lifts || []) if (l.a && l.b) this._nearSegment(l.a.x, l.a.z, l.b.x, l.b.z, LIFT_TREE_CORRIDOR + 2, set);
    for (const b of st.buildings || []) {
      const def = BUILDINGS[b.type];
      if (def) this._nearSegment(b.x, b.z, b.x, b.z, Math.hypot(def.w, def.d) / 2 + 3, set);
    }
    const t = g.terrain, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    const p = new THREE.Vector3(), sc = new THREE.Vector3();
    const counts = new Array(VARIANTS).fill(0);
    this.sites.forEach((s, i) => {
      if (hide[i]) return;
      const v = s.seed % VARIANTS, mesh = this.meshes[v];
      const r = mulberry32(s.seed);
      // sit on the lowest corner of the footprint, a little sunk (no floating on slopes)
      const R = s.size * 0.6;
      const y = Math.min(t.heightAt(s.x, s.z), t.heightAt(s.x + R, s.z), t.heightAt(s.x - R, s.z), t.heightAt(s.x, s.z + R), t.heightAt(s.x, s.z - R));
      p.set(s.x, y - 0.12 * s.size, s.z);
      e.set((r() - 0.5) * 0.35, s.rot, (r() - 0.5) * 0.35);
      q.setFromEuler(e);
      sc.set(s.size * (0.85 + 0.3 * r()), s.size * (0.7 + 0.5 * r()), s.size * (0.85 + 0.3 * r()));
      m4.compose(p, q, sc);
      mesh.setMatrixAt(counts[v]++, m4);
    });
    this.meshes.forEach((m, v) => {
      m.count = counts[v];
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    });
  }
}
