// Peakside — ski patrol (owner: sim agent). Contract: docs/ARCHITECTURE.md "Ski patrol".
//
// Patrol bases (BUILDINGS.patrolPost and the main patrol station, BUILDINGS.patrolCenter) keep 1-4 patrollers
// (staffOf). When a skier is injured (src/sim/skiers.js injure()), the nearest free patroller rides to the casualty
// along the pistes (fast downhill, slower uphill by snowmobile), short snowmobile links between pistes and open lifts
// (never with a casualty), gives first aid, tows the casualty on a sled to a care building and rides back to the base.
// Care: the main patrol station first; a welcome center (home: few beds, slower) when no station is reachable or they
// are all full; a full building keeps a queue. Casualties no base can reach limp down alone (skiers.js), which makes
// bystanders complain. Patrollers also fetch lost skiers (skiers.js loseSkier) and drive them to a welcome center.
//
// Runtime only (patrollers, casualties and beds are not saved): only state.stats.today.patrol persists.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUILDINGS, PATROL, TRAVEL, staffOf } from '../config/balance.js';
import { buildSkierGeometry, SKIER_STATE } from './skiers.js';
import { t } from '../core/i18n.js';

const INF = 1e12;
const P_IDLE = 0, P_OUT = 1, P_AID = 2, P_TOW = 3, P_HAND = 4, P_BACK = 5, P_FIND = 6, P_ESCORT = 7;
const STATE_KEYS = ['idle', 'toCasualty', 'firstAid', 'towing', 'handOver', 'back', 'toLost', 'escort'];
const isMoving = (p) => p.state === P_OUT || p.state === P_TOW || p.state === P_BACK || p.state === P_FIND || p.state === P_ESCORT;
const DISPATCH_PERIOD = 0.5;   // s-sim
const CAP = 96;                // drawn patrollers + towed casualties
const SCALE = 2.0;             // same oversize as the skiers
const SLED_BACK = 2.2;         // m from the patroller to the sled centre
const SLED_BACK_MOTOR = 4.4;   // ... when it is towed by the snowmobile
const SEAT_Y = 0.72, SEAT_Z = -0.25;   // snowmobile seat point (model units, x SCALE)
const JACKET = new THREE.Color('#d8322f');

const _pos = { x: 0, y: 0, z: 0, yaw: 0 };
const _dir = { x: 0, y: 0, z: 0 };
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();

/**
 * A lift top station within PATROL.LIFT_TOP_R of (x, z)? Patrol bases there get PATROL.LIFT_TOP_SPEED (also used by the
 * build tool tooltip). @returns {number} the lift id, or 0
 */
export function liftTopNear(game, x, z) {
  const R2 = PATROL.LIFT_TOP_R * PATROL.LIFT_TOP_R;
  for (const l of game.state.lifts || []) {
    const rt = game.lifts?.getRuntime?.(l.id);
    if (!rt || rt.bx === undefined) continue;
    const dx = rt.bx - x, dz = rt.bz - z;
    if (dx * dx + dz * dz <= R2) return l.id;
  }
  return 0;
}

/** binary min-heap of (key, value) pairs, reused between runs */
class Heap {
  constructor() { this.k = []; this.v = []; }
  clear() { this.k.length = 0; this.v.length = 0; }
  get size() { return this.k.length; }
  push(key, val) {
    const K = this.k, V = this.v;
    let i = K.length;
    K.push(key); V.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (K[p] <= key) break;
      K[i] = K[p]; V[i] = V[p]; i = p;
    }
    K[i] = key; V[i] = val;
  }
  pop() {
    const K = this.k, V = this.v;
    const top = V[0];
    const lk = K.pop(), lv = V.pop();
    const n = K.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && K[c + 1] < K[c]) c++;
        if (K[c] >= lk) break;
        K[i] = K[c]; V[i] = V[c]; i = c;
      }
      K[i] = lk; V[i] = lv;
    }
    return top;
  }
}

export class PatrolSystem {
  constructor(game) {
    this.game = game;
    /** bid -> {bid, node, k (speed factor), fwd, rev, missions, patrollers: []} (open patrol bases: posts + main stations) */
    this.posts = new Map();
    /** bid -> {bid, node, rev, main, beds, healMin, used, queue: [], healed} (patrol centers + welcome centers) */
    this.cares = new Map();
    this.patrollers = [];
    this.nextId = 1;
    this._dirty = true;
    this._dispatchT = 0;
    this._heap = new Heap();
    this._offs = [];
    // patrol network (piste arcs both ways, walk / snowmobile links, open lifts), rebuilt when the graph changes
    this._net = null;
    this._coverVer = 0;
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    const g = this.game, ev = g.events;
    this._offs.push(
      ev.on('network:rebuilt', () => { this._dirty = true; }),
      ev.on('buildings:changed', () => { this._dirty = true; }),
      ev.on('day:start', () => { this._resetDay(); this._planLost(); }),
      ev.on('day:end', () => this._resetDay()),
    );
    this._initMeshes();
  }

