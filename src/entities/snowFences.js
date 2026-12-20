// Snow fences: visible wooden slatted fences along pistes with `snowFences === true` (bought from the piste panel).
// Staggered segments of ~15 m with gaps, a few metres outside the piste edge, alternating sides (the game has no wind
// direction, so both sides are used, each sparser). Every panel (3 m, 2 rails, slats, 2 posts) is one instance of a single
// merged geometry: ONE InstancedMesh, one draw call. Rebuilt only when the fenced pistes, the pistes/lifts/buildings they
// avoid, or the terrain change (checked through a signature, deferred to the next frame so the piste cover grid is fresh).
// Created in game.js (game.snowFences), ticked from game.update; not built headless; zero per-frame allocation.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const PANEL = 3;              // m, panel length
const SEG_PANELS = 5;         // panels per segment (15 m)
const GAP = 10;               // m between segments of the same side
const EDGE_OFFSET = 3.5;      // m outside the piste edge (poles +0.35, safety nets +0.9)
const MAX_PANELS = 4000;
const TERRAIN_DEBOUNCE = 0.5;
const FAR_DIST = { low: 700, medium: 1100, high: 1600 };   // camera distance above which the fences are hidden
const LIFT_CLEAR = 6, BUILDING_PAD = 3, STATION_CLEAR = 12;

const _m = new THREE.Matrix4(), _c = new THREE.Color();
const _pos = { x: 0, y: 0, z: 0 }, _dir = { x: 0, y: 0, z: 1 };
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _z = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);

function part(w, h, d, x, y, z, color) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  g.deleteAttribute('uv');
  const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** one 3 m panel: local z along the fence, y up, bottom of the slats at y = 0, posts sunk 0.5 m */
function buildPanel() {
  const parts = [];
  const H = 2.7;
  parts.push(part(0.34, H + 0.5, 0.34, 0, (H - 0.5) / 2, -PANEL / 2 + 0.14, '#6e5233'));
  parts.push(part(0.34, H + 0.5, 0.34, 0, (H - 0.5) / 2, PANEL / 2 - 0.14, '#6e5233'));
  for (const y of [0.6, 1.9]) parts.push(part(0.12, 0.2, PANEL, 0.2, y, 0, '#a5804f'));
  const slats = 6, step = (PANEL - 0.5) / slats;
  for (let i = 0; i < slats; i++) {
    const z = -PANEL / 2 + 0.25 + step * (i + 0.5);
    parts.push(part(0.14, H - 0.15, step * 0.72, 0, (H - 0.15) / 2 + 0.05, z, i % 2 ? '#e6c088' : '#dbb178'));
  }
  return mergeGeometries(parts);
}

