// BuildingSystem: placement validation, terrain flattening, procedural meshes, enter/leave capacity,
// services summary for demand, per-day stats. Contract: docs/ARCHITECTURE.md "Buildings".
// Per-frame hook is `tick(dt, simDt)`; `update(id, patch)` is the data edit API.
import * as THREE from 'three';
import { BUILDINGS, BUILDING_MAX_HEIGHT_DELTA, LIFTS, PATROL, TIME, BUILDING_UPGRADES, buildingUpgrades, buildingCapacity, upgradeSum } from '../config/balance.js';
import { realAlt } from '../world/altitude.js';
import { t } from '../core/i18n.js';
import { ensureUndo } from '../core/undo.js';
import { getBuildingModel, bodyMaterial, windowMaterial, updateGlow, doorLocal, disposeMeshes } from './meshes.js';
import { easeOutBack, POP_TIME } from './celebrations.js'; // F2 juice
import { allocId } from '../core/state.js';

const EDGE_MARGIN = 6;        // keep buildings this far from the map border
const BUILDING_GAP = 1.5;     // min clearance between buildings
const GROUND_LIFT_CLEARANCE = 3; // ground lifts (carpet, tbar): margin around the line (m)
const CABLE_CLEARANCE = 2;    // cable lifts pass over buildings: only a thin band under the line is kept free (m)
const STATION_R = 7;          // lift station footprint radius (m); + CABLE_CLEARANCE margin
const PISTE_CLEARANCE = 1;    // extra clearance beyond the piste half width
const FLATTEN_PAD = 1;        // flattened rect = footprint + pad on each side
const TREE_PAD = 2;           // trees removed within footprint + this
const REFUND = 0.5;
const SMOKE_MAX = 40;

const _m4 = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

/** oriented-rect overlap (SAT). Rect: centre, rotation.y, half extents. */
function rectsOverlap(ax, az, ar, ahw, ahd, bx, bz, br, bhw, bhd) {
  const ac = Math.cos(ar), as = Math.sin(ar), bc = Math.cos(br), bs = Math.sin(br);
  // local x axis = (c, -s), local z axis = (s, c)
  const a1x = ac, a1z = -as, a2x = as, a2z = ac;
  const b1x = bc, b1z = -bs, b2x = bs, b2z = bc;
  const dx = bx - ax, dz = bz - az;
  const test = (nx, nz) => {
    const ra = ahw * Math.abs(a1x * nx + a1z * nz) + ahd * Math.abs(a2x * nx + a2z * nz);
    const rb = bhw * Math.abs(b1x * nx + b1z * nz) + bhd * Math.abs(b2x * nx + b2z * nz);
    return Math.abs(dx * nx + dz * nz) > ra + rb;
  };
  return !(test(a1x, a1z) || test(a2x, a2z) || test(b1x, b1z) || test(b2x, b2z));
}

