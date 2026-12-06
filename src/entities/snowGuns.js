// Snow guns: visible snowmaking. For every piste with `snowmaking === true`, low-poly fan guns and lances stand
// along the piste edges (alternating sides, ~1 per 50 m). When snowmaking would actually run (outside opening
// hours, cold enough at the gun altitude, depth below target) each gun blows a soft plume of snow particles
// towards the piste. Two InstancedMeshes (fan gun / lance) + one Points object: 3 draw calls in total.
// Created in game.js (game.snowGuns), ticked from game.update, zero per-frame allocation.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PISTE, TIME } from '../config/balance.js';
import { easeOutBack, POP_TIME } from './celebrations.js';

const SPACING = 50;          // m between guns along a piste
const MAX_PER_PISTE = 40;
const MAX_GUNS = 400;
const EDGE_OFFSET = 4;       // m outside the piste edge (poles sit at half-width + 0.35)
const FAN_SCALE = 2.4;       // readable from the default camera
const LANCE_SCALE = 1.5;
const POP_STAGGER = 0.6;     // s spread of the pop-in along a piste
const RUN_CHECK = 0.5;       // s between running-condition checks
const EVENING_MIN = TIME.DAY_END_MIN - 90;   // guns start up 1h30 before the night
const TERRAIN_DEBOUNCE = 0.5;
const AMP_RATE = 0.8;        // spray fade in/out speed (1/s)

const FAN_LIFE = 1.5, LANCE_LIFE = 1.7;

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _ax = new THREE.Vector3(0, 1, 0);
const _pos = { x: 0, y: 0, z: 0 }, _dir = { x: 0, y: 0, z: 1 };

// ---------------------------------------------------------------- geometry (vertex coloured, merged)
function part(geo, color, matrix) {
  let g = geo.index ? geo.toNonIndexed() : geo;
  if (matrix) g.applyMatrix4(matrix);
  g.deleteAttribute('uv');
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const T = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
const RX = (a) => new THREE.Matrix4().makeRotationX(a);

function buildFan() {
  const parts = [];
  parts.push(part(new THREE.BoxGeometry(0.8, 0.22, 1.0), '#6b6f80', T(0, 0.5, 0)));
  for (const sx of [-0.5, 0.5]) {
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.12, 7), '#3d3a48', T(sx, 0.3, 0.1).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2))));
  }
  parts.push(part(new THREE.BoxGeometry(0.28, 0.6, 0.28), '#8a8fa3', T(0, 0.9, 0)));
  const tilt = T(0, 1.5, 0).multiply(RX(-0.45));
  parts.push(part(new THREE.CylinderGeometry(0.42, 0.46, 1.3, 7).rotateX(Math.PI / 2), '#f08a4b', tilt.clone()));
  parts.push(part(new THREE.BoxGeometry(0.7, 0.7, 0.5), '#ecc96a', tilt.clone().multiply(T(0, 0, -0.8))));
  parts.push(part(new THREE.TorusGeometry(0.5, 0.1, 4, 9), '#3a3846', tilt.clone().multiply(T(0, 0, 0.7))));
  return mergeGeometries(parts);
}

function buildLance() {
  const parts = [];
  parts.push(part(new THREE.BoxGeometry(0.7, 0.12, 0.7), '#6b6f80', T(0, 0.06, 0)));
  parts.push(part(new THREE.CylinderGeometry(0.07, 0.1, 6, 6), '#a9b0bf', T(0, 3.0, 0)));
  parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.5, 6), '#ecc96a', T(0, 1.2, 0)));
  const head = T(0, 6.05, 0.1).multiply(RX(-0.5));
  parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.7), '#f08a4b', head.clone()));
  parts.push(part(new THREE.BoxGeometry(0.2, 0.2, 0.15), '#3a3846', head.clone().multiply(T(0, 0, 0.4))));
  return mergeGeometries(parts);
}