export class SnowFences {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'snowFences';
    this._offs = [];
    this._sig = '';
    this._dirty = false;
    this._terrainT = -1;
    this._n = 0;
    this.mesh = null;
  }

  init() {
    const g = this.game;
    if (g.headless) return;
    g.scene.add(this.group);
    this._geo = buildPanel();
    this._mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.mesh = new THREE.InstancedMesh(this._geo, this._mat, MAX_PANELS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; this.mesh.count = 0; this.mesh.castShadow = false; this.mesh.name = 'snowFencePanels';
    this.group.add(this.mesh);
    const ev = g.events;
    this._offs.push(
      ev.on('pistes:changed', () => { this._dirty = true; }),
      ev.on('lifts:changed', () => { this._dirty = true; }),
      ev.on('buildings:changed', () => { this._dirty = true; }),
      ev.on('game:loaded', () => { this._sig = ''; this._dirty = true; }),
      ev.on('terrain:changed', () => { this._terrainT = TERRAIN_DEBOUNCE; }),
    );
    this._dirty = true;
  }

  rebuildFromState() { this._sig = ''; this._dirty = true; }

  dispose() {
    for (const off of this._offs) off?.();
    this._offs.length = 0;
    this.group.removeFromParent();
    this.mesh?.dispose(); this._geo?.dispose(); this._mat?.dispose();
    this.mesh = null;
  }

  /** panels currently drawn (debug / tests) */
  count() { return this._n; }

  _signature() {
    const g = this.game;
    let s = `${g.state.lifts.length}|${g.state.buildings?.length ?? 0}|${g.quality?.id}|`;
    for (const p of g.state.pistes) {
      const rt = g.pistes.getRuntime(p.id);
      if (!rt) continue;
      const P = rt.polyline, k = (rt.n >> 1) * 3;
      // every piste counts (a fenced piste avoids the others), fenced ones also pin their line
      s += p.snowFences ? `${p.id}:${rt.length.toFixed(1)}:${rt.width}:${P[k].toFixed(1)},${P[k + 2].toFixed(1)};`
        : `${p.id}:${rt.length | 0}:${rt.width};`;
    }
    return s;
  }

  _blocked(x, z, pisteId, it, lat) {
    const g = this.game;
    if (g.pistes._covered?.(x, z, it, lat)) return true;           // inside this or another piste ribbon
    if (g.buildings?.buildingAt?.(x, z, BUILDING_PAD)) return true;
    for (const l of g.state.lifts) {
      const rt = g.lifts.getRuntime?.(l.id);
      if (!rt) continue;
      if (Math.hypot(x - rt.ax, z - rt.az) < STATION_CLEAR || Math.hypot(x - rt.bx, z - rt.bz) < STATION_CLEAR) return true;
      const dx = rt.bx - rt.ax, dz = rt.bz - rt.az, l2 = dx * dx + dz * dz || 1e-9;
      let f = ((x - rt.ax) * dx + (z - rt.az) * dz) / l2; f = f < 0 ? 0 : f > 1 ? 1 : f;
      if (Math.hypot(x - (rt.ax + dx * f), z - (rt.az + dz * f)) < LIFT_CLEAR) return true;
    }
    return false;
  }

  _rebuild() {
    const g = this.game, T = g.terrain, mesh = this.mesh;
    if (!mesh || !g.pistes) return;
    const sig = this._signature();
    if (sig === this._sig) return;
    this._sig = sig;
    const low = g.quality?.id === 'low';
    const gap = low ? GAP * 2 : GAP;
    const period = SEG_PANELS * PANEL + gap;
    let c = 0;
    for (const p of g.state.pistes) {
      if (!p.snowFences) continue;
      const rt = g.pistes.getRuntime(p.id), it = g.pistes.items?.get(p.id);
      if (!rt || !it || rt.length < 30) continue;
      const off = rt.width / 2 + EDGE_OFFSET;
      for (let side = 0; side < 2; side++) {
        const sg = side ? -1 : 1;
        for (let s0 = 8 + side * period / 2; s0 + SEG_PANELS * PANEL < rt.length - 8; s0 += period) {
          for (let k = 0; k < SEG_PANELS && c < MAX_PANELS; k++) {
            const sa = s0 + k * PANEL, sb = sa + PANEL;
            g.pistes.sampleAt(p.id, sa, _pos, _dir);
            let l = Math.hypot(_dir.x, _dir.z) || 1;
            const ax = _pos.x + (_dir.z / l) * off * sg, az = _pos.z - (_dir.x / l) * off * sg;
            g.pistes.sampleAt(p.id, sb, _pos, _dir);
            l = Math.hypot(_dir.x, _dir.z) || 1;
            const bx = _pos.x + (_dir.z / l) * off * sg, bz = _pos.z - (_dir.x / l) * off * sg;
            const mx = (ax + bx) / 2, mz = (az + bz) / 2;
            if (this._blocked(ax, az, p.id, it, off) || this._blocked(bx, bz, p.id, it, off) || this._blocked(mx, mz, p.id, it, off)) continue;
            const h0 = T.heightAt(ax, az), h1 = T.heightAt(bx, bz), hm = T.heightAt(mx, mz);
            const avg = (h0 + h1) / 2;
            // basis: x = horizontal perpendicular, y up, z = a->b scaled to the panel (shears with the slope)
            _z.set(bx - ax, h1 - h0, bz - az).multiplyScalar(1 / PANEL);
            _a.set(_z.z, 0, -_z.x).normalize();
            _b.copy(_UP);
            _m.makeBasis(_a, _b, _z);
            _m.setPosition(mx, avg - 0.15 - Math.max(0, avg - hm) * 0.6, mz);
            mesh.setMatrixAt(c, _m);
            const v = 0.9 + 0.2 * (((c * 2654435761) >>> 0) / 4294967296);   // slight wood tone variation per panel
            mesh.setColorAt(c, _c.setRGB(v, v, v));
            c++;
          }
        }
      }
    }
    mesh.count = c;
    this._n = c;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  tick(dt) {
    const mesh = this.mesh;
    if (!mesh) return;
    if (this._terrainT >= 0) {
      this._terrainT -= dt;
      if (this._terrainT < 0) { this._sig = ''; this._dirty = true; }
    }
    if (this._dirty) { this._dirty = false; this._rebuild(); }
    const cam = this.game.cameraCtl;
    this.group.visible = this._n > 0 && (!cam || cam.distance < (FAR_DIST[this.game.quality?.id] ?? FAR_DIST.medium));
  }
}
