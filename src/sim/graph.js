// Peakside — navigation graph (owner: sim agent). Contract: docs/ARCHITECTURE.md "Graph".
//
// Nodes: home door, building doors, lift bottoms/tops, piste starts/ends, piste junctions.
// Edges: 'piste' (one segment of a piste between two nodes), 'lift' (bottom -> top), 'walk' (short links),
// 'down' (top -> bottom: riding a cable lift down, LIFTS[type].download; only on the ways home, never a "lap").
// Near-coincident piste/lift end points (<= MERGE_DIST) are merged into one node; a piste start/end lying
// within WALK_LINK_RADIUS of another piste's centerline becomes a junction node on that piste (which is
// split into segments there); a lift station within WALK_LINK_RADIUS of a piste's centerline gets a junction on
// that piste too (reached by a walk link). Route tables = reverse Dijkstra (travel-time cost) per target kind.
//
// CONNECTION RULE (single source of truth, also used by the tools / UI through `findLink`):
//   skiers walk between two network points (lift station, piste start/end, piste line) closer than
//   WALK_LINK_RADIUS, and between a village and any point within HOME_WALK_RADIUS, if the walk climbs at most
//   WALK_MAX_RISE. A piste works when its start is reachable from a village and its end leads back to one.
import {
  upgradeSum, PISTE, LIFTS, TIME, FIT, SKIER, BUILDINGS, HOME_WALK_RADIUS, WALK_LINK_RADIUS, BUILDING_ACCESS_RADIUS, WALK_MAX_RISE, WALK_RISE_COST,
  CHOICE, LEVEL_MIX, QUEUE, TRAVEL,
} from '../config/balance.js';
import { t, hasKey } from '../core/i18n.js';

const LEVEL_LIMITED = FIT.map((row) => row.some((f) => f < 0)); // levels for which some difficulty is "too hard"
const MERGE_DIST = 6;          // piste/lift end points closer than this share one node
const END_SNAP = 12;           // a junction within this arc distance of a piste end snaps to that end
const MAX_WALK_RISE = WALK_MAX_RISE; // walk links never climb more than this
const SKI_AVG = PISTE.SKI_SPEED[1] * 0.9;
// real time of a run / its graph cost (len / SKI_AVG, the same for every level) by skier level, measured on Le Petit
// Bois (Dec. 2026): beginners ~2.4x, level 1 ~1.2x, levels 2-3 a bit faster (kept at 1: the deadline stays safe).
// Only the way-back deadline uses it (homeRoute().board, skiers.js _planFactor), not the routing.
export const BOARD_SKI_K = [2, 1.2, 1, 1];   // (2.4 before the levels' speeds were brought closer, PISTE.SKI_SPEED)
const SECTOR_GAP = 600;         // linked-domain sectors (sectorStats): lift bottoms / villages closer than this (m) belong together
const BASE_WALK = 160;         // lift bottoms / villages linked on foot within this (m, summed walk links) form one base area
const ALT_DIST = 150;          // a lift whose bottom is this close (same base area) may be a "parallel" alternative
const MAX_HOMES = 16;          // village bitmasks (returnFor) are 16-bit
const KINDS = ['home', 'food', 'cafe', 'rental', 'school'];
export const INF = 1e9;

const _tmp = { x: 0, y: 0, z: 0 };

/** distance from a world point to a building footprint (0 inside). fp = {x,z,cos,sin,hw,hd} (three.js rot.y convention) */
function footprintDist(fp, px, pz) {
  const dx = px - fp.x, dz = pz - fp.z;
  const lx = dx * fp.cos - dz * fp.sin;
  const lz = dx * fp.sin + dz * fp.cos;
  const ox = Math.max(Math.abs(lx) - fp.hw, 0), oz = Math.max(Math.abs(lz) - fp.hd, 0);
  return Math.hypot(ox, oz);
}

/** closest point of a building footprint to a world point (the point itself when inside) */
function footprintNearest(fp, px, pz) {
  const dx = px - fp.x, dz = pz - fp.z;
  const lx = Math.max(-fp.hw, Math.min(fp.hw, dx * fp.cos - dz * fp.sin));
  const lz = Math.max(-fp.hd, Math.min(fp.hd, dx * fp.sin + dz * fp.cos));
  return { x: fp.x + lx * fp.cos + lz * fp.sin, z: fp.z - lx * fp.sin + lz * fp.cos };
}

