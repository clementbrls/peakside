// HelicopterSystem: rescue helicopters for injured skiers who cannot limp down (src/sim/skiers.js _callHeli,
// PATROL.HELI_* in balance.js). call(a) pays PATROL.HELI_COST (expense 'heli', unavoidable, may overdraw) and
// PATROL.HELI_REPUTATION, then a helicopter flies in from the valley side (towards the nearest village, at most
// HELI_SPAWN_MAX away), comes down over the casualty, winches him up and flies back out the same way: the skier leaves
// the game (valley hospital). Phases: IN -> DOWN -> WINCH -> UP -> OUT. Several flights can run at once.
// Runtime only: flights are not saved (skiers are not either); the day counters live in stats.today.patrol.
import * as THREE from 'three';
import { PATROL } from '../config/balance.js';
import { t } from '../core/i18n.js';
import { fmtEuro } from './economy.js';
import { buildHeliGeometry, bodyMaterial, HELI_ROTOR_Y, HELI_TAIL_POS } from '../entities/meshes.js';

const PH_IN = 0, PH_DOWN = 1, PH_WINCH = 2, PH_UP = 3, PH_OUT = 4;
const ROTOR_SPIN = 28;      // rad/s at x1 (visual)
const CABLE_COLOR = '#3c3a48';

