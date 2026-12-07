// DecorationSystem: cheap props (fir, bench, lamp, snowman, igloo, flags, resort sign) rendered with one InstancedMesh
// per type (+ one for lamp bulbs, + one for the name panels of the resort signs). Provides a mood bonus field for
// skiers (coarse spatial grid). The resort signs all show the resort name (src/core/resort.js) from one shared canvas
// texture, redrawn on 'resort:renamed', language change and load.
// Per-frame hook is `tick(dt, simDt)`; `update(id, patch)` is the data edit API.
import * as THREE from 'three';
import { DECORATIONS, DECORATION_MOOD_CAP } from '../config/balance.js';
import { t, onLangChange } from '../core/i18n.js';
import { resortName } from '../core/resort.js';
import { getDecorationModel, bodyMaterial, bulbMaterial, updateGlow, disposeMeshes, signFaceGeometry, SIGN_FACE, SIGN_RED } from './meshes.js';

const CELL = 16;            // spatial grid cell (m)
const EDGE_MARGIN = 3;
const REFUND = 0.5;
const INIT_CAP = 32;
const SIGN_TEX_W = 1024;      // resort sign name texture (aspect of SIGN_FACE)
const SIGN_FONT = 'Nunito, "Segoe UI", sans-serif';

const _m4 = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