/** tiny binary min-heap on (key, value) pairs */
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  clear() { this.k.length = 0; this.v.length = 0; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  popVal() {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop(), lv = v.pop();
    const n = k.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

export class Graph {
  constructor(game) {
    this.game = game;
    /** @type {Array<{id:number,kind:string,key:string,x:number,y:number,z:number,ref:number,btype:string,owners:string[],dead:boolean,alias:number}>} */
    this.nodes = [];
    /** @type {Array<{id:number,kind:'piste'|'lift'|'walk',from:number,to:number,len:number,cost:number,pisteId:number,liftId:number,s0:number,s1:number,difficulty:number,usable:boolean,served:boolean,mask:number,dy:number}>} */
    this.edges = [];
    this.out = [];
    this.inc = [];
    this.homeNode = -1;      // primary village (first home)
    this.homeNodes = [];     // every village / base area
    this._homeReach = [];    // per home node: served piste meters reachable from it
    this.version = 0;
    this._keys = new Map();
    this._bnode = new Map();     // building id -> node
    this._liftEdge = new Map();  // lift id -> edge index
    this._downEdge = new Map();  // lift id -> 'down' edge index (lifts skiers may ride down)
    this._pisteEdges = new Map(); // piste id -> [edge idx]
    this._routes = {};
    this._reachTopo = null;
    this._reachServed = null;
    this._backTopo = null;       // per node: can reach a village (ignoring open flags)
    this._connLen = [0, 0, 0, 0];
    this._dirty = true;
    this._wait = 0;
    this._building = false;
    this._offs = [];
    this._heap = new Heap();
    for (const k of KINDS) this._routes[k] = { dist: new Float32Array(0), next: new Int32Array(0) };
    // lift model (docs/LIFT_MODEL.md §3.1): per node x level descent values, base areas ("sectors"), per-village routes
    this._yOrder = new Int32Array(0);
    this._vDown = new Float32Array(0);   // N x 4: best compatible skiable vertical (weighted) downhill from a node
    this._tDown = new Float32Array(0);   // N x 4: time (s-sim) of that descent
    this._exit = new Uint8Array(0);      // N x 4: a compatible descent reaches a base (lift bottom / village)
    this._sector = new Int32Array(0);    // N: base area reached downhill at the least cost (-1: none)
    this._isBase = new Uint8Array(0);    // N: topology base (lift bottom or village)
    /** @type {Array<{id:number,homeIdx:number,x:number,z:number,nameKey:string|null,lift:number,liftIds:number[],name:string}>} */
    this.sectors = [];
    this._routesHome = [];   // per village index: {dist, next} (live costs: ride + waitEma)
    this._routesHomeDay = []; // per village index: same with every running lift usable (ignores the 16:30 stop)
    this._routesHomeL = [];   // [h * 4 + L]: way home on pistes compatible with level L (LIFT_MODEL §3.5)
    this._eLvl = new Uint8Array(0); // per edge: levels allowed on the level-aware ways home
    this.vSkiMax = [0, 0, 0, 0];
    this._valScratch = null;
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    const ev = this.game.events;
    const mark = () => { this._dirty = true; this._wait = 0.1; };
    for (const n of ['pistes:changed', 'lifts:changed', 'buildings:changed']) this._offs.push(ev.on(n, mark));
    const routes = () => { if (!this._dirty) this._computeDynamic(); };
    for (const n of ['day:start', 'lifts:closing', 'weather:changed']) this._offs.push(ev.on(n, routes));
    this._rebuild();
  }

  rebuildFromState() { this._rebuild(); }

  /**
   * TRAVEL scales changed (game.setTravelScale, after lifts.applyTravelScale): piste / walk edge times, base areas,
   * route tables and lift values recomputed in place (lift edges read the new ride times). No rebuild: node / edge
   * indices (skier plans) stay valid.
   */
  applyTravelScale() {
    if (this._dirty || this._building || !this.edges.length) { this._flush(); return; }
    this._scaleTravel();
    this._computeSectors();
    this._computeDynamic();
  }

  _scaleTravel() {
    const ks = 1 / TRAVEL.SKI_SPEED_SCALE, kw = 1 / TRAVEL.WALK_SPEED_SCALE;
    for (const e of this.edges) {
      if (e.kind === 'piste') e.cost = e.t0 * ks;
      else if (e.kind === 'walk') e.cost = e.t0 * kw;
    }
  }

  dispose() { for (const off of this._offs) off(); this._offs.length = 0; }

  update(dt) {
    if (!this._dirty) return;
    this._wait -= dt;
    if (this._wait <= 0) this._rebuild();
  }

  _flush() { if (this._dirty && !this._building) this._rebuild(); }

  // ------------------------------------------------------------------ public queries
  /** @returns {{dist: Float32Array, next: Int32Array}} next[node] = edge index to take (-1: at target / none) */
  routeTo(kind) { this._flush(); return this._routes[kind] || this._routes.home; }

  /** @returns {number[]} edge indices leaving a node */
  outgoing(nodeId) { this._flush(); return this.out[nodeId] || EMPTY; }

  /**
   * Legacy facade (LIFT_MODEL step 0): FIT value (-2..2) of the best piste reachable downhill from the lift's top
   * through pistes COMPATIBLE with the level (a red top above a green is no longer "green"); -2 when the top has no
   * compatible way down to a lift / village for that level (trap).
   */
  liftFitness(edge, level) {
    const e = typeof edge === 'number' ? this.edges[edge] : edge;
    const L = Math.max(0, Math.min(3, level | 0));
    if (!e || !e.val || e.val.trap[L] || !e.maskL) return -2;
    const row = FIT[L], m = e.maskL[L];
    let best = -2;
    for (let d = 0; d < 4; d++) if ((m & (1 << d)) && row[d] > best) best = row[d];
    return best;
  }

  /** meters of pistes reachable from home AND served by lifts, per difficulty [green, blue, red, black] */
  /** home nodes (villages + arrival bases) with arrival weights (served piste meters reachable from each; equal when none) */
  homeWeights(level = -1) {
    this._flush();
    // a skier of a known level goes where there are pistes for him (all villages when there are none anywhere)
    let reachOf = this._homeReach;
    if (level >= 0 && this._homeReachL && this._homeReachL.length === this.homeNodes.length) {
      const rl = this._homeReachL.map((r) => r[level]);
      if (rl.some((m) => m > 0)) reachOf = rl;
    }
    const tot = reachOf.reduce((a, b) => a + b, 0);
    // x BUILDINGS[type].arrivals for arrival bases that define it (parking...), villages 1
    return this.homeNodes.map((n, i) => ({ node: n, w: (tot > 0 ? reachOf[i] : 1) * (this._homeArr ? this._homeArr[i] ?? 1 : 1) }));
  }

  /** nearest home node to a point */
  nearestHome(x, z) {
    this._flush();
    let best = this.homeNode, bd = Infinity;
    for (const h of this.homeNodes) { const n = this.nodes[h]; const d = (n.x - x) ** 2 + (n.z - z) ** 2; if (d < bd) { bd = d; best = h; } }
    return best;
  }

  connectedPisteLength() { this._flush(); return this._connLen.slice(); }

  /**
   * Linked-domain sectors reached from a village: villages and lift bottoms (reached lifts only) grouped by distance
   * (single linkage, SECTOR_GAP game metres: a link lift's far top is no member, so a far basin stays a sector of its own
   * even with a run back to the village). Served pistes go to the group of the nearest member from their end.
   * Input of demand.linkedSectors. `home` = the start village's group.
   * @returns {{id:number, home:boolean, len:number, lifts:number}[]}
   */
  sectorStats() {
    this._flush();
    if (this._sectorStatsV === this.version && this._sectorStats) return this._sectorStats;
    const reach = this._reachTopo, edges = this.edges, nodes = this.nodes;
    if (!reach) return [];
    const pts = [];   // {x, z, home, lift}
    this.homeNodes.forEach((h, i) => { if (h >= 0) pts.push({ x: nodes[h].x, z: nodes[h].z, home: i === 0, lift: 0 }); });
    for (const e of edges) if (e.kind === 'lift' && reach[e.from]) pts.push({ x: nodes[e.from].x, z: nodes[e.from].z, home: false, lift: 1 });
    const par = pts.map((_, i) => i);
    const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const G2 = SECTOR_GAP * SECTOR_GAP;
    for (let a = 0; a < pts.length; a++) {
      for (let b = a + 1; b < pts.length; b++) {
        if ((pts[a].x - pts[b].x) ** 2 + (pts[a].z - pts[b].z) ** 2 <= G2) { const ra = find(a), rb = find(b); if (ra !== rb) par[rb] = ra; }
      }
    }
    const byRoot = new Map();
    pts.forEach((p, i) => {
      const r = find(i);
      let o = byRoot.get(r);
      if (!o) { o = { id: r, home: false, len: 0, lifts: 0 }; byRoot.set(r, o); }
      if (p.home) o.home = true;
      o.lifts += p.lift;
    });
    for (const e of edges) {
      if (e.kind !== 'piste' || !e.served || !reach[e.from]) continue;
      const n = nodes[e.to];
      let best = -1, bd = Infinity;
      for (let i = 0; i < pts.length; i++) { const d = (pts[i].x - n.x) ** 2 + (pts[i].z - n.z) ** 2; if (d < bd) { bd = d; best = i; } }
      if (best >= 0) byRoot.get(find(best)).len += e.len;
    }
    this._sectorStats = [...byRoot.values()];
    this._sectorStatsV = this.version;
    return this._sectorStats;
  }

  /** @param {'piste'|'lift'|'building'} kind */
  isConnected(kind, id) {
    this._flush();
    const r = this._reachTopo;
    if (!r) return false;
    if (kind === 'building') { const n = this._bnode.get(id); return n !== undefined && !!r[n]; }
    if (kind === 'lift') { const ei = this._liftEdge.get(id); return ei !== undefined && !!r[this.edges[ei].from]; }
    if (kind === 'piste') {
      const l = this._pisteEdges.get(id);
      return !!l && l.length > 0 && !!r[this.edges[l[0]].from];
    }
    return false;
  }

  /** node reachable from a village (topology only, open/closed ignored) */
  nodeReached(n) { this._flush(); return n >= 0 && !!(this._reachTopo && this._reachTopo[n]); }

  /** a skier standing on this node can get back to a village (topology only) */
  nodeReturns(n) { this._flush(); return n >= 0 && !!(this._backTopo && this._backTopo[n]); }

  /**
   * Connection status of a piste: `reachable` = skiers can get to its start from a village,
   * `returns` = from its end they can get back to a village (otherwise it is a dead end: skiers get stuck).
   * @returns {{reachable:boolean, returns:boolean, ok:boolean}}
   */
  pisteStatus(id) {
    this._flush();
    const l = this._pisteEdges.get(id);
    if (!l || !l.length) return { reachable: false, returns: false, ok: false };
    const reachable = this.nodeReached(this.edges[l[0]].from);
    const returns = this.nodeReturns(this.edges[l[l.length - 1]].to);
    return { reachable, returns, ok: reachable && returns };
  }

  /**
   * Connection status of a lift: `reachable` = skiers can walk / ski to its bottom station,
   * `returns` = from its top they can get back to a village (a piste starts there, or a walk link...).
   * @returns {{reachable:boolean, returns:boolean, ok:boolean}}
   */
  liftStatus(id) {
    this._flush();
    const ei = this._liftEdge.get(id);
    if (ei === undefined) return { reachable: false, returns: false, ok: false };
    const e = this.edges[ei];
    const reachable = this.nodeReached(e.from);
    // riding the lift itself back down does not count: its top must lead somewhere (piste, walk, another lift)
    let returns = false;
    const back = this._backTopo;
    if (back) for (const oi of this.out[e.to]) { if (oi !== e.down && back[this.edges[oi].to]) { returns = true; break; } }
    return { reachable, returns, ok: reachable && returns };
  }

  /**
   * Walk links worth drawing as footpaths (deduplicated pairs, buildings and trivial piste/piste links skipped).
   * @returns {Array<{ax:number,ay:number,az:number,bx:number,by:number,bz:number,home:boolean,len:number}>}
   */
  walkLinks() {
    this._flush();
    const out = [];
    const seen = new Set();
    const N = this.nodes.length;
    for (const e of this.edges) {
      if (e.kind !== 'walk') continue;
      const a = this.nodes[e.from], b = this.nodes[e.to];
      const bld = a.kind === 'building' || b.kind === 'building';
      if (bld && (a.kind === 'home' || b.kind === 'home' || a.kind === b.kind)) continue; // village hub: no path
      if (!bld && a.kind === b.kind && a.kind !== 'home') continue;    // sibling starts / ends / stations
      if (!bld && (a.kind === 'junction' || b.kind === 'junction') && !isLiftKind(a.kind) && !isLiftKind(b.kind)) continue;
      const k = e.from < e.to ? e.from * N + e.to : e.to * N + e.from;
      if (seen.has(k)) continue;
      seen.add(k);
      if (e.len < 4) continue;
      out.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, home: a.kind === 'home' || b.kind === 'home', building: bld, len: e.len });
    }
    return out;
  }

  /** node index for a stable key, following merges (or -1) */
  nodeByKey(key) {
    this._flush();
    const i = this._keys.get(key);
    return i === undefined ? -1 : this._find(i);
  }

  buildingNode(id) { this._flush(); const n = this._bnode.get(id); return n === undefined ? -1 : n; }
  liftEdgeOf(liftId) { this._flush(); const e = this._liftEdge.get(liftId); return e === undefined ? -1 : e; }
  /** 'down' edge (top -> bottom) of a lift skiers may ride down, or -1 */
  downEdgeOf(liftId) { this._flush(); const e = this._downEdge.get(liftId); return e === undefined ? -1 : e; }

  /** nearest live node to (x,z) within maxDist (default unlimited) or -1 */
  nearestNode(x, z, maxDist = Infinity) {
    this._flush();
    let best = -1, bd = maxDist * maxDist;
    for (const n of this.nodes) {
      if (n.dead) continue;
      const d = (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z);
      if (d < bd) { bd = d; best = n.id; }
    }
    return best;
  }

  // ------------------------------------------------------------------ build
  _find(i) {
    const ns = this.nodes;
    while (ns[i].alias !== i) i = ns[i].alias;
    return i;
  }

  _footprint(b) {
    const def = BUILDINGS[b.type] || { w: 8, d: 8 };
    const rot = b.rot || 0;
    return { x: b.x, z: b.z, cos: Math.cos(rot), sin: Math.sin(rot), hw: def.w / 2, hd: def.d / 2 };
  }

  _addNode(kind, key, x, y, z, ref, owner, btype) {
    const id = this.nodes.length;
    this.nodes.push({ id, kind, key, x, y, z, ref: ref ?? 0, btype: btype || '', owners: owner ? [owner] : [], dead: false, alias: id });
    this._keys.set(key, id);
    this.out.push([]); this.inc.push([]);
    return id;
  }

  _union(a, b) { // keep the lowest index as the representative
    a = this._find(a); b = this._find(b);
    if (a === b) return a;
    if (b < a) { const t = a; a = b; b = t; }
    const A = this.nodes[a], B = this.nodes[b];
    B.alias = a; B.dead = true;
    for (const o of B.owners) if (!A.owners.includes(o)) A.owners.push(o);
    return a;
  }

  /** cost of 'piste' / 'walk' edges = travel time at the original speeds (t0) / TRAVEL scale (see _scaleTravel) */
  _addEdge(kind, from, to, len, cost, extra) {
    const id = this.edges.length;
    const t0 = cost;
    if (kind === 'piste') cost = t0 / TRAVEL.SKI_SPEED_SCALE;
    else if (kind === 'walk') cost = t0 / TRAVEL.WALK_SPEED_SCALE;
    const e = {
      id, kind, from, to, len, cost, t0, pisteId: 0, liftId: 0, s0: 0, s1: 0, difficulty: 0,
      usable: true, served: true, mask: 0, dy: this.nodes[to].y - this.nodes[from].y,
    };
    if (extra) Object.assign(e, extra);
    this.edges.push(e);
    this.out[from].push(id);
    this.inc[to].push(id);
    return id;
  }

  /**
   * Edges of one lift: 'lift' bottom -> top (cost = ride + average wait) and, for types with LIFTS[type].download,
   * 'down' top -> bottom (time = ride + down-line wait, cost = time x QUEUE.DOWN_COST_K + QUEUE.DOWN_PENALTY). Both
   * carry liftId; up.down / down.up point to each other. @returns {number} the 'lift' edge index
   */
  _addLiftEdges(liftId, a, b, rt) {
    const ei = this._addEdge('lift', a, b, rt.length, rt.rideTime + (rt.waitEma || 0), { liftId, ride: rt.rideTime, runs: true, val: null, maskL: [0, 0, 0, 0], down: -1 });
    this._liftEdge.set(liftId, ei);
    const def = LIFTS[rt.type];
    if (def && def.download && a !== b) {
      const time = rt.rideTime + (rt.downEma || 0);
      const di = this._addEdge('down', b, a, rt.length, downCost(time), { liftId, ride: rt.rideTime, time, runs: true, up: ei });
      this.edges[ei].down = di;
      this._downEdge.set(liftId, di);
    }
    return ei;
  }

  _rebuild() {
    if (this._building) return;
    this._building = true;
    try {
      this._build();
    } catch (err) {
      console.error('[graph] rebuild failed', err);
    } finally {
      this._building = false;
    }
    this._dirty = false;
    this.version++;
    this.game.events.emit('network:rebuilt');
  }

  _build() {
    const g = this.game, st = g.state, terrain = g.terrain;
    this.nodes.length = 0; this.edges.length = 0; this.out.length = 0; this.inc.length = 0;
    this._keys.clear(); this._bnode.clear(); this._liftEdge.clear(); this._downEdge.clear(); this._pisteEdges.clear();

    // --- home + building doors. Villages first, then the other arrival bases (BUILDINGS[type].base, e.g. a valley
    // parking): every base is a 'home' node (arrivals, ways home, base areas, access lifts) like a village.
    const home = st.buildings.find((b) => b.type === 'home');
    this.homeNode = -1; this.homeNodes = []; this._homeArr = [];
    for (let pass = 0; pass < 2; pass++) {
      for (const b of st.buildings) {
        if (pass === 0 ? b.type !== 'home' : (b.type === 'home' || !isBaseBuilding(b))) continue;
        const d = g.buildings.doorPosition(b.id, _tmp);
        if (!d) continue;
        const hid = this._addNode('home', this.homeNodes.length ? 'h' + b.id : 'h', d.x, d.y, d.z, b.id, 'b' + b.id, b.type);
        this.nodes[hid].fp = this._footprint(b);
        this._bnode.set(b.id, hid);
        this.homeNodes.push(hid);
        const def = BUILDINGS[b.type];
        // + a shuttle (BUILDING_UPGRADES.parking.shuttle.arrivals) draws more of the arrivals to that parking
        this._homeArr.push(def && typeof def.arrivals === 'number' ? Math.max(0, def.arrivals + upgradeSum(b, 'arrivals')) : 1);
        if (this.homeNode < 0) this.homeNode = hid;
      }
    }
    for (const b of st.buildings) {
      if (isBaseBuilding(b)) continue;
      const d = g.buildings.doorPosition(b.id, _tmp);
      if (!d) continue;
      const id = this._addNode('building', 'b:' + b.id, d.x, d.y, d.z, b.id, 'b' + b.id, b.type);
      this.nodes[id].fp = this._footprint(b);
      this._bnode.set(b.id, id);
    }
    void home;

    // --- lifts
    const liftInfos = [];
    for (const l of st.lifts) {
      const rt = g.lifts.getRuntime(l.id);
      if (!rt) continue;
      const a = this._addNode('liftBottom', 'lb:' + l.id, rt.ax, rt.ay, rt.az, l.id, 'l' + l.id);
      const b = this._addNode('liftTop', 'lt:' + l.id, rt.bx, rt.by, rt.bz, l.id, 'l' + l.id);
      liftInfos.push({ l, rt, a, b });
    }

    // --- piste endpoints
    const infos = new Map();
    for (const p of st.pistes) {
      const rt = g.pistes.getRuntime(p.id);
      if (!rt || !(rt.length > 1)) continue;
      g.pistes.sampleAt(p.id, 0, _tmp);
      const s = this._addNode('pisteStart', 'ps:' + p.id, _tmp.x, _tmp.y, _tmp.z, p.id, 'p' + p.id);
      g.pistes.sampleAt(p.id, rt.length, _tmp);
      const e = this._addNode('pisteEnd', 'pe:' + p.id, _tmp.x, _tmp.y, _tmp.z, p.id, 'p' + p.id);
      infos.set(p.id, { p, rt, start: s, end: e, cuts: [{ s: 0, node: s }, { s: rt.length, node: e }] });
    }

    // --- junctions: piste end points near another piste's centerline
    const cutAt = (q, s) => {
      let cut = q.cuts.find((c) => Math.abs(c.s - s) < 8);
      if (!cut) {
        g.pistes.sampleAt(q.p.id, s, _tmp);
        const jn = this._addNode('junction', `j:${q.p.id}:${Math.round(s / 8)}`, _tmp.x, _tmp.y, _tmp.z, q.p.id, 'p' + q.p.id);
        cut = { s, node: jn };
        q.cuts.push(cut);
      }
      return cut;
    };
    for (const info of infos.values()) {
      for (let end = 0; end < 2; end++) {
        const nid = end === 0 ? info.start : info.end;
        const n = this.nodes[nid];
        const np = g.pistes.nearestPoint(n.x, n.z, WALK_LINK_RADIUS, info.p.id);
        if (!np) continue;
        const q = infos.get(np.pisteId);
        if (!q) continue;
        if (np.s < END_SNAP) this._union(nid, q.start);
        else if (np.s > q.rt.length - END_SNAP) this._union(nid, q.end);
        else this._union(nid, cutAt(q, np.s).node);
      }
    }
    // lift stations near the middle of a piste: a junction on that piste (linked by the walk pass below)
    for (const { a, b } of liftInfos) {
      for (const nid of [a, b]) {
        const n = this.nodes[nid];
        const np = g.pistes.nearestPoint(n.x, n.z, WALK_LINK_RADIUS);
        if (!np) continue;
        const q = infos.get(np.pisteId);
        if (!q || np.s < END_SNAP || np.s > q.rt.length - END_SNAP) continue; // ends: plain node walk links
        cutAt(q, np.s);
      }
    }
    // buildings beside the middle of a piste: same thing, measured from the footprint edge
    for (const n of this.nodes) {
      if (n.kind !== 'building' || !n.fp) continue;
      const np = g.pistes.nearestPoint(n.fp.x, n.fp.z, WALK_LINK_RADIUS + Math.max(n.fp.hw, n.fp.hd));
      if (!np || footprintDist(n.fp, np.x, np.z) > WALK_LINK_RADIUS) continue;
      const q = infos.get(np.pisteId);
      if (!q || np.s < END_SNAP || np.s > q.rt.length - END_SNAP) continue;
      cutAt(q, np.s);
    }

    // --- merge coincident piste/lift end points
    const live = this.nodes.filter((n) => n.kind === 'liftBottom' || n.kind === 'liftTop' || n.kind === 'pisteStart' || n.kind === 'pisteEnd');
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i], b = live[j];
        if (this._find(a.id) === this._find(b.id)) continue;
        if (Math.hypot(a.x - b.x, a.z - b.z) > MERGE_DIST) continue;
        const A = this.nodes[this._find(a.id)], B = this.nodes[this._find(b.id)];
        if (A.owners.some((o) => B.owners.includes(o))) continue; // never merge a piste/lift with itself
        this._union(a.id, b.id);
      }
    }

    // --- lift edges (cost = ride + current average wait, refreshed by refreshLiftCosts)
    for (const { l, rt, a, b } of liftInfos) this._addLiftEdges(l.id, this._find(a), this._find(b), rt);

    // --- piste segment edges
    for (const info of infos.values()) {
      info.cuts.sort((x, y) => x.s - y.s);
      const list = [];
      for (let i = 0; i < info.cuts.length - 1; i++) {
        const c0 = info.cuts[i], c1 = info.cuts[i + 1];
        const from = this._find(c0.node), to = this._find(c1.node);
        const len = c1.s - c0.s;
        if (len < 3 || from === to) continue;
        const ei = this._addEdge('piste', from, to, len, len / SKI_AVG, {
          pisteId: info.p.id, s0: c0.s, s1: c1.s, difficulty: info.rt.difficulty | 0, pLen: info.rt.length,
        });
        list.push(ei);
      }
      this._pisteEdges.set(info.p.id, list);
    }

    // --- walk links
    const lives = this.nodes.filter((n) => !n.dead);
    const addWalk = (a, b, free) => {
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      const rise = b.y - a.y;
      if (free || rise <= MAX_WALK_RISE) this._addEdge('walk', a.id, b.id, d, d / SKIER.WALK_SPEED + Math.max(0, rise) * WALK_RISE_COST / SKIER.WALK_SPEED);
      if (free || -rise <= MAX_WALK_RISE) this._addEdge('walk', b.id, a.id, d, d / SKIER.WALK_SPEED + Math.max(0, -rise) * WALK_RISE_COST / SKIER.WALK_SPEED);
    };
    const shares = (a, b) => a.owners.some((o) => b.owners.includes(o));
    const linked = new Set();
    const link = (a, b, free) => {
      const k = a.id < b.id ? a.id * 100000 + b.id : b.id * 100000 + a.id;
      if (linked.has(k)) return;
      linked.add(k);
      addWalk(a, b, free);
    };
    for (let i = 0; i < lives.length; i++) {
      for (let j = i + 1; j < lives.length; j++) {
        const a = lives[i], b = lives[j];
        if (a.kind === 'building' || b.kind === 'building') continue;
        if (shares(a, b)) continue;
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        const R = (a.kind === 'home' || b.kind === 'home') ? HOME_WALK_RADIUS : WALK_LINK_RADIUS;
        if (d <= R) link(a, b);
      }
    }
    // buildings. The village is a hub: a building whose footprint lies within HOME_WALK_RADIUS (+ the home's own
    // half-size) of the home building walks straight to the home node. Elsewhere a building links to the 3 nearest
    // non-building nodes within WALK_LINK_RADIUS (same rule as pistes and lifts) measured from its footprint edge.
    const homeNs = this.homeNodes.map((i) => this.nodes[i]);
    for (const b of lives) {
      if (b.kind !== 'building') continue;
      for (const homeN of homeNs) {
        const hh = homeN.fp ? Math.max(homeN.fp.hw, homeN.fp.hd) : 9;
        if (b.fp && footprintDist(b.fp, homeN.fp ? homeN.fp.x : homeN.x, homeN.fp ? homeN.fp.z : homeN.z) <= HOME_WALK_RADIUS + hh) link(b, homeN, true);
      }
      const cand = [];
      for (const n of lives) {
        if (n.kind === 'building') continue;
        if (n.kind === 'home') continue;   // villages: hub rule above
        const d = Math.min(Math.hypot(n.x - b.x, n.z - b.z), b.fp ? footprintDist(b.fp, n.x, n.z) : Infinity);
        if (d <= BUILDING_ACCESS_RADIUS) cand.push([d, n]);
      }
      cand.sort((x, y) => x[0] - y[0]);
      for (let i = 0; i < Math.min(3, cand.length); i++) link(b, cand[i][1], true);
    }

    void terrain;
    // nodes sorted by altitude (descent DP of the lift model)
    const ord = [];
    for (const n of this.nodes) if (!n.dead) ord.push(n.id);
    ord.sort((p, q) => this.nodes[p].y - this.nodes[q].y);
    this._yOrder = Int32Array.from(ord);
    this._computeSectors();
    this._computeDynamic();
  }

  // ------------------------------------------------------------------ dynamic part (open flags, wind, last ride)
  _computeDynamic() {
    const g = this.game, st = g.state;
    const minutes = st.time.minutes;
    const dayLive = st.time.phase === 'day';
    const liftsDone = dayLive && minutes >= TIME.LAST_RIDE_MIN;
    const nodes = this.nodes, edges = this.edges;
    const pOpen = new Map();
    for (const p of st.pistes) pOpen.set(p.id, p.open !== false);
    const lOpen = new Map();
    for (const l of st.lifts) lOpen.set(l.id, l.open !== false);
    const wind = g.weather;

    for (const e of edges) {
      if (e.kind === 'piste') { e.served = pOpen.get(e.pisteId) !== false; e.usable = e.served; }
      else if (e.kind === 'lift' || e.kind === 'down') {
        e.served = lOpen.get(e.liftId) !== false;
        const rt = g.lifts.getRuntime(e.liftId);
        const windy = !!(rt && wind && wind.windClosed && wind.windClosed(rt.type));
        e.runs = e.served && !windy;          // operating today (ignores the 16:30 stop): lift values use this
        const down = e.kind === 'down';
        e.usable = e.runs && (down || !liftsDone); // riding down: until the end of the day (lines are cleared)
        if (rt) {
          e.ride = rt.rideTime;
          if (down) { e.time = rt.rideTime + (rt.downEma || 0); e.cost = downCost(e.time); } else e.cost = rt.rideTime + (rt.waitEma || 0);
        }
      } else { e.served = true; e.usable = true; }
    }

    // reachability from home
    const reach = (flag, roots) => {
      const seen = new Uint8Array(nodes.length);
      const stack = [];
      for (const h of roots) { if (h >= 0 && !seen[h]) { seen[h] = 1; stack.push(h); } }
      while (stack.length) {
        const u = stack.pop();
        for (const ei of this.out[u]) {
          const e = edges[ei];
          if (flag && !e[flag]) continue;
          if (!seen[e.to]) { seen[e.to] = 1; stack.push(e.to); }
        }
      }
      return seen;
    };
    this._reachTopo = reach(null, this.homeNodes);
    // reverse reachability: nodes from which a village can be reached (dead-end detection)
    {
      const back = new Uint8Array(nodes.length);
      const stack = [];
      for (const h of this.homeNodes) if (h >= 0 && !back[h]) { back[h] = 1; stack.push(h); }
      while (stack.length) {
        const u = stack.pop();
        for (const ei of this.inc[u]) { const f = edges[ei].from; if (!back[f]) { back[f] = 1; stack.push(f); } }
      }
      this._backTopo = back;
    }
    this._reachServed = reach('served', this.homeNodes);
    // served piste meters reachable from each village (arrival weights)
    this._homeReach = this.homeNodes.map((h) => {
      const sn = reach('served', [h]);
      let m = 0;
      for (const e of edges) if (e.kind === 'piste' && e.served && sn[e.from]) m += e.len;
      return m;
    });
    // the same per skier level: only over pistes the level skis (FIT >= 0), counting those it enjoys. A beginner does
    // not arrive at a village whose lifts only lead to reds (he would leave at once: "nothing for me")
    this._homeReachL = this.homeNodes.map((h) => [0, 1, 2, 3].map((L) => {
      const seen = new Uint8Array(nodes.length), stack = [h];
      let m = 0;
      if (h < 0) return 0;
      seen[h] = 1;
      while (stack.length) {
        const u = stack.pop();
        for (const ei of this.out[u]) {
          const e = edges[ei];
          if (!e.served) continue;
          if (e.kind === 'piste') { const f = FIT[L][Math.max(0, Math.min(3, e.difficulty))]; if (f < 0) continue; if (f > 0) m += e.len; }
          if (!seen[e.to]) { seen[e.to] = 1; stack.push(e.to); }
        }
      }
      return m;
    }));
    const cl = [0, 0, 0, 0];
    for (const e of edges) {
      if (e.kind === 'piste' && e.served && this._reachServed[e.from]) cl[Math.max(0, Math.min(3, e.difficulty))] += e.len;
    }
    this._connLen = cl;

    // per edge: levels allowed on it for the level-aware ways home (pistes: compatible or short "too hard" bits)
    if (this._eLvl.length !== edges.length) this._eLvl = new Uint8Array(edges.length);
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      let m = 15;
      if (e.kind === 'piste') {
        m = 0;
        for (let L = 0; L < 4; L++) { const f = FIT[L][e.difficulty]; if (f >= 0 || (f === -1 && (e.pLen || e.len) <= CHOICE.HARD_TOL)) m |= 1 << L; }
      }
      this._eLvl[i] = m;
    }
    // route tables (shared kinds + one per village)
    this._routeTargets = this._targets();
    this._runRoutes();
    // the same "home" routes with every running lift usable: bottleneck of a missed return after 16:30
    for (let h = 0; h < this.homeNodes.length; h++) {
      this._routesHomeDay[h] = this._dijkstraInto([this.homeNodes[h]], this._routesHomeDay[h], 'runs');
    }
    this._routesHomeDay.length = this.homeNodes.length;
    this._computeLiftValues();
    this.version++;
  }

  _targets() {
    const st = this.game.state;
    const targets = { home: [], food: [], cafe: [], rental: [], school: [] };
    for (const h of this.homeNodes) targets.home.push(h);
    for (const b of st.buildings) {
      if (b.open === false) continue;
      const n = this._bnode.get(b.id);
      if (n === undefined || isBaseBuilding(b)) continue;
      if (b.type === 'restaurant' || b.type === 'summitRestaurant') targets.food.push(n);
      else if (b.type === 'cafe') targets.cafe.push(n);
      else if (b.type === 'rental') targets.rental.push(n);
      else if (b.type === 'school') targets.school.push(n);
    }
    return targets;
  }

  _runRoutes() {
    const tg = this._routeTargets || this._targets();
    // riding down is for going home only (food / rental / school routes never download)
    for (const k of KINDS) this._routes[k] = this._dijkstraInto(tg[k], this._routes[k], 'usable', -1, k === 'home');
    for (let h = 0; h < this.homeNodes.length; h++) this._routesHome[h] = this._dijkstraInto([this.homeNodes[h]], this._routesHome[h]);
    this._routesHome.length = this.homeNodes.length;
    if (this._eLvl.length === this.edges.length) {
      // only levels with a "too hard" difficulty need their own table (FIT rows without negatives = any-level table)
      for (let h = 0; h < this.homeNodes.length; h++) {
        for (let L = 0; L < 4; L++) this._routesHomeL[h * 4 + L] = LEVEL_LIMITED[L] ? this._dijkstraInto([this.homeNodes[h]], this._routesHomeL[h * 4 + L], 'usable', L) : null;
      }
      this._routesHomeL.length = this.homeNodes.length * 4;
    }
  }

  /**
   * Live route costs (LIFT_MODEL §3.1 d): every lift edge costs ride + getWait(liftId) (s-sim), then the route tables
   * (5 kinds + one per village) are recomputed in place. Lift values are not touched. Called by lifts.tick every
   * QUEUE.ROUTE_REFRESH s-sim. Cheap (< 1 ms on ~2000 nodes).
   * @param {(liftId:number, down:boolean)=>number} getWait  down: wait of the line at the top for riding down
   */
  refreshLiftCosts(getWait) {
    if (this._dirty || this._building || !this.edges.length) return;
    for (const e of this.edges) {
      if (e.kind === 'lift') e.cost = (e.ride || 0) + (getWait(e.liftId, false) || 0);
      else if (e.kind === 'down') { e.time = (e.ride || 0) + (getWait(e.liftId, true) || 0); e.cost = downCost(e.time); }
    }
    this._runRoutes();
  }

  _dijkstra(targets) { return this._dijkstraInto(targets, null); }

  /**
   * reverse Dijkstra into `out` (reused when the size matches). flag 'runs': running lifts count even after 16:30.
   * level >= 0: only pistes compatible with that skier level (this._eLvl). down = false: no riding down
   */
  _dijkstraInto(targets, out, flag = 'usable', level = -1, down = true) {
    const N = this.nodes.length;
    const day = flag === 'runs';
    if (!out || out.dist.length !== N) out = { dist: new Float32Array(N), next: new Int32Array(N) };
    const dist = out.dist, next = out.next;
    dist.fill(INF); next.fill(-1);
    const heap = this._heap;
    heap.clear();
    for (const t of targets) { dist[t] = 0; heap.push(0, t); }
    const edges = this.edges, inc = this.inc;
    const lb = level >= 0 ? 1 << level : 0, eLvl = this._eLvl;
    while (heap.size) {
      const u = heap.popVal();
      const du = dist[u];
      for (const ei of inc[u]) {
        const e = edges[ei];
        const ek = e.kind;
        if (ek === 'down' && !down) continue;
        if (!(day && (ek === 'lift' || ek === 'down') ? e.runs : e.usable)) continue;
        if (lb && !(eLvl[ei] & lb)) continue;
        const nd = du + e.cost;
        if (nd < dist[e.from]) { dist[e.from] = nd; next[e.from] = ei; heap.push(nd, e.from); }
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ lift model: base areas (topology only)
  /**
   * Base areas ("sectors", LIFT_MODEL §3.1 c): lift bottoms and villages linked on foot (<= BASE_WALK m of walk links)
   * form one base area; every node gets the base area it reaches downhill (pistes + walks) at the least cost.
   * Names: the village it contains, else the nearest named place of the map (`map.areas`), else "<longest lift> area".
   */
  _computeSectors() {
    const nodes = this.nodes, edges = this.edges, N = nodes.length;
    const isBase = new Uint8Array(N);
    for (const h of this.homeNodes) isBase[h] = 1;
    for (const e of edges) if (e.kind === 'lift') isBase[e.from] = 1;
    this._isBase = isBase;
    // union-find of bases linked on foot
    const par = new Int32Array(N);
    for (let i = 0; i < N; i++) par[i] = i;
    const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const unite = (x, y) => { const ra = find(x), rb = find(y); if (ra !== rb) par[rb] = ra; };
    for (let b = 0; b < N; b++) {
      if (!isBase[b]) continue;
      for (const e1 of this.out[b]) {          // at most two walk links, BASE_WALK metres in all
        const w1 = edges[e1];
        if (w1.kind !== 'walk' || w1.len > BASE_WALK) continue;
        if (isBase[w1.to]) unite(b, w1.to);
        for (const e2 of this.out[w1.to]) {
          const w2 = edges[e2];
          if (w2.kind === 'walk' && isBase[w2.to] && w1.len + w2.len <= BASE_WALK) unite(b, w2.to);
        }
      }
    }
    // sector records
    const sector = new Int32Array(N).fill(-1);
    const sectors = [];
    const idOf = new Map();
    const graph = this;
    for (let b = 0; b < N; b++) {
      if (!isBase[b]) continue;
      const r = find(b);
      let id = idOf.get(r);
      if (id === undefined) {
        id = sectors.length; idOf.set(r, id);
        sectors.push({
          id, homeIdx: -1, x: 0, z: 0, n: 0, nameKey: null, lift: 0, liftLen: 0, liftIds: [],
          get name() { return graph.sectorName(this.id); },
        });
      }
      const s = sectors[id];
      sector[b] = id;
      s.x += nodes[b].x; s.z += nodes[b].z; s.n++;
      const hi = this.homeNodes.indexOf(b);
      if (hi >= 0 && (s.homeIdx < 0 || hi < s.homeIdx)) s.homeIdx = hi;
    }
    for (const s of sectors) { s.x /= Math.max(1, s.n); s.z /= Math.max(1, s.n); }
    for (const e of edges) {
      if (e.kind !== 'lift') continue;
      const s = sectors[sector[e.from]];
      if (!s) continue;
      s.liftIds.push(e.liftId);
      if (e.len > s.liftLen) { s.liftLen = e.len; s.lift = e.liftId; }
    }
    // every node -> base area reached downhill at the least cost (reverse multi-source Dijkstra on pistes + walks)
    const dist = new Float32Array(N).fill(INF);
    const heap = this._heap;
    heap.clear();
    for (let b = 0; b < N; b++) if (isBase[b]) { dist[b] = 0; heap.push(0, b); }
    while (heap.size) {
      const u = heap.popVal();
      const du = dist[u];
      for (const ei of this.inc[u]) {
        const e = edges[ei];
        if (e.kind === 'lift' || e.kind === 'down') continue;
        const nd = du + e.cost;
        if (nd < dist[e.from] && !isBase[e.from]) { dist[e.from] = nd; sector[e.from] = sector[u]; heap.push(nd, e.from); }
      }
    }
    // names: villages first, then the named places of the map (each place names one area, nearest first)
    const map = this.game.map || {};
    const areas = Array.isArray(map.areas) ? map.areas : [];
    const R = 0.3 * (map.size || 2000);
    const pairs = [];
    for (const s of sectors) {
      if (s.homeIdx >= 0) continue;
      for (let i = 0; i < areas.length; i++) {
        const d = Math.hypot(areas[i].x - s.x, areas[i].z - s.z);
        if (d <= R) pairs.push([d, s.id, i]);
      }
    }
    pairs.sort((p, q) => p[0] - q[0]);
    const usedArea = new Set();
    for (const [, sid, ai] of pairs) {
      const s = sectors[sid];
      if (s.nameKey || usedArea.has(ai)) continue;
      s.nameKey = areas[ai].nameKey; usedArea.add(ai);
    }
    this._sector = sector;
    this.sectors = sectors;
  }

  // ------------------------------------------------------------------ lift model: values (LIFT_MODEL §3.1 a-b)
  _scratch(N, E) {
    let S = this._valScratch;
    if (!S || S.N < N || S.E < E) {
      const n = Math.max(N, 16) + 64, m = Math.max(E, 16) + 128;
      S = this._valScratch = {
        N: n, E: m,
        eTo: new Int32Array(m), eFrom: new Int32Array(m), trav: new Uint8Array(m), eLen: new Float32Array(m),
        piste: new Uint8Array(m), isLift: new Uint8Array(m), eDiff: new Uint8Array(m), ePid: new Int32Array(m),
        gainL: new Float32Array(m * 4), timeL: new Float32Array(m * 4),
        outS: new Int32Array(n + 1), outL: new Int32Array(m), incS: new Int32Array(n + 1), incL: new Int32Array(m),
        stamp: new Int32Array(n), mask: new Uint16Array(n), mask2: new Uint16Array(n), done: new Uint16Array(n),
        baseMask: new Uint16Array(n), stack: new Int32Array(n * 17 + 16), ahead: new Uint32Array(n * 4),
        fwdH: new Uint16Array(n), backH: new Uint16Array(n), baseRun: new Uint8Array(n),
        cur: 0,
      };
    }
    return S;
  }

  /**
   * Bit-parallel BFS (FIFO) over the CSR arrays: every bit of `rootBits[i]` spreads from roots[i] along edges whose
   * `trav` has that bit (travAll: bit 4 = any level, spread to every bit). dir 0 = forward (out), 1 = backward (inc).
   * Edge `skip` (a lift edge) is excluded, with its 'down' edge (riding that lift down). Early stop: returns -1 as soon as node `watch` holds all of `watchBits` (nothing lost).
   * `meters` (forward only): metres of piste edges leaving reached nodes, per bit (0..4).
   * @returns {number} stamp of the reached nodes (S.stamp[n] === stamp, bits in mask[n]) or -1 (stopped early)
   */
  _bfsBits(S, N, roots, rootBits, dir, mask, skip, travAll, watch = -1, watchBits = 0, meters = null) {
    const stamp = S.stamp, queue = S.stack, trav = S.trav, done = S.done, piste = S.piste, eLen = S.eLen;
    const cur = ++S.cur;
    const cap = queue.length;
    const skipB = skip >= 0 && this.edges[skip] && this.edges[skip].down >= 0 ? this.edges[skip].down : -1;
    let qh = 0, qt = 0;
    if (meters) meters[0] = meters[1] = meters[2] = meters[3] = meters[4] = 0;
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i];
      if (r < 0) continue;
      const b = rootBits[i];
      if (stamp[r] !== cur) { stamp[r] = cur; mask[r] = 0; done[r] = 0; }
      if ((mask[r] & b) !== b) { mask[r] |= b; if (qt < cap) queue[qt++] = r; }
    }
    if (watch >= 0 && stamp[watch] === cur && (mask[watch] & watchBits) === watchBits) return -1;
    const S0 = dir ? S.incS : S.outS, L0 = dir ? S.incL : S.outL, other = dir ? S.eFrom : S.eTo;
    while (qh < qt) {
      const u = queue[qh++];
      const nb = mask[u] & ~done[u];
      if (!nb) continue;
      done[u] |= nb;
      for (let k = S0[u], k1 = S0[u + 1]; k < k1; k++) {
        const ei = L0[k];
        if (ei === skip || ei === skipB) continue;
        const tv = travAll ? (trav[ei] & 16 ? 0xffff : 0) : trav[ei];
        const add = nb & tv;
        if (!add) continue;
        if (meters && piste[ei]) {
          const l = eLen[ei];
          if (add & 1) meters[0] += l; if (add & 2) meters[1] += l; if (add & 4) meters[2] += l; if (add & 8) meters[3] += l; if (add & 16) meters[4] += l;
        }
        const v = other[ei];
        if (stamp[v] !== cur) { stamp[v] = cur; mask[v] = 0; done[v] = 0; }
        const nw = add & ~mask[v];
        if (nw) {
          mask[v] |= nw;
          if (v === watch && (mask[v] & watchBits) === watchBits) return -1;
          if (qt < cap) queue[qt++] = v;
        }
      }
    }
    return cur;
  }

  _computeLiftValues() {
    const g = this.game, st = g.state;
    const nodes = this.nodes, edges = this.edges, N = nodes.length, E = edges.length;
    const S = this._scratch(N, E);
    const { eTo, eFrom, trav, eLen, piste, isLift, eDiff, ePid, gainL, timeL, outS, outL, incS, incL, baseRun } = S;
    const TOL = CHOICE.HARD_TOL;
    const FW = [CHOICE.FIT_W['-1'], CHOICE.FIT_W[0], CHOICE.FIT_W[1], CHOICE.FIT_W[2]]; // index f + 1
    const quality = new Map();
    for (const p of st.pistes) quality.set(p.id, p.quality == null ? 1 : p.quality);
    const spd = [0, 1, 2, 3].map((L) => 1 / (PISTE.SKI_SPEED[L] * 0.8 * TRAVEL.SKI_SPEED_SCALE));
    // --- flat edge arrays. trav bits 0..3 = traversable by level L (compatible piste / walk / running lift), bit 4 = any level
    for (let i = 0; i < E; i++) {
      const e = edges[i];
      eTo[i] = e.to; eFrom[i] = e.from; eLen[i] = e.len; piste[i] = 0; isLift[i] = 0; eDiff[i] = 0; ePid[i] = 0;
      let tv = 0;
      if (e.kind === 'walk') {
        tv = 31;
        for (let L = 0; L < 4; L++) { gainL[i * 4 + L] = 0; timeL[i * 4 + L] = e.cost; }
      } else if (e.kind === 'lift' || e.kind === 'down') { tv = e.runs ? 31 : 0; isLift[i] = 1; } // down: reach / way back only, no descent value
      else if (e.usable) {
        piste[i] = 1; eDiff[i] = e.difficulty; ePid[i] = e.pisteId;
        tv = 16;
        const drop = Math.max(0, -e.dy) * (0.7 + 0.3 * (quality.get(e.pisteId) ?? 1));
        for (let L = 0; L < 4; L++) {
          const f = FIT[L][e.difficulty];
          if (f >= 0 || (f === -1 && (e.pLen || e.len) <= TOL)) {
            tv |= 1 << L;
            gainL[i * 4 + L] = drop * FW[f + 1];
            timeL[i * 4 + L] = e.len * spd[L];
          }
        }
      }
      trav[i] = tv;
    }
    let k = 0;
    for (let n = 0; n < N; n++) { outS[n] = k; for (const ei of this.out[n]) outL[k++] = ei; }
    outS[N] = k; k = 0;
    for (let n = 0; n < N; n++) { incS[n] = k; for (const ei of this.inc[n]) incL[k++] = ei; }
    incS[N] = k;
    // operating bases: villages + bottoms of running lifts
    baseRun.fill(0, 0, N);
    for (const h of this.homeNodes) baseRun[h] = 1;
    for (const e of edges) if (e.kind === 'lift' && e.runs) baseRun[e.from] = 1;

    // --- a) descent DP per level on nodes sorted by altitude (2 passes absorb small uphill walks)
    if (this._vDown.length !== N * 4) { this._vDown = new Float32Array(N * 4); this._tDown = new Float32Array(N * 4); this._exit = new Uint8Array(N * 4); }
    const vD = this._vDown, tD = this._tDown, ex = this._exit;
    vD.fill(0); tD.fill(0); ex.fill(0);
    const ahead = S.ahead, sectorOfN = this._sector, isBaseT = this._isBase;   // ahead: base areas reachable downhill (bits)
    ahead.fill(0, 0, N * 4);
    const ord = this._yOrder;
    for (let pass = 0; pass < 2; pass++) {
      for (let oi = 0; oi < ord.length; oi++) {
        const n = ord[oi];
        if (n >= N) continue;
        const isB = baseRun[n];
        const own = isBaseT[n] && sectorOfN[n] >= 0 ? (1 << (sectorOfN[n] & 31)) : 0;
        for (let L = 0; L < 4; L++) {
          let best = isB ? 0 : -1e9, bestT = 0, ok = isB, ah = own;
          const bit = 1 << L;
          for (let q = outS[n], q1 = outS[n + 1]; q < q1; q++) {
            const ei = outL[q];
            if (!(trav[ei] & bit) || isLift[ei]) continue;
            const ti = eTo[ei] * 4 + L;
            ah |= ahead[ti];
            if (!ex[ti]) continue;
            ok = 1;
            const v = gainL[ei * 4 + L] + vD[ti];
            if (v > best) { best = v; bestT = timeL[ei * 4 + L] + tD[ti]; }
          }
          const ni = n * 4 + L;
          ahead[ni] = ah;
          ex[ni] = ok;
          vD[ni] = best > 0 ? best : 0;
          tD[ni] = ok ? bestT : 0;
        }
      }
    }

    // --- baselines: compatible meters reached from the villages (5 bits: levels + any)
    const homes = this.homeNodes, H = Math.min(homes.length, MAX_HOMES);
    const rootBits31 = homes.map(() => 31);
    const D = [0, 0, 0, 0, 0], M = [0, 0, 0, 0, 0], DH = [0, 0, 0, 0, 0], MH = [0, 0, 0, 0, 0];
    const homeCache = [];   // per village: {len, bits} of its own forward reach (several villages only)
    const curBase = this._bfsBits(S, N, homes, rootBits31, 0, S.mask, -1, false, -1, 0, D);
    const reachedBase = S.baseMask;
    for (let n = 0; n < N; n++) reachedBase[n] = S.stamp[n] === curBase ? S.mask[n] : 0;
    // village bitmasks: forward reach from each village (fwdH) and backward "can get back to it" (backH), any level
    const hBits = homes.slice(0, H).map((_, i) => 1 << i);
    const homesH = homes.slice(0, H);
    const fwdH = S.fwdH, backH = S.backH;
    let c = this._bfsBits(S, N, homesH, hBits, 0, S.mask2, -1, true);
    for (let n = 0; n < N; n++) fwdH[n] = S.stamp[n] === c ? S.mask2[n] : 0;
    c = this._bfsBits(S, N, homesH, hBits, 1, S.mask2, -1, true);
    for (let n = 0; n < N; n++) backH[n] = S.stamp[n] === c ? S.mask2[n] : 0;

    // --- per lift
    const sector = this._sector, isBaseTopo = this._isBase;
    const pidMax = st.pistes.reduce((m, p) => Math.max(m, p.id | 0), 0) + 1;
    if (!S.pStamp || S.pStamp.length < pidMax * 4) S.pStamp = new Int32Array(pidMax * 4 + 64);
    const pStamp = S.pStamp;
    const vMax = [0, 0, 0, 0];
    const lifts = [];
    for (let li = 0; li < E; li++) {
      const e = edges[li];
      if (e.kind !== 'lift') continue;
      const top = e.to;
      const val = {
        vSki: [0, 0, 0, 0], tDown: [0, 0, 0, 0], nVar: [0, 0, 0, 0], trap: [true, true, true, true], unlock: [0, 0, 0, 0],
        unlockLen: 0, unlockShare: 0, unlockShareHome: 0, returnFor: 0, strand: 0,
        baseBottom: sector[e.from] ?? -1, baseTop: top < sector.length ? sector[top] : -1,
        alts: [], basesAhead: new Uint32Array(4), role: 'loop', roleTarget: null,
        ahead1: [0, 0, 0, 0], vW: 0, anyMask: 0, isCarpet: g.lifts.getRuntime(e.liftId)?.type === 'carpet',
      };
      // basin of the top (descent, no lift, other bases not crossed): variety + difficulties
      const cur = ++S.cur;
      const stamp = S.stamp, mask = S.mask, stack = S.stack;
      let sp = 0;
      stamp[top] = cur; mask[top] = 31; stack[sp++] = top;
      const maskL = e.maskL || (e.maskL = [0, 0, 0, 0]);
      maskL[0] = maskL[1] = maskL[2] = maskL[3] = 0;
      let anyMask = 0;
      while (sp > 0) {
        const u = stack[--sp];
        if (u !== top && baseRun[u]) continue;
        const mu = mask[u];
        for (let q = outS[u], q1 = outS[u + 1]; q < q1; q++) {
          const ei = outL[q];
          if (isLift[ei]) continue;
          const add = mu & trav[ei];
          if (!add) continue;
          if (piste[ei]) {
            const d = 1 << eDiff[ei];
            if (add & 16) anyMask |= d;
            for (let L = 0; L < 4; L++) {
              if (!(add & (1 << L))) continue;
              maskL[L] |= d;
              const ps = ePid[ei] * 4 + L;
              if (ps < pStamp.length && pStamp[ps] !== cur) { pStamp[ps] = cur; val.nVar[L]++; }
            }
          }
          const v = eTo[ei];
          if (stamp[v] !== cur) { stamp[v] = cur; mask[v] = 0; }
          const nw = add & ~mask[v];
          if (nw) { mask[v] |= nw; if (sp < stack.length) stack[sp++] = v; }
        }
      }
      e.mask = anyMask; val.anyMask = anyMask;
      for (let L = 0; L < 4; L++) {
        const ti = top * 4 + L;
        val.trap[L] = !e.runs || !ex[ti];
        val.tDown[L] = tD[ti];
        const v = val.trap[L] ? 0 : vD[ti] * (1 + CHOICE.VARIETY_STEP * Math.min(CHOICE.VARIETY_MAX, Math.max(0, val.nVar[L] - 1)));
        val.vSki[L] = Math.round(v);
        if (v > vMax[L]) vMax[L] = v;
        val.vW += LEVEL_MIX[L] * v;
      }
      for (let L = 0; L < 4; L++) val.ahead1[L] = ahead[top * 4 + L];
      // unlock: compatible meters reachable from the villages only through this lift
      if (e.runs && (reachedBase[e.from] & 16)) {
        // stops early (nothing lost) as soon as the top is reached without this lift with every level it had
        const cu = this._bfsBits(S, N, homes, rootBits31, 0, S.mask, li, false, top, reachedBase[top], M);
        if (cu >= 0) {
          let share = 0;
          for (let L = 0; L < 4; L++) {
            val.unlock[L] = Math.max(0, Math.round(D[L] - M[L]));
            if (D[L] > 0) share += LEVEL_MIX[L] * val.unlock[L] / D[L];
          }
          val.unlockLen = Math.max(0, Math.round(D[4] - M[4]));
          val.unlockShare = Math.max(0, Math.min(1, share));
        }
      }
      // several villages: share of what the bottom's OWN village reaches that needs this lift (a valley village's /
      // parking's gondola up to the ski area is its access lift even when another village reaches the same runs)
      const bsec = this.sectors[val.baseBottom];
      // (only for small bases, <= 3 lifts leave it: a big village never depends on one lift for 80 % of its reach)
      if (e.runs && homes.length > 1 && bsec && bsec.homeIdx >= 0 && bsec.liftIds.length <= 3 && val.unlockShare < CHOICE.ACCESS_SHARE) {
        const hi = bsec.homeIdx;
        let hc = homeCache[hi];
        if (!hc) { // what this village reaches (metres, any level) and with which bits, once per village
          const c0 = this._bfsBits(S, N, [homes[hi]], rootBits31, 0, S.mask, -1, false, -1, 0, DH);
          const bits = new Uint16Array(N);
          for (let n = 0; n < N; n++) bits[n] = S.stamp[n] === c0 ? S.mask[n] : 0;
          hc = homeCache[hi] = { len: DH[4], bits };
        }
        if (hc.len > 0) {
          // stops early (nothing lost) when the top is reached without this lift with every bit it had
          const cu = this._bfsBits(S, N, [homes[hi]], rootBits31, 0, S.mask, li, false, top, hc.bits[top], MH);
          if (cu >= 0) val.unlockShareHome = Math.max(0, Math.min(1, (hc.len - MH[4]) / hc.len));
        }
      }
      // returnFor: places reached from village h that can no longer get back to h without this lift
      if (e.runs && H > 0) {
        // stops early when the bottom still gets back to every village it could (then the lift changes nothing)
        const cb = this._bfsBits(S, N, homesH, hBits, 1, S.mask2, li, true, e.from, backH[e.from]);
        let rf = 0;
        const m2 = S.mask2;
        if (cb >= 0) for (let n = 0; n < N; n++) {
          const keep = S.stamp[n] === cb ? m2[n] : 0;
          rf |= fwdH[n] & backH[n] & ~keep;
        }
        if (rf) {
          let strand = 0;
          for (let i = 0; i < E; i++) {
            if (!piste[i]) continue;
            const f = eFrom[i];
            const keep = S.stamp[f] === cb ? m2[f] : 0;
            if (fwdH[f] & backH[f] & ~keep) strand += eLen[i];
          }
          val.strand = Math.round(strand);
        }
        val.returnFor = rf;
      }
      e.val = val;
      lifts.push(e);
    }
    this.vSkiMax = vMax;

    // --- transport value: a lift whose top is another base area (gondola up to a village / mid station) is worth the
    // best lift skiers board there (x CHOICE.LINK_V per hop, 3 hops), with that lift's ride + descent as extra time
    for (const e of lifts) { e.val.vLink = [0, 0, 0, 0]; e.val.tLink = [0, 0, 0, 0]; }
    for (let pass = 0; pass < 3; pass++) {
      for (const e of lifts) {
        const val = e.val;
        if (!e.runs || val.baseTop < 0 || val.baseTop === val.baseBottom) continue;
        for (let L = 0; L < 4; L++) {
          let best = 0, bt = 0;
          for (const o of lifts) {
            const ov = o.val;
            if (o === e || !o.runs || ov.baseBottom !== val.baseTop || ov.trap[L]) continue;
            const own = ov.vSki[L], lk = ov.vLink[L] * CHOICE.LINK_V;
            const v = own >= lk ? own : lk;
            if (v > best) { best = v; bt = (o.ride || 0) + (own >= lk ? ov.tDown[L] : ov.tLink[L]); }
          }
          val.vLink[L] = Math.round(best); val.tLink[L] = bt;
        }
      }
    }

    // --- second pass: alternatives, bases ahead, role
    const sectors = this.sectors;
    for (const e of lifts) {
      const val = e.val;
      const a = nodes[e.from];
      const cands = [];
      for (const o of lifts) {
        if (o === e || o.val.baseBottom !== val.baseBottom || val.baseBottom < 0) continue;
        const b = nodes[o.from];
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        if (d > ALT_DIST) continue;
        if (val.isCarpet !== o.val.isCarpet) continue;   // a carpet is no alternative to a real lift (and back)
        if (o.val.vW >= 0.7 * val.vW || (o.val.baseTop === val.baseTop && o.val.vW >= 0.4 * val.vW)) cands.push([d, o.liftId]);
      }
      cands.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      for (let i = 0; i < Math.min(3, cands.length); i++) val.alts.push(cands[i][1]);
      for (let L = 0; L < 4; L++) {
        let m = val.ahead1[L];
        if (val.baseTop >= 0) m |= 1 << (val.baseTop & 31);
        for (const o of lifts) {
          if (o.val.trap[L] || o.val.baseBottom < 0) continue;
          if (val.ahead1[L] & (1 << (o.val.baseBottom & 31))) m |= o.val.ahead1[L];
        }
        val.basesAhead[L] = m >>> 0;
      }
      // role (priority order)
      const bottom = sectors[val.baseBottom];
      const bottomHome = bottom ? bottom.homeIdx : -1;
      let retH = -1;
      for (let h = 0; h < H; h++) {
        if (!(val.returnFor & (1 << h))) continue;
        const hs = sector[homes[h]];
        if (hs !== val.baseBottom) { retH = h; break; }
      }
      const rt = g.lifts.getRuntime(e.liftId);
      if (bottomHome >= 0 && (val.unlockShare >= CHOICE.ACCESS_SHARE || val.unlockShareHome >= CHOICE.ACCESS_SHARE_HOME)) { val.role = 'access'; val.roleTarget = null; }
      else if (retH >= 0) { val.role = 'return'; val.roleTarget = sector[homes[retH]] ?? null; val.returnHome = retH; }
      else if (val.baseTop >= 0 && val.baseTop !== val.baseBottom) { val.role = 'link'; val.roleTarget = val.baseTop; }
      else if ((rt && rt.type === 'carpet') || (!val.trap[0] && val.vSki[0] > 0 && !(val.anyMask & 12))) { val.role = 'beginner'; val.roleTarget = null; }
      else { val.role = 'loop'; val.roleTarget = null; }
    }
  }

  // ------------------------------------------------------------------ lift model: public queries
  /**
   * Value card of a lift (LIFT_MODEL §3.1 b), recomputed on every network / open / wind change (graph.version).
   * @returns {null|{vSki:number[],tDown:number[],nVar:number[],trap:boolean[],unlock:number[],unlockLen:number,
   *   unlockShare:number,unlockShareHome:number,returnFor:number,strand:number,baseBottom:number,baseTop:number,alts:number[],
   *   basesAhead:Uint32Array,role:'access'|'return'|'link'|'beginner'|'loop',roleTarget:number|null,
   *   vLink:number[],tLink:number[]}}  vLink/tLink: transport value (best lift at the top base area) and its extra time
   */
  liftValue(liftId) {
    this._flush();
    const ei = this._liftEdge.get(liftId);
    if (ei === undefined) return null;
    return this.edges[ei].val || null;
  }

  /** base area of a node (-1 none) */
  sectorOf(n) { return n >= 0 && n < this._sector.length ? this._sector[n] : -1; }

  /** display name of a base area (follows the language) */
  sectorName(id) {
    const s = this.sectors[id];
    if (!s) return '';
    if (s.homeIdx >= 0) return this.homeName(s.homeIdx);
    if (s.nameKey) return t(s.nameKey);
    const l = this.game.state.lifts.find((x) => x.id === s.lift);
    return t('map.area.sector', { name: l ? l.name : '?' });
  }

  /** display name of village index h (homeNodes order); an arrival base (parking...): its name / its type name */
  homeName(h) {
    const n = this.nodes[this.homeNodes[h]];
    const b = n ? this.game.state.buildings.find((x) => x.id === n.ref) : null;
    if (b && b.nameKey) return t(b.nameKey);
    if (b && b.type !== 'home') {
      if (typeof b.name === 'string' && b.name) return b.name;
      if (hasKey(`building.name.${b.type}`)) return t(`building.name.${b.type}`);
    }
    const m = this.game.map;
    return m && m.nameKey ? t(m.nameKey) : t('piste.net.village');
  }

  /** village index of a home node (-1 if the node is not a village) */
  homeIdxOfNode(n) { return n >= 0 ? this.homeNodes.indexOf(n) : -1; }

  /**
   * Nodes a level-L skier of village h can be at during the day (walks, pistes of his level, running lifts up, whatever
   * the time: the 16:30 stop is ignored). Used to put the skiers of a loaded game back on the slopes.
   * @returns {Uint8Array} 1 = reachable
   */
  reachableFrom(h, L) {
    this._flush();
    const seen = new Uint8Array(this.nodes.length), root = this.homeNodes[h] ?? -1;
    if (root < 0) return seen;
    const stack = [root];
    seen[root] = 1;
    while (stack.length) {
      for (const ei of this.out[stack.pop()]) {
        const e = this.edges[ei];
        if (seen[e.to] || e.kind === 'down') continue;
        if (e.kind === 'lift' ? !e.runs : !e.usable || !(this._eLvl[ei] & (1 << L))) continue;
        seen[e.to] = 1; stack.push(e.to);
      }
    }
    return seen;
  }

  /** village a skier starting at `node` belongs to: the one with the shortest route, else the nearest (-1: no village) */
  homeIndexOf(node) {
    this._flush();
    const H = this.homeNodes.length;
    if (!H) return -1;
    const direct = this.homeNodes.indexOf(node);
    if (direct >= 0) return direct;
    let best = -1, bd = INF * 0.5;
    for (let h = 0; h < H; h++) {
      const r = this._routesHome[h];
      if (r && node >= 0 && node < r.dist.length && r.dist[node] < bd) { bd = r.dist[node]; best = h; }
    }
    if (best >= 0) return best;
    const n = this.nodes[node];
    if (!n) return 0;
    return Math.max(0, this.homeNodes.indexOf(this.nearestHome(n.x, n.z)));
  }

  /**
   * Route table to village h (live costs: ride + average wait). With a skier level L and his node: the way home on
   * pistes compatible with L when there is one from that node, else the any-level table (he skis the hard one).
   * Falls back to the multi-source table for an unknown village.
   */
  routeHome(h, L = -1, node = -1) {
    this._flush();
    if (L >= 0 && node >= 0 && h >= 0) {
      const r = this._routesHomeL[h * 4 + L];
      if (r && node < r.dist.length && r.dist[node] < INF * 0.5) return r;
    }
    return (h >= 0 && this._routesHome[h]) || this._routes.home;
  }

  /**
   * Day plan of a skier who just arrived (skiers.js _planDay): forward Dijkstra from `root` over what a level-L skier
   * may use to get somewhere: walks (time x CHOICE.WALK_AV), compatible pistes (same rule as the level-aware ways home:
   * FIT >= 0 or a short "too hard" bit <= CHOICE.HARD_TOL), lifts usable now (ride + CHOICE.WAIT_AV x average wait).
   * Never rides down; at most CHOICE.PLAN_WALK_MAX m on foot in all (walk links chain up on flat ground). Per node:
   * `cost` (felt seconds), `gain` (pleasure metres skied on the way, as the lift values count them), `foot` (1: reached
   * on foot only) and `prev` (edge into the node, -1 at the root). `waitOf(liftId)` = the wait a skier expects there
   * (s-sim; default: the lift edge's average wait). Cached per (root, level) for the graph version and at most `ttl`
   * s-sim of the caller's clock (lines move), so a morning of arrivals costs a few Dijkstras.
   * @returns {{cost:Float32Array, gain:Float32Array, foot:Uint8Array, prev:Int32Array}|null}
   */
  planTree(root, L, now = 0, waitOf = null, ttl = 2) {
    this._flush();
    const N = this.nodes.length;
    if (!(root >= 0 && root < N) || !(L >= 0 && L < 4) || this._eLvl.length !== this.edges.length) return null;
    if (!this._plans || this._plansVer !== this.version) { this._plans = new Map(); this._plansVer = this.version; }
    const key = root * 4 + L;
    let tr = this._plans.get(key);
    if (tr && now - tr.at <= ttl && now >= tr.at) return tr;
    if (!tr) { tr = { cost: new Float32Array(N), gain: new Float32Array(N), walk: new Float32Array(N), foot: new Uint8Array(N), prev: new Int32Array(N), at: 0 }; this._plans.set(key, tr); }
    tr.at = now;
    const { cost, gain, walk, foot, prev } = tr;
    cost.fill(INF); gain.fill(0); walk.fill(0); foot.fill(0); prev.fill(-1);
    foot[root] = 1;
    const WMAX = CHOICE.PLAN_WALK_MAX;
    const edges = this.edges, out = this.out, eLvl = this._eLvl, lb = 1 << L;
    const FW = CHOICE.FIT_W;
    const heap = this._heap;
    heap.clear();
    cost[root] = 0; heap.push(0, root);
    while (heap.size) {
      const u = heap.popVal();
      const cu = cost[u];
      for (const ei of out[u]) {
        const e = edges[ei];
        const k = e.kind;
        if (k === 'down' || !e.usable) continue;
        let c, gn = 0, wk = 0;
        if (k === 'walk') { wk = e.len; if (walk[u] + wk > WMAX) continue; c = e.cost * CHOICE.WALK_AV; }
        else if (k === 'lift') { const ride = e.ride || 0; c = ride + CHOICE.WAIT_AV * (waitOf ? waitOf(e.liftId) : Math.max(0, e.cost - ride)); }
        else {
          if (!(eLvl[ei] & lb)) continue;
          c = e.cost;
          gn = Math.max(0, -e.dy) * (FW[FIT[L][e.difficulty]] ?? 0);
        }
        const nd = cu + c;
        if (nd < cost[e.to]) { cost[e.to] = nd; gain[e.to] = gain[u] + gn; walk[e.to] = walk[u] + wk; foot[e.to] = k === 'walk' ? foot[u] : 0; prev[e.to] = ei; heap.push(nd, e.to); }
      }
    }
    return tr;
  }

  /** descent value / exit flag of a node for a level (0 when unknown) */
  vDownAt(n, L) { const i = n * 4 + L; return i >= 0 && i < this._vDown.length ? this._vDown[i] : 0; }
  exitAt(n, L) { const i = n * 4 + L; return i >= 0 && i < this._exit.length ? this._exit[i] === 1 : false; }

  /**
   * The lift of the way back to village h from `node` (every running lift counted, even after 16:30) with the
   * largest `getWait` (the bottleneck named when a skier misses the last lift home). 0 when there is none.
   */
  homeBottleneck(h, node, getWait) {
    const r = this._routesHomeDay[h];
    if (!r || node < 0 || node >= r.next.length || r.dist[node] >= INF * 0.5) return 0;
    let n = node, best = 0, bw = -1, guard = 0;
    while (guard++ < 400) {
      const ei = r.next[n];
      if (ei < 0) break;
      const e = this.edges[ei];
      if (e.kind === 'lift' || e.kind === 'down') { const w = getWait(e.liftId, e.kind === 'down') || 0; if (w > bw) { bw = w; best = e.liftId; } }
      n = e.to;
    }
    return best;
  }

  /**
   * Way home to village h from `node` for level L (table of routeHome): `out.time` = real travel time in s-sim (riding
   * down counted as ride + wait, without its route penalty; INF when there is no way), `out.lift` = it rides a lift
   * (up or down), `out.up` = it rides a lift UP (deadline 16:30; riding down only: the last descent, later),
   * `out.board` = s-sim until boarding the LAST lift of the route (the way to its line + the line; runs at the real
   * pace of level L, BOARD_SKI_K): the deadline only concerns that boarding, the ride and the runs after it still go on
   * once the lifts have stopped (0 without a lift).
   * Walks the route once, no allocation. @returns {object} out
   */
  homeRoute(h, node, L, out) {
    const r = this.routeHome(h, L, node);
    out.time = INF; out.lift = false; out.up = false; out.board = INF;
    if (node < 0 || node >= r.next.length || r.dist[node] >= INF * 0.5) return out;
    const kSki = BOARD_SKI_K[L] || 1;
    let n = node, guard = 0, time = 0, lift = false, up = false, board = 0, tb = 0;   // tb: time at the level's pace
    while (guard++ < 400) {
      const ei = r.next[n];
      if (ei < 0) break;
      const e = this.edges[ei];
      if (e.kind === 'down') {
        const t = e.time || e.ride || 0;
        board = tb + Math.max(0, t - (e.ride || 0));
        time += t; tb += t; lift = true;
      } else {
        if (e.kind === 'lift') { board = tb + Math.max(0, e.cost - (e.ride || 0)); lift = up = true; }
        time += e.cost; tb += e.kind === 'piste' ? e.cost * kSki : e.cost;
      }
      n = e.to;
    }
    out.time = time; out.lift = lift; out.up = up; out.board = board;
    return out;
  }

  /** true when the route to village h from `node` (for skier level L, see routeHome) rides at least one lift (up or down) */
  homeRouteUsesLift(h, node, L = -1) {
    const r = this.routeHome(h, L, node);
    if (node < 0 || node >= r.next.length || r.dist[node] >= INF * 0.5) return false;
    let n = node, guard = 0;
    while (guard++ < 400) {
      const ei = r.next[n];
      if (ei < 0) return false;
      const e = this.edges[ei];
      if (e.kind === 'lift' || e.kind === 'down') return true;
      n = e.to;
    }
    return false;
  }
}