/** does segment (ax,az)-(bx,bz) (local frame) intersect the box [-hx,hx]x[-hz,hz]? (Liang-Barsky) */
function segHitsBox(ax, az, bx, bz, hx, hz) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dz = bz - az;
  if (Math.abs(dx) < 1e-9) { if (ax < -hx || ax > hx) return false; }
  else {
    let a = (-hx - ax) / dx, b = (hx - ax) / dx;
    if (a > b) { const tt = a; a = b; b = tt; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return false;
  }
  if (Math.abs(dz) < 1e-9) { if (az < -hz || az > hz) return false; }
  else {
    let a = (-hz - az) / dz, b = (hz - az) / dz;
    if (a > b) { const tt = a; a = b; b = tt; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return false;
  }
  return true;
}

export class BuildingSystem {
  constructor(game) {
    this.game = game;
    this.group = new THREE.Group();
    this.group.name = 'buildings';
    /** @type {Map<number, object>} runtime records by building id */
    this._recs = new Map();
    this._list = [];
    this._popping = [];   // F2 juice: records playing their construction pop
    this._smoke = null;
    this._puffs = null;
    this._offs = [];
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    const g = this.game;
    g.scene.add(this.group);
    ensureUndo(g);
    this._initSmoke();
    this._offs.push(g.events.on('day:start', () => this._resetDay()));
    this.rebuildFromState();
  }

  /**
   * Rebuild every mesh from state. NOTE: terrain.init()/rebuildFromState() already replay
   * state.terrainEdits (in order) — replaying them again here would double-blend the 3 m falloffs,
   * so we only rebuild the meshes (the terrain heights are already final).
   */
  rebuildFromState() {
    for (const r of this._list) this._disposeRec(r);
    this._recs.clear();
    this._list.length = 0;
    this._popping.length = 0;
    for (const b of this.game.state.buildings) this._add(b);
    this._clearSmoke();
  }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    for (const r of this._list) this._disposeRec(r);
    this._list.length = 0;
    this._recs.clear();
    if (this._smoke) { this._smoke.geometry.dispose(); this._smoke.material.dispose(); this._smoke.removeFromParent(); this._smoke = null; }
    this.group.removeFromParent();
    disposeMeshes();
  }

  _resetDay() {
    for (const r of this._list) { r.visitsToday = 0; r.revenueToday = 0; r.occupancy = 0; }
  }

  // ------------------------------------------------------------------ meshes
  _add(b) {
    const def = BUILDINGS[b.type];
    if (!def) return null;
    const g = this.game;
    const model = getBuildingModel(b.type);
    const y = g.terrain.heightAt(b.x, b.z);
    const mesh = new THREE.Mesh(model.body, bodyMaterial());
    const win = new THREE.Mesh(model.windows, windowMaterial());
    mesh.add(win);
    mesh.position.set(b.x, y, b.z);
    mesh.rotation.y = b.rot || 0;
    mesh.castShadow = true; // shadow caster whatever the quality: renderer.shadowMap.enabled decides (src/core/quality.js)
    mesh.receiveShadow = true;
    mesh.userData.buildingId = b.id;
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    const rec = {
      id: b.id, b, def, mesh, model, y,
      hw: def.w / 2, hd: def.d / 2, cos: Math.cos(b.rot || 0), sin: Math.sin(b.rot || 0),
      visitsToday: 0, revenueToday: 0, occupancy: 0, smokeT: Math.random() * 2, chim: null,
    };
    if (model.chimney) {
      const [cx, cy, cz] = model.chimney;
      rec.chim = [b.x + cx * rec.cos + cz * rec.sin, y + cy, b.z - cx * rec.sin + cz * rec.cos];
    }
    this._recs.set(b.id, rec);
    this._list.push(rec);
    return rec;
  }

  _disposeRec(r) {
    r.mesh.removeFromParent(); // geometries are shared (meshes.js cache) and materials too
  }

  // ------------------------------------------------------------------ queries
  /** state entry by id */
  get(id) { return this._recs.get(id)?.b || null; }

  /** runtime info for panels: {visitsToday, revenueToday, occupancy, capacity, beds, connected, open} */
  getRuntime(id) {
    const r = this._recs.get(id);
    if (!r) return null;
    return {
      visitsToday: r.visitsToday, revenueToday: r.revenueToday, occupancy: Math.round(r.occupancy),
      capacity: buildingCapacity(r.b), beds: r.def.beds || 0, connected: this._connected(id), open: r.b.open !== false,
    };
  }

  _connected(id) {
    const gr = this.game.graph;
    if (gr && typeof gr.isConnected === 'function') return gr.isConnected('building', id) !== false;
    return true;
  }

  /** point 2 m in front of the door, on the terrain. `out` gets x,y,z (works with Vector3 too). */
  doorPosition(id, out = {}) {
    const r = this._recs.get(id);
    if (!r) return null;
    const [lx, lz] = doorLocal(r.b.type);
    out.x = r.b.x + lx * r.cos + lz * r.sin;
    out.z = r.b.z - lx * r.sin + lz * r.cos;
    out.y = this.game.terrain.heightAt(out.x, out.z);
    return out;
  }

  /**
   * @param {number} id building
   * @param {number} [w] people the agent stands for (skiers.js sample weight): they take w places; when fewer are
   *   left, the group gets in with a chance of free / w (same number served on average as one by one)
   * @returns {boolean} true when the places were taken (capacity of BUILDINGS[type])
   */
  tryEnter(id, w = 1) {
    const r = this._recs.get(id);
    if (!r || r.b.open === false) return false;
    const cap = buildingCapacity(r.b);   // + upgrades (terrace, instructors...)
    if (cap) {
      const free = cap - r.occupancy;
      if (free <= 0) return false;
      if (w > 1 && free < w && this.game.rng() >= free / w) return false;
    }
    r.occupancy += w;
    r._vf = (r._vf || 0) + w;
    const n = Math.floor(r._vf);
    r._vf -= n; r.visitsToday += n;
    return true;
  }

  leave(id, w = 1) {
    const r = this._recs.get(id);
    if (r) r.occupancy = Math.max(0, r.occupancy - w);
  }

  /** stats helper for the skier agent (it calls economy.earn itself) */
  recordSale(id, amount) {
    const r = this._recs.get(id);
    amount *= TIME.WEEK_MONEY; // booked like economy.earn (the week's sales)
    if (r) {
      r.revenueToday += amount;
      // F2 juice: floating "+12 €" above the building (aggregated by ui/fx.js)
      this.game.events.emit('fx:sale', { x: r.b.x, y: r.y + 9, z: r.b.z, amount });
    }
  }

  /** counts of open + connected buildings (+ total beds) */
  servicesSummary() {
    const out = { food: 0, cafe: 0, rental: 0, school: 0, lodgingBeds: 0 };
    for (const r of this._list) {
      if (r.b.open === false) continue;
      const ty = r.b.type;
      if (ty === 'home') continue;
      if (!this._connected(r.id)) continue;
      if (ty === 'restaurant' || ty === 'summitRestaurant') out.food++;
      else if (ty === 'cafe') out.cafe++;
      else if (ty === 'rental') out.rental++;
      else if (ty === 'school') out.school++;
      else if (r.def.beds) out.lodgingBeds += r.def.beds;
    }
    return out;
  }

  /** open, connected lodging buildings -> [{id, x, z, beds}] (guests wake up there) */
  lodgingBuildings() {
    const out = [];
    for (const r of this._list) {
      if (!r.def.beds || r.b.open === false || !this._connected(r.id)) continue;
      out.push({ id: r.id, x: r.b.x, z: r.b.z, beds: r.def.beds });
    }
    return out;
  }

  /** ids of buildings whose footprint (grown by `pad`) contains the point */
  buildingAt(x, z, pad = 0) {
    for (const r of this._list) {
      const dx = x - r.b.x, dz = z - r.b.z;
      const lx = dx * r.cos - dz * r.sin, lz = dx * r.sin + dz * r.cos;
      if (Math.abs(lx) <= r.hw + pad && Math.abs(lz) <= r.hd + pad) return r.id;
    }
    return null;
  }

  // ------------------------------------------------------------------ validation
  /**
   * @param {{investor?: boolean}} [opts] investor: true bypasses the stars and cost checks (investor placement)
   * @returns {{valid: boolean, reason: string|null, cost: number, h: number, affordable: boolean}}
   *  reason is a key suffix of `building.invalid.*`
   */
  preview(type, x, z, rot = 0, opts = null) {
    const g = this.game, def = BUILDINGS[type];
    const res = { valid: false, reason: 'unknown', cost: 0, h: 0, affordable: true };
    if (!def) return res;
    const inv = !!(opts && opts.investor);
    res.cost = inv ? 0 : def.cost;
    const terrain = g.terrain;
    res.h = terrain.averageHeight(x, z, def.w, def.d, rot);
    res.affordable = inv || g.state.sandbox || g.state.money >= def.cost;
    if (type === 'home' || def.unique) { res.reason = 'unique'; return res; }
    if (!inv && !g.state.sandbox && (def.stars || 0) > g.state.stars) { res.reason = 'stars'; return res; }
    // inside the map (all four corners)
    const hw = def.w / 2, hd = def.d / 2, cs = Math.cos(rot), sn = Math.sin(rot);
    for (let i = 0; i < 4; i++) {
      const lx = i & 1 ? hw : -hw, lz = i & 2 ? hd : -hd;
      if (!terrain.isInside(x + lx * cs + lz * sn, z - lx * sn + lz * cs, EDGE_MARGIN)) { res.reason = 'outside'; return res; }
    }
    // land (maps with zones, src/sim/zones.js): tiles not owned yet are bought with the building (res.land, cost
    // apart); locked by stars = refused (res.landWhy says why). Investors bring their own land.
    if (g.zones && g.zones.enabled && !inv) {
      const land = g.zones.landForRect(x, z, def.w, def.d, rot);
      if (land.locked) { res.reason = 'land'; res.landWhy = land.locked.text; return res; }
      res.land = land; res.landCost = land.cost;
      res.affordable = g.state.sandbox || g.state.money >= def.cost + land.cost;
    }
    // road (procedural map, src/entities/road.js): nothing is built on it; a parking (def.road) must be beside it
    if (def.road) {
      if (!g.road || !g.road.enabled) { res.reason = 'noRoad'; return res; }
      if (g.road.distanceTo(x, z) > def.road) { res.reason = 'roadFar'; return res; }
    }
    if (terrain.lakes) {
      let wet = false;
      terrain._forRect(x, z, def.w, def.d, rot, (px, pz) => { if (terrain.isWater(px, pz)) wet = true; });
      if (wet) { res.reason = 'water'; return res; }
    }
    if (g.road && g.road.hitsRect(x, z, rot, hw, hd)) { res.reason = 'road'; return res; }
    const range = terrain.heightRange(x, z, def.w, def.d, rot);
    res.drop = range.max - range.min;
    if (res.drop > (def.maxHeightDelta || BUILDING_MAX_HEIGHT_DELTA)) { res.reason = 'slope'; return res; }
    if (def.minAltitudeRatio && res.h < def.minAltitudeRatio * terrain.maxHeight) { res.reason = 'altitude'; return res; }
    for (const r of this._list) {
      if (rectsOverlap(x, z, rot, hw + BUILDING_GAP / 2, hd + BUILDING_GAP / 2, r.b.x, r.b.z, r.b.rot || 0, r.hw + BUILDING_GAP / 2, r.hd + BUILDING_GAP / 2)) {
        res.reason = 'overlap'; return res;
      }
    }
    if (this._hitsPiste(x, z, cs, sn, hw, hd)) { res.reason = 'piste'; return res; }
    if (this._hitsLift(x, z, cs, sn, hw, hd)) { res.reason = 'lift'; return res; }
    res.valid = true;
    res.reason = null;
    return res;
  }

  _hitsPiste(x, z, cs, sn, hw, hd) {
    const g = this.game;
    for (const p of g.state.pistes) {
      const hx = hw + p.width / 2 + PISTE_CLEARANCE, hz = hd + p.width / 2 + PISTE_CLEARANCE;
      const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
      const poly = rt && rt.polyline;
      if (poly && poly.length >= 6) {
        let px = poly[0] - x, pz = poly[2] - z;
        let lx0 = px * cs - pz * sn, lz0 = px * sn + pz * cs;
        for (let i = 3; i < poly.length; i += 3) {
          px = poly[i] - x; pz = poly[i + 2] - z;
          const lx1 = px * cs - pz * sn, lz1 = px * sn + pz * cs;
          if (segHitsBox(lx0, lz0, lx1, lz1, hx, hz)) return true;
          lx0 = lx1; lz0 = lz1;
        }
      } else if (p.points && p.points.length) {
        let a = p.points[0];
        let px = a.x - x, pz = a.z - z;
        let lx0 = px * cs - pz * sn, lz0 = px * sn + pz * cs;
        if (p.points.length === 1 && Math.abs(lx0) <= hx && Math.abs(lz0) <= hz) return true;
        for (let i = 1; i < p.points.length; i++) {
          a = p.points[i];
          px = a.x - x; pz = a.z - z;
          const lx1 = px * cs - pz * sn, lz1 = px * sn + pz * cs;
          if (segHitsBox(lx0, lz0, lx1, lz1, hx, hz)) return true;
          lx0 = lx1; lz0 = lz1;
        }
      }
    }
    return false;
  }

  /**
   * Buildings may sit right next to pistes and lift top stations: only the actual footprint overlap is refused
   * (plus a small margin). Ground lifts block along their whole line; cable lifts only at their stations
   * (radius STATION_R) and under a thin band of the line.
   */
  _hitsLift(x, z, cs, sn, hw, hd) {
    const R = STATION_R + CABLE_CLEARANCE;
    for (const l of this.game.state.lifts) {
      if (!l.a || !l.b) continue;
      const ax = l.a.x - x, az = l.a.z - z, bx = l.b.x - x, bz = l.b.z - z;
      const lax = ax * cs - az * sn, laz = ax * sn + az * cs, lbx = bx * cs - bz * sn, lbz = bx * sn + bz * cs;
      if (LIFTS[l.type]?.ground) {
        if (segHitsBox(lax, laz, lbx, lbz, hw + GROUND_LIFT_CLEARANCE, hd + GROUND_LIFT_CLEARANCE)) return true;
      } else if (segHitsBox(lax, laz, lax, laz, hw + R, hd + R) || segHitsBox(lbx, lbz, lbx, lbz, hw + R, hd + R)) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ edit API
  /**
   * @param {{investor?: boolean}} [opts] investor: true = built by investors: no stars/cost check, no payment,
   *  state `owner: 'investor'`, no toast/sfx here (the investors system announces it), not demolishable.
   * @returns {number|null} new id
   */
  create(type, x, z, rot = 0, opts = null) {
    const g = this.game, def = BUILDINGS[type];
    if (!def) return null;
    const inv = !!(opts && opts.investor);
    const pv = this.preview(type, x, z, rot, opts);
    if (!pv.valid) {
      if (!inv) {
        const minAlt = Math.round(realAlt((def.minAltitudeRatio || 0) * g.terrain.maxHeight));
        g.events.emit('toast', { text: t(`building.invalid.${pv.reason}`, { alt: `${minAlt} m`, why: pv.landWhy || '' }), kind: 'bad' });
        g.events.emit('sfx', { name: 'error' });
      }
      return null;
    }
    if (!inv && def.investor) return null; // lodging is investor-only
    const rc = !inv && g.zones ? g.zones.reserve(pv.land, def.cost) : null; // land not owned yet: bought with it
    if (!inv && g.zones && !rc) return null;
    if (!inv && !g.economy.spend(def.cost, 'build')) { g.zones?.settle(rc, false); return null; }
    const s = g.state;
    const b = { id: allocId(s), type, x, z, rot, open: true };
    if (inv) b.owner = 'investor';
    s.buildings.push(b);
    // flatten + record the op so it is replayed on load
    const edit = { x, z, w: def.w + FLATTEN_PAD * 2, d: def.d + FLATTEN_PAD * 2, rot, h: Math.round(pv.h * 100) / 100 };
    // steep ground (summit restaurant): a wider bank around the terrace, so it reads as a cut / fill, not a cliff
    if (pv.drop > BUILDING_MAX_HEIGHT_DELTA) edit.fall = Math.round(pv.drop * 0.9 * 10) / 10;
    g.terrain.flatten(edit);
    s.terrainEdits.push(edit);
    if (g.trees) g.trees.removeInRect(x, z, def.w + TREE_PAD * 2, def.d + TREE_PAD * 2, rot);
    if (g.decorations && g.decorations.removeInRect) g.decorations.removeInRect(x, z, def.w + 1, def.d + 1, rot);
    const rec = this._add(b);
    if (rec) { rec.pop = 0; this._popping.push(rec); }
    g.events.emit('buildings:changed', { id: b.id });
    if (!inv) {
      g.events.emit('sfx', { name: 'build' });
      const bid = b.id;
      g.undo?.push({ kind: 'building', amount: def.cost, valid: () => this._recs.has(bid), undo: () => this.remove(bid, { refund: false }) });
      g.zones?.settle(rc, true);
    }
    return b.id;
  }

  /** true when the building belongs to investors (cannot be demolished or edited by cost) */
  isInvestorOwned(id) {
    const b = this.get(id);
    return !!(b && b.owner === 'investor');
  }

  /** patch: {open?: boolean, name?: string} */
  update(id, patch) {
    const r = this._recs.get(id);
    if (!r || !patch) return false;
    if ('open' in patch) r.b.open = !!patch.open;
    if ('patrollers' in patch && r.def.patrollers) {   // ski patrol staffing (sim/patrol.js reads staffOf(b))
      r.b.patrollers = Math.max(PATROL.STAFF_MIN, Math.min(PATROL.STAFF_MAX, patch.patrollers | 0));
    }
    if (typeof patch.name === 'string') {
      const n = patch.name.trim().slice(0, 40);
      if (n) r.b.name = n; else delete r.b.name;
    }
    this.game.events.emit('buildings:changed', { id });
    return true;
  }

  // ------------------------------------------------------------------ upgrades (BUILDING_UPGRADES, saved in b.upgrades)
  /**
   * Upgrades of a building for the info panel.
   * @returns {{id:string, cost:number, owned:boolean, affordable:boolean, def:object}[]}
   */
  upgradeOptions(id) {
    const b = this.get(id);
    const defs = b && b.owner !== 'investor' ? BUILDING_UPGRADES[b.type] : null;
    if (!defs) return [];
    const have = buildingUpgrades(b), eco = this.game.economy;
    return Object.keys(defs).map((k) => ({ id: k, def: defs[k], cost: defs[k].cost, owned: have.includes(k), affordable: !eco || eco.canAfford(defs[k].cost) }));
  }

  /**
   * Buys an upgrade of a building (category 'build'; refunded by undo, half of it by demolition).
   * @param {number} id building id @param {string} upId key of BUILDING_UPGRADES[type]
   * @returns {boolean}
   */
  upgrade(id, upId) {
    const g = this.game, r = this._recs.get(id);
    const def = r && r.b.owner !== 'investor' && BUILDING_UPGRADES[r.b.type] ? BUILDING_UPGRADES[r.b.type][upId] : null;
    if (!def || buildingUpgrades(r.b).includes(upId)) return false;
    if (!g.economy.spend(def.cost, 'build')) return false;
    r.b.upgrades = buildingUpgrades(r.b).concat(upId);
    g.events.emit('buildings:changed', { id });
    g.events.emit('sfx', { name: 'build' });
    g.events.emit('toast', { text: 'upg.toast.done', params: { name: t(`upg.${r.b.type}.${upId}`) }, kind: 'good' });
    g.undo?.push({
      kind: 'buildingUpgrade', amount: def.cost,
      valid: () => this._recs.has(id) && buildingUpgrades(this._recs.get(id).b).includes(upId),
      undo: () => {
        const bb = this._recs.get(id).b;
        bb.upgrades = buildingUpgrades(bb).filter((k) => k !== upId);
        if (!bb.upgrades.length) delete bb.upgrades;
        this.game.events.emit('buildings:changed', { id });
        return true;
      },
    });
    return true;
  }

  /** demolish: refunds 50 % of the price (+ its upgrades), the terrain stays flat. The home cannot be removed. (opts.refund:false = undo) */
  remove(id, opts = null) {
    const g = this.game, r = this._recs.get(id);
    if (!r || r.b.type === 'home' || r.b.owner === 'investor') return false;
    const refund = Math.round((r.def.cost + upgradeSum(r.b, 'cost')) * REFUND);
    if (refund > 0 && (!opts || opts.refund !== false)) g.economy.earn(refund, 'refund');
    this._disposeRec(r);
    this._recs.delete(id);
    const i = this._list.indexOf(r);
    if (i >= 0) this._list.splice(i, 1);
    const s = g.state.buildings;
    const k = s.findIndex((e) => e.id === id);
    if (k >= 0) s.splice(k, 1);
    g.events.emit('buildings:changed', { id });
    return true;
  }

  // ------------------------------------------------------------------ multiplayer (src/net/sync.js)
  /** a building placed by another player / the host's investors (terrain edit + trees come in the same delta) */
  netAdd(b) {
    if (this._recs.has(b.id)) return this.netChange(b);
    this.game.state.buildings.push(b);
    const rec = this._add(b);
    if (rec) { rec.pop = 0; this._popping.push(rec); }
    this.game.events.emit('buildings:changed', { id: b.id });
  }

  netChange(b) {
    const r = this._recs.get(b.id);
    if (!r) return this.netAdd(b);
    const moved = r.b.x !== b.x || r.b.z !== b.z || (r.b.rot || 0) !== (b.rot || 0) || r.b.type !== b.type;
    for (const k of Object.keys(r.b)) if (!(k in b)) delete r.b[k];
    Object.assign(r.b, b);
    if (moved) {
      const cur = r.b;
      this._disposeRec(r);
      this._recs.delete(b.id);
      const i = this._list.indexOf(r);
      if (i >= 0) this._list.splice(i, 1);
      this._add(cur);
    }
    this.game.events.emit('buildings:changed', { id: b.id });
  }

  /** removed by another player (no refund; investor buildings too, the host decides) */
  netRemove(id) {
    const r = this._recs.get(id);
    if (!r) return false;
    this._disposeRec(r);
    this._recs.delete(id);
    const i = this._list.indexOf(r);
    if (i >= 0) this._list.splice(i, 1);
    const s = this.game.state.buildings;
    const k = s.findIndex((e) => e.id === id);
    if (k >= 0) s.splice(k, 1);
    this.game.events.emit('buildings:changed', { id });
    return true;
  }

  // ------------------------------------------------------------------ picking
  /** oriented bounding-box test. @returns {{id:number, distance:number}|null} */
  pick(raycaster) {
    const o = raycaster.ray.origin, d = raycaster.ray.direction;
    let best = null, bestT = Infinity;
    for (const r of this._list) {
      const ox = o.x - r.b.x, oz = o.z - r.b.z;
      const lox = ox * r.cos - oz * r.sin, loz = ox * r.sin + oz * r.cos, loy = o.y - r.y;
      const ldx = d.x * r.cos - d.z * r.sin, ldz = d.x * r.sin + d.z * r.cos, ldy = d.y;
      let t0 = 0, t1 = bestT;
      // slabs: x in [-hw,hw], y in [0,H], z in [-hd,hd]
      const H = r.model.height;
      let ok = true;
      for (let k = 0; k < 3 && ok; k++) {
        const oo = k === 0 ? lox : k === 1 ? loy : loz;
        const dd = k === 0 ? ldx : k === 1 ? ldy : ldz;
        const lo = k === 0 ? -r.hw : k === 1 ? 0 : -r.hd;
        const hi = k === 0 ? r.hw : k === 1 ? H : r.hd;
        if (Math.abs(dd) < 1e-9) { if (oo < lo || oo > hi) ok = false; continue; }
        let a = (lo - oo) / dd, b = (hi - oo) / dd;
        if (a > b) { const tt = a; a = b; b = tt; }
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) ok = false;
      }
      if (ok && t0 < bestT) { bestT = t0; best = r; }
    }
    return best ? { id: best.id, distance: bestT } : null;
  }

  // ------------------------------------------------------------------ per frame
  tick(dt, simDt) {
    updateGlow(this.game, dt);
    if (this._popping.length) this._tickPop(dt);
    this._tickSmoke(dt, simDt);
  }

  /** construction pop: scale from the ground with ease-out-back (matrixAutoUpdate is off, so compose by hand) */
  _tickPop(dt) {
    const L = this._popping;
    for (let i = L.length - 1; i >= 0; i--) {
      const r = L[i];
      r.pop += dt;
      const done = r.pop >= POP_TIME;
      const k = done ? 1 : Math.max(0.001, easeOutBack(r.pop / POP_TIME));
      r.mesh.scale.setScalar(k);
      r.mesh.updateMatrix();
      r.mesh.matrixWorldNeedsUpdate = true;
      if (done) L.splice(i, 1);
    }
  }

  /** quality changed in game (src/core/quality.js): chimney smoke off in low */
  applyQuality(q) {
    if (q.id !== 'low' && !this._smoke) this._initSmoke();
    if (this._smoke) this._smoke.visible = q.id !== 'low';
  }

  _initSmoke() {
    if (this.game.quality.id === 'low') return;
    const geo = new THREE.IcosahedronGeometry(0.55, 0);
    const mat = new THREE.MeshLambertMaterial({ color: '#f4f7fb', transparent: true, opacity: 0.6, depthWrite: false, flatShading: true });
    this._smoke = new THREE.InstancedMesh(geo, mat, SMOKE_MAX);
    this._smoke.frustumCulled = false;
    this._smoke.count = SMOKE_MAX;
    this._puffs = { x: new Float32Array(SMOKE_MAX), y: new Float32Array(SMOKE_MAX), z: new Float32Array(SMOKE_MAX), age: new Float32Array(SMOKE_MAX), life: new Float32Array(SMOKE_MAX) };
    this._clearSmoke();
    this.group.add(this._smoke);
  }

  _clearSmoke() {
    if (!this._smoke) return;
    this._puffs.life.fill(0);
    _m4.makeScale(0, 0, 0);
    for (let i = 0; i < SMOKE_MAX; i++) this._smoke.setMatrixAt(i, _m4);
    this._smoke.instanceMatrix.needsUpdate = true;
  }

  _tickSmoke(dt, simDt) {
    const sm = this._smoke;
    if (!sm) return;
    const pf = this._puffs;
    const d = simDt > 0 ? dt : 0;
    if (d <= 0) return;
    const wind = this.game.weather && this.game.weather.today === 'storm' ? 2.2 : 0.7;
    // spawn
    for (let i = 0; i < this._list.length; i++) {
      const r = this._list[i];
      if (!r.chim || r.b.open === false) continue;
      r.smokeT -= d;
      if (r.smokeT > 0) continue;
      r.smokeT = 0.9 + Math.random() * 0.6;
      for (let k = 0; k < SMOKE_MAX; k++) {
        if (pf.life[k] > 0) continue;
        pf.x[k] = r.chim[0]; pf.y[k] = r.chim[1] + 0.2; pf.z[k] = r.chim[2];
        pf.age[k] = 0; pf.life[k] = 3 + Math.random();
        break;
      }
    }
    // advance
    let dirty = false;
    for (let k = 0; k < SMOKE_MAX; k++) {
      if (pf.life[k] <= 0) continue;
      dirty = true;
      pf.age[k] += d;
      const u = pf.age[k] / pf.life[k];
      if (u >= 1) {
        pf.life[k] = 0;
        _m4.makeScale(0, 0, 0);
        sm.setMatrixAt(k, _m4);
        continue;
      }
      pf.y[k] += d * 1.5; pf.x[k] += d * wind;
      const sc = (0.35 + u * 1.1) * (1 - u * u);
      _p.set(pf.x[k], pf.y[k], pf.z[k]);
      _s.set(sc, sc, sc);
      _m4.compose(_p, _q, _s);
      sm.setMatrixAt(k, _m4);
    }
    if (dirty) sm.instanceMatrix.needsUpdate = true;
  }
}
