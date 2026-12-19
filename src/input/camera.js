// RTS camera: target point on the terrain, distance (zoom), yaw, pitch. Mouse, trackpad, keyboard and touch.
//   Keyboard (Google Earth + RTS): arrows / WASD (ZQSD on AZERTY: physical keys, e.code) pan; Shift+arrows: left /
//            right rotate, up / down tilt; Q/E (A/E on AZERTY) rotate; + / - / PageUp / PageDown zoom (held = smooth).
//            N = north up, U = top-down view on / off, R = reset view (north + default tilt): public methods called
//            by the ToolManager when the active tool did not use the key (the build tool's R = rotate wins).
//   Mouse:   wheel zoom (towards cursor), Shift+wheel tilt, Alt+wheel rotate, right-drag rotate/pitch,
//            Shift / Alt + left-drag rotate/pitch (Google Earth), middle-drag / left-drag pan.
//   Trackpad (src/input/wheel.js tells it from a wheel): two-finger scroll pans (the ground follows the fingers,
//            as in Figma / Maps), pinch zooms towards the fingers (wheel + ctrlKey, Safari gesture events, + twist
//            rotates in Safari), Shift / Alt(Option) + two-finger scroll rotates (sideways) and tilts (up / down).
//   Touch:   1 finger pan, 2 fingers pinch-zoom (towards the fingers) + twist-rotate (+ pan with the midpoint);
//            2 fingers dragged up / down together = tilt (like map apps).
import * as THREE from 'three';
import { clamp } from '../core/rng.js';
import { WheelClassifier, wheelPixels } from './wheel.js';
import { modalCount } from '../ui/kit.js';

// trackpad pinch speed: wheel + ctrlKey deltas (Chrome / Edge / Firefox) and Safari's gesture scale exponent
const PINCH_K = 0.026, PINCH_POW = 2.2;
const DRAG_THRESHOLD = 6; // px before a left-drag becomes a pan (below = click for tools)
const MIN_PITCH = 0.22, MAX_PITCH = 1.42;
const START_PITCH = 0.66, START_AHEAD = 0.2, START_DIST = 0.5; // initial elevation (rad), target offset and distance (x map size)

const TAU = Math.PI * 2;
const PAN_MAX = 160;         // px: biggest trackpad pan step per event (no jumps on a glitchy delta)

