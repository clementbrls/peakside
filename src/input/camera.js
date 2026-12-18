// RTS camera: target point on the terrain, distance (zoom), yaw, pitch. Mouse, keyboard and touch.
//   Desktop: WASD/arrows pan, Q/E rotate, wheel zoom (towards cursor), right-drag rotate/pitch,
//            middle-drag / shift+left-drag / left-drag pan.
//   Touch:   1 finger pan, 2 fingers pinch-zoom (towards the fingers) + twist-rotate (+ pan with the midpoint);
//            2 fingers dragged up / down together = tilt (like map apps).
import * as THREE from 'three';
import { clamp } from '../core/rng.js';

const DRAG_THRESHOLD = 6; // px before a left-drag becomes a pan (below = click for tools)
const MIN_PITCH = 0.22, MAX_PITCH = 1.42;
const START_PITCH = 0.66, START_AHEAD = 0.2, START_DIST = 0.5; // initial elevation (rad), target offset and distance (x map size)

function typing(ev) {
  const t = ev.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

export class CameraController {
  constructor(game) {
    this.game = game;
    this.camera = game.camera;
    this.dom = game.renderer.domElement;
    const map = game.map;
    this.size = map.size;
    // current (rendered) values
    // start angled (not top-down), looking north from the village over the lower mountain with the summit in view
    const relief = (map.terrain && map.terrain.relief) || 250;
    const startPitch = clamp(START_PITCH - 0.0003 * (relief - 200), 0.5, START_PITCH); // tall massifs: lower angle to see the summit
    // lead: frame the village in the lower third with the beginner slopes above it (closer than a full-map view)
    const h0 = map.startHome || map.home; // real-terrain maps: the game starts at the start village (src/world/procgen.js)
    // real-terrain maps look uphill from the start village (map.startYaw); the hand-made ones look north
    this.yaw = Number.isFinite(map.startYaw) ? map.startYaw : h0.rot ? -h0.rot * 0.5 : 0;
    this.target = new THREE.Vector3(h0.x - Math.sin(this.yaw) * 70, 0, h0.z - Math.cos(this.yaw) * 70);
    this.distance = 330;
    this.pitch = Math.min(startPitch, 0.5);
    // desired values (inputs write these; update() eases the current ones toward them)
    this.tTarget = this.target.clone();
    this.tDistance = this.distance;
    this.tYaw = this.yaw;
    this.tPitch = this.pitch;
    this.minDistance = 10;
    this.maxDistance = map.size * 1.25;
    this.margin = 14;
    this.enabled = true;
    this._follow = null;
    this._keys = new Set();
    this._pointers = new Map(); // id -> {x,y,sx,sy,button,pan,type}
    this._pinch = null;
    this._ray = new THREE.Raycaster();
    this._v = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._ndc = new THREE.Vector2();
    this._vcam = new THREE.PerspectiveCamera();
    this._off = [];
    this._bind();
  }

  // ------------------------------------------------------------------ public API
  init() {
    const t = this.tTarget;
    t.y = this.game.terrain.heightAt(t.x, t.z);
    this.target.copy(t);
    this._apply();
  }
  rebuildFromState() {}

  /** smoothly move the camera over world point (x,z); optional zoom distance */
  focus(x, z, distance) {
    this.stopFollow();
    this.tTarget.x = x; this.tTarget.z = z;
    if (distance) this.tDistance = clamp(distance, this.minDistance, this.maxDistance);
    this._clampTarget(this.tTarget);
  }

  /** follow a moving point: fn() -> {x,y,z} | null */
  follow(getPosFn) { this._follow = getPosFn; }
  stopFollow() { this._follow = null; }
  get following() { return !!this._follow; }

  setYaw(a) { this.tYaw = a; }
  zoomBy(f) { this.tDistance = clamp(this.tDistance * f, this.minDistance, this.maxDistance); }

  dispose() {
    for (const off of this._off) off();
    this._off.length = 0;
  }

  // ------------------------------------------------------------------ input
  _on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._off.push(() => target.removeEventListener(type, fn, opts));
  }

  _bind() {
    const d = this.dom;
    d.style.touchAction = 'none';
    this._on(d, 'contextmenu', (e) => e.preventDefault());
    this._on(d, 'pointerdown', (e) => this._down(e));
    this._on(window, 'pointermove', (e) => this._move(e));
    this._on(window, 'pointerup', (e) => this._up(e));
    this._on(window, 'pointercancel', (e) => this._up(e));
    this._on(d, 'wheel', (e) => this._wheel(e), { passive: false });
    this._on(window, 'keydown', (e) => {
      if (typing(e) || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if ('wasdqe'.includes(k) && k.length === 1 || k.startsWith('arrow')) {
        this._keys.add(k);
        if (k.startsWith('arrow')) e.preventDefault();
      }
    });
    this._on(window, 'keyup', (e) => this._keys.delete(e.key.toLowerCase()));
    this._on(window, 'blur', () => { this._keys.clear(); this._pointers.clear(); this._pinch = null; });
  }

  _down(e) {
    if (!this.enabled) return;
    this.dom.setPointerCapture?.(e.pointerId);
    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, button: e.button, pan: false, type: e.pointerType });
    if (this._pointers.size === 2) this._startPinch();
  }

  _move(e) {
    const p = this._pointers.get(e.pointerId);
    if (!p || !this.enabled) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (this._pointers.size >= 2) { this._updatePinch(); return; }
    if (p.button === 2) { // right-drag: rotate + pitch
      if (!p.pan && Math.hypot(p.x - p.sx, p.y - p.sy) < 3) return;
      p.pan = true;
      this.tYaw -= dx * 0.0055;
      this.tPitch = clamp(this.tPitch + dy * 0.004, MIN_PITCH, MAX_PITCH);
      return;
    }
    // left / middle / touch: pan (after the click threshold)
    if (!p.pan) {
      if (Math.hypot(p.x - p.sx, p.y - p.sy) < DRAG_THRESHOLD) return;
      p.pan = true;
      return this._panPixels(p.x - p.sx, p.y - p.sy);
    }
    if (p.button === 0 && e.altKey) { this.tYaw -= dx * 0.0055; this.tPitch = clamp(this.tPitch + dy * 0.004, MIN_PITCH, MAX_PITCH); return; }
    this._panPixels(dx, dy);
  }

  _up(e) {
    this._pointers.delete(e.pointerId);
    if (this._pointers.size < 2) this._pinch = null;
    if (this.dom.hasPointerCapture?.(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
  }

  /** was the pointer (still tracked or just released) dragged as a camera gesture? used by tools */
  isDragging() {
    for (const p of this._pointers.values()) if (p.pan) return true;
    return false;
  }

  _panPixels(dx, dy) {
    this.stopFollow();
    const h = this.dom.clientHeight || 1;
    const k = (2 * this.tDistance * Math.tan((this.camera.fov * Math.PI) / 360)) / h;
    const sy = Math.sin(this.tYaw), cy = Math.cos(this.tYaw);
    // screen right = (cos yaw, 0, -sin yaw); screen up on ground = (-sin yaw, 0, -cos yaw)
    const up = k / Math.max(0.35, Math.sin(this.tPitch));
    this.tTarget.x += -dx * k * cy + -dy * up * sy;
    this.tTarget.z += dx * k * sy + -dy * up * cy;
    this._clampTarget(this.tTarget);
  }

  _startPinch() {
    const [a, b] = [...this._pointers.values()];
    this._pinch = {
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      ang: Math.atan2(b.y - a.y, b.x - a.x),
      mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2,
      // the gesture is decided over its first pixels: 'tilt' (both fingers up / down together) or 'pinch'
      mode: null, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, a0: Math.atan2(b.y - a.y, b.x - a.x), mx0: (a.x + b.x) / 2, my0: (a.y + b.y) / 2,
    };
    a.pan = b.pan = true;
  }

  _updatePinch() {
    const [a, b] = [...this._pointers.values()];
    const pi = this._pinch;
    if (!pi) return this._startPinch();
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (!pi.mode) {
      const dy = my - pi.my0, dx = mx - pi.mx0, dd = Math.abs(dist - pi.d0);
      let dA = Math.abs(ang - pi.a0); if (dA > Math.PI) dA = 2 * Math.PI - dA;
      const twist = dA * dist / 2; // px the fingers travelled turning
      const sideBySide = Math.abs(a.y - b.y) < dist * 0.7;
      if (Math.abs(dy) > 14 && sideBySide && Math.abs(dy) > 2 * Math.abs(dx) && Math.abs(dy) > 1.5 * dd && Math.abs(dy) > 1.5 * twist) pi.mode = 'tilt';
      else if (dd > 14 || twist > 14 || Math.hypot(dx, dy) > 22) pi.mode = 'pinch';
    }
    if (pi.mode === 'tilt') {
      // fingers up = towards the horizon (lower pitch), down = more top-down, as with a right-drag
      this.tPitch = clamp(this.tPitch + (my - pi.my) * 0.004, MIN_PITCH, MAX_PITCH);
    } else if (pi.mode === 'pinch') {
      this._zoomAt(mx, my, pi.dist / dist);
      let da = ang - pi.ang;
      if (da > Math.PI) da -= 2 * Math.PI; else if (da < -Math.PI) da += 2 * Math.PI;
      this.tYaw -= da;
      this._panPixels(mx - pi.mx, my - pi.my);
    }
    pi.dist = dist; pi.ang = ang; pi.mx = mx; pi.my = my;
  }

  _wheel(e) {
    if (!this.enabled) return;
    e.preventDefault();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    this._zoomAt(e.clientX, e.clientY, Math.exp(clamp(dy, -240, 240) * 0.0014));
  }

  /** zoom by factor f (distance x f) keeping the ground point under screen point (clientX, clientY) in place */
  _zoomAt(clientX, clientY, f) {
    const newDist = clamp(this.tDistance * f, this.minDistance, this.maxDistance);
    const real = newDist / this.tDistance;
    if (real === 1) return;
    // zoom towards the cursor: scale the whole rig about the world point under the cursor. The ray is cast from the
    // DESIRED pose (not the eased one) so that fast wheel bursts keep the same point under the cursor.
    const rect = this.dom.getBoundingClientRect();
    this._ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2 - 1));
    const vc = this._vcam;
    vc.fov = this.camera.fov; vc.aspect = this.camera.aspect; vc.near = this.camera.near; vc.far = this.camera.far;
    vc.updateProjectionMatrix();
    const cp = Math.cos(this.tPitch), sp = Math.sin(this.tPitch);
    const ty = this.target.y;
    vc.position.set(this.tTarget.x + Math.sin(this.tYaw) * cp * this.tDistance, ty + sp * this.tDistance, this.tTarget.z + Math.cos(this.tYaw) * cp * this.tDistance);
    vc.lookAt(this.tTarget.x, ty, this.tTarget.z);
    vc.updateMatrixWorld(true);
    this._ray.setFromCamera(this._ndc, vc);
    const hit = this.game.terrain.raycast(this._ray, _hit);
    if (hit && !this._follow) {
      const t = this.tTarget;
      t.x = hit.x + (t.x - hit.x) * real;
      t.z = hit.z + (t.z - hit.z) * real;
      this._clampTarget(t);
    }
    this.tDistance = newDist;
  }

  _clampTarget(t) {
    t.x = clamp(t.x, this.margin, this.size - this.margin);
    t.z = clamp(t.z, this.margin, this.size - this.margin);
  }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    const keys = this._keys;
    if (keys.size && this.enabled) {
      const sp = this.tDistance * 1.1 * dt;
      let mx = 0, mz = 0;
      if (keys.has('w') || keys.has('arrowup')) mz -= 1;
      if (keys.has('s') || keys.has('arrowdown')) mz += 1;
      if (keys.has('a') || keys.has('arrowleft')) mx -= 1;
      if (keys.has('d') || keys.has('arrowright')) mx += 1;
      if (mx || mz) {
        this.stopFollow();
        const sy = Math.sin(this.tYaw), cy = Math.cos(this.tYaw);
        const l = Math.hypot(mx, mz);
        mx /= l; mz /= l;
        // forward on the ground = (-sin yaw, -cos yaw); right = (cos yaw, -sin yaw)
        this.tTarget.x += (mx * cy + mz * sy) * sp;
        this.tTarget.z += (-mx * sy + mz * cy) * sp;
        this._clampTarget(this.tTarget);
      }
      if (keys.has('q')) this.tYaw += 1.6 * dt;
      if (keys.has('e')) this.tYaw -= 1.6 * dt;
    }
    if (this._follow) {
      const p = this._follow();
      if (p) { this.tTarget.x = p.x; this.tTarget.z = p.z; this._clampTarget(this.tTarget); } else this._follow = null;
    }
    const k = 1 - Math.exp(-10 * dt);
    this.target.x += (this.tTarget.x - this.target.x) * k;
    this.target.z += (this.tTarget.z - this.target.z) * k;
    this.distance += (this.tDistance - this.distance) * (1 - Math.exp(-11 * dt));
    this.yaw += (this.tYaw - this.yaw) * (1 - Math.exp(-12 * dt));
    this.pitch += (this.tPitch - this.pitch) * (1 - Math.exp(-12 * dt));
    const gh = this.game.terrain.heightAt(this.target.x, this.target.z);
    this.target.y += (gh - this.target.y) * (1 - Math.exp(-6 * dt));
    this._apply();
  }

  _apply() {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const cam = this.camera;
    cam.position.set(
      this.target.x + Math.sin(this.yaw) * cp * this.distance,
      this.target.y + sp * this.distance,
      this.target.z + Math.cos(this.yaw) * cp * this.distance,
    );
    // keep above the ground
    const g = this.game.terrain.heightAt(cam.position.x, cam.position.z) + 5;
    if (cam.position.y < g) cam.position.y = g;
    cam.lookAt(this.target);
  }
}

const _hit = { x: 0, y: 0, z: 0 };
