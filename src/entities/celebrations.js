// F2 juice: world-space celebrations (pooled 3D confetti + inauguration ribbon/flag) and the shared "pop" easing.
// Owned by the lifts system (created in LiftSystem.init, ticked from LiftSystem.tick). Zero per-frame allocation.
import * as THREE from 'three';

/** ease-out-back: 0 -> ~1.1 -> 1 */
export function easeOutBack(x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const c1 = 1.70158, c3 = c1 + 1;
  const k = x - 1;
  return 1 + c3 * k * k * k + c1 * k * k;
}

export const POP_TIME = 0.35;

const N = 180;                 // confetti pool
const GRAVITY = 9;
const CONFETTI_COLORS = ['#ff8fb1', '#ffd166', '#8fd9a8', '#7fb2ff', '#c9a0ff', '#ffffff', '#ff9f68'];
const FLAG_LIFE = 9;           // seconds the ribbon / flag stay

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class Celebrations {
  constructor(game) {
    this.game = game;
    this._live = 0;
    this._next = 0;
    this._mesh = null;
    this._flag = null;
    this._flagT = -1;
    this._pending = null;     // delayed second burst {t, x, y, z}
    // particle state
    this.px = new Float32Array(N); this.py = new Float32Array(N); this.pz = new Float32Array(N);
    this.vx = new Float32Array(N); this.vy = new Float32Array(N); this.vz = new Float32Array(N);
    this.rx = new Float32Array(N); this.ry = new Float32Array(N); this.rz = new Float32Array(N);
    this.wx = new Float32Array(N); this.wy = new Float32Array(N);
    this.age = new Float32Array(N); this.life = new Float32Array(N); this.size = new Float32Array(N);
    this._init();
  }

  _init() {
    const geo = new THREE.PlaneGeometry(1, 0.6);
    const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false });
    const m = new THREE.InstancedMesh(geo, mat, N);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    _s.set(0, 0, 0); _p.set(0, -1000, 0); _q.identity(); _m.compose(_p, _q, _s);
    for (let i = 0; i < N; i++) m.setMatrixAt(i, _m);
    m.frustumCulled = false; m.count = 0; m.renderOrder = 15; m.name = 'confetti';
    this._mesh = m;
    this.game.scene.add(m);
  }

  /** confetti burst at a world point */
  burst(x, y, z, count = 80, power = 1) {
    const rng = Math.random;
    for (let k = 0; k < count; k++) {
      const i = this._next; this._next = (this._next + 1) % N;
      const a = rng() * Math.PI * 2, sp = (3 + rng() * 6) * power;
      this.px[i] = x + (rng() - 0.5) * 2; this.py[i] = y; this.pz[i] = z + (rng() - 0.5) * 2;
      this.vx[i] = Math.cos(a) * sp; this.vz[i] = Math.sin(a) * sp; this.vy[i] = (7 + rng() * 9) * power;
      this.rx[i] = rng() * 6; this.ry[i] = rng() * 6; this.rz[i] = rng() * 6;
      this.wx[i] = (rng() - 0.5) * 14; this.wy[i] = (rng() - 0.5) * 14;
      this.age[i] = 0; this.life[i] = 1.8 + rng() * 1.4; this.size[i] = 0.45 + rng() * 0.4;
      _c.set(CONFETTI_COLORS[(rng() * CONFETTI_COLORS.length) | 0]);
      this._mesh.instanceColor.setXYZ(i, _c.r, _c.g, _c.b);
    }
    this._mesh.instanceColor.needsUpdate = true;
    this._live = N;
  }

  /** ribbon + flag at the bottom station of a freshly built lift. (ax,az) station, (dx,dz) unit direction toward the top */
  inaugurate(ax, az, dx, dz) {
    const g = this.game;
    const y = g.terrain.heightAt(ax, az);
    if (!this._flag) this._flag = this._makeFlag();
    const f = this._flag;
    // stand a few meters in front of the station (opposite to the lift direction), across the way
    const fx = ax - dx * 7, fz = az - dz * 7;
    f.group.position.set(fx, g.terrain.heightAt(fx, fz), fz);
    f.group.rotation.y = Math.atan2(dx, dz) + Math.PI; // local +x = lateral axis (perpendicular to the lift)
    f.group.visible = true;
    f.ribbon.visible = true;
    f.ribbon.scale.set(1, 1, 1);
    this._flagT = 0;
    this._cut = false;
    this.burst(ax, y + 3, az, 90, 1);
    this._pending = { t: 2.2, x: fx, y: y + 3, z: fz };
  }

  _makeFlag() {
    const group = new THREE.Group();
    const white = new THREE.MeshLambertMaterial({ color: '#f4f7fb', flatShading: true });
    const red = new THREE.MeshLambertMaterial({ color: '#e05a5a', flatShading: true });
    const blue = new THREE.MeshLambertMaterial({ color: '#6c8cff', flatShading: true, side: THREE.DoubleSide });
    const poleGeo = new THREE.BoxGeometry(0.35, 5, 0.35);
    const ribbonGeo = new THREE.BoxGeometry(7, 0.5, 0.12);
    const flagGeo = new THREE.BufferGeometry();
    flagGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 2.2, -0.55, 0, 0, -1.1, 0], 3));
    flagGeo.computeVertexNormals();
    const meshes = [];
    for (const sx of [-3.5, 3.5]) {
      const pole = new THREE.Mesh(poleGeo, white); pole.position.set(sx, 2.5, 0); group.add(pole);
      const fl = new THREE.Mesh(flagGeo, blue); fl.position.set(sx + (sx < 0 ? 0.17 : -0.17), 4.9, 0);
      if (sx > 0) fl.scale.x = -1;
      group.add(fl); meshes.push(fl);
    }
    const ribbon = new THREE.Mesh(ribbonGeo, red); ribbon.position.set(0, 1.6, 0); group.add(ribbon);
    // little bow in the middle
    const bow = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), red); bow.position.set(0, 0, 0.1); ribbon.add(bow);
    group.visible = false;
    this.game.scene.add(group);
    return { group, ribbon, flags: meshes, mats: [white, red, blue], geos: [poleGeo, ribbonGeo, flagGeo] };
  }

  tick(dt) {
    if (this._flagT >= 0) this._tickFlag(dt);
    if (this._pending) {
      this._pending.t -= dt;
      if (this._pending.t <= 0) { const p = this._pending; this._pending = null; this.burst(p.x, p.y, p.z, 60, 0.8); }
    }
    if (this._live <= 0) return;
    const m = this._mesh;
    const mat = m.instanceMatrix.array;
    let alive = 0;
    for (let i = 0; i < N; i++) {
      const life = this.life[i];
      if (life <= 0) continue;
      const a = this.age[i] + dt;
      if (a >= life) {
        this.life[i] = 0;
        _s.set(0, 0, 0); _p.set(0, -1000, 0); _q.identity(); _m.compose(_p, _q, _s); _m.toArray(mat, i * 16);
        continue;
      }
      alive++;
      this.age[i] = a;
      this.vy[i] -= GRAVITY * dt;
      const drag = 1 - Math.min(1, dt * 0.9);
      this.vx[i] *= drag; this.vz[i] *= drag;
      if (this.vy[i] < -3.2) this.vy[i] = -3.2; // flutter down slowly
      this.px[i] += this.vx[i] * dt; this.py[i] += this.vy[i] * dt; this.pz[i] += this.vz[i] * dt;
      this.rx[i] += this.wx[i] * dt; this.ry[i] += this.wy[i] * dt;
      const k = Math.min(1, (life - a) / 0.5);
      const sc = this.size[i] * k;
      _e.set(this.rx[i], this.ry[i], this.rz[i]);
      _q.setFromEuler(_e);
      _p.set(this.px[i], this.py[i], this.pz[i]);
      _s.set(sc, sc, sc);
      _m.compose(_p, _q, _s);
      _m.toArray(mat, i * 16);
    }
    m.count = N;
    m.instanceMatrix.needsUpdate = true;
    if (alive === 0) { this._live = 0; m.count = 0; }
  }

  _tickFlag(dt) {
    const f = this._flag;
    this._flagT += dt;
    const t = this._flagT;
    let k = easeOutBack(t / 0.45);
    if (t > FLAG_LIFE - 0.5) k = Math.max(0, (FLAG_LIFE - t) / 0.5);
    if (t >= FLAG_LIFE) { f.group.visible = false; this._flagT = -1; return; }
    f.group.scale.setScalar(Math.max(0.001, k));
    // ribbon gets "cut" after ~2.2 s: it drops away
    if (t > 2.2 && f.ribbon.visible) {
      const d = Math.min(1, (t - 2.2) / 0.25);
      f.ribbon.scale.set(1 - d, 1 - d, 1);
      if (d >= 1) f.ribbon.visible = false;
    }
    const w = Math.sin(t * 5) * 0.18;
    for (const fl of f.flags) fl.rotation.y = w;
  }

  dispose() {
    if (this._mesh) {
      this._mesh.removeFromParent(); this._mesh.geometry.dispose(); this._mesh.material.dispose(); this._mesh = null;
    }
    if (this._flag) {
      this._flag.group.removeFromParent();
      for (const g of this._flag.geos) g.dispose();
      for (const m of this._flag.mats) m.dispose();
      this._flag.group.traverse((o) => { if (o.isMesh && o.geometry && !this._flag.geos.includes(o.geometry)) o.geometry.dispose(); });
      this._flag = null;
    }
  }
}