export class HelicopterSystem {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'helicopters';
    this.flights = [];
    this._geo = null;
    this._cableMat = null;
    this._offs = [];
  }

  init() { this.game.scene.add(this.group); }

  /** a loaded game has no casualties: no flights either */
  rebuildFromState() { for (const f of this.flights) f.obj.removeFromParent(); this.flights.length = 0; }

  dispose() {
    this.rebuildFromState();
    if (this._geo) { this._geo.body.dispose(); this._geo.rotor.dispose(); this._geo.tail.dispose(); this._geo.cable.dispose(); this._geo = null; }
    this._cableMat?.dispose(); this._cableMat = null;
    this.group.removeFromParent();
  }

  /**
   * Sends a helicopter for skier `a` (lying at a.x, a.z). Pays the flight and the reputation at once.
   * @param {string} [pisteName] for the toast
   * @returns {boolean} true when a flight was started
   */
  call(a, pisteName = '') {
    const g = this.game, s = g.state;
    // valley side: towards the nearest village, out to the map border (at most HELI_SPAWN_MAX away)
    const gr = g.graph, hn = gr && gr.nodes[gr.nearestHome(a.x, a.z)];
    let dx = hn ? hn.x - a.x : 0, dz = hn ? hn.z - a.z : 0;
    let l = Math.hypot(dx, dz);
    if (l < 1) { const c = g.terrain.size / 2; dx = a.x - c; dz = a.z - c; l = Math.hypot(dx, dz) || 1; }   // at the village: away from the centre
    dx /= l; dz /= l;
    const d = Math.min(PATROL.HELI_SPAWN_MAX, this._toBorder(a.x, a.z, dx, dz) + 120);
    const sx = a.x + dx * d, sz = a.z + dz * d;
    const f = {
      a, id: a.id, phase: PH_IN, sx, sz,
      x: sx, z: sz, y: this._cruiseY(sx, sz, a), yaw: Math.atan2(-dx, -dz), winchT: 0, rotor: 0,
      obj: null, rotorObj: null, tailObj: null, cable: null,
    };
    this._makeObj(f);
    this.flights.push(f);
    g.economy.payFee(PATROL.HELI_COST, 'heli');   // unavoidable (like upkeep): may overdraw
    s.reputation = Math.max(0, Math.round((s.reputation + PATROL.HELI_REPUTATION) * 100) / 100);
    g.events.emit('toast', { text: t('patrol.heli.toast', { name: pisteName || '—', cost: fmtEuro(PATROL.HELI_COST) }), kind: 'bad' });
    g.events.emit('sfx', { name: 'heli' });
    return true;
  }

  /** s-sim until the casualty `id` is winched up (casualty list), 0 when unknown / already aboard */
  etaOf(id) {
    const f = this.flights.find((q) => q.id === id);
    if (!f || f.phase > PH_WINCH) return 0;
    const a = f.a, P = PATROL;
    const groundY = this.game.terrain.heightAt(a.x, a.z);
    let s = f.phase === PH_IN ? Math.hypot(a.x - f.x, a.z - f.z) / P.HELI_SPEED : 0;
    if (f.phase <= PH_DOWN) s += Math.max(0, (f.phase === PH_IN ? this._cruiseY(a.x, a.z, a) : f.y) - (groundY + P.HELI_HOVER)) / P.HELI_CLIMB;
    return s + P.HELI_WINCH - f.winchT;
  }

  // ------------------------------------------------------------------ per frame
  update(dt, simDt) {
    if (!this.flights.length) return;
    const P = PATROL, terrain = this.game.terrain, sk = this.game.skiers;
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i];
      const a = f.a;
      // the casualty may have gone (end of day): fly away empty
      const here = a.active && a.id === f.id;
      if (!here && f.phase <= PH_WINCH) { f.phase = PH_UP; f.cable.visible = false; }
      const mv = P.HELI_SPEED * simDt, cl = P.HELI_CLIMB * simDt;
      if (f.phase === PH_IN || f.phase === PH_OUT) {
        const tx = f.phase === PH_IN ? a.x : f.sx, tz = f.phase === PH_IN ? a.z : f.sz;
        const ddx = tx - f.x, ddz = tz - f.z, dist = Math.hypot(ddx, ddz);
        if (dist > 0.01) f.yaw = lerpAngle(f.yaw, Math.atan2(ddx, ddz), Math.min(1, simDt * 2.5));
        if (dist <= mv) { f.x = tx; f.z = tz; } else { f.x += ddx / dist * mv; f.z += ddz / dist * mv; }
        f.y = approach(f.y, this._cruiseY(f.x, f.z, a), cl * 1.5);
        if (dist <= mv) {
          if (f.phase === PH_IN) f.phase = PH_DOWN;
          else { if (here) sk.heliGone(a); f.obj.removeFromParent(); this.flights.splice(i, 1); continue; }
        }
      } else if (f.phase === PH_DOWN) {
        const hy = terrain.heightAt(a.x, a.z) + P.HELI_HOVER;
        f.y = approach(f.y, hy, cl);
        if (Math.abs(f.y - hy) < 0.05) { f.phase = PH_WINCH; f.winchT = 0; a.heliUp = true; this.game.events.emit('sfx', { name: 'heli' }); }
      } else if (f.phase === PH_WINCH) {
        f.winchT += simDt;
        const k = Math.min(1, f.winchT / P.HELI_WINCH);
        const g0 = terrain.heightAt(a.x, a.z) + 0.25;
        a.y = g0 + (f.y - 0.6 - g0) * k * k;   // slow start, then up
        a.yaw += simDt * 0.8;                 // spins a little on the cable
        f.cable.visible = true;
        f.cable.scale.y = Math.max(0.01, f.y - a.y);
        f.cable.position.y = -(f.y - a.y) / 2;
        if (k >= 1) { sk.heliAboard(a); f.cable.visible = false; f.phase = PH_UP; }
      } else if (f.phase === PH_UP) {
        const cy = this._cruiseY(f.x, f.z, a);
        f.y = approach(f.y, cy, cl);
        if (Math.abs(f.y - cy) < 0.05) f.phase = PH_OUT;
      }
      // pose (nose down while cruising) + rotors
      const cruising = f.phase === PH_IN || f.phase === PH_OUT;
      f.obj.position.set(f.x, f.y, f.z);
      f.obj.rotation.set(cruising ? 0.12 : 0, f.yaw, 0, 'YXZ');
      f.rotor += ROTOR_SPIN * Math.min(simDt, 0.1);
      f.rotorObj.rotation.y = f.rotor;
      f.tailObj.rotation.x = f.rotor * 1.7;
    }
  }

  // ------------------------------------------------------------------ helpers
  /** cruise altitude at (x, z): HELI_CRUISE above the ground there and above the casualty */
  _cruiseY(x, z, a) {
    const T = this.game.terrain, S = T.size;
    const cx = Math.min(S, Math.max(0, x)), cz = Math.min(S, Math.max(0, z));
    return Math.max(T.heightAt(cx, cz), T.heightAt(a.x, a.z)) + PATROL.HELI_CRUISE;
  }

  /** distance from (x, z) along (dx, dz) to the map border */
  _toBorder(x, z, dx, dz) {
    const S = this.game.terrain.size;
    let d = Infinity;
    if (dx > 1e-6) d = Math.min(d, (S - x) / dx); else if (dx < -1e-6) d = Math.min(d, -x / dx);
    if (dz > 1e-6) d = Math.min(d, (S - z) / dz); else if (dz < -1e-6) d = Math.min(d, -z / dz);
    return Number.isFinite(d) ? Math.max(0, d) : 0;
  }

  _makeObj(f) {
    if (!this._geo) {
      const geo = buildHeliGeometry();
      geo.cable = new THREE.CylinderGeometry(0.04, 0.04, 1, 5);   // unit height, scaled to the cable length
      this._geo = geo;
      this._cableMat = new THREE.MeshBasicMaterial({ color: CABLE_COLOR });
    }
    const G = this._geo, mat = bodyMaterial();
    const shadows = this.game.quality?.shadows > 0;
    const obj = new THREE.Group();
    const body = new THREE.Mesh(G.body, mat); body.castShadow = shadows;
    const rotor = new THREE.Mesh(G.rotor, mat); rotor.position.y = HELI_ROTOR_Y; rotor.castShadow = shadows;
    const tail = new THREE.Mesh(G.tail, mat); tail.position.set(HELI_TAIL_POS[0], HELI_TAIL_POS[1], HELI_TAIL_POS[2]);
    const cable = new THREE.Mesh(G.cable, this._cableMat); cable.visible = false;
    obj.add(body, rotor, tail, cable);
    obj.position.set(f.x, f.y, f.z);
    this.group.add(obj);
    f.obj = obj; f.rotorObj = rotor; f.tailObj = tail; f.cable = cable;
  }
}

function approach(v, target, step) { return v < target ? Math.min(target, v + step) : Math.max(target, v - step); }
function lerpAngle(a, b, k) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}
