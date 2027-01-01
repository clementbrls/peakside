// "Montre-moi" world hints (F1). For the current mission, computes a GOOD suggestion from the real terrain and
// network (validated with the systems' own preview()), draws it in the world (pulsing chevrons, translucent
// corridor, beacons, floating labels), frames it with the camera and offers a one-click build.
// Created lazily by the objective card (src/ui/objectiveCard.js) as `game.hints`; it animates from the card's loop.
//
// API: suggest(missionId) -> suggestion, show(missionId) -> suggestion, clear(), build() -> id|null,
//      manual() (activates the matching tool), update(dt), dispose(), `active` (current suggestion or null).
import * as THREE from 'three';
import { LIFTS, PISTE, BUILDINGS, WALK_MAX_RISE } from '../config/balance.js';
import { t } from '../core/i18n.js';
import { fmtMoney } from '../ui/dom.js';
import { dispM } from '../world/altitude.js';
import { uiPx } from '../ui/uiScale.js';

/** What "Montre-moi" does for each mission (anything else opens the station panel). */
const SPEC = {
  firstLift: { kind: 'lift', type: 'tbar' },
  firstPiste: { kind: 'piste', diff: 0 },
  firstSkiers: { kind: 'time' },
  firstFood: { kind: 'building', type: 'cafe' },
  rental: { kind: 'building', type: 'rental' },
  bluePiste: { kind: 'piste', diff: 1 },
  threeColors: { kind: 'piste', diff: -1 }, // -1 = first missing colour among green / blue / red
  school: { kind: 'building', type: 'school' },
  patrolPost: { kind: 'building', type: 'patrolPost' },
  chairlift: { kind: 'lift', type: 'chair2', upgrade: true },
  snowmaking: { kind: 'select' },
  profitableSeason: { kind: 'panel', panel: 'finances' },
  repayLoan: { kind: 'panel', panel: 'bank' },
};
/** @returns {{kind:string, type?:string, diff?:number, panel?:string}} */
export function hintSpec(missionId) { return SPEC[missionId] || { kind: 'panel', panel: 'station' }; }

const DIFF_HEX = [0x5cb85c, 0x4a86e8, 0xe05a5a, 0x2b2b33];
const DIFF_IDS = ['green', 'blue', 'red', 'black'];
const ACCENT = 0x6c8cff, GOOD = 0x4fae7b, WARN = 0xf0a04a;
const MAX_CHEV = 260;
const MAX_BEACONS = 3;
const CHEV_SPACING = 9;          // m between chevrons
const PISTE_W = PISTE.WIDTH_DEFAULT;
const END_OFFSET = 12;           // piste ends this far beside a station (< the pistes' station-exemption radius)
const MAX_PISTE_PREVIEWS = 260;  // budget of pistes.preview() calls per suggestion

const _up = new THREE.Vector3(0, 1, 0);

export class HintSystem {
  /** @param {object} game */
  constructor(game) {
    this.game = game;
    this.active = null;     // current suggestion
    this.missionId = null;  // mission the visuals belong to
    this.time = 0;
    this.group = new THREE.Group();
    this.group.name = 'hints';
    this.group.renderOrder = 30;
    this._chev = [];        // [{x,y,z,yaw,s}]
    this._labels = [];      // [{el, x, y, z}]
    this._beacons = [];
    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._c = new THREE.Color();
    this._build();
  }

