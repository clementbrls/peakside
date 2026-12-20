// Problem icons: small pastel billboard icons floating above lifts with a long queue (red clock), pistes closed for
// lack of snow (red snowflake with a slash; thin snow is only in the piste panel, the Neige layer and the advice) and buildings that are full (people). They are clickable in the select tool
// (selects the entity -> info panel). Injured skiers who need attention get a red cross (gone as soon as a patroller
// is on the way); skiers limping down alone get the cross too. Care buildings (welcome center, main patrol station)
// with every bed taken and casualties queuing get a bed icon. Pistes / lifts that are not connected are handled by networkMarkers.js.
// Created by ui/thoughtFeed.js: `new ProblemIcons(game)`, `update()` a few times per second, `dispose()`.
// Icons keep a constant size on screen (sizeAttenuation = false) up close and shrink when the camera zooms out
// (iconScale, applied in onBeforeRender: one multiply per visible icon); the pool is reused.
import * as THREE from 'three';
import { QUEUE, CHOICE, BUILDINGS } from '../config/balance.js';
import { SKIER_STATE } from '../sim/skiers.js';

const QUEUE_ON = QUEUE.ICON_ON;     // estimated wait (sim seconds) from which a lift gets the clock
const QUEUE_OFF = QUEUE.ICON_OFF;   // ... and below which it goes away again (hysteresis)
const SHUTTLE_FROM = 900;          // 15:00: the shuttle icon may appear over the lift that caused missed returns
const FULL_ON = 0.85, FULL_OFF = 0.6;   // smoothed occupancy ratio of a building
const FULL_ICON = { cold: 'fullCup', hunger: 'fullFork', gear: 'fullSki' };   // service pictogram of a full building (people otherwise)
const ICON_SCALE = 0.05;      // ~5% of the screen height (camera closer than ICON_NEAR)
const ICON_NEAR = 450;        // m: full size below this camera distance ...
const ICON_MIN = 0.35;        // ... smaller further away, down to this fraction

/** screen size of an icon `d` m from the camera */
function iconScale(d) { return ICON_SCALE * Math.max(ICON_MIN, Math.min(1, Math.pow(ICON_NEAR / Math.max(1, d), 0.65))); }
/** Sprite.onBeforeRender: shrink with the distance to the camera (takes effect on the next frame's matrices) */
function fitIcon(renderer, scene, camera) {
  const k = iconScale(camera.position.distanceTo(this.position));
  if (Math.abs(this.scale.x - k) > 1e-5) { this.scale.set(k, k, 1); this.updateMatrixWorld(); }
}
const LIFT_UP = 16, PISTE_UP = 12, BUILDING_UP = 15, SKIER_UP = 5;   // m above the ground

const _v = new THREE.Vector3();

/**
 * World position of an entity (for camera fly-to and icons).
 * @param {object} game
 * @param {'lift'|'piste'|'building'} kind
 * @param {number} id
 * @param {{x:number,z:number}} out
 * @returns {boolean} false when the entity does not exist
 */
export function entityPos(game, kind, id, out) {
  if (kind === 'lift') {
    const rt = game.lifts?.getRuntime?.(id);
    if (!rt) return false;
    out.x = rt.ax; out.z = rt.az; return true;
  }
  if (kind === 'piste') {
    const rt = game.pistes?.getRuntime?.(id);
    if (!rt || !(rt.n >= 1) || !rt.polyline) return false;
    const i = Math.floor((rt.n - 1) / 2) * 3;
    out.x = rt.polyline[i]; out.z = rt.polyline[i + 2]; return true;
  }
  if (kind === 'building') {
    const b = game.buildings?.get?.(id);
    if (!b) return false;
    out.x = b.x; out.z = b.z; return true;
  }
  return false;
}