function typing(ev) {
  const t = ev.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

// held keys (physical, e.code) -> action; arrows are resolved at update time (Shift turns them into rotate / tilt)
const KEY_ACTIONS = {
  KeyW: 'fwd', KeyS: 'back', KeyA: 'left', KeyD: 'right', KeyQ: 'rotL', KeyE: 'rotR',
  ArrowUp: 'aUp', ArrowDown: 'aDown', ArrowLeft: 'aLeft', ArrowRight: 'aRight',
  Equal: 'zin', NumpadAdd: 'zin', PageUp: 'zin', Minus: 'zout', NumpadSubtract: 'zout', PageDown: 'zout',
};
function keyAction(e) {
  const a = KEY_ACTIONS[e.code];
  if (a) return a;
  if (!/^Digit/.test(e.code)) { if (e.key === '+') return 'zin'; if (e.key === '-') return 'zout'; } // other layouts
  return null;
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
    this.defaultPitch = this.pitch; // R = reset view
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
    this._keys = new Map(); // e.code -> action
    this._shift = false;
    this._wheelKind = new WheelClassifier();
    this._gesture = null;   // Safari trackpad pinch {scale, rot, rotOn}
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

  /** N (Google Earth): turn to face north the shortest way */
  northUp() { this.tYaw = Math.round(this.tYaw / TAU) * TAU; }
  /** U (Google Earth "reset tilt"): top-down view; again = back to the previous tilt */
  toggleTopDown() {
    if (this.tPitch < MAX_PITCH - 0.03) { this._pitchBefore = this.tPitch; this.tPitch = MAX_PITCH; }
    else this.tPitch = clamp(this._pitchBefore ?? this.defaultPitch, MIN_PITCH, MAX_PITCH);
  }
  /** R (Google Earth "reset view"): north up + the default tilt (position and zoom kept) */
  resetView() { this.northUp(); this.tPitch = this.defaultPitch; this._pitchBefore = null; }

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
    // Safari (macOS) trackpad pinch / twist: non-standard gesture events (other browsers send wheel + ctrlKey)
    this._on(d, 'gesturestart', (e) => { e.preventDefault(); this._gesture = { scale: 1, rot: 0, rotOn: false }; }, { passive: false });
    this._on(d, 'gesturechange', (e) => this._gestureChange(e), { passive: false });
    this._on(d, 'gestureend', (e) => { e.preventDefault(); this._gesture = null; }, { passive: false });
    this._on(window, 'keydown', (e) => {
      this._shift = e.shiftKey;
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || modalCount() > 0) return;
      const a = keyAction(e);
      if (!a) return;
      this._keys.set(e.code, a);
      if (a[0] === 'a' || e.code === 'PageUp' || e.code === 'PageDown') e.preventDefault(); // no page scroll
    });
    this._on(window, 'keyup', (e) => { this._shift = e.shiftKey; this._keys.delete(e.code); });
    this._on(window, 'blur', () => { this._keys.clear(); this._shift = false; this._pointers.clear(); this._pinch = null; this._gesture = null; });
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
      this._orbit(dx, dy);
      return;
    }
    // left / middle / touch: pan (after the click threshold); Shift / Alt + left-drag (mouse, trackpad): orbit
    const orbit = p.button === 0 && p.type !== 'touch' && (e.altKey || e.shiftKey);
    if (!p.pan) {
      if (Math.hypot(p.x - p.sx, p.y - p.sy) < DRAG_THRESHOLD) return;
      p.pan = true;
      if (orbit) return this._orbit(p.x - p.sx, p.y - p.sy);
      return this._panPixels(p.x - p.sx, p.y - p.sy);
    }
    if (orbit) { this._orbit(dx, dy); return; }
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

  /** drag-like orbit: dx px sideways = rotate, dy px = tilt (down = more top-down), as a right-drag */
  _orbit(dx, dy) {
    this.tYaw -= dx * 0.0055;
    this.tPitch = clamp(this.tPitch + dy * 0.004, MIN_PITCH, MAX_PITCH);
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
      this.tYaw += da; // the map turns with the fingers (yaw up = scene turns clockwise; screen angles grow clockwise)
      this._panPixels(mx - pi.mx, my - pi.my);
    }
    pi.dist = dist; pi.ang = ang; pi.mx = mx; pi.my = my;
  }

  _wheel(e) {
    e.preventDefault(); // never let the page scroll / the browser zoom over the map
    if (!this.enabled) return;
    const kind = this._wheelKind.classify(e);
    const { x: dx, y: dy } = wheelPixels(e);
    if (e.ctrlKey) {
      // trackpad pinch (Chrome / Edge / Firefox: wheel + ctrlKey, small fractional deltas) or Ctrl + mouse wheel
      if (this._gesture) return; // Safari also sends gesture events: zoom once
      if (kind === 'trackpad') this._zoomAt(e.clientX, e.clientY, Math.exp(clamp(dy, -60, 60) * PINCH_K)); // a pinch should cover the whole zoom range in ~2 gestures
      else this._zoomAt(e.clientX, e.clientY, Math.exp(clamp(dy, -240, 240) * 0.0014));
      return;
    }
    if (kind === 'trackpad') {
      if (e.shiftKey || e.altKey) {
        // Shift turns the scroll sideways in some browsers: a lone horizontal delta still rotates
        this._orbit(-clamp(dx, -PAN_MAX, PAN_MAX), -clamp(dy, -PAN_MAX, PAN_MAX));
        return;
      }
      this._panPixels(-clamp(dx, -PAN_MAX, PAN_MAX), -clamp(dy, -PAN_MAX, PAN_MAX)); // scroll down = see further down the screen
      return;
    }
    // mouse wheel
    const d = clamp(dy || dx, -240, 240);
    if (e.shiftKey) { this.tPitch = clamp(this.tPitch + d * 0.0016, MIN_PITCH, MAX_PITCH); return; } // Google Earth: Shift+wheel tilts
    if (e.altKey) { this.tYaw += d * 0.0026; return; }
    this._zoomAt(e.clientX, e.clientY, Math.exp(d * 0.0014));
  }

  /** Safari trackpad: e.scale / e.rotation are cumulative since gesturestart */
  _gestureChange(e) {
    e.preventDefault();
    const g = this._gesture;
    if (!g || !this.enabled) return;
    const s = e.scale || 1;
    this._zoomAt(e.clientX, e.clientY, clamp((g.scale / s) ** PINCH_POW, 0.5, 2)); // amplified, as the wheel + ctrlKey pinch
    g.scale = s;
    const rot = e.rotation || 0;
    if (!g.rotOn && Math.abs(rot) > 12) { g.rotOn = true; g.rot = rot; } // dead zone: a pinch alone never rotates
    if (g.rotOn) { this.tYaw += ((rot - g.rot) * Math.PI) / 180; g.rot = rot; } // e.rotation: degrees, clockwise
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
      const on = new Set(keys.values());
      const sh = this._shift;
      let mx = 0, mz = 0, rot = 0, tilt = 0, zoom = 0;
      if (on.has('fwd') || (!sh && on.has('aUp'))) mz -= 1;
      if (on.has('back') || (!sh && on.has('aDown'))) mz += 1;
      if (on.has('left') || (!sh && on.has('aLeft'))) mx -= 1;
      if (on.has('right') || (!sh && on.has('aRight'))) mx += 1;
      if (on.has('rotL') || (sh && on.has('aLeft'))) rot += 1;
      if (on.has('rotR') || (sh && on.has('aRight'))) rot -= 1;
      if (sh && on.has('aUp')) tilt -= 1;   // towards the horizon
      if (sh && on.has('aDown')) tilt += 1; // towards top-down
      if (on.has('zin')) zoom -= 1;
      if (on.has('zout')) zoom += 1;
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
      if (rot) this.tYaw += rot * 1.6 * dt;
      if (tilt) this.tPitch = clamp(this.tPitch + tilt * 0.9 * dt, MIN_PITCH, MAX_PITCH);
      if (zoom) this.zoomBy(Math.exp(zoom * 1.5 * dt));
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