export class DecorationSystem {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'decorations';
    /** type -> {mesh, bulb, cap, ids: number[]} */
    this._types = new Map();
    /** id -> state entry */
    this._byId = new Map();
    this._grid = new Map();
    this._dirtyY = false;
    this._offs = [];
    this._sign = null;    // resort sign name panels: {canvas, tex, mat, geo}, shared by every sign
    this._maxRadius = 0;
    for (const d of Object.values(DECORATIONS)) this._maxRadius = Math.max(this._maxRadius, d.radius);
  }

  init() {
    this.game.scene.add(this.group);
    this._offs.push(
      this.game.events.on('terrain:changed', () => { this._dirtyY = true; }),
      this.game.events.on('resort:renamed', () => this._drawSign()),
      onLangChange(() => this._drawSign()),   // the default name is translated
    );
    this.rebuildFromState();
  }

  rebuildFromState() {
    for (const e of this._types.values()) this._disposeType(e);
    this._types.clear();
    this._byId.clear();
    this._grid.clear();
    const list = this.game.state.decorations;
    for (const d of list) { if (DECORATIONS[d.type]) { this._byId.set(d.id, d); this._gridAdd(d); } }
    for (const type of Object.keys(DECORATIONS)) this._repack(type);
    this._dirtyY = false;
    this._drawSign();   // a loaded game may have another resort name
  }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    for (const e of this._types.values()) this._disposeType(e);
    this._types.clear();
    if (this._sign) { this._sign.geo.dispose(); this._sign.mat.dispose(); this._sign.tex.dispose(); this._sign = null; }
    this.group.removeFromParent();
    disposeMeshes();
  }

  _disposeType(e) {
    e.mesh?.removeFromParent(); e.mesh?.dispose();
    e.bulb?.removeFromParent(); e.bulb?.dispose();
    e.face?.removeFromParent(); e.face?.dispose();
  }

  // ------------------------------------------------------------------ resort sign name
  /** shared name-panel resources, created with the first sign */
  _signRes() {
    if (this._sign) return this._sign;
    const canvas = document.createElement('canvas');
    canvas.width = SIGN_TEX_W;
    canvas.height = Math.round(SIGN_TEX_W * SIGN_FACE.h / SIGN_FACE.w);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this._sign = { canvas, tex, mat: new THREE.MeshLambertMaterial({ map: tex }), geo: signFaceGeometry() };
    this._drawSign();
    // the web font may not be ready for the first drawing: draw again once it is
    document.fonts?.load?.(`900 100px ${SIGN_FONT}`).then(() => this._drawSign(), () => {});
    return this._sign;
  }

  /** (re)draw the resort name: white letters and a white frame on the red board */
  _drawSign() {
    const s = this._sign;
    if (!s) return;
    const c = s.canvas, ctx = c.getContext('2d'), W = c.width, H = c.height;
    ctx.fillStyle = SIGN_RED;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 12;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(24, 24, W - 48, H - 48, 26); else ctx.rect(24, 24, W - 48, H - 48);
    ctx.stroke();
    const name = resortName(this.game.state);
    let size = Math.round(H * 0.5);
    ctx.font = `900 ${size}px ${SIGN_FONT}`;
    const maxW = W - 130, w0 = ctx.measureText(name).width;
    if (w0 > maxW) { size = Math.max(24, Math.floor(size * maxW / w0)); ctx.font = `900 ${size}px ${SIGN_FONT}`; }
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, W / 2, H / 2 + size * 0.05);
    s.tex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ spatial grid
  _key(ix, iz) { return ix * 8192 + iz; }

  _gridAdd(d) {
    const k = this._key(Math.floor(d.x / CELL), Math.floor(d.z / CELL));
    let a = this._grid.get(k);
    if (!a) { a = []; this._grid.set(k, a); }
    a.push(d);
  }

  _gridRemove(d) {
    const a = this._grid.get(this._key(Math.floor(d.x / CELL), Math.floor(d.z / CELL)));
    if (!a) return;
    const i = a.indexOf(d);
    if (i >= 0) a.splice(i, 1);
  }

  /** sum of DECORATIONS[type].mood of props within their radius of (x,z), capped at DECORATION_MOOD_CAP */
  moodBonusAt(x, z) {
    const r = Math.ceil(this._maxRadius / CELL);
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    let sum = 0;
    for (let ix = cx - r; ix <= cx + r; ix++) {
      for (let iz = cz - r; iz <= cz + r; iz++) {
        const a = this._grid.get(ix * 8192 + iz);
        if (!a) continue;
        for (let i = 0; i < a.length; i++) {
          const d = a[i], def = DECORATIONS[d.type];
          const dx = d.x - x, dz = d.z - z;
          if (dx * dx + dz * dz <= def.radius * def.radius) {
            sum += def.mood;
            if (sum >= DECORATION_MOOD_CAP) return DECORATION_MOOD_CAP;
          }
        }
      }
    }
    return sum;
  }

  // ------------------------------------------------------------------ instancing
  _entry(type) {
    let e = this._types.get(type);
    if (e) return e;
    const model = getDecorationModel(type);
    const shadows = this.game.quality.shadows > 0;
    e = { type, model, cap: INIT_CAP, mesh: null, bulb: null, face: null, ids: [] };
    e.mesh = this._makeMesh(model.body, bodyMaterial(), e.cap, shadows);
    if (model.bulb) e.bulb = this._makeMesh(model.bulb, bulbMaterial(), e.cap, false);
    if (DECORATIONS[type].sign) { const s = this._signRes(); e.face = this._makeMesh(s.geo, s.mat, e.cap, false); }
    this._types.set(type, e);
    return e;
  }

  _makeMesh(geo, mat, cap, shadows) {
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.count = 0;
    m.frustumCulled = false;
    m.castShadow = shadows;
    m.receiveShadow = true;
    this.group.add(m);
    return m;
  }

  /** rewrite every instance matrix of one type from the state list */
  _repack(type) {
    const list = this.game.state.decorations;
    let n = 0;
    for (const d of list) if (d.type === type) n++;
    if (n === 0) {
      const e = this._types.get(type);
      if (e) { e.mesh.count = 0; if (e.bulb) e.bulb.count = 0; if (e.face) e.face.count = 0; e.ids.length = 0; }
      return;
    }
    let e = this._entry(type);
    if (n > e.cap) { // grow: new instanced meshes
      const cap = Math.max(n, e.cap * 2);
      this._disposeType(e);
      const shadows = this.game.quality.shadows > 0;
      e.cap = cap;
      e.mesh = this._makeMesh(e.model.body, bodyMaterial(), cap, shadows);
      if (e.model.bulb) e.bulb = this._makeMesh(e.model.bulb, bulbMaterial(), cap, false);
      if (DECORATIONS[type].sign) { const s = this._signRes(); e.face = this._makeMesh(s.geo, s.mat, cap, false); }
    }
    const terrain = this.game.terrain;
    e.ids.length = 0;
    let i = 0;
    for (const d of list) {
      if (d.type !== type) continue;
      _p.set(d.x, terrain.heightAt(d.x, d.z), d.z);
      _q.setFromAxisAngle(_up, d.rot || 0);
      _m4.compose(_p, _q, _s);
      e.mesh.setMatrixAt(i, _m4);
      if (e.bulb) e.bulb.setMatrixAt(i, _m4);
      if (e.face) e.face.setMatrixAt(i, _m4);
      e.ids[i++] = d.id;
    }
    e.mesh.count = n;
    e.mesh.instanceMatrix.needsUpdate = true;
    if (e.bulb) { e.bulb.count = n; e.bulb.instanceMatrix.needsUpdate = true; }
    if (e.face) { e.face.count = n; e.face.instanceMatrix.needsUpdate = true; }
  }

  // ------------------------------------------------------------------ validation
  /** @returns {{valid: boolean, reason: string|null, cost: number, h: number, affordable: boolean}} */
  preview(type, x, z, rot = 0) {
    const g = this.game, def = DECORATIONS[type];
    const res = { valid: false, reason: 'unknown', cost: 0, h: 0, affordable: true };
    if (!def) return res;
    res.cost = def.cost;
    res.h = g.terrain.heightAt(x, z);
    res.affordable = g.state.sandbox || g.state.money >= def.cost;
    if (!g.state.sandbox && (def.stars || 0) > g.state.stars) { res.reason = 'stars'; return res; }
    // wide props (`w`: the resort sign board): check both ends and the middle, else the point itself
    const n = def.w ? 3 : 1, cs = Math.cos(rot), sn = Math.sin(rot);
    for (let i = 0; i < n; i++) {
      const lx = n > 1 ? (i - 1) * def.w / 2 : 0;
      const reason = this._pointBlocked(x + lx * cs, z - lx * sn);
      if (reason) { res.reason = reason; return res; }
    }
    res.valid = true; res.reason = null;
    return res;
  }

  /** why a prop cannot stand at (x, z): a `building.invalid.*` key suffix, or null */
  _pointBlocked(x, z) {
    const g = this.game;
    if (!g.terrain.isInside(x, z, EDGE_MARGIN)) return 'outside';
    if (g.zones && !g.zones.ownedAt(x, z)) return 'land'; // land not bought yet (src/sim/zones.js)
    if (g.road && g.road.hitsRect(x, z, 0, 0.8, 0.8, 0.5)) return 'road'; // not on the road
    const pistes = g.pistes;
    if (pistes && typeof pistes.nearestPoint === 'function') {
      const np = pistes.nearestPoint(x, z, 60);
      if (np) {
        const p = g.state.pistes.find((e) => e.id === np.pisteId);
        const half = p ? p.width / 2 : 10;
        if (np.dist < half * 0.7) return 'piste';
      }
    }
    if (g.buildings && g.buildings.buildingAt && g.buildings.buildingAt(x, z, 0.5) !== null) return 'overlap';
    return null;
  }

  // ------------------------------------------------------------------ edit API
  /** @returns {number|null} id */
  create(type, x, z, rot = 0) {
    const g = this.game, def = DECORATIONS[type];
    if (!def) return null;
    const pv = this.preview(type, x, z, rot);
    if (!pv.valid) {
      g.events.emit('toast', { text: t(`building.invalid.${pv.reason}`), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return null;
    }
    if (!g.economy.spend(def.cost, 'build')) return null;
    const d = { id: g.state.nextId++, type, x, z, rot };
    g.state.decorations.push(d);
    this._byId.set(d.id, d);
    this._gridAdd(d);
    this._repack(type);
    g.events.emit('decorations:changed', { id: d.id });
    g.events.emit('sfx', { name: 'build' });
    return d.id;
  }

  /** patch: {x?, z?, rot?} */
  update(id, patch) {
    const d = this._byId.get(id);
    if (!d || !patch) return false;
    this._gridRemove(d);
    if (typeof patch.x === 'number') d.x = patch.x;
    if (typeof patch.z === 'number') d.z = patch.z;
    if (typeof patch.rot === 'number') d.rot = patch.rot;
    this._gridAdd(d);
    this._repack(d.type);
    this.game.events.emit('decorations:changed', { id });
    return true;
  }

  /** @returns {boolean} (refunds 50 %) */
  remove(id, refund = true) {
    const d = this._byId.get(id);
    if (!d) return false;
    const g = this.game;
    if (refund) g.economy.earn(Math.round(DECORATIONS[d.type].cost * REFUND), 'refund');
    this._gridRemove(d);
    this._byId.delete(id);
    const list = g.state.decorations;
    const k = list.indexOf(d);
    if (k >= 0) list.splice(k, 1);
    this._repack(d.type);
    g.events.emit('decorations:changed', { id });
    return true;
  }

  /** remove every prop inside a rotated rectangle (used when a building is placed over them) */
  removeInRect(x, z, w, d, rot = 0) {
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const hit = [];
    for (const e of this.game.state.decorations) {
      const dx = e.x - x, dz = e.z - z;
      const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
      if (Math.abs(lx) <= w / 2 && Math.abs(lz) <= d / 2) hit.push(e.id);
    }
    for (const id of hit) this.remove(id);
    return hit.length;
  }

  // ------------------------------------------------------------------ picking
  /** ray vs bounding spheres. @returns {{id:number, distance:number}|null} */
  pick(raycaster) {
    const o = raycaster.ray.origin, dir = raycaster.ray.direction;
    let best = null, bestT = Infinity;
    const terrain = this.game.terrain;
    for (const d of this.game.state.decorations) {
      const def = getDecorationModel(d.type);
      const r = Math.max(0.9, def.radius * (d.type === 'fir' ? 0.7 : 0.55));
      const cy = terrain.heightAt(d.x, d.z) + def.height * 0.5;
      const ox = d.x - o.x, oy = cy - o.y, oz = d.z - o.z;
      const tca = ox * dir.x + oy * dir.y + oz * dir.z;
      if (tca < 0) continue;
      const d2 = ox * ox + oy * oy + oz * oz - tca * tca;
      const rr = Math.max(r, def.height * 0.5);
      const rad = d.type === 'fir' ? rr * 0.55 : rr;
      if (d2 > rad * rad) continue;
      const t0 = tca - Math.sqrt(rad * rad - d2);
      if (t0 < bestT) { bestT = t0; best = d; }
    }
    return best ? { id: best.id, distance: bestT } : null;
  }

  // ------------------------------------------------------------------ per frame
  tick(dt, simDt) {
    updateGlow(this.game, dt);
    if (this._dirtyY) { // terrain was flattened somewhere: re-seat every prop
      this._dirtyY = false;
      for (const type of this._types.keys()) this._repack(type);
    }
  }
}