function drawIcon(kind) {
  const S = 128, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const c = cv.getContext('2d');
  const C = S / 2;
  const pal = { queue: ['#ffe4e2', '#e0605e'], queueCrit: ['#ffe4e2', '#e0605e'], shuttle: ['#e3eeff', '#4a86e8'], snow: ['#ffe4e2', '#e0605e'], full: ['#ffe4e2', '#e0605e'], fullCup: ['#ffe4e2', '#e0605e'], fullFork: ['#ffe4e2', '#e0605e'], fullSki: ['#ffe4e2', '#e0605e'], hurt: ['#fff', '#e0605e'], careFull: ['#ffe4e2', '#e0605e'], lost: ['#e3eeff', '#4a86e8'] }[kind];
  c.shadowColor = 'rgba(40,50,90,.35)'; c.shadowBlur = 8; c.shadowOffsetY = 3;
  c.beginPath(); c.arc(C, C, 54, 0, Math.PI * 2); c.fillStyle = pal[0]; c.fill();
  c.shadowColor = 'transparent';
  c.lineWidth = 6; c.strokeStyle = pal[1]; c.stroke();
  c.strokeStyle = pal[1]; c.fillStyle = pal[1]; c.lineCap = 'round'; c.lineJoin = 'round'; c.lineWidth = 8;
  if (kind === 'queue' || kind === 'queueCrit') {
    c.beginPath(); c.arc(C, C, 30, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.moveTo(C, C - 18); c.lineTo(C, C); c.lineTo(C + 14, C + 8); c.stroke();
    if (kind === 'queueCrit') {   // "!" badge: this lift is critical (only door of a sector / way back)
      c.beginPath(); c.arc(C + 40, C - 40, 22, 0, Math.PI * 2); c.fillStyle = '#e0605e'; c.fill();
      c.lineWidth = 5; c.strokeStyle = '#fff'; c.stroke();
      c.fillStyle = '#fff'; c.font = '900 30px Nunito, system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('!', C + 40, C - 39);
    }
  } else if (kind === 'lost') {   // a question mark: skier lost off-piste, nobody coming yet
    c.font = '900 72px Nunito, system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('?', C, C + 4);
  } else if (kind === 'careFull') {   // a bed with a small cross: no free care bed, casualties waiting
    c.lineWidth = 7;
    c.beginPath(); c.moveTo(C - 34, C - 18); c.lineTo(C - 34, C + 26); c.stroke();              // headboard
    c.beginPath(); c.moveTo(C - 34, C + 12); c.lineTo(C + 34, C + 12); c.lineTo(C + 34, C + 26); c.stroke(); // frame
    c.beginPath(); c.roundRect(C - 26, C - 4, 60, 12, 4); c.fill();                               // mattress
    c.beginPath(); c.arc(C - 18, C - 12, 7, 0, Math.PI * 2); c.fill();                           // pillow / head
    c.beginPath(); c.roundRect(C + 4, C - 34, 8, 22, 2); c.fill();                               // cross
    c.beginPath(); c.roundRect(C - 3, C - 27, 22, 8, 2); c.fill();
  } else if (kind === 'hurt') {   // red cross: injured skier nobody is helping
    c.beginPath(); c.roundRect(C - 11, C - 32, 22, 64, 4); c.fill();
    c.beginPath(); c.roundRect(C - 32, C - 11, 64, 22, 4); c.fill();
  } else if (kind === 'shuttle') {   // little bus: skiers who missed the last lift home
    c.lineWidth = 7;
    c.beginPath(); c.roundRect(C - 34, C - 22, 68, 36, 9); c.stroke();
    c.lineWidth = 5;
    for (const dx of [-22, -4, 14]) { c.beginPath(); c.roundRect(C + dx, C - 14, 14, 11, 3); c.fill(); }
    for (const dx of [-20, 20]) { c.beginPath(); c.arc(C + dx, C + 20, 7, 0, Math.PI * 2); c.fill(); }
  } else if (kind === 'snow') {
    c.lineWidth = 7;
    for (let k = 0; k < 3; k++) {
      const a = (k * Math.PI) / 3 + Math.PI / 2, dx = Math.cos(a) * 30, dy = Math.sin(a) * 30;
      c.beginPath(); c.moveTo(C - dx, C - dy); c.lineTo(C + dx, C + dy); c.stroke();
    }
    c.strokeStyle = '#e0605e'; c.lineWidth = 9;
    c.beginPath(); c.moveTo(C - 34, C + 34); c.lineTo(C + 34, C - 34); c.stroke();
  } else {
    // "full" family: the building's own pictogram (cup / cutlery / skis, people for the rest) over a brimming red gauge
    const cy = C - 11;   // pictogram centre (the gauge sits below it)
    if (kind === 'fullCup') {
      c.lineWidth = 8;
      c.beginPath(); c.moveTo(C - 24, cy - 14); c.lineTo(C + 18, cy - 14); c.lineTo(C + 14, cy + 16); c.quadraticCurveTo(C + 12, cy + 24, C + 4, cy + 24);
      c.lineTo(C - 10, cy + 24); c.quadraticCurveTo(C - 18, cy + 24, C - 20, cy + 16); c.closePath(); c.stroke();
      c.beginPath(); c.arc(C + 19, cy - 1, 10, -Math.PI / 2, Math.PI / 2); c.stroke();   // handle
      c.lineWidth = 6;
      for (const dx of [-12, 2]) { c.beginPath(); c.moveTo(C + dx, cy - 24); c.quadraticCurveTo(C + dx + 6, cy - 30, C + dx, cy - 36); c.stroke(); }  // steam
    } else if (kind === 'fullFork') {
      c.lineWidth = 8;
      c.beginPath(); c.moveTo(C - 20, cy - 30); c.lineTo(C - 20, cy - 8); c.moveTo(C - 30, cy - 30); c.lineTo(C - 30, cy - 8);
      c.moveTo(C - 10, cy - 30); c.lineTo(C - 10, cy - 8); c.stroke();                                  // fork tines
      c.beginPath(); c.moveTo(C - 30, cy - 8); c.quadraticCurveTo(C - 20, cy + 4, C - 10, cy - 8); c.stroke();
      c.beginPath(); c.moveTo(C - 20, cy + 2); c.lineTo(C - 20, cy + 28); c.stroke();                   // fork handle
      c.beginPath(); c.moveTo(C + 20, cy + 28); c.lineTo(C + 20, cy - 4); c.stroke();                   // knife handle
      c.beginPath(); c.moveTo(C + 20, cy - 4); c.lineTo(C + 20, cy - 30); c.quadraticCurveTo(C + 32, cy - 22, C + 30, cy - 4); c.closePath(); c.fill(); c.stroke();
    } else if (kind === 'fullSki') {
      c.lineWidth = 9;
      for (const dx of [-11, 11]) { c.beginPath(); c.moveTo(C + dx - 12, cy + 26); c.lineTo(C + dx + 10, cy - 24); c.stroke(); }
      c.lineWidth = 7;
      for (const dx of [-11, 11]) { c.beginPath(); c.moveTo(C + dx - 2, cy + 6); c.lineTo(C + dx + 22, cy + 2); c.stroke(); }
    } else {
      for (const dx of [-17, 17]) {
        c.beginPath(); c.arc(C + dx, cy - 8, 10, 0, Math.PI * 2); c.fill();
        c.beginPath(); c.arc(C + dx, cy + 24, 20, Math.PI * 1.1, Math.PI * 1.9); c.lineWidth = 11; c.stroke();
      }
    }
    // gauge: brimming, with a small white tick at the rim to read as "at the limit"
    c.lineWidth = 5;
    c.beginPath(); c.roundRect(C - 34, C + 26, 68, 16, 8); c.fillStyle = '#fff'; c.fill(); c.stroke();
    c.beginPath(); c.roundRect(C - 31, C + 29, 62, 10, 5); c.fillStyle = pal[1]; c.fill();
    c.lineWidth = 3; c.strokeStyle = '#fff';
    for (const dx of [-12, 2, 16]) { c.beginPath(); c.moveTo(C + dx, C + 30); c.lineTo(C + dx, C + 38); c.stroke(); }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export class ProblemIcons {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'problemIcons';
    game.scene.add(this.group);
    this.mats = {};
    for (const k of ['queue', 'queueCrit', 'shuttle', 'snow', 'full', 'fullCup', 'fullFork', 'fullSki', 'hurt', 'careFull', 'lost']) {
      const m = new THREE.SpriteMaterial({ map: drawIcon(k), transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false });
      this.mats[k] = m;
    }
    this.pool = [];
    this.active = 0;
    this._queueOn = new Set();
    this._full = new Map();       // building id -> { ema, on }
    this._pos = { x: 0, z: 0 };
    this._lastMin = -1;
    this._onDown = (e) => this._pointerDown(e);
    this._dom = game.renderer?.domElement || null;
    this._dom?.addEventListener('pointerdown', this._onDown, true);
    this.update();
  }

  _sprite(kind) {
    let s = this.pool[this.active];
    if (!s) {
      s = new THREE.Sprite(this.mats[kind]);
      s.scale.set(ICON_SCALE, ICON_SCALE, 1);
      s.onBeforeRender = fitIcon;
      s.renderOrder = 1002;
      s.frustumCulled = false;
      this.group.add(s);
      this.pool.push(s);
    }
    s.material = this.mats[kind];
    s.visible = true;
    this.active++;
    return s;
  }

  _put(icon, entityKind, id, x, y, z) {
    const s = this._sprite(icon);
    s.position.set(x, y, z);
    s.userData.kind = entityKind;
    s.userData.id = id;
    s.userData.label = icon;
  }

  /** refresh the set of icons (call a few times per second) */
  update() {
    const g = this.game, st = g.state, terrain = g.terrain;
    this.active = 0;
    // lifts: long queue (with hysteresis)
    for (const l of st.lifts) {
      const rt = g.lifts?.getRuntime?.(l.id);
      if (!rt) continue;
      const w = l.open === false ? 0 : g.lifts.estimatedWait(l.id);
      const on = this._queueOn.has(l.id);
      if (w >= QUEUE_ON || (on && w >= QUEUE_OFF)) {
        this._queueOn.add(l.id);
        const val = g.graph?.liftValue?.(l.id);
        const crit = !!val && ((val.unlockShare || 0) >= CHOICE.ACCESS_SHARE || val.role === 'return');
        this._put(crit ? 'queueCrit' : 'queue', 'lift', l.id, rt.ax, terrain.heightAt(rt.ax, rt.az) + LIFT_UP, rt.az);
      } else if (on) this._queueOn.delete(l.id);
    }
    // shuttle: after 15:00, over the lift that caused the most missed returns today
    const tl = st.stats?.today?.lift;
    if (tl && tl.missedReturns > 0 && (st.time?.minutes || 0) >= SHUTTLE_FROM) {
      let bid = -1, bn = 0;
      for (const k in tl.missedBy || {}) if (tl.missedBy[k] > bn) { bn = tl.missedBy[k]; bid = +k; }
      const rt = bid >= 0 ? g.lifts?.getRuntime?.(bid) : null;
      if (rt) {
        const x = rt.bx !== undefined ? (rt.ax + rt.bx) / 2 : rt.ax, z = rt.bz !== undefined ? (rt.az + rt.bz) / 2 : rt.az;
        this._put('shuttle', 'lift', bid, x, terrain.heightAt(x, z) + LIFT_UP + 8, z);
      }
    }
    // pistes: closed for lack of snow only (thin snow is a state, not an emergency: panel, Neige layer, advice)
    for (const p of st.pistes) {
      if (!p.autoClosed) continue;
      if (!entityPos(g, 'piste', p.id, this._pos)) continue;
      this._put('snow', 'piste', p.id, this._pos.x, terrain.heightAt(this._pos.x, this._pos.z) + PISTE_UP, this._pos.z);
    }
    // buildings: full (smoothed occupancy)
    for (const b of st.buildings) {
      const rt = g.buildings?.getRuntime?.(b.id);
      if (!rt || !(rt.capacity > 0) || !rt.open) continue;
      let f = this._full.get(b.id);
      if (!f) { f = { ema: 0, on: false }; this._full.set(b.id, f); }
      f.ema += (rt.occupancy / rt.capacity - f.ema) * 0.35;
      if (f.on ? f.ema < FULL_OFF : f.ema >= FULL_ON) f.on = !f.on;
      if (f.on) this._put(FULL_ICON[BUILDINGS[b.type]?.need] || 'full', 'building', b.id, b.x, terrain.heightAt(b.x, b.z) + BUILDING_UP, b.z);
    }
    // care buildings: every bed taken and casualties queuing
    if (g.patrol?.cares) {
      for (const c of g.patrol.cares.values()) {
        if (c.used < c.beds || !c.queue.length) continue;
        const b = g.buildings?.get?.(c.bid);
        if (b) this._put('careFull', 'building', c.bid, b.x, terrain.heightAt(b.x, b.z) + BUILDING_UP, b.z);
      }
    }
    // skiers: injured on a piste with no patroller assigned yet, limping down alone or waiting for the helicopter
    const sk = g.skiers;
    if (sk?.injured) {
      for (const a of sk.injured) {
        if (!a.active || a.state !== SKIER_STATE.INJURED || a.rescuer >= 0) continue;
        this._put('hurt', 'skier', a.id, a.x, a.y + SKIER_UP, a.z);
      }
      for (const a of sk.agents) {
        if (a.active && a.state === SKIER_STATE.STUCK && a.stuckMode === 4 && a.rescuer < 0) this._put('lost', 'skier', a.id, a.x, a.y + SKIER_UP, a.z);
        if (a.active && (a.state === SKIER_STATE.LIMPING || (a.state === SKIER_STATE.HELI && !a.heliUp))) this._put('hurt', 'skier', a.id, a.x, a.y + SKIER_UP, a.z);
      }
    }
    for (let i = this.active; i < this.pool.length; i++) this.pool[i].visible = false;
  }

  /** screen-space hit test (select tool only): selects the entity below the icon */
  _pointerDown(e) {
    if (e.button !== 0 || this.active === 0) return;
    const g = this.game;
    if (g.tools && g.tools.active !== 'select') return;
    const cam = g.camera, r = this._dom.getBoundingClientRect();
    const px = (cam.projectionMatrix.elements[5] * r.height) / 4;   // screen px per unit of sprite scale, halved
    let best = null, bd = Infinity;
    for (let i = 0; i < this.active; i++) {
      const s = this.pool[i];
      const rad = iconScale(cam.position.distanceTo(s.position)) * px + 6;   // half the icon size + slack
      _v.copy(s.position).project(cam);
      if (_v.z < -1 || _v.z > 1) continue;
      const dx = (_v.x * 0.5 + 0.5) * r.width + r.left - e.clientX;
      const dy = (-_v.y * 0.5 + 0.5) * r.height + r.top - e.clientY;
      const d = dx * dx + dy * dy;
      if (d < rad * rad && d < bd) { bd = d; best = s; }
    }
    if (!best) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    g.events.emit('select', { kind: best.userData.kind, id: best.userData.id });
    g.events.emit('sfx', { name: 'click' });
  }

  dispose() {
    this._dom?.removeEventListener('pointerdown', this._onDown, true);
    this.game.scene.remove(this.group);
    for (const m of Object.values(this.mats)) { m.map?.dispose(); m.dispose(); }
    this.pool.length = 0;
  }
}