  rebuildFromState() { this._resetDay(); this._dirty = true; }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    for (const m of [this.meshBody, this.meshSled, this.meshSeat, this.meshMotor]) {
      if (!m) continue;
      m.removeFromParent(); m.geometry.dispose(); m.dispose?.();
    }
    this._mat?.dispose(); this._sledMat?.dispose();
    this.meshBody = this.meshSled = this.meshSeat = this.meshMotor = null;
    this._motorMat?.dispose();
  }

  /** day start / end: every patroller back at its post, beds and queues emptied (the skiers are gone) */
  _resetDay() {
    for (const p of this.patrollers) { p.casualty = null; this._setIdle(p); }
    this.patrollers = this.patrollers.filter((p) => !p.orphan);
    for (const c of this.cares.values()) { c.used = 0; c.queue.length = 0; c.healed = 0; }
    for (const s of this.posts.values()) s.missions = 0;
    for (const p of this.patrollers) p.missions = 0;
  }

  // ------------------------------------------------------------------ queries (UI)
  /** info panel: {post: {liftTop, patrollers, busy, missions, reachable} | null, care: {beds, used, queue, healed, healMin, main} | null} | null */
  buildingInfo(bid) {
    this._sync();
    // a building can be both: the main patrol station has patrollers and beds
    const s = this.posts.get(bid), c = this.cares.get(bid);
    if (!s && !c) return null;
    return {
      post: s ? { liftTop: s.k > 1, patrollers: s.patrollers.length, busy: s.patrollers.filter((p) => p.state !== P_IDLE).length, missions: s.missions, reachable: s.fwd != null } : null,
      care: c ? { beds: c.beds, used: c.used, queue: c.queue.length, healed: c.healed, healMin: c.healMin, main: c.main } : null,
    };
  }

  /** ray pick (select tool): nearest patroller to the ray, same tolerance as the skiers. {id, distance} | null */
  pick(raycaster) {
    const o = raycaster.ray.origin, d = raycaster.ray.direction;
    let best = null, bs = 1;
    for (const p of this.patrollers) {
      if (p.dead) continue;
      const px = p.x - o.x, py = p.y + 1.8 - o.y, pz = p.z - o.z;
      const tt = px * d.x + py * d.y + pz * d.z;
      if (tt < 0) continue;
      const cx = px - d.x * tt, cy = py - d.y * tt, cz = pz - d.z * tt;
      const sc = Math.sqrt(cx * cx + cy * cy + cz * cz) / Math.max(2.4, tt * 0.015);
      if (sc < bs) { bs = sc; best = { id: p.id, distance: tt }; }
    }
    return best;
  }

  /**
   * Info panel view of one patroller, or null when gone:
   * {id, name, post, task (key suffix), casualtyId, casualtyName, care, etaS, missions, ride ('ski'|'motor'|'lift'|'foot'), x, y, z}
   */
  patrollerInfo(id) {
    const p = this.patrollers.find((q) => q.id === id && !q.dead);
    if (!p) return null;
    const a = p.casualty;
    const moving = isMoving(p);
    let eta = 0;
    if (moving) {
      for (let i = p.li; i < p.legs.length; i++) { const l = p.legs[i]; eta += (l.len - (i === p.li ? p.lu : 0)) / ((l.v || 1) * (p.k || 1)); }
    }
    return {
      id: p.id, name: p.name, post: p.post, task: STATE_KEYS[p.state],
      casualtyId: a && a.active ? a.id : -1, casualtyName: a && a.active ? a.name : '',
      care: p.state === P_TOW || p.state === P_HAND ? p.care : 0, etaS: eta, missions: p.missions | 0,
      ride: p.lift ? 'lift' : !moving ? 'foot' : p.motor ? 'motor' : 'ski',
      x: p.x, y: p.y, z: p.z,
    };
  }

  /** counts for the station panel: {posts, patrollers, busy, injured (waiting now)} */
  summary() {
    this._sync();
    let n = 0, busy = 0;
    for (const s of this.posts.values()) { n += s.patrollers.length; busy += s.patrollers.filter((p) => p.state !== P_IDLE).length; }
    return { posts: this.posts.size, patrollers: n, busy, injured: this.game.skiers.injured.length };
  }

  /**
   * Response time (s-sim) of the fastest post to the point at arc distance s of piste pid, or Infinity.
   * Cheap enough for the coverage overlay (one call per ribbon segment, after a network change).
   */
  responseTime(pid, s) {
    this._sync();
    const att = this._attach(pid, s);
    if (!att) return Infinity;
    let best = INF;
    for (const post of this.posts.values()) {
      if (!post.fwd) continue;
      const r = this._reachFrom(post.fwd, att, s);
      if (r.t / post.k < best) best = r.t / post.k;
    }
    return best >= INF / 2 ? Infinity : best;
  }

  /** bumps when posts or the network change (the coverage overlay repaints) */
  get coverVersion() { this._sync(); return this._coverVer; }

  // ------------------------------------------------------------------ network
  _speeds() {
    const k = TRAVEL.SKI_SPEED_SCALE;
    return { vd: PATROL.SPEED_DOWN * k, vu: PATROL.SPEED_UP * k, vf: PATROL.SPEED_FLAT * k };
  }

  _buildNet() {
    const gr = this.game.graph;
    gr.outgoing(0); // flush a pending rebuild
    const N = gr.nodes.length;
    const { vd, vu, vf } = this._speeds();
    const net = { N, from: [], to: [], time: [], pid: [], sa: [], sb: [], lift: [], ldown: [], out: [], inn: [], byPiste: new Map() };
    for (let i = 0; i < N; i++) { net.out.push([]); net.inn.push([]); }
    const add = (a, b, t, pid, sa, sb, lift = 0, ldown = false) => {
      const id = net.from.length;
      net.from.push(a); net.to.push(b); net.time.push(t); net.pid.push(pid); net.sa.push(sa); net.sb.push(sb);
      net.lift.push(lift); net.ldown.push(ldown);
      net.out[a].push(id); net.inn[b].push(id);
    };
    for (const e of gr.edges) {
      if (e.kind === 'piste') {
        add(e.from, e.to, e.len / vd, e.pisteId, e.s0, e.s1);   // pistes run top -> bottom: from -> to is downhill
        add(e.to, e.from, e.len / vu, e.pisteId, e.s1, e.s0);
        let L = net.byPiste.get(e.pisteId);
        if (!L) net.byPiste.set(e.pisteId, L = []);
        L.push({ from: e.from, to: e.to, s0: e.s0, s1: e.s1 });
      } else if (e.kind === 'walk') add(e.from, e.to, e.len / vf, 0, 0, 0);
      // open lifts, like the skiers (up; down only on lifts that carry skiers down), no queue: staff board first.
      // Never while towing a casualty (the care searches skip lift arcs).
      else if ((e.kind === 'lift' || e.kind === 'down') && e.served !== false && e.liftId) {
        add(e.from, e.to, PATROL.LIFT_BOARD + (e.ride || 0), 0, 0, 0, e.liftId, e.kind === 'down');
      }
    }
    // patrol-only snowmobile links: any two live network points closer than PATROL.LINK_R (reach pistes, posts and
    // care buildings the skiers' walk links do not join). Sweep on x, both ways.
    const R = PATROL.LINK_R, ids = [];
    for (let i = 0; i < N; i++) if (!gr.nodes[i].dead) ids.push(i);
    ids.sort((a, b) => gr.nodes[a].x - gr.nodes[b].x);
    for (let i = 0; i < ids.length; i++) {
      const A = gr.nodes[ids[i]];
      for (let j = i + 1; j < ids.length; j++) {
        const B = gr.nodes[ids[j]];
        const dx = B.x - A.x;
        if (dx > R) break;
        const d = Math.hypot(dx, B.z - A.z);
        if (d > R || d < 0.5) continue;
        add(ids[i], ids[j], d / vf, 0, 0, 0);
        add(ids[j], ids[i], d / vf, 0, 0, 0);
      }
    }
    this._net = net;
  }

  /** Dijkstra from `sources` ([node, ...]): forward = time FROM them, reverse = time TO them. via = arc used. */
  _dijkstra(sources, reverse, noLift = false) {
    const net = this._net, N = net.N, H = this._heap;
    const dist = new Float64Array(N).fill(INF), via = new Int32Array(N).fill(-1);
    H.clear();
    for (const s of sources) if (s >= 0 && s < N) { dist[s] = 0; H.push(0, s); }
    while (H.size) {
      const d0 = H.k[0], u = H.pop();
      if (d0 > dist[u]) continue;
      const arcs = reverse ? net.inn[u] : net.out[u];
      for (const ai of arcs) {
        if (noLift && net.lift[ai]) continue;
        const v = reverse ? net.from[ai] : net.to[ai];
        const d = d0 + net.time[ai];
        if (d < dist[v]) { dist[v] = d; via[v] = ai; H.push(d, v); }
      }
    }
    return { dist, via };
  }

  _nodeOfBuilding(b) {
    const gr = this.game.graph;
    const n = gr.buildingNode(b.id);
    if (n >= 0) return n;
    for (const h of gr.homeNodes || []) if (gr.nodes[h] && gr.nodes[h].ref === b.id) return h;
    return -1;
  }

  /** (re)build the network, posts and care buildings after a graph / building change */
  _sync() {
    if (!this._dirty) return;
    this._dirty = false;
    this._buildNet();
    const st = this.game.state;
    const seenP = new Set(), seenC = new Set();
    for (const b of st.buildings) {
      const def = BUILDINGS[b.type];
      if (!def) continue;
      if (def.patrollers && b.open !== false) {   // patrol post, and the main patrol station (it has its own team)
        seenP.add(b.id);
        let s = this.posts.get(b.id);
        if (!s) this.posts.set(b.id, s = { bid: b.id, node: -1, fwd: null, rev: null, missions: 0, patrollers: [] });
        s.node = this._nodeOfBuilding(b);
        s.k = liftTopNear(this.game, b.x, b.z) ? PATROL.LIFT_TOP_SPEED : 1;   // base next to a lift top
        s.fwd = s.node >= 0 ? this._dijkstra([s.node], false) : null;
        s.rev = s.node >= 0 ? this._dijkstra([s.node], true) : null;
        const want = staffOf(b);
        s.patrollers = s.patrollers.filter((p) => !p.orphan);
        while (s.patrollers.length < want) {
          const p = this._newPatroller(s);
          s.patrollers.push(p); this.patrollers.push(p);
        }
        for (const p of s.patrollers) p.k = s.k;
        // fewer patrollers asked: idle ones leave first, busy ones finish their mission then leave
        while (s.patrollers.length > want) {
          let k = s.patrollers.findIndex((p) => p.state === P_IDLE);
          if (k < 0) k = s.patrollers.length - 1;
          const p = s.patrollers[k];
          s.patrollers.splice(k, 1);
          p.orphan = true;
          if (p.state === P_IDLE) p.dead = true;
        }
      }
      if (def.careBeds && b.open !== false) {
        seenC.add(b.id);
        let c = this.cares.get(b.id);
        if (!c) this.cares.set(b.id, c = { bid: b.id, node: -1, rev: null, main: b.type !== 'home', beds: def.careBeds, healMin: def.healMin, used: 0, queue: [], healed: 0 });
        c.node = this._nodeOfBuilding(b);
        c.rev = c.node >= 0 ? this._dijkstra([c.node], true, true) : null;   // towing: no lifts
      }
    }
    // closed / demolished posts: their patrollers finish their mission, then disappear
    for (const [bid, s] of this.posts) {
      if (seenP.has(bid)) continue;
      for (const p of s.patrollers) { p.orphan = true; if (p.state === P_IDLE) p.dead = true; }
      this.posts.delete(bid);
    }
    for (const bid of [...this.cares.keys()]) if (!seenC.has(bid)) this.cares.delete(bid);
    this.patrollers = this.patrollers.filter((p) => !p.dead);
    // re-plan everybody on the way: node / arc indices changed
    for (const p of this.patrollers) if (p.state === P_OUT || p.state === P_TOW || p.state === P_BACK) this._replan(p);
    for (const p of this.patrollers) if (p.state === P_FIND || p.state === P_ESCORT) this._straightToEnd(p);
    this._coverVer++;
    this.game.events.emit('patrol:changed');
  }

  _newPatroller(post) {
    const names = t('skier.names').split('|').filter(Boolean);
    const p = {
      id: this.nextId++, post: post.bid, name: names.length ? names[(this.game.rng() * names.length) | 0] : '', missions: 0, state: P_IDLE, orphan: false, dead: false,
      x: 0, y: 0, z: 0, yaw: 0, kneel: 0, motor: false, lift: 0, legs: [], li: 0, lu: 0, ex: 0, ez: 0,
      casualty: null, att: null, care: 0, timer: 0, k: 1,
    };
    this._setIdle(p);
    return p;
  }

  /** piste segment (graph piste edge) holding arc distance s of piste pid */
  _attach(pid, s) {
    const L = this._net && this._net.byPiste.get(pid);
    if (!L || !L.length) return null;
    let best = null, bd = Infinity;
    for (const e of L) {
      const d = s < e.s0 ? e.s0 - s : s > e.s1 ? s - e.s1 : 0;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  /** fastest way from a post (forward Dijkstra) to point s of an attached segment: {t, node, sa} */
  _reachFrom(fwd, att, s) {
    const { vd, vu } = this._speeds();
    const a = fwd.dist[att.from] + Math.max(0, s - att.s0) / vd;   // from the top of the segment, downhill
    const b = fwd.dist[att.to] + Math.max(0, att.s1 - s) / vu;     // from its bottom, uphill
    return a <= b ? { t: a, node: att.from, sa: att.s0 } : { t: b, node: att.to, sa: att.s1 };
  }

  /** fastest way from point s of an attached segment to a care building (reverse Dijkstra): {t, node, sb} */
  _reachTo(rev, att, s) {
    const { vd, vu } = this._speeds();
    const a = Math.max(0, att.s1 - s) / vd + rev.dist[att.to];
    const b = Math.max(0, s - att.s0) / vu + rev.dist[att.from];
    return a <= b ? { t: a, node: att.to, sb: att.s1 } : { t: b, node: att.from, sb: att.s0 };
  }

  // ------------------------------------------------------------------ legs (paths)
  _arcLeg(ai) {
    const net = this._net, nodes = this.game.graph.nodes;
    const pid = net.pid[ai];
    const { vd, vu, vf } = this._speeds();
    if (net.lift[ai]) {
      const rt = this.game.lifts?.getRuntime?.(net.lift[ai]);
      const len = rt ? rt.length : 1;
      return { pid: 0, lift: net.lift[ai], down: net.ldown[ai], len, v: len / Math.max(1, net.time[ai] - PATROL.LIFT_BOARD) };
    }
    if (pid) {
      const sa = net.sa[ai], sb = net.sb[ai];
      return { pid, sa, sb, len: Math.abs(sb - sa), v: sb > sa ? vd : vu, up: sb < sa };
    }
    const a = nodes[net.from[ai]], b = nodes[net.to[ai]];
    return { pid: 0, x0: a.x, z0: a.z, x1: b.x, z1: b.z, len: Math.hypot(b.x - a.x, b.z - a.z), v: vf };
  }

  _pisteLeg(pid, sa, sb) {
    const { vd, vu } = this._speeds();
    return { pid, sa, sb, len: Math.abs(sb - sa), v: sb > sa ? vd : vu, up: sb < sa };
  }

  _walkLeg(x0, z0, x1, z1) {
    return { pid: 0, x0, z0, x1, z1, len: Math.hypot(x1 - x0, z1 - z0), v: this._speeds().vf };
  }

  /** legs from the Dijkstra source to `target` (forward result) */
  _pathFwd(res, target) {
    const out = [];
    const net = this._net;
    let n = target, guard = 0;
    while (res.via[n] >= 0 && guard++ < 100000) { const ai = res.via[n]; out.push(this._arcLeg(ai)); n = net.from[ai]; }
    return out.reverse();
  }

  /** legs from `start` to the Dijkstra source (reverse result) */
  _pathRev(res, start) {
    const out = [];
    const net = this._net;
    let n = start, guard = 0;
    while (res.via[n] >= 0 && guard++ < 100000) { const ai = res.via[n]; out.push(this._arcLeg(ai)); n = net.to[ai]; }
    return out;
  }

  _setPath(p, legs, ex, ez) {
    p.legs = legs.filter((l) => l.len > 0.01); p.li = 0; p.lu = 0; p.ex = ex; p.ez = ez;
  }

  /** after a network change: whatever was left of the way becomes a straight line to the same end point */
  _straightToEnd(p) {
    this._setPath(p, [this._walkLeg(p.x, p.z, p.ex, p.ez)], p.ex, p.ez);
  }

  /** after a network change: find the way again from the nearest network point (straight line if there is none) */
  _replan(p) {
    if (p.state === P_BACK) { this._planBack(p); return; }
    const gr = this.game.graph;
    const n = gr.nearestNode(p.x, p.z, 40);
    const a = p.casualty;
    if (n < 0 || !a) { this._straightToEnd(p); return; }
    const nd = gr.nodes[n];
    const lead = this._walkLeg(p.x, p.z, nd.x, nd.z);
    if (p.state === P_OUT) {
      const att = this._attach(a.injPiste, a.injS);
      if (!att) { this._straightToEnd(p); return; }
      const fwd = this._dijkstra([n], false);
      const r = this._reachFrom(fwd, att, a.injS);
      if (r.t >= INF / 2) { this._straightToEnd(p); return; }
      this._setPath(p, [lead, ...this._pathFwd(fwd, r.node), this._pisteLeg(a.injPiste, r.sa, a.injS)], a.x, a.z);
      p.att = att;
      return;
    }
    // towing: the care building that is now the best from here
    let best = null, bk = INF;
    for (const c of this.cares.values()) {
      if (!c.rev || c.rev.dist[n] >= INF / 2) continue;
      const tier = c.used < c.beds ? (c.main ? 0 : 1) : 2;
      const k = tier * 1e6 + c.rev.dist[n];
      if (k < bk) { bk = k; best = c; }
    }
    if (!best) { this._straightToEnd(p); return; }
    this._toCareDoor(p, [lead, ...this._pathRev(best.rev, n)], best);
  }

  /** end a towing path at the door of care building c (welcome center or main patrol station only) */
  _toCareDoor(p, legs, c) {
    const d = this.game.buildings.doorPosition(c.bid, {}) || this.game.graph.nodes[c.node];
    this._pathToDoor(p, legs, d);
    p.care = c.bid;
  }

  /** legs, then a last straight bit from where they end to the door d */
  _pathToDoor(p, legs, d) {
    const last = legs.length ? this._legEnd(legs[legs.length - 1]) : { x: p.x, z: p.z };
    legs.push(this._walkLeg(last.x, last.z, d.x, d.z));
    this._setPath(p, legs, d.x, d.z);
  }

  /** nearest care building as the crow flies: {c, d (door)} | null (fallback when nothing is reachable by the network) */
  _nearestCareDoor(x, z) {
    let best = null, bd = Infinity;
    for (const c of this.cares.values()) {
      const d = this.game.buildings.doorPosition(c.bid, {});
      if (!d) continue;
      const dd = Math.hypot(d.x - x, d.z - z);
      if (dd < bd) { bd = dd; best = { c, d }; }
    }
    return best;
  }

  /** end point of a leg */
  _legEnd(l) {
    if (!l.pid && !l.lift) return { x: l.x1, z: l.z1 };
    this._legPos(l, l.len);
    return { x: _pos.x, z: _pos.z };
  }

  /** go back the way we came (same pistes, reversed) */
  _retrace(p) {
    if (p.legs.some((l) => l.lift)) { this._planBack(p); return; }   // a lift cannot be ridden backwards
    const out = [];
    const cur = p.legs[p.li];
    if (cur && p.lu > 0.01) out.push(this._reverseLeg(cur, p.lu));
    for (let i = Math.min(p.li, p.legs.length) - 1; i >= 0; i--) out.push(this._reverseLeg(p.legs[i], p.legs[i].len));
    const post = this._postDoor(p);
    this._setPath(p, out, post.x, post.z);
  }

  _reverseLeg(l, upto) {
    if (l.pid) {
      const dir = l.sb > l.sa ? 1 : -1;
      return this._pisteLeg(l.pid, l.sa + dir * upto, l.sa);
    }
    const f = l.len > 0 ? upto / l.len : 0;
    return this._walkLeg(l.x0 + (l.x1 - l.x0) * f, l.z0 + (l.z1 - l.z0) * f, l.x0, l.z0);
  }

  _postDoor(p) {
    const out = { x: p.x, z: p.z };
    const b = this.game.buildings.doorPosition(p.post, {});
    if (b) { out.x = b.x; out.z = b.z; }
    return out;
  }

  _setIdle(p) {
    p.state = P_IDLE; p.legs = []; p.li = 0; p.lu = 0; p.kneel = 0; p.motor = false; p.lift = 0; p.casualty = null;
    const d = this.game.buildings?.doorPosition?.(p.post, {});
    if (d) {
      const k = (p.id % 3) - 1;
      p.x = d.x + k * 1.8; p.z = d.z + 1.2; p.y = this.game.terrain.heightAt(p.x, p.z);
    }
  }

  // ------------------------------------------------------------------ update
  update(dt, simDt) {
    if (simDt > 0) {
      this._sync();
      this._dispatchT -= simDt;
      if (this._dispatchT <= 0) { this._dispatchT = DISPATCH_PERIOD; this._dispatch(); }
      const sdt = Math.min(simDt, 0.5);
      let left = simDt;
      while (left > 1e-6) { // big time steps (fast forward) in slices so patrollers don't skip states
        const d = Math.min(left, sdt);
        for (const p of this.patrollers) this._step(p, d);
        left -= d;
      }
      if (this.patrollers.some((p) => p.dead)) this.patrollers = this.patrollers.filter((p) => !p.dead);
    }
    this._updateMeshes();
  }

  _dispatch() {
    this._dispatchInjured();
    this._dispatchLost();
  }

  _dispatchInjured() {
    const sk = this.game.skiers;
    const L = sk.injured;
    if (!L.length) return;
    const list = L.slice().sort((a, b) => b.injT - a.injT); // oldest casualty first
    for (const a of list) {
      if (a.rescuer >= 0) continue;
      const att = this._attach(a.injPiste, a.injS);
      if (!att) { this._setUnreachable(a); continue; }
      const best = this._freePatroller((post) => this._reachFrom(post.fwd, att, a.injS).t);
      if (best.any) a.reach = 1; else this._setUnreachable(a);
      if (!best.p) continue;
      const { post, p, t: bt } = best;
      const r = this._reachFrom(post.fwd, att, a.injS);
      const legs = this._pathFwd(post.fwd, r.node);
      legs.push(this._pisteLeg(a.injPiste, r.sa, a.injS));
      this._setPath(p, legs, a.x, a.z);
      p.state = P_OUT; p.casualty = a; p.att = att;
      sk.assignRescuer(a, p.id);
      post.missions++; p.missions++;
      this.game.events.emit('patrol:dispatch', { patrollerId: p.id, skierId: a.id, eta: bt });
      this.game.events.emit('sfx', { name: 'whistle' });
    }
  }

  /**
   * The free patroller who gets there first: timeOf(post) = travel time (s) from that base at normal speed, >= INF/2
   * when it cannot. @returns {{post, p, t, any}} p null when nobody free can; any: some base can reach (busy or not)
   */
  _freePatroller(timeOf) {
    const out = { post: null, p: null, t: INF, any: false };
    for (const post of this.posts.values()) {
      if (!post.fwd) continue;
      const tt = timeOf(post);
      if (!(tt < INF / 2)) continue;
      out.any = true;
      const p = post.patrollers.find((q) => q.state === P_IDLE && !q.orphan);
      if (p && tt / post.k < out.t) { out.t = tt / post.k; out.post = post; out.p = p; }
    }
    return out;
  }

  // ------------------------------------------------------------------ lost skiers
  /** day start: 0-2 skiers will get lost off-piste this afternoon (only once the patrol is unlocked) */
  _planLost() {
    const g = this.game;
    this._lostAt = [];
    if (g.skiers?.patrolUnlocked?.() === false) return;
    const rng = g.rng;
    let n = rng() < PATROL.LOST_CHANCE ? 1 : 0;
    if (n && rng() < PATROL.LOST_CHANCE * 0.5) n++;
    for (let i = 0; i < n; i++) this._lostAt.push(PATROL.LOST_FROM_MIN + rng() * (PATROL.LOST_TO_MIN - PATROL.LOST_FROM_MIN));
    this._lostAt.sort((x, y) => y - x);   // pop() gives the earliest
  }

  /** a skier waiting lost (stuckMode 4, or walking back alone: 3) gets the nearest free patroller */
  _dispatchLost() {
    const g = this.game, sk = g.skiers, gr = g.graph;
    const L = this._lostAt;
    if (L && L.length && (g.state.time?.minutes || 0) >= L[L.length - 1]) { L.pop(); sk.loseSkier(); }
    for (const a of sk.agents) {
      if (!a.active || a.state !== SKIER_STATE.STUCK || a.rescuer >= 0 || (a.stuckMode !== 4 && a.stuckMode !== 3)) continue;
      // lost off a piste: along that piste to the point he left it, then across the snow; else from the nearest node
      const att = a.injPiste ? this._attach(a.injPiste, a.injS) : null;
      const n = att ? -1 : gr.nearestNode(a.x, a.z);
      if (!att && n < 0) continue;
      const best = this._freePatroller((post) => (att ? this._reachFrom(post.fwd, att, a.injS).t : n < post.fwd.dist.length ? post.fwd.dist[n] : INF));
      if (!best.p) continue;
      const { post, p, t: bt } = best;
      let legs;
      if (att) {
        const r = this._reachFrom(post.fwd, att, a.injS);
        const ex = this._pisteAt(a.injPiste, a.injS);
        legs = [...this._pathFwd(post.fwd, r.node), this._pisteLeg(a.injPiste, r.sa, a.injS), this._walkLeg(ex.x, ex.z, a.x, a.z)];
      } else {
        const nd = gr.nodes[n];
        legs = [...this._pathFwd(post.fwd, n), this._walkLeg(nd.x, nd.z, a.x, a.z)];
      }
      this._setPath(p, legs, a.x, a.z);
      p.state = P_FIND; p.casualty = a;
      a.rescuer = p.id; a.stuckMode = 4;   // stays where he is: help is coming
      post.missions++; p.missions++;
      g.events.emit('patrol:dispatch', { patrollerId: p.id, skierId: a.id, eta: bt });
      g.events.emit('sfx', { name: 'whistle' });
    }
  }

  /** centre-line point of piste pid at arc distance s */
  _pisteAt(pid, s) {
    const o = { x: 0, y: 0, z: 0 };
    if (!this.game.pistes.sampleAt(pid, s, o, _dir)) return { x: 0, z: 0 };
    return o;
  }

  /** from the lost skier to the door of the nearest welcome center, on the snowmobile (no lifts) */
  _planEscort(p) {
    const gr = this.game.graph, a = p.casualty;
    const att = a && a.injPiste ? this._attach(a.injPiste, a.injS) : null;
    const n = att ? -1 : gr.nearestNode(p.x, p.z);
    let best = null, bt = INF;
    for (const c of this.cares.values()) {
      if (c.main || !c.rev) continue;   // welcome centers only
      let tt;
      if (att) tt = this._reachTo(c.rev, att, a.injS).t;
      else tt = n >= 0 && n < c.rev.dist.length ? c.rev.dist[n] : INF;
      if (tt < bt) { bt = tt; best = c; }
    }
    if (best && bt < INF / 2) {
      if (att) {
        const r = this._reachTo(best.rev, att, a.injS);
        const ex = this._pisteAt(a.injPiste, a.injS);
        this._toCareDoor(p, [this._walkLeg(p.x, p.z, ex.x, ex.z), this._pisteLeg(a.injPiste, a.injS, r.sb), ...this._pathRev(best.rev, r.node)], best);
      } else {
        const nd = gr.nodes[n];
        this._toCareDoor(p, [this._walkLeg(p.x, p.z, nd.x, nd.z), ...this._pathRev(best.rev, n)], best);
      }
      return;
    }
    const hn = gr.nodes[gr.nearestHome(p.x, p.z)] || { x: p.x, z: p.z };   // no welcome center on the network: straight
    this._setPath(p, [this._walkLeg(p.x, p.z, hn.x, hn.z)], hn.x, hn.z);
  }

  /** no patrol can reach this casualty: flag it (skiers.js limps it down) and sound the alarm (rate limited) */
  _setUnreachable(a) {
    if (a.reach === -1) return;
    a.reach = -1;
    const now = this.game.time || 0;
    if (!(now - (this._alarmT ?? -1e9) < 8)) {
      this._alarmT = now;
      this.game.events.emit('sfx', { name: 'alarm' });
    }
    this.game.events.emit('patrol:unreachable', { id: a.id, pisteId: a.injPiste });
  }

  _step(p, dt) {
    const sk = this.game.skiers;
    const a = p.casualty;
    switch (p.state) {
      case P_IDLE: return;
      case P_OUT:
        if (!a || !a.active || a.state !== SKIER_STATE.INJURED) { p.casualty = null; this._retrace(p); p.state = P_BACK; return; }
        if (this._move(p, dt)) {
          p.state = P_AID; p.timer = PATROL.FIRST_AID; p.kneel = 1; p.motor = false;
          p.yaw = Math.atan2(a.x - p.x, a.z - p.z);
        }
        return;
      case P_AID:
        if (!a || !a.active || a.state !== SKIER_STATE.INJURED) { p.kneel = 0; p.casualty = null; this._retrace(p); p.state = P_BACK; return; }
        p.timer -= dt;
        if (p.timer > 0) return;
        p.kneel = 0;
        if (!sk.pickUp(a)) { p.casualty = null; this._retrace(p); p.state = P_BACK; return; }
        this._planCare(p, a);
        p.state = P_TOW;
        return;
      case P_TOW:
        if (!a || !a.active || a.state !== SKIER_STATE.CARRIED) { p.casualty = null; this._planBack(p); return; }
        if (this._move(p, dt)) { p.state = P_HAND; p.timer = PATROL.HANDOVER; }
        { const back = p.motor ? SLED_BACK_MOTOR : SLED_BACK; a.x = p.x - Math.sin(p.yaw) * back; a.z = p.z - Math.cos(p.yaw) * back; a.y = p.y; }
        return;
      case P_HAND:
        p.timer -= dt;
        if (p.timer > 0) return;
        if (a && a.active && a.state === SKIER_STATE.CARRIED && !this._handOver(p, a)) return;   // re-routed
        p.casualty = null;
        this._planBack(p);
        return;
      case P_FIND:   // riding to a lost skier
        if (!a || !a.active || a.state !== SKIER_STATE.STUCK) { p.casualty = null; this._planBack(p); return; }
        if (this._move(p, dt)) {
          if (!sk.escortPickUp(a)) { p.casualty = null; this._planBack(p); return; }
          this._planEscort(p);
          p.state = P_ESCORT;
        }
        return;
      case P_ESCORT:   // the lost skier rides pillion to the village
        if (!a || !a.active || a.state !== SKIER_STATE.ESCORT) { p.casualty = null; this._planBack(p); return; }
        a.x = p.x; a.z = p.z; a.y = p.y;
        if (this._move(p, dt)) {
          sk.escortDone(a);
          this._celebrate(a.name, p.x, p.y, p.z);
          p.casualty = null;
          this._planBack(p);
        }
        return;
      case P_BACK:
        if (this._move(p, dt)) {
          if (p.orphan) p.dead = true;
          else this._setIdle(p);
        }
        return;
      default: return;
    }
  }

  /** advance along the legs; true when the end is reached */
  _move(p, dt) {
    let tl = dt;
    const legs = p.legs;
    while (tl > 0 && p.li < legs.length) {
      const l = legs[p.li];
      const rem = l.len - p.lu;
      const v = l.v * (p.k || 1);   // lift-top bases: faster patrollers
      const need = rem / v;
      if (tl < need) { p.lu += tl * v; tl = 0; } else { tl -= need; p.li++; p.lu = 0; }
    }
    const px = p.x, pz = p.z;
    if (p.li >= legs.length) {
      const last = legs[legs.length - 1];
      if (last) this._legPos(last, last.len, p);
      else { _pos.x = p.ex; _pos.z = p.ez; }
    } else this._legPos(legs[p.li], p.lu, p);
    p.x = _pos.x; p.z = _pos.z;
    // snowmobile on the uphill stretches of a piste, skis downhill; walk links keep the current one; lifts: riding
    const cur = p.li < legs.length ? legs[p.li] : null;
    p.lift = cur && cur.lift ? cur.lift : 0;
    if (p.lift) {
      p.y = _pos.y; p.yaw = _pos.yaw; p.motor = false;
      return false;
    }
    p.y = this.game.terrain.heightAt(p.x, p.z) + 0.1;
    if (cur && cur.pid) p.motor = !!cur.up;
    else if (cur && cur.len > 30) p.motor = true;   // long patrol link across the snow
    const mx = p.x - px, mz = p.z - pz;
    if (mx * mx + mz * mz > 1e-4) p.yaw = Math.atan2(mx, mz);
    return p.li >= legs.length;
  }

  /**
   * position at u metres along a leg, into _pos (pistes: in a lane on the right side of the piste). When the piste /
   * lift is gone (until the next re-plan) the patroller `p` stays where it is.
   */
  _legPos(l, u, p) {
    if (l.lift) {
      const lifts = this.game.lifts;
      const rt = lifts?.getRuntime?.(l.lift);
      if (!rt) { _pos.x = p ? p.x : _pos.x; _pos.z = p ? p.z : _pos.z; _pos.y = p ? p.y : 0; _pos.yaw = p ? p.yaw : 0; return; }
      const f = l.len > 0 ? Math.min(1, u / l.len) : 1;
      lifts.positionAt(l.lift, (l.down ? 1 - f : f) * rt.length, _pos, undefined, l.down);
      return;
    }
    if (l.pid) {
      const pistes = this.game.pistes;
      const rt = pistes.getRuntime(l.pid);
      if (!rt) { _pos.x = p ? p.x : _pos.x; _pos.z = p ? p.z : _pos.z; return; }
      const s = l.sa + (l.sb > l.sa ? u : -u);
      pistes.sampleAt(l.pid, s, _pos, _dir);
      const h = Math.hypot(_dir.x, _dir.z) || 1;
      const lat = Math.min(4, rt.width * 0.3);
      _pos.x += (-_dir.z / h) * lat; _pos.z += (_dir.x / h) * lat;
    } else {
      const f = l.len > 0 ? Math.min(1, u / l.len) : 1;
      _pos.x = l.x0 + (l.x1 - l.x0) * f; _pos.z = l.z0 + (l.z1 - l.z0) * f;
    }
  }

  /** choose where to take the casualty and the way there */
  _planCare(p, a) {
    const att = this._attach(a.injPiste, a.injS) || p.att;
    let best = null, bk = INF;
    if (att) {
      for (const c of this.cares.values()) {
        if (!c.rev) continue;
        const r = this._reachTo(c.rev, att, a.injS);
        if (r.t >= INF / 2) continue;
        // main station with a free bed < welcome center with a free bed < any full building (queue)
        const tier = c.used < c.beds ? (c.main ? 0 : 1) : 2;
        const k = tier * 1e6 + r.t;
        if (k < bk) { bk = k; best = { c, r }; }
      }
    }
    if (best) {
      const legs = [this._pisteLeg(a.injPiste, a.injS, best.r.sb), ...this._pathRev(best.c.rev, best.r.node)];
      this._toCareDoor(p, legs, best.c);
      return;
    }
    // nothing reachable along the pistes: straight to the nearest care building (rare: disconnected network)
    const nc = this._nearestCareDoor(p.x, p.z);
    if (nc) { this._setPath(p, [this._walkLeg(p.x, p.z, nc.d.x, nc.d.z)], nc.d.x, nc.d.z); p.care = nc.c.bid; }
    else { this._setPath(p, [], p.x, p.z); p.care = 0; }
  }

  _handOver(p, a) {
    const sk = this.game.skiers;
    const c = this.cares.get(p.care);
    if (!c) {
      // the planned care building is gone (closed / demolished): tow to another one, never anywhere else
      const nc = this._nearestCareDoor(p.x, p.z);
      if (nc) {   // straight to the nearest one (rare: a building closed during the trip)
        this._setPath(p, [this._walkLeg(p.x, p.z, nc.d.x, nc.d.z)], nc.d.x, nc.d.z);
        p.care = nc.c.bid; p.state = P_TOW;
        return false;
      }
      sk.limpDown(a); return true;
    }
    const d = this.game.buildings.doorPosition(c.bid, {});
    if (d) { a.x = d.x; a.z = d.z; a.y = d.y; }
    a.careBid = c.bid;
    if (c.used < c.beds) { c.used++; sk.deliver(a, c.bid, c.healMin); } else c.queue.push(a);
    this._celebrate(a.name, p.x, p.y, p.z);
    return true;
  }

  /** juice: a skier is safe (handed over / brought back): floating label, a few confetti, a soft chime */
  _celebrate(name, x, y, z) {
    const g = this.game;
    g.events.emit('fx:text', { x, y: y + 6, z, text: t('patrol.fx.safe', { name: name || '' }), kind: 'rescue' });
    g.lifts?.celebrations?.burst?.(x, y + 2, z, 24, 0.55);
    g.events.emit('sfx', { name: 'rescue' });
  }

  /** after a handover (or a lost casualty): back to the post along the pistes */
  _planBack(p) {
    p.state = P_BACK;
    const post = this.posts.get(p.post);
    const door = this._postDoor(p);
    if (post && post.rev) {
      const n = this.game.graph.nearestNode(p.x, p.z, 40);
      if (n >= 0 && n < post.rev.dist.length && post.rev.dist[n] < INF / 2) {
        const nd = this.game.graph.nodes[n];
        this._pathToDoor(p, [this._walkLeg(p.x, p.z, nd.x, nd.z), ...this._pathRev(post.rev, n)], door);
        return;
      }
    }
    this._setPath(p, [this._walkLeg(p.x, p.z, door.x, door.z)], door.x, door.z);
  }

  // ------------------------------------------------------------------ callbacks from skiers.js
  /** a skier in care is healed: free the bed, take the next casualty of the queue */
  onHealed(a, bid) {
    const c = this.cares.get(bid);
    if (!c) return;
    c.used = Math.max(0, c.used - 1);
    c.healed++;
    this._nextInQueue(c);
  }

  _nextInQueue(c) {
    const sk = this.game.skiers;
    while (c.queue.length && c.used < c.beds) {
      const n = c.queue.shift();
      if (n.active && n.state === SKIER_STATE.CARRIED) { c.used++; sk.deliver(n, c.bid, c.healMin); }
    }
  }

  /** a casualty leaves the patrol's hands (despawn, limping down, day end) */
  onCasualtyGone(a) {
    for (const p of this.patrollers) {
      if (p.casualty !== a) continue;
      p.casualty = null;
      if (p.state === P_OUT || p.state === P_AID) { p.kneel = 0; this._retrace(p); p.state = P_BACK; }
      else if (p.state === P_FIND || p.state === P_ESCORT) this._planBack(p);
    }
    for (const c of this.cares.values()) {
      const i = c.queue.indexOf(a);
      if (i >= 0) c.queue.splice(i, 1);
      if (a.state === SKIER_STATE.CARE && a.careBid === c.bid) { c.used = Math.max(0, c.used - 1); this._nextInQueue(c); }
    }
  }

  // ------------------------------------------------------------------ rendering
  _initMeshes() {
    const g = this.game;
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute float aMask;\n' + shader.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          vColor.xyz = color.xyz * mix(vec3(1.0), instanceColor.xyz, aMask);
        #endif`,
      );
    };
    this._mat = mat;
    const body = new THREE.InstancedMesh(buildSkierGeometry(false), mat, CAP);
    body.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3);
    const sledGeo = new THREE.BoxGeometry(1.1, 0.35, 3.2);
    sledGeo.translate(0, 0.18, 0);
    this._sledMat = new THREE.MeshLambertMaterial({ color: '#f07a2a', flatShading: true });
    const sled = new THREE.InstancedMesh(sledGeo, this._sledMat, CAP);
    // seated patrollers + their snowmobiles (uphill)
    const seat = new THREE.InstancedMesh(buildSkierGeometry(true), mat, CAP);
    seat.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3);
    this._motorMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const motor = new THREE.InstancedMesh(buildSnowmobileGeometry(), this._motorMat, CAP);
    for (const m of [body, sled, seat, motor]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; m.count = 0; m.castShadow = false;
    }
    body.name = 'patrollers'; sled.name = 'patrol-sleds'; seat.name = 'patrol-riders'; motor.name = 'patrol-snowmobiles';
    this.meshBody = body; this.meshSled = sled; this.meshSeat = seat; this.meshMotor = motor;
    g.scene.add(body, sled, seat, motor);
  }

  _updateMeshes() {
    const B = this.meshBody, S = this.meshSled, R = this.meshSeat, M = this.meshMotor;
    if (!B) return;
    const bm = B.instanceMatrix.array, bc = B.instanceColor.array, sm = S.instanceMatrix.array;
    const rm = R.instanceMatrix.array, rc = R.instanceColor.array, mm = M.instanceMatrix.array;
    const T = this.game.terrain, sk = this.game.skiers;
    let nb = 0, ns = 0, nr = 0;
    const putBody = (x, y, z, yaw, pitch, sy, col, sc = SCALE) => {
      if (nb >= CAP) return;
      _e.set(pitch, yaw, 0, 'YXZ'); _q.setFromEuler(_e);
      _p.set(x, y, z); _s.set(sc, sc * sy, sc);
      _m.compose(_p, _q, _s); _m.toArray(bm, nb * 16);
      bc[nb * 3] = col.r; bc[nb * 3 + 1] = col.g; bc[nb * 3 + 2] = col.b;
      nb++;
    };
    for (const p of this.patrollers) {
      const moving = isMoving(p);
      const motor = moving && (p.motor || p.state === P_ESCORT);
      const lrt = p.lift ? this.game.lifts?.getRuntime?.(p.lift) : null;
      if (lrt && !lrt.ground) {   // riding a chair / gondola: seated at the carrier
        if (nr < CAP) {
          _q.setFromAxisAngle(_p.set(0, 1, 0), p.yaw);
          _m.compose(_p.set(p.x, p.y, p.z), _q, _s.set(SCALE, SCALE, SCALE)); _m.toArray(rm, nr * 16);
          rc[nr * 3] = JACKET.r; rc[nr * 3 + 1] = JACKET.g; rc[nr * 3 + 2] = JACKET.b;
          // no snowmobile under it: park the matching snowmobile instance out of sight
          _m.makeScale(0, 0, 0); _m.toArray(mm, nr * 16);
          nr++;
        }
      } else if (lrt) putBody(p.x, p.y, p.z, p.yaw, 0, 1, JACKET);   // t-bar / carpet: standing
      else if (motor && nr < CAP) {
        // snowmobile + seated patroller
        _q.setFromAxisAngle(_p.set(0, 1, 0), p.yaw);
        _m.compose(_p.set(p.x, p.y, p.z), _q, _s.set(SCALE, SCALE, SCALE)); _m.toArray(mm, nr * 16);
        const sy = SEAT_Y * SCALE, sz = SEAT_Z * SCALE;
        _m.compose(_p.set(p.x + Math.sin(p.yaw) * sz, p.y + sy, p.z + Math.cos(p.yaw) * sz), _q, _s.set(SCALE, SCALE, SCALE)); _m.toArray(rm, nr * 16);
        rc[nr * 3] = JACKET.r; rc[nr * 3 + 1] = JACKET.g; rc[nr * 3 + 2] = JACKET.b;
        nr++;
        const a = p.casualty;
        if (p.state === P_ESCORT && a && nr < CAP) {   // the lost skier rides pillion
          const bz = (SEAT_Z - 0.7) * SCALE;
          _m.compose(_p.set(p.x + Math.sin(p.yaw) * bz, p.y + sy + 0.1, p.z + Math.cos(p.yaw) * bz), _q, _s.set(SCALE, SCALE, SCALE)); _m.toArray(rm, nr * 16);
          const col = sk.colorOf(a);
          rc[nr * 3] = col.r; rc[nr * 3 + 1] = col.g; rc[nr * 3 + 2] = col.b;
          _m.makeScale(0, 0, 0); _m.toArray(mm, nr * 16);
          nr++;
        }
      } else putBody(p.x, p.y, p.z, p.yaw, moving ? 0.25 : 0, p.kneel ? 0.62 : 1, JACKET);
      if (p.state === P_TOW || p.state === P_HAND) {
        // sled behind the patroller (or its snowmobile) with the casualty lying on it
        const back = motor ? SLED_BACK_MOTOR : SLED_BACK;
        const sx = p.x - Math.sin(p.yaw) * back, sz = p.z - Math.cos(p.yaw) * back;
        const sy = T.heightAt(sx, sz) + 0.05;
        if (ns < CAP) {
          _q.setFromAxisAngle(_p.set(0, 1, 0), p.yaw);
          _m.compose(_p.set(sx, sy, sz), _q, _s.set(1, 1, 1)); _m.toArray(sm, ns * 16); ns++;
        }
        const a = p.casualty;
        if (a) {
          const bx = sx - Math.sin(p.yaw) * 1.4, bz = sz - Math.cos(p.yaw) * 1.4;
          putBody(bx, sy + 0.45, bz, p.yaw, Math.PI / 2, 1, sk.colorOf(a), SCALE * 0.8);
        }
      }
    }
    if (B.count !== nb || nb > 0) { B.count = nb; B.instanceMatrix.needsUpdate = true; B.instanceColor.needsUpdate = true; }
    if (S.count !== ns || ns > 0) { S.count = ns; S.instanceMatrix.needsUpdate = true; }
    if (R.count !== nr || nr > 0) {
      R.count = M.count = nr;
      R.instanceMatrix.needsUpdate = true; R.instanceColor.needsUpdate = true; M.instanceMatrix.needsUpdate = true;
    }
  }
}