function puffTexture() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 32;
  const c = cv.getContext('2d');
  const gr = c.createRadialGradient(16, 16, 0, 16, 16, 16);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.5, 'rgba(255,255,255,0.45)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = gr; c.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class SnowGuns {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'snowGuns';
    this._offs = [];
    this._n = 0;                    // guns
    this._sig = '';
    this._known = new Map();        // piste id -> had guns last build
    this._primed = false;
    this._terrainT = -1;
    this._runT = 0;
    this._force = false;
    this._popLeft = 0;
    this._active = 0;               // guns with amp > 0
    this._uploaded = false;
    // per-gun data
    const N = MAX_GUNS;
    this.gx = new Float32Array(N); this.gy = new Float32Array(N); this.gz = new Float32Array(N);
    this.gdx = new Float32Array(N); this.gdz = new Float32Array(N); this.gyaw = new Float32Array(N);
    this.gkind = new Uint8Array(N); this.gslot = new Uint16Array(N); this.gpiste = new Int32Array(N);
    this.gpop = new Float32Array(N);          // pop start (game.time), -1 = none
    this.gamp = new Float32Array(N);
    this.grun = new Uint8Array(N);
    this._pid = [];                           // piste index -> id
    this._pdepthOK = null;
    this._fanN = 0; this._lanceN = 0;
    this._K = 0;
    this._pts = null;
    this._seed = null;
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    const g = this.game;
    g.scene.add(this.group);
    this._mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this._fanGeo = buildFan();
    this._lanceGeo = buildLance();
    this.fan = new THREE.InstancedMesh(this._fanGeo, this._mat, MAX_GUNS);
    this.lance = new THREE.InstancedMesh(this._lanceGeo, this._mat, MAX_GUNS);
    for (const m of [this.fan, this.lance]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; m.count = 0; m.castShadow = true;
      this.group.add(m);
    }
    this.fan.name = 'snowGunFans'; this.lance.name = 'snowGunLances';
    this._tex = puffTexture();
    this._ptMat = new THREE.PointsMaterial({
      size: 5.5, map: this._tex, vertexColors: true, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, sizeAttenuation: true,
    });
    const ev = g.events;
    this._offs.push(ev.on('pistes:changed', () => this._rebuild(true)));
    this._offs.push(ev.on('game:loaded', () => { this._primed = false; this._rebuild(false, true); }));
    this._offs.push(ev.on('terrain:changed', () => { this._terrainT = TERRAIN_DEBOUNCE; }));
    this._rebuild(false, true);
  }

  rebuildFromState() { this._primed = false; this._rebuild(false, true); }

  dispose() {
    for (const off of this._offs) off?.();
    this._offs.length = 0;
    this._disposePoints();
    this.group.removeFromParent();
    this.fan?.dispose(); this.lance?.dispose();
    this._fanGeo?.dispose(); this._lanceGeo?.dispose();
    this._mat?.dispose(); this._ptMat?.dispose(); this._tex?.dispose();
    this.fan = this.lance = null;
  }

  // ------------------------------------------------------------------ debug / queries
  /** total guns currently placed */
  count() { return this._n; }
  /** guns on one piste */
  countFor(id) {
    const pi = this._pid.indexOf(id);
    if (pi < 0) return 0;
    let c = 0;
    for (let i = 0; i < this._n; i++) if (this.gpiste[i] === pi) c++;
    return c;
  }
  /** force the spray on regardless of time / temperature / depth (debug) */
  debugForceSpray(on = true) { this._force = !!on; this._runT = 0; }

  // ------------------------------------------------------------------ build
  _signature() {
    const g = this.game;
    let s = '';
    for (const p of g.state.pistes) {
      if (p.snowmaking !== true) continue;
      const rt = g.pistes.getRuntime(p.id);
      if (!rt) continue;
      s += `${p.id}:${Math.round(rt.length)}:${rt.width}:${rt.n};`;
    }
    return s;
  }

  _rebuild(allowPop, force = false) {
    const g = this.game;
    if (!g.pistes || !this.fan) return;
    const sig = this._signature();
    if (!force && sig === this._sig) return;
    this._sig = sig;
    const T_ = g.terrain, now = g.time;
    const prevKnown = this._known;
    const known = new Map();
    let n = 0, nf = 0, nl = 0, pi = 0, newPistes = 0;
    this._pid.length = 0;
    for (const p of g.state.pistes) {
      if (p.snowmaking !== true) continue;
      const rt = g.pistes.getRuntime(p.id);
      if (!rt || rt.length < 12) continue;
      known.set(p.id, true);
      const isNew = allowPop && this._primed && !prevKnown.has(p.id);
      if (isNew) newPistes++;
      this._pid.push(p.id);
      const count = Math.max(2, Math.min(MAX_PER_PISTE, Math.round(rt.length / SPACING)));
      const off = rt.width / 2 + EDGE_OFFSET;
      for (let k = 0; k < count && n < MAX_GUNS; k++) {
        const s = ((k + 0.5) * rt.length) / count;
        g.pistes.sampleAt(p.id, s, _pos, _dir);
        const l = Math.hypot(_dir.x, _dir.z) || 1;
        const nx = _dir.z / l, nz = -_dir.x / l;
        const side = k % 2 === 0 ? 1 : -1;
        const x = _pos.x + nx * off * side, z = _pos.z + nz * off * side;
        const dx = -nx * side, dz = -nz * side;                 // towards the piste centre
        this.gx[n] = x; this.gz[n] = z; this.gy[n] = T_.heightAt(x, z);
        this.gdx[n] = dx; this.gdz[n] = dz; this.gyaw[n] = Math.atan2(dx, dz);
        const kind = ((k * 7 + pi * 3) % 5) < 3 ? 0 : 1;        // 0 fan, 1 lance
        this.gkind[n] = kind;
        this.gslot[n] = kind === 0 ? nf++ : nl++;
        this.gpiste[n] = pi;
        this.gpop[n] = isNew ? now + (k / count) * POP_STAGGER : -1;
        this.gamp[n] = 0; this.grun[n] = 0;
        n++;
      }
      pi++;
    }
    this._n = n; this._fanN = nf; this._lanceN = nl;
    this._known = known;
    this._primed = true;
    this._popLeft = newPistes > 0 ? n : 0;
    this.fan.count = nf; this.lance.count = nl;
    for (let i = 0; i < n; i++) this._layout(i, this.gpop[i] >= 0 ? 0 : 1);
    this.fan.instanceMatrix.needsUpdate = true; this.lance.instanceMatrix.needsUpdate = true;
    if (newPistes > 0) g.events.emit('sfx', { name: 'click' });
    this._rebuildPoints();
    this._active = 0;
    this._runT = 0;
  }

  _layout(i, sc) {
    const kind = this.gkind[i];
    const k = (kind === 0 ? FAN_SCALE : LANCE_SCALE) * sc;
    _p.set(this.gx[i], this.gy[i], this.gz[i]);
    _q.setFromAxisAngle(_ax, this.gyaw[i]);
    _s.set(k, k, k);
    _m.compose(_p, _q, _s);
    (kind === 0 ? this.fan : this.lance).setMatrixAt(this.gslot[i], _m);
  }

  _disposePoints() {
    if (this._pts) { this._pts.removeFromParent(); this._pts.geometry.dispose(); this._pts = null; }
  }

  _rebuildPoints() {
    this._disposePoints();
    const n = this._n;
    if (!n) { this._K = 0; return; }
    const budget = Math.max(400, Math.floor((this.game.quality?.snowParticles ?? 6000) * 0.4));
    const K = Math.max(4, Math.min(30, Math.floor(budget / n)));
    this._K = K;
    const total = n * K;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(total * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(total * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this._seed = new Float32Array(total * 4);   // phase offset, jitter x / y / z
    for (let i = 0; i < total; i++) {
      this._seed[i * 4] = K > 1 ? ((i % K) + Math.random() * 0.8) / K : Math.random();
      this._seed[i * 4 + 1] = (Math.random() - 0.5) * 6;
      this._seed[i * 4 + 2] = (Math.random() - 0.5) * 3;
      this._seed[i * 4 + 3] = (Math.random() - 0.5) * 6;
    }
    geo.setDrawRange(0, total);
    this._pts = new THREE.Points(geo, this._ptMat);
    this._pts.frustumCulled = false; this._pts.renderOrder = 12; this._pts.name = 'snowGunSpray';
    this.group.add(this._pts);
  }

  // ------------------------------------------------------------------ running condition
  _offHours() {
    const t = this.game.state.time;
    if (t.phase === 'night') return true;
    if (t.phase !== 'day') return false;
    return t.minutes < TIME.LIFTS_OPEN_MIN || t.minutes >= EVENING_MIN;
  }

  _checkRunning() {
    const g = this.game, st = g.state;
    const off = this._force || this._offHours();
    const pistes = st.pistes;
    for (let i = 0; i < this._n; i++) {
      let run = 0;
      if (off) {
        if (this._force) run = 1;
        else {
          const id = this._pid[this.gpiste[i]];
          let depth = 999;
          for (let j = 0; j < pistes.length; j++) if (pistes[j].id === id) { depth = pistes[j].snowDepth == null ? 45 : pistes[j].snowDepth; break; }
          if (g.weather.temperature(this.gy[i]) <= PISTE.SNOWMAKING_MAX_TEMP && depth < PISTE.SNOWMAKING_TARGET_CM) run = 1;
        }
      }
      this.grun[i] = run;
    }
  }

  // ------------------------------------------------------------------ per frame
  tick(dt) {
    if (!this.fan) return;
    if (this._terrainT >= 0) {
      this._terrainT -= dt;
      if (this._terrainT < 0) this._rebuild(false, true);
    }
    this._runT -= dt;
    if (this._runT <= 0) { this._runT = RUN_CHECK; this._checkRunning(); }
    const g = this.game, n = this._n, now = g.time;

    // pop-in
    if (this._popLeft > 0) {
      let left = 0;
      for (let i = 0; i < n; i++) {
        const t0 = this.gpop[i];
        if (t0 < 0) continue;
        const a = (now - t0) / POP_TIME;
        if (a >= 1) { this.gpop[i] = -1; this._layout(i, 1); } else { this._layout(i, easeOutBack(a)); left++; }
      }
      this._popLeft = left;
      this.fan.instanceMatrix.needsUpdate = true; this.lance.instanceMatrix.needsUpdate = true;
    }

    // spray
    const pts = this._pts;
    if (!pts) return;
    const K = this._K;
    const pos = pts.geometry.attributes.position, col = pts.geometry.attributes.color;
    const P = pos.array, C = col.array, S = this._seed;
    let active = 0;
    const step = AMP_RATE * dt;
    for (let i = 0; i < n; i++) {
      let a = this.gamp[i];
      if (this.grun[i]) { if (a < 1) a = Math.min(1, a + step); }
      else if (a > 0) a = Math.max(0, a - step);
      if (a !== this.gamp[i] || a > 0) {
        this.gamp[i] = a;
        const fan = this.gkind[i] === 0;
        const life = fan ? FAN_LIFE : LANCE_LIFE;
        const hv = fan ? 13 : 10, vy = fan ? 8 : 4;
        const dx = this.gdx[i], dz = this.gdz[i];
        const ox = this.gx[i] + dx * (fan ? 2.6 : 0.8), oz = this.gz[i] + dz * (fan ? 2.6 : 0.8);
        const oy = this.gy[i] + (fan ? 4 : 9.6);
        const base = i * K;
        for (let k = 0; k < K; k++) {
          const j = base + k, o = j * 3;
          const ph = (S[j * 4] + now / life) % 1;
          const tt = ph * life;
          const sx = S[j * 4 + 1], sy = S[j * 4 + 2], sz = S[j * 4 + 3];
          P[o] = ox + dx * hv * tt + sx * tt;
          P[o + 1] = oy + (vy + sy) * tt - 4.5 * tt * tt;
          P[o + 2] = oz + dz * hv * tt + sz * tt;
          const f = Math.min(1, Math.sin(ph * Math.PI) * 1.6) * a;
          C[o] = f * 0.95; C[o + 1] = f * 0.97; C[o + 2] = f;
        }
        if (a > 0) active++;
      }
    }
    if (active > 0 || this._active > 0) {
      pos.needsUpdate = true; col.needsUpdate = true;
    }
    this._active = active;
    pts.visible = active > 0 || this._uploaded;
    this._uploaded = active > 0;
  }
}