  // ------------------------------------------------------------------ meshes
  _build() {
    // flat chevron pointing +Z
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 1.7, -1.5, 0, -0.7, 0, 0, 0,
      0, 0, 1.7, 0, 0, 0, 1.5, 0, -0.7,
    ], 3));
    this.chevMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    this.chev = new THREE.InstancedMesh(cg, this.chevMat, MAX_CHEV);
    this.chev.count = 0;
    this.chev.frustumCulled = false;
    this.chev.renderOrder = 32;
    this.chev.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < MAX_CHEV; i++) this.chev.setColorAt(i, this._c.setHex(ACCENT)); // instanceColor exists from the start
    this.group.add(this.chev);

    this.ribbonMat = new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.ribbon = new THREE.Mesh(new THREE.BufferGeometry(), this.ribbonMat);
    this.ribbon.frustumCulled = false;
    this.ribbon.renderOrder = 31;
    this.ribbon.visible = false;
    this.group.add(this.ribbon);

    const colGeo = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);
    colGeo.translate(0, 0.5, 0);
    const ringGeo = new THREE.RingGeometry(0.72, 1, 48);
    ringGeo.rotateX(-Math.PI / 2);
    this._geos = [cg, colGeo, ringGeo];
    for (let i = 0; i < MAX_BEACONS; i++) {
      const colMat = new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.3, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
      const ringMat = new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
      const col = new THREE.Mesh(colGeo, colMat);
      const ring = new THREE.Mesh(ringGeo, ringMat);
      col.renderOrder = 33; ring.renderOrder = 33;
      col.frustumCulled = false; ring.frustumCulled = false;
      const g = new THREE.Group();
      g.add(col, ring);
      g.visible = false;
      this.group.add(g);
      this._beacons.push({ g, col, ring, r: 6, h: 30, phase: i * 1.7 });
    }
  }

  // ------------------------------------------------------------------ helpers
  _terr() { return this.game.terrain; }
  _h(x, z) { return this.game.terrain.heightAt(x, z); }
  _rock(x, z) { const tr = this.game.terrain; return !!(tr.isRock && (tr.isRock(x, z) || tr.isWater(x, z))); }

  /** villages: [{id, x, z, y, door:{x,z}}], primary first */
  _homes() {
    const g = this.game, out = [];
    for (const b of g.state.buildings || []) {
      if (b.type !== 'home') continue;
      if (g.zones && !g.zones.ownedAt(b.x, b.z)) continue; // land not bought yet (src/sim/zones.js)
      const d = { x: b.x, y: 0, z: b.z };
      if (g.buildings?.doorPosition) g.buildings.doorPosition(b.id, d);
      out.push({ id: b.id, x: b.x, z: b.z, y: this._h(b.x, b.z), door: { x: d.x, z: d.z } });
    }
    return out;
  }

  _liftRts() {
    const g = this.game, out = [];
    for (const l of g.state.lifts || []) {
      const rt = g.lifts?.getRuntime?.(l.id);
      if (rt) out.push({ id: l.id, type: l.type, ax: rt.ax, az: rt.az, bx: rt.bx, bz: rt.bz, ay: rt.ay ?? this._h(rt.ax, rt.az), by: rt.by ?? this._h(rt.bx, rt.bz) });
    }
    return out;
  }

  // ------------------------------------------------------------------ suggestions
  /**
   * Computes (does not show) the suggestion for a mission.
   * @returns {object} {kind, ok, tipKey?, tipParams?, howKey?, howParams?, canBuild, canManual, cost, ...}
   */
  suggest(missionId) {
    const spec = hintSpec(missionId);
    let s;
    try {
      if (spec.kind === 'lift') s = spec.upgrade ? this._suggestChair(spec.type) : this._suggestLift(spec.type);
      else if (spec.kind === 'piste') s = this._suggestPiste(spec.diff);
      else if (spec.kind === 'building') s = this._suggestBuilding(spec.type);
      else if (spec.kind === 'time') s = this._suggestTime();
      else if (spec.kind === 'select') s = this._suggestSelect();
      else s = { kind: 'panel', panel: spec.panel, ok: true, howKey: 'tutorial.how.panel' };
    } catch (e) {
      console.error('[hints] suggestion failed', e);
      s = { kind: 'none', ok: false, tipKey: 'tutorial.tip.noSpot' };
    }
    s.missionId = missionId;
    return s;
  }

  /**
   * Lift from a village going uphill. Cheap terrain scoring of thousands of candidates (gentle, regular slope suited
   * to the type, no rock, close to the door), then the best ones are validated with lifts.preview().
   */
  _suggestLift(type, opts = {}) {
    const g = this.game, def = LIFTS[type], terr = this._terr();
    const homes = this._homes();
    if (!def || !homes.length) return { kind: 'lift', ok: false, tipKey: 'tutorial.tip.noSpot' };
    const chair = !def.ground;
    const lens = type === 'carpet' ? [55, 80, 110] : chair ? [320, 450, 600, 780, 950] : [180, 240, 300, 380, 460];
    // t-bar: a green piste can come back down beside it (opts.slopeTarget: steeper ground for blue / red pistes)
    const slopeTarget = opts.slopeTarget || (type === 'carpet' ? 0.12 : chair ? 0.3 : 0.17);
    const lenPref = opts.lenPref || (type === 'carpet' ? 90 : chair ? 600 : 290);
    const maxStep = opts.slopeTarget ? Math.min(def.maxSlope, slopeTarget * 1.8) : chair ? 0.6 : 0.32;
    const cands = [];
    const N = 12;
    homes.forEach((h, hi) => {
      for (let ri = 0; ri < 3; ri++) {
        const r = 30 + ri * 18;
        for (let ai = 0; ai < 16; ai++) {
          const ang = (ai / 16) * Math.PI * 2;
          const ax = h.door.x + Math.cos(ang) * r, az = h.door.z + Math.sin(ang) * r;
          if (!terr.isInside(ax, az, 30) || this._rock(ax, az)) continue;
          const ay = this._h(ax, az);
          if (ay - this._h(h.door.x, h.door.z) > WALK_MAX_RISE * 0.6) continue; // the village must walk to it
          for (let di = 0; di < 24; di++) {
            const dir = (di / 24) * Math.PI * 2, dx = Math.cos(dir), dz = Math.sin(dir);
            for (const L of lens) {
              if (L > def.maxLen * 0.95) continue;
              const bx = ax + dx * L, bz = az + dz * L;
              if (!terr.isInside(bx, bz, 30)) continue;
              const by = this._h(bx, bz), rise = by - ay;
              if (rise < Math.max(8, L * 0.06)) continue;
              if (def.maxRise && rise > def.maxRise * 0.95) continue;
              const slope = rise / L;
              if (slope > def.maxSlope * 0.92) continue;
              // walk the line: rock, steepest step, dips (a regular slope makes a nice piste beside it)
              let prev = ay, maxS = 0, dips = 0, rock = false;
              const step = L / N;
              for (let k = 1; k <= N; k++) {
                const x = ax + dx * step * k, z = az + dz * step * k;
                if (this._rock(x, z)) { rock = true; break; }
                const hh = this._h(x, z), sl = (hh - prev) / step;
                if (sl > maxS) maxS = sl;
                if (sl < -0.02) dips++;
                prev = hh;
              }
              if (rock) continue;
              const score = Math.abs(slope - slopeTarget) * 5 + Math.max(0, maxS - maxStep) * 3 + dips * 0.25
                + (Math.abs(L - lenPref) / lenPref) * 0.5 + r / 150 + hi * 0.35;
              cands.push({ score, a: { x: ax, z: az }, b: { x: bx, z: bz }, homeId: h.id });
            }
          }
        }
      }
    });
    cands.sort((p, q) => p.score - q.score);
    let best = null;
    for (let i = 0; i < cands.length && i < 60; i++) {
      const c = cands[i];
      if (g.zones && g.zones.firstUnownedOnSegment(c.a.x, c.a.z, c.b.x, c.b.z)) continue; // land not bought yet
      const res = g.lifts.preview(type, c.a, c.b);
      const locked = res.reasonKey === 'lift.reason.stars';
      if (res.valid || locked) { best = { c, res, locked }; break; }
    }
    if (!best) return { kind: 'lift', type, ok: false, tipKey: 'tutorial.tip.noSpot', canManual: true };
    const { c, res, locked } = best;
    const affordable = res.affordable !== false;
    const s = {
      kind: 'lift', type, ok: true, a: c.a, b: c.b, cost: res.cost, affordable, locked,
      canBuild: !locked && affordable, canManual: !locked,
      howKey: chair ? 'tutorial.how.chair' : 'tutorial.how.lift',
      color: ACCENT,
      path: [c.a, c.b],
      ribbonWidth: 4,
      beacons: [{ x: c.a.x, z: c.a.z, r: 7, color: GOOD }, { x: c.b.x, z: c.b.z, r: 7, color: ACCENT }],
      labels: [{ x: c.a.x, z: c.a.z, text: t('tutorial.tag.liftBottom'), cls: 'ok' }, { x: c.b.x, z: c.b.z, text: t('tutorial.tag.liftTop') }],
    };
    if (locked) { s.tipKey = 'tutorial.tip.locked'; s.tipParams = { n: def.stars }; }
    else if (!affordable) { s.tipKey = 'tutorial.tip.noMoney'; s.tipParams = { cost: fmtMoney(res.cost) }; }
    return s;
  }

  /** first chairlift: turning a surface lift into one (same place) when that is cheaper than a new one */
  _suggestChair(type) {
    const g = this.game, fresh = this._suggestLift(type);
    let up = null;
    for (const l of g.state.lifts || []) {
      if (!LIFTS[l.type]?.ground) continue;
      const o = g.lifts.upgradeOptions(l.id).find((x) => x.type === type);
      if (o && o.valid && !o.locked && (!up || o.cost < up.o.cost)) up = { l, o };
    }
    if (!up || (fresh.ok && fresh.cost <= up.o.cost)) return fresh;
    const { l, o } = up;
    return {
      kind: 'upgrade', type, id: l.id, ok: true, cost: o.cost, affordable: o.affordable, locked: false,
      canBuild: o.affordable, canManual: true,
      ...(fresh.ok ? { howKey: 'tutorial.how.upgradeCheaper', howParams: { name: l.name, cost: fmtMoney(fresh.cost) } } : { howKey: 'tutorial.how.upgrade', howParams: { name: l.name } }),
      ...(o.affordable ? {} : { tipKey: 'tutorial.tip.noMoneyUpgrade', tipParams: { name: l.name, cost: fmtMoney(o.cost) } }),
      color: ACCENT, path: [l.a, l.b], ribbonWidth: 4,
      beacons: [{ x: l.a.x, z: l.a.z, r: 7, color: GOOD }, { x: l.b.x, z: l.b.z, r: 7, color: ACCENT }],
      labels: [{ x: (l.a.x + l.b.x) / 2, z: (l.a.z + l.b.z) / 2, text: t('tutorial.tag.upgrade'), cls: 'ok' }],
    };
  }

  /** the difficulty a piste mission asks for (threeColors: the first missing colour among green / blue / red) */
  _targetDiff(diff) {
    if (diff >= 0) return diff;
    const conn = this.game.graph?.connectedPisteLength?.() || [0, 0, 0, 0];
    for (let d = 0; d < 3; d++) if (!(conn[d] > 0)) return d;
    return 2;
  }

  /**
   * Piste from the top of a lift back down to its bottom station, a village or another lift's bottom: candidate
   * polylines (start beside the top station, 2 bend control points, several ends and sides) validated with
   * pistes.preview(); the valid one closest to the wanted difficulty wins (then: short, cheap, few bends).
   */
  _suggestPiste(diffSpec) {
    const g = this.game, terr = this._terr();
    const target = this._targetDiff(diffSpec);
    const lifts = this._liftRts();
    if (!lifts.length) {
      const s = this._suggestLift('tbar');
      if (s.ok) { s.tipKey = 'tutorial.tip.liftFirst'; s.tipParams = null; }
      return s;
    }
    const homes = this._homes();
    // sources: for the first piste, lifts whose top leads nowhere yet come first; otherwise the highest tops first
    const gr = g.graph;
    const order = lifts.slice().sort((p, q) => {
      if (target === 0 && gr?.liftStatus) {
        const rp = gr.liftStatus(p.id).returns ? 1 : 0, rq = gr.liftStatus(q.id).returns ? 1 : 0;
        if (rp !== rq) return rp - rq;
      }
      return q.by - p.by;
    }).slice(0, 4);
    // green and red: wide bends, so a traverse can skirt a wall (the colour is the steepest 75 m: a straight line from
    // a high lift top is often black)
    const bends = target === 1 ? [-50, 0, 50] : [-90, -45, 0, 45, 90];
    let previews = 0, best = null, bestScore = Infinity, bestAny = null, bestAnyScore = Infinity;
    for (const L of order) {
      let ux = L.bx - L.ax, uz = L.bz - L.az;
      const ul = Math.hypot(ux, uz) || 1;
      ux /= ul; uz /= ul;
      const nx = -uz, nz = ux;
      for (const side of [1, -1]) {
        const start = { x: L.bx + nx * side * END_OFFSET + ux * 2, z: L.bz + nz * side * END_OFFSET + uz * 2 };
        if (!terr.isInside(start.x, start.z, 10) || this._rock(start.x, start.z)) continue;
        const sy = this._h(start.x, start.z);
        const ends = [{ x: L.ax + nx * side * END_OFFSET - ux * 4, z: L.az + nz * side * END_OFFSET - uz * 4, w: 0 }];
        for (const h of homes) {
          let dx = start.x - h.x, dz = start.z - h.z;
          const dl = Math.hypot(dx, dz) || 1;
          dx /= dl; dz /= dl;
          ends.push({ x: h.x + dx * 34, z: h.z + dz * 34, w: 0.1 });
        }
        for (const o of lifts) {
          if (o.id === L.id || o.ay > sy - 25 || Math.hypot(o.ax - start.x, o.az - start.z) > 1400) continue;
          ends.push({ x: o.ax + nx * side * END_OFFSET, z: o.az + nz * side * END_OFFSET, w: 0.25 });
        }
        for (const e of ends) {
          if (!terr.isInside(e.x, e.z, 10) || this._h(e.x, e.z) > sy - 8) continue;
          const ex = e.x - start.x, ez = e.z - start.z, el = Math.hypot(ex, ez) || 1;
          if (el < PISTE.MIN_LENGTH) continue;
          const px = -ez / el, pz = ex / el;
          for (const o1 of bends) {
            for (const o2 of bends) {
              if (previews >= MAX_PISTE_PREVIEWS) break;
              const p1 = { x: start.x + ex / 3 + px * o1, z: start.z + ez / 3 + pz * o1 };
              const p2 = { x: start.x + (2 * ex) / 3 + px * o2, z: start.z + (2 * ez) / 3 + pz * o2 };
              if (!terr.isInside(p1.x, p1.z, 12) || !terr.isInside(p2.x, p2.z, 12)) continue;
              const pts = o1 === 0 && o2 === 0 ? [start, { x: e.x, z: e.z }] : [start, p1, p2, { x: e.x, z: e.z }];
              previews++;
              const res = g.pistes.preview(pts, PISTE_W);
              if (!res.valid) continue;
              const d = res.difficulty | 0;
              const generic = res.length / 900 + (res.cost || 0) / 60000 + (Math.abs(o1) + Math.abs(o2)) / 500 + e.w;
              const score = Math.abs(d - target) * 10 + (target === 0 && d > 0 ? 10 : 0) + generic;
              if (score < bestScore) { bestScore = score; best = { pts, res, d }; }
              if (generic < bestAnyScore) { bestAnyScore = generic; bestAny = { pts, res, d }; }
            }
          }
        }
      }
    }
    const pick = best || bestAny;
    if (!pick) return { kind: 'piste', ok: false, tipKey: 'tutorial.tip.noSpot', canManual: true };
    const { pts, res, d } = pick;
    if (d < target) {
      // the existing lifts do not reach steep enough ground: suggest a lift there first
      const lift = this._suggestLift('tbar', { slopeTarget: target >= 2 ? 0.42 : 0.3, lenPref: 320 }); // a lift line's mean slope: the piste's wall is steeper
      if (lift.ok && !lift.locked) {
        lift.tipKey = 'tutorial.tip.steeperLift';
        lift.tipParams = { color: t(`panel.diff.${DIFF_IDS[target]}`).toLowerCase() };
        return lift;
      }
    }
    const color = t(`panel.diff.${DIFF_IDS[d]}`).toLowerCase();
    const poly = res.polyline, n = res.n;
    const path = [];
    for (let i = 0; i < n; i += 2) path.push({ x: poly[i * 3], y: poly[i * 3 + 1], z: poly[i * 3 + 2] });
    if ((n - 1) % 2) path.push({ x: poly[(n - 1) * 3], y: poly[(n - 1) * 3 + 1], z: poly[(n - 1) * 3 + 2] });
    const first = path[0], last = path[path.length - 1];
    const affordable = g.economy?.canAfford ? g.economy.canAfford(res.cost) : true;
    const s = {
      kind: 'piste', ok: true, points: (res.points || pts).map((p) => ({ x: p.x, z: p.z })), width: PISTE_W,
      difficulty: d, cost: res.cost, affordable, canBuild: affordable, canManual: true,
      howKey: 'tutorial.how.piste', howParams: { color, len: dispM(res.length) },
      color: DIFF_HEX[d], path, ribbonWidth: PISTE_W,
      beacons: [{ x: first.x, z: first.z, r: 8, color: DIFF_HEX[d] }, { x: last.x, z: last.z, r: 8, color: GOOD }],
      labels: [{ x: first.x, z: first.z, text: t('tutorial.tag.pisteStart') }, { x: last.x, z: last.z, text: t('tutorial.tag.pisteEnd'), cls: 'ok' }],
    };
    if (d !== target) { s.tipKey = 'tutorial.tip.approx'; s.tipParams = { color: t(`panel.diff.${DIFF_IDS[target]}`).toLowerCase() }; }
    else if (!affordable) { s.tipKey = 'tutorial.tip.noMoney'; s.tipParams = { cost: fmtMoney(res.cost) }; }
    return s;
  }

  /** Building on a ring around the village that has the most network around it, facing the village. */
  _suggestBuilding(type) {
    const g = this.game, def = BUILDINGS[type];
    const homes = this._homes();
    if (!def || !homes.length || !g.buildings?.preview) return { kind: 'building', type, ok: false, tipKey: 'tutorial.tip.noSpot' };
    const lifts = this._liftRts();
    // prefer the village where the lifts start
    const near = (h) => lifts.reduce((n, l) => n + (Math.hypot(l.ax - h.x, l.az - h.z) < 160 ? 1 : 0), 0);
    const order = homes.map((h, i) => ({ h, k: near(h) * 2 - i * 0.5 })).sort((p, q) => q.k - p.k).map((o) => o.h);
    let best = null, bestScore = Infinity, locked = false;
    order.forEach((h, hi) => {
      for (const r of [30, 36, 44, 54]) {
        for (let ai = 0; ai < 24; ai++) {
          const ang = (ai / 24) * Math.PI * 2;
          const x = h.x + Math.cos(ang) * r, z = h.z + Math.sin(ang) * r;
          const rot = Math.atan2(h.x - x, h.z - z);
          const res = g.buildings.preview(type, x, z, rot);
          const isLocked = res.reason === 'stars';
          if (!res.valid && !isLocked) continue;
          // close to the door and to a lift bottom (where skiers pass)
          let dl = 200;
          for (const l of lifts) dl = Math.min(dl, Math.hypot(l.ax - x, l.az - z));
          const score = r + hi * 60 + Math.hypot(h.door.x - x, h.door.z - z) * 0.3 + Math.min(dl, 120) * 0.25;
          if (score < bestScore) { bestScore = score; best = { x, z, rot, res }; locked = isLocked; }
        }
      }
    });
    if (!best) return { kind: 'building', type, ok: false, tipKey: 'tutorial.tip.noSpot', canManual: true };
    const affordable = best.res.affordable !== false;
    const rad = Math.max(def.w, def.d) * 0.75;
    const s = {
      kind: 'building', type, ok: true, x: best.x, z: best.z, rot: best.rot, cost: best.res.cost, affordable, locked,
      canBuild: !locked && affordable, canManual: !locked,
      howKey: 'tutorial.how.building', color: GOOD, path: null,
      beacons: [{ x: best.x, z: best.z, r: rad, color: GOOD }],
      labels: [{ x: best.x, z: best.z, text: t(`ui.item.${type}`), cls: 'ok' }],
    };
    if (locked) { s.tipKey = 'tutorial.tip.locked'; s.tipParams = { n: def.stars || 1 }; }
    else if (!affordable) { s.tipKey = 'tutorial.tip.noMoney'; s.tipParams = { cost: fmtMoney(best.res.cost) }; }
    return s;
  }

  _suggestTime() {
    const h = this._homes()[0];
    return {
      kind: 'time', ok: true, howKey: 'tutorial.how.time', glow: '.hud .speed',
      beacons: h ? [{ x: h.door.x, z: h.door.z, r: 10, color: GOOD }] : [],
      labels: h ? [{ x: h.door.x, z: h.door.z, text: t('tutorial.tag.village'), cls: 'ok' }] : [],
      focus: h ? { x: h.x, z: h.z, dist: 260 } : null,
    };
  }

  _suggestSelect() {
    const g = this.game;
    let best = null, bl = -1;
    for (const p of g.state.pistes || []) {
      if (p.snowmaking) continue;
      const rt = g.pistes?.getRuntime?.(p.id);
      const len = rt ? rt.length || 0 : 0;
      if (len > bl) { bl = len; best = { p, rt }; }
    }
    if (!best) return { kind: 'select', ok: false, tipKey: 'tutorial.tip.noPiste' };
    const rt = best.rt;
    let focus = null;
    if (rt && rt.polyline && rt.n) {
      const i = (rt.n >> 1) * 3;
      focus = { x: rt.polyline[i], z: rt.polyline[i + 2], dist: Math.max(200, Math.min(700, (rt.length || 300) * 1.2)) };
    }
    return { kind: 'select', ok: true, id: best.p.id, howKey: 'tutorial.how.snow', focus };
  }

  // ------------------------------------------------------------------ show / clear
  /**
   * Computes the suggestion of `missionId`, shows it in the world and frames it.
   * @returns {object} the suggestion
   */
  show(missionId) {
    const s = this.suggest(missionId);
    this.clear();
    this.active = s;
    this.missionId = missionId;
    const g = this.game;
    if (s.kind === 'panel') {
      // nothing to draw: just open the panel (not kept as an active hint)
      this.active = null;
      this.missionId = null;
      if (g.ui?.openDock && ['station', 'finances', 'bank'].includes(s.panel)) g.ui.openDock(s.panel);
      else g.ui?.open?.(s.panel);
      return s;
    }
    if (s.kind === 'select' && s.ok) g.events.emit('select', { kind: 'piste', id: s.id });
    if (s.glow) this._glow(s.glow);
    if (s.path && s.path.length >= 2) this._layPath(s.path, s.color ?? ACCENT, s.ribbonWidth || 0);
    (s.beacons || []).slice(0, MAX_BEACONS).forEach((b, i) => {
      const bc = this._beacons[i];
      bc.g.visible = true;
      bc.g.position.set(b.x, this._h(b.x, b.z) + 0.4, b.z);
      bc.r = b.r; bc.h = 26;
      bc.col.material.color.setHex(b.color ?? ACCENT);
      bc.ring.material.color.setHex(b.color ?? ACCENT);
    });
    const root = g.ui?.root || g.uiRoot;
    for (const l of s.labels || []) {
      const el = document.createElement('div');
      el.className = `hint-tag${l.cls ? ` hint-${l.cls}` : ''}`;
      el.textContent = l.text;
      root?.append(el);
      this._labels.push({ el, x: l.x, y: this._h(l.x, l.z), z: l.z });
    }
    if (!this.group.parent) g.scene.add(this.group);
    this._frame(s);
    this.update(0);
    return s;
  }

  /** chevrons every CHEV_SPACING m along the path + translucent corridor */
  _layPath(path, color, width) {
    const chev = this._chev;
    chev.length = 0;
    let carry = CHEV_SPACING * 0.5, s = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
      if (L < 1e-3) continue;
      const yaw = Math.atan2(dx, dz);
      let d = carry;
      while (d <= L && chev.length < MAX_CHEV) {
        const f = d / L, x = a.x + dx * f, z = a.z + dz * f;
        chev.push({ x, y: this._h(x, z) + 1.4, z, yaw, s: s + d });
        d += CHEV_SPACING;
      }
      carry = d - L;
      s += L;
    }
    this.chev.count = chev.length;
    this._c.setHex(color);
    for (let i = 0; i < chev.length; i++) this.chev.setColorAt(i, this._c);
    if (this.chev.instanceColor) this.chev.instanceColor.needsUpdate = true;
    // corridor ribbon (resampled every ~4 m)
    if (width > 0) {
      const pts = [];
      for (let i = 0; i < path.length - 1; i++) {
        const a = path[i], b = path[i + 1];
        const L = Math.hypot(b.x - a.x, b.z - a.z), k = Math.max(1, Math.ceil(L / 4));
        for (let j = 0; j < k; j++) pts.push({ x: a.x + ((b.x - a.x) * j) / k, z: a.z + ((b.z - a.z) * j) / k });
      }
      pts.push(path[path.length - 1]);
      const pos = new Float32Array(pts.length * 6), idx = [];
      const hw = width / 2;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[Math.min(pts.length - 1, i + 1)], o = pts[Math.max(0, i - 1)];
        let tx = q.x - o.x, tz = q.z - o.z;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        const lx = p.x - tz * hw, lz = p.z + tx * hw, rx = p.x + tz * hw, rz = p.z - tx * hw;
        pos.set([lx, this._h(lx, lz) + 0.5, lz, rx, this._h(rx, rz) + 0.5, rz], i * 6);
        if (i > 0) { const k = (i - 1) * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setIndex(idx);
      this.ribbon.geometry.dispose();
      this.ribbon.geometry = geo;
      this.ribbonMat.color.setHex(color);
      this.ribbon.visible = true;
    }
  }

  _frame(s) {
    const cam = this.game.cameraCtl;
    if (!cam?.focus) return;
    if (s.focus) { cam.focus(s.focus.x, s.focus.z, s.focus.dist); return; }
    const pts = [];
    if (s.path) pts.push(...s.path);
    for (const b of s.beacons || []) pts.push(b);
    if (!pts.length) return;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
    const ext = Math.max(x1 - x0, z1 - z0);
    cam.focus((x0 + x1) / 2, (z0 + z1) / 2, Math.max(170, Math.min(cam.maxDistance * 0.8 || 1500, ext * 1.45 + 90)));
  }

  _glow(selector) {
    const root = this.game.ui?.root;
    const node = root?.querySelector(selector);
    if (!node) return;
    node.classList.remove('obj-glow');
    void node.offsetWidth;
    node.classList.add('obj-glow');
    clearTimeout(this._glowT);
    this._glowNode = node;
    this._glowT = setTimeout(() => node.classList.remove('obj-glow'), 7000);
  }

  /** removes every visual (and the suggestion) */
  clear() {
    this.active = null;
    this.missionId = null;
    this.chev.count = 0;
    this._chev.length = 0;
    this.ribbon.visible = false;
    for (const b of this._beacons) b.g.visible = false;
    for (const l of this._labels) l.el.remove();
    this._labels.length = 0;
    if (this._glowNode) { this._glowNode.classList.remove('obj-glow'); this._glowNode = null; clearTimeout(this._glowT); }
    if (this.group.parent) this.group.parent.remove(this.group);
  }

  /**
   * Builds the active suggestion in one click (lift / piste / building). Returns the new id or null.
   * @returns {number|null}
   */
  build() {
    const s = this.active, g = this.game;
    if (!s || !s.ok || !s.canBuild) return null;
    let id = null;
    if (s.kind === 'lift') id = g.lifts.create(s.type, s.a, s.b);
    else if (s.kind === 'upgrade') id = g.lifts.upgrade(s.id, s.type) ? s.id : null;
    else if (s.kind === 'piste') id = g.pistes.create(s.points, s.width);
    else if (s.kind === 'building') id = g.buildings.create(s.type, s.x, s.z, s.rot);
    if (id != null) this.clear();
    return id;
  }

  /** activates the matching tool (the ghost stays visible as a guide) */
  manual() {
    const s = this.active, tools = this.game.tools;
    if (!s || !tools) return;
    if (s.kind === 'lift' || s.kind === 'upgrade') tools.activate('lift', { type: s.type || 'tbar' });
    else if (s.kind === 'piste') tools.activate('piste');
    else if (s.kind === 'building') tools.activate('building', { type: s.type });
  }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    if (!this.active) return;
    this.time += dt;
    const g = this.game, T = this.time;
    const camDist = g.cameraCtl?.distance || 300;
    const k = Math.max(0.9, Math.min(4, camDist / 140));
    // chevrons: a wave travelling along the path (uphill for lifts, downhill for pistes)
    const chev = this._chev;
    if (chev.length) {
      const m = this._m4, q = this._q, p = this._p, sc = this._s;
      for (let i = 0; i < chev.length; i++) {
        const c = chev[i];
        const w = 0.5 + 0.5 * Math.sin(T * 4.2 - c.s * 0.06);
        const f = k * (0.75 + 0.55 * w * w);
        q.setFromAxisAngle(_up, c.yaw);
        p.set(c.x, c.y + 0.3 * k, c.z);
        sc.set(f, f, f);
        m.compose(p, q, sc);
        this.chev.setMatrixAt(i, m);
      }
      this.chev.instanceMatrix.needsUpdate = true;
    }
    if (this.ribbon.visible) this.ribbonMat.opacity = 0.2 + 0.12 * (0.5 + 0.5 * Math.sin(T * 3));
    for (const b of this._beacons) {
      if (!b.g.visible) continue;
      const pulse = 0.5 + 0.5 * Math.sin(T * 3.4 + b.phase);
      const r = b.r * (0.85 + 0.3 * pulse);
      b.ring.scale.set(r, 1, r);
      b.ring.material.opacity = 0.55 + 0.4 * (1 - pulse);
      const cr = Math.max(1.2, 0.9 * k);
      b.col.scale.set(cr, b.h * Math.max(1, k * 0.8), cr);
      b.col.material.opacity = 0.18 + 0.14 * pulse;
    }
    // labels
    if (this._labels.length) {
      const cam = g.camera, dom = g.renderer?.domElement;
      const W = dom?.clientWidth || window.innerWidth, H = dom?.clientHeight || window.innerHeight;
      const v = this._v;
      for (const l of this._labels) {
        v.set(l.x, l.y + 10 + 8 * k, l.z).project(cam);
        if (v.z > 1 || v.z < -1) { l.el.style.display = 'none'; continue; }
        l.el.style.display = '';
        l.el.style.transform = `translate(${Math.round(uiPx((v.x * 0.5 + 0.5) * W))}px, ${Math.round(uiPx((-v.y * 0.5 + 0.5) * H))}px) translate(-50%, -100%)`;   // #ui px (GUI scale)
      }
    }
  }

  dispose() {
    this.clear();
    for (const geo of this._geos) geo.dispose();
    this.ribbon.geometry.dispose();
    this.chevMat.dispose();
    this.ribbonMat.dispose();
    for (const b of this._beacons) { b.col.material.dispose(); b.ring.material.dispose(); }
    this.chev.dispose?.();
  }
}