const EMPTY = [];
/** a village, or a building whose type is an arrival base (BUILDINGS[type].base: parking...) */
export function isBaseBuilding(b) { return !!b && (b.type === 'home' || !!(BUILDINGS[b.type] && BUILDINGS[b.type].base)); }
/** route cost of riding a lift down (time = ride + wait): an open run home is preferred unless about twice as long */
function downCost(time) { return time * QUEUE.DOWN_COST_K + QUEUE.DOWN_PENALTY; }
function isLiftKind(k) { return k === 'liftBottom' || k === 'liftTop'; }

// ------------------------------------------------------------------ connection rule for tools / UI
// Same rule as the graph build above, evaluated for a hypothetical point (piste being drawn, lift being placed) or
// an existing one. Pure function of the game state (+ the current graph for the "live" flags).

/** candidate kinds by role, in order of preference ("in" = where skiers come from, "out" = where they go) */
const LINK_ROLES = {
  pisteStart: { dir: 'in', piste: true, order: ['liftTop', 'pisteEnd', 'piste', 'home', 'pisteStart', 'liftBottom'] },
  pisteEnd: { dir: 'out', piste: true, order: ['liftBottom', 'piste', 'pisteStart', 'home', 'pisteEnd', 'liftTop'] },
  liftBottom: { dir: 'in', piste: false, order: ['pisteEnd', 'piste', 'home', 'liftTop', 'pisteStart', 'liftBottom'] },
  liftTop: { dir: 'out', piste: false, order: ['pisteStart', 'piste', 'home', 'liftBottom', 'pisteEnd', 'liftTop'] },
};
export const LINK_RULE = { radius: WALK_LINK_RADIUS, homeRadius: HOME_WALK_RADIUS, maxRise: MAX_WALK_RISE, merge: MERGE_DIST };
const _door = { x: 0, y: 0, z: 0 };

