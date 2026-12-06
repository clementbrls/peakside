// Land ownership visuals (maps with zones, src/sim/zones.js): a soft draped line around the owned land (always
// visible) and the tile grid (only while the zones tool is active). The unowned land itself is dimmed by the
// terrain tint hook installed by ZoneSystem. Ribbons are thin strips sampled every few metres on the terrain.
import * as THREE from 'three';

const STEP = 6;          // m between ribbon samples
const LIFT = 1.4;        // m above the ground
const BORDER_W = 3.2;    // m
const GRID_W = 1.8;      // m

export class ZoneOverlay {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'zone-overlay';
    this.border = null;
    this.gridMesh = null;
    this._offs = [];
    this._dirty = false;
    this._timer = 0;
  }

  init() {
    const g = this.game;
    if (!g.zones?.enabled) return;
    g.scene.add(this.group);
    this.borderMat = new THREE.MeshBasicMaterial({ color: 0xfff1c2, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.gridMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    this._build();
    this._offs.push(
      g.events.on('zones:changed', () => this._build()),
      g.events.on('terrain:changed', () => { this._dirty = true; this._timer = 0.3; }),
    );
  }

  /** show the tile grid (zones tool) */
  setGridVisible(on) {
    if (this.gridMesh) this.gridMesh.visible = !!on;
  }

  tick(dt) {
    if (!this._dirty) return;
    this._timer -= dt;
    if (this._timer <= 0) { this._dirty = false; this._build(); }
  }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.group.removeFromParent();
    for (const m of [this.border, this.gridMesh]) if (m) m.geometry.dispose();
    this.borderMat?.dispose(); this.gridMat?.dispose();
    this.border = this.gridMesh = null;
  }

  _build() {
    const z = this.game.zones;
    if (!z?.enabled) return;
    const g = z.grid, T = z.tile, size = this.game.map.size;
    const border = [], grid = [];
    // vertical edges (between columns c-1 and c) and horizontal edges (between rows r-1 and r)
    for (let r = 0; r < g; r++) {
      for (let c = 1; c < g; c++) {
        const a = z.isOwned(r * g + c - 1), b = z.isOwned(r * g + c);
        (a !== b ? border : grid).push([c * T, r * T, c * T, (r + 1) * T]);
      }
    }
    for (let r = 1; r < g; r++) {
      for (let c = 0; c < g; c++) {
        const a = z.isOwned((r - 1) * g + c), b = z.isOwned(r * g + c);
        (a !== b ? border : grid).push([c * T, r * T, (c + 1) * T, r * T]);
      }
    }
    const visible = this.gridMesh ? this.gridMesh.visible : false;
    this.border = this._replace(this.border, this._ribbon(border, BORDER_W, size), this.borderMat, 3);
    this.gridMesh = this._replace(this.gridMesh, this._ribbon(grid, GRID_W, size), this.gridMat, 2);
    this.gridMesh.visible = visible;
  }

  _replace(mesh, geo, mat, order) {
    if (mesh) { mesh.geometry.dispose(); mesh.geometry = geo; return mesh; }
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = order;
    m.frustumCulled = false;
    m.castShadow = m.receiveShadow = false;
    this.group.add(m);
    return m;
  }

  /** draped strips along axis-aligned edges [[ax, az, bx, bz], ...] */
  _ribbon(edges, width, size) {
    const terr = this.game.terrain;
    const pos = [], idx = [];
    const hw = width / 2;
    for (const [ax, az, bx, bz] of edges) {
      const L = Math.hypot(bx - ax, bz - az);
      const n = Math.max(1, Math.ceil(L / STEP));
      const dx = (bx - ax) / L, dz = (bz - az) / L;
      const px = -dz * hw, pz = dx * hw; // perpendicular half-width
      const base = pos.length / 3;
      for (let k = 0; k <= n; k++) {
        const x = ax + (bx - ax) * (k / n), z = az + (bz - az) * (k / n);
        const lx = Math.min(size, Math.max(0, x + px)), lz = Math.min(size, Math.max(0, z + pz));
        const rx = Math.min(size, Math.max(0, x - px)), rz = Math.min(size, Math.max(0, z - pz));
        const y = Math.max(terr.heightAt(lx, lz), terr.heightAt(rx, rz), terr.heightAt(x, z)) + LIFT;
        pos.push(lx, y, lz, rx, y, rz);
        if (k > 0) {
          const o = base + (k - 1) * 2;
          idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    return geo;
  }
}