/** patrol snowmobile (vertex coloured, +z forward, skier model units: scaled by SCALE like the patrollers) */
function buildSnowmobileGeometry() {
  const parts = [];
  const box = (w, h, d, x, y, z, color) => {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z); g.deleteAttribute('uv');
    const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  };
  for (const sx of [-0.36, 0.36]) {
    box(0.12, 0.05, 0.95, sx, 0.03, 0.85, '#3a3846');   // front skis
    box(0.06, 0.3, 0.06, sx, 0.2, 0.75, '#3a3846');     // ski struts
  }
  box(0.52, 0.32, 1.35, 0, 0.2, -0.35, '#2e2c36');      // track
  box(0.82, 0.36, 1.05, 0, 0.5, 0.55, '#d8322f');       // hull (patrol red)
  box(0.62, 0.2, 0.5, 0, 0.75, 0.8, '#f4f4f4');         // white hood (cross side)
  box(0.56, 0.28, 0.06, 0, 0.98, 0.62, '#6f8fb8');      // windshield
  box(0.72, 0.05, 0.05, 0, 0.92, 0.45, '#3a3846');      // handlebar
  box(0.48, 0.16, 0.95, 0, 0.62, -0.3, '#2e2c36');      // seat
  box(0.62, 0.1, 0.3, 0, 0.42, -0.95, '#d8322f');       // rear rack
  return mergeGeometries(parts);
}