/**
 * What a network point at (x,z) would be connected to, following the graph rule.
 * @param {object} game
 * @param {'pisteStart'|'pisteEnd'|'liftBottom'|'liftTop'} role what the point is
 * @param {number} x @param {number} z
 * @param {{y?:number, ignorePiste?:number, ignoreLift?:number}} [opts]
 * @returns {{link: Link|null, near: Link|null, candidates: Link[]}} `link` = best valid connection (live ones first),
 *   `near` = when there is none, the closest rejected candidate (`why`: 'far' | 'steep') for a helpful message.
 *   Link = {kind:'liftTop'|'liftBottom'|'pisteStart'|'pisteEnd'|'piste'|'home', id, name, type, nameKey, x, y, z,
 *           dist, rise (m climbed on foot, >0 = uphill), walk (true if skiers walk, false if merged/junction),
 *           live (inbound: reachable from a village / outbound: leads back to a village), why}
 */
export function findLink(game, role, x, z, opts = {}) {
  const R = LINK_ROLES[role];
  const res = { link: null, near: null, candidates: [] };
  if (!R) return res;
  const st = game.state, T = game.terrain;
  const y0 = opts.y ?? (T ? T.baseHeightAt(x, z) : 0);
  const gr = game.graph;
  const live = (key) => {
    if (!gr || typeof gr.nodeByKey !== 'function') return null;
    const n = gr.nodeByKey(key);
    if (n < 0) return false;
    return R.dir === 'in' ? gr.nodeReached(n) : gr.nodeReturns(n);
  };
  const cand = [];
  const nodeKinds = new Set(['liftTop', 'liftBottom', 'pisteStart', 'pisteEnd']);
  // a walk from the point to a target (out) or from a target to the point (in)
  const push = (kind, id, px, py, pz, extra, radius, merged) => {
    const dist = Math.hypot(px - x, pz - z);
    if (dist > radius * 2.5) return;
    const rise = R.dir === 'out' ? py - y0 : y0 - py;
    const c = { kind, id, x: px, y: py, z: pz, dist, rise, walk: !merged, live: null, why: null, ...extra };
    if (dist > radius) c.why = 'far';
    else if (!merged && rise > MAX_WALK_RISE) c.why = 'steep';
    cand.push(c);
  };
  // lift stations
  for (const l of st.lifts || []) {
    if (opts.ignoreLift != null && l.id === opts.ignoreLift) continue;
    const rt = game.lifts?.getRuntime?.(l.id);
    if (!rt) continue;
    for (const [kind, px, py, pz] of [['liftBottom', rt.ax, rt.ay, rt.az], ['liftTop', rt.bx, rt.by, rt.bz]]) {
      const d = Math.hypot(px - x, pz - z);
      push(kind, l.id, px, py, pz, { name: l.name, type: l.type }, WALK_LINK_RADIUS, d <= MERGE_DIST && nodeKinds.has(role));
    }
  }
  // piste starts / ends
  for (const p of st.pistes || []) {
    if (opts.ignorePiste != null && p.id === opts.ignorePiste) continue;
    const rt = game.pistes?.getRuntime?.(p.id);
    if (!rt || !(rt.n >= 2)) continue;
    const P = rt.polyline, k = (rt.n - 1) * 3;
    const extra = { name: p.name, difficulty: rt.difficulty | 0 };
    for (const [kind, px, py, pz] of [['pisteStart', P[0], P[1], P[2]], ['pisteEnd', P[k], P[k + 1], P[k + 2]]]) {
      push(kind, p.id, px, py, pz, extra, WALK_LINK_RADIUS, Math.hypot(px - x, pz - z) <= MERGE_DIST);
    }
  }
  // the nearest piste line (junction): merged for a piste end point, a walk for a lift station
  const np = game.pistes?.nearestPoint?.(x, z, WALK_LINK_RADIUS * 2.5, opts.ignorePiste);
  if (np) {
    const p = st.pistes.find((q) => q.id === np.pisteId);
    const rt = game.pistes.getRuntime(np.pisteId);
    if (p && rt) {
      const extra = { name: p.name, difficulty: rt.difficulty | 0 };
      const atStart = np.s < END_SNAP, atEnd = np.s > rt.length - END_SNAP;
      if (R.piste || (!atStart && !atEnd)) {
        // a piste end snapping near another piste's start / end is merged with that node (graph: union)
        const kind = atStart ? 'pisteStart' : atEnd ? 'pisteEnd' : 'piste';
        const py = T ? T.baseHeightAt(np.x, np.z) : y0;
        push(kind, p.id, np.x, py, np.z, { ...extra, line: true }, WALK_LINK_RADIUS, R.piste);
      }
    }
  }
  // villages (door of each home building) and arrival bases (parking...)
  for (const b of st.buildings || []) {
    if (!isBaseBuilding(b)) continue;
    const d = game.buildings?.doorPosition?.(b.id, _door);
    const hx = d ? d.x : b.x, hz = d ? d.z : b.z;
    const hy = d && Number.isFinite(d.y) ? d.y : (T ? T.baseHeightAt(hx, hz) : y0);
    push('home', b.id, hx, hy, hz, { nameKey: b.nameKey || null }, HOME_WALK_RADIUS, false);
  }
  // live flags + ranking
  for (const c of cand) {
    if (c.kind === 'home') c.live = true;
    else if (c.kind === 'liftTop') c.live = live('lt:' + c.id);
    else if (c.kind === 'liftBottom') c.live = live('lb:' + c.id);
    else if (c.kind === 'pisteStart') c.live = live('ps:' + c.id);
    else if (c.kind === 'pisteEnd') c.live = live('pe:' + c.id);
    else c.live = live((R.dir === 'in' ? 'ps:' : 'pe:') + c.id);   // joining a piste line: its top is reached / its end leads on
  }
  const rank = (c) => (c.live === false ? 100 : 0) + R.order.indexOf(c.kind) * 10 + Math.min(9.9, c.dist / 30);
  const ok = cand.filter((c) => !c.why).sort((a, b) => rank(a) - rank(b));
  res.candidates = ok;
  res.link = ok[0] || null;
  if (!res.link) {
    // the closest rejected one (relative to its own radius) explains what is missing
    let best = null, bs = Infinity;
    for (const c of cand) {
      const s = c.dist / (c.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS) + (c.why === 'steep' ? 0 : 0.5);
      if (s < bs) { bs = s; best = c; }
    }
    res.near = best;
  }
  return res;
}

/**
 * Where skiers would come from to reach a building placed at (x,z,rot): same rule as the graph build (network points
 * within WALK_LINK_RADIUS of the footprint edge, the village within HOME_WALK_RADIUS + its half-size).
 * @param {{ignoreBuilding?:number}} [opts]
 * @returns {{link: Link|null, near: Link|null, candidates: Link[]}} Link as in findLink (dist = metres from the
 *   footprint edge, fx/fz = closest footprint point, live = that point is reached from a village).
 */
export function findBuildingLink(game, type, x, z, rot = 0, opts = {}) {
  const st = game.state, T = game.terrain, gr = game.graph;
  const def = BUILDINGS[type] || { w: 8, d: 8 };
  const fp = { x, z, cos: Math.cos(rot), sin: Math.sin(rot), hw: def.w / 2, hd: def.d / 2 };
  const res = { link: null, near: null, candidates: [] };
  const live = (key) => {
    if (!gr || typeof gr.nodeByKey !== 'function') return null;
    const n = gr.nodeByKey(key);
    return n < 0 ? false : gr.nodeReached(n);
  };
  const cand = [];
  const push = (kind, id, px, pz, extra, dist, radius, key) => {
    if (dist > radius * 2.5) return;
    const f = footprintNearest(fp, px, pz);
    cand.push({ kind, id, x: px, y: T ? T.baseHeightAt(px, pz) : 0, z: pz, fx: f.x, fz: f.z, dist, rise: 0, walk: true,
      live: kind === 'home' ? true : live(key), why: dist > radius ? 'far' : null, ...extra });
  };
  for (const b of st.buildings || []) {
    if (!isBaseBuilding(b) || b.id === opts.ignoreBuilding) continue;
    const hd = BUILDINGS[b.type] || BUILDINGS.home || { w: 18, d: 18 };
    const hh = Math.max(hd.w, hd.d) / 2;   // same measure as the graph build (home centre + half-size)
    const dd = game.buildings?.doorPosition?.(b.id, _door);
    const hx = dd ? dd.x : b.x, hz = dd ? dd.z : b.z;
    push('home', b.id, hx, hz, { nameKey: b.nameKey || null }, Math.max(0, footprintDist(fp, b.x, b.z) - hh), HOME_WALK_RADIUS);
  }
  for (const l of st.lifts || []) {
    const rt = game.lifts?.getRuntime?.(l.id);
    if (!rt) continue;
    const extra = { name: l.name, type: l.type };
    push('liftBottom', l.id, rt.ax, rt.az, extra, footprintDist(fp, rt.ax, rt.az), WALK_LINK_RADIUS, 'lb:' + l.id);
    push('liftTop', l.id, rt.bx, rt.bz, extra, footprintDist(fp, rt.bx, rt.bz), WALK_LINK_RADIUS, 'lt:' + l.id);
  }
  for (const p of st.pistes || []) {
    const rt = game.pistes?.getRuntime?.(p.id);
    if (!rt || !(rt.n >= 2)) continue;
    const P = rt.polyline, k = (rt.n - 1) * 3;
    const extra = { name: p.name, difficulty: rt.difficulty | 0 };
    push('pisteEnd', p.id, P[k], P[k + 2], extra, footprintDist(fp, P[k], P[k + 2]), WALK_LINK_RADIUS, 'pe:' + p.id);
    push('pisteStart', p.id, P[0], P[2], extra, footprintDist(fp, P[0], P[2]), WALK_LINK_RADIUS, 'ps:' + p.id);
  }
  const np = game.pistes?.nearestPoint?.(x, z, WALK_LINK_RADIUS * 2.5 + Math.max(fp.hw, fp.hd));
  if (np) {
    const p = st.pistes.find((q) => q.id === np.pisteId);
    const rt = game.pistes.getRuntime(np.pisteId);
    if (p && rt && np.s >= END_SNAP && np.s <= rt.length - END_SNAP) {
      push('piste', p.id, np.x, np.z, { name: p.name, difficulty: rt.difficulty | 0, line: true },
        footprintDist(fp, np.x, np.z), WALK_LINK_RADIUS, 'ps:' + p.id);
    }
  }
  const order = ['home', 'liftBottom', 'liftTop', 'pisteEnd', 'piste', 'pisteStart'];
  const rank = (c) => (c.live === false ? 100 : 0) + order.indexOf(c.kind) * 0.5 + Math.min(9.9, c.dist / 10);
  const ok = cand.filter((c) => !c.why).sort((a, b) => rank(a) - rank(b));
  res.candidates = ok;
  res.link = ok[0] || null;
  if (!res.link) {
    let best = null, bs = Infinity;
    for (const c of cand) {
      const s = c.dist / (c.kind === 'home' ? HOME_WALK_RADIUS : WALK_LINK_RADIUS);
      if (s < bs) { bs = s; best = c; }
    }
    res.near = best;
  }
  return res;
}
