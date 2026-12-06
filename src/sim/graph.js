// Peakside — navigation graph (owner: sim agent). Contract: docs/ARCHITECTURE.md "Graph".
//
// Nodes: home door, building doors, lift bottoms/tops, piste starts/ends, piste junctions.
// Edges: 'piste' (one segment of a piste between two nodes), 'lift' (bottom -> top), 'walk' (short links).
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
  PISTE, LIFTS, TIME, FIT, SKIER, BUILDINGS, HOME_WALK_RADIUS, WALK_LINK_RADIUS, BUILDING_ACCESS_RADIUS, WALK_MAX_RISE,
} from '../config/balance.js';

const MERGE_DIST = 6;          // piste/lift end points closer than this share one node
const END_SNAP = 12;           // a junction within this arc distance of a piste end snaps to that end
const MAX_WALK_RISE = WALK_MAX_RISE; // walk links never climb more than this
const SKI_AVG = PISTE.SKI_SPEED[1] * 0.9;
const LIFT_QUEUE_COST = 20;    // assumed average wait (s) in route costs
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

  /** FIT value (-2..2) of the best piste reachable downhill from the lift's top, for a skier level */
  liftFitness(edge, level) {
    const e = typeof edge === 'number' ? this.edges[edge] : edge;
    if (!e || !e.mask) return -2;
    const row = FIT[Math.max(0, Math.min(3, level | 0))];
    let best = -2;
    for (let d = 0; d < 4; d++) if ((e.mask & (1 << d)) && row[d] > best) best = row[d];
    return best;
  }

  /** meters of pistes reachable from home AND served by lifts, per difficulty [green, blue, red, black] */
  /** home nodes with arrival weights (served piste meters reachable from each; equal when none) */
  homeWeights() {
    this._flush();
    const tot = this._homeReach.reduce((a, b) => a + b, 0);
    return this.homeNodes.map((n, i) => ({ node: n, w: tot > 0 ? this._homeReach[i] : 1 }));
  }

  /** nearest home node to a point */
  nearestHome(x, z) {
    this._flush();
    let best = this.homeNode, bd = Infinity;
    for (const h of this.homeNodes) { const n = this.nodes[h]; const d = (n.x - x) ** 2 + (n.z - z) ** 2; if (d < bd) { bd = d; best = h; } }
    return best;
  }

  connectedPisteLength() { this._flush(); return this._connLen.slice(); }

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
    const reachable = this.nodeReached(e.from), returns = this.nodeReturns(e.to);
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

  _addEdge(kind, from, to, len, cost, extra) {
    const id = this.edges.length;
    const e = {
      id, kind, from, to, len, cost, pisteId: 0, liftId: 0, s0: 0, s1: 0, difficulty: 0,
      usable: true, served: true, mask: 0, dy: this.nodes[to].y - this.nodes[from].y,
    };
    if (extra) Object.assign(e, extra);
    this.edges.push(e);
    this.out[from].push(id);
    this.inc[to].push(id);
    return id;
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
    this._keys.clear(); this._bnode.clear(); this._liftEdge.clear(); this._pisteEdges.clear();

    // --- home + building doors
    const home = st.buildings.find((b) => b.type === 'home');
    this.homeNode = -1; this.homeNodes = [];
    for (const b of st.buildings) {
      const d = g.buildings.doorPosition(b.id, _tmp);
      if (!d) continue;
      if (b.type === 'home') {
        const hid = this._addNode('home', this.homeNodes.length ? 'h' + b.id : 'h', d.x, d.y, d.z, b.id, 'b' + b.id, 'home');
        this.nodes[hid].fp = this._footprint(b);
        this._bnode.set(b.id, hid);
        this.homeNodes.push(hid);
        if (this.homeNode < 0) this.homeNode = hid;
      }
    }
    for (const b of st.buildings) {
      if (b.type === 'home') continue;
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

    // --- lift edges
    for (const { l, rt, a, b } of liftInfos) {
      const cost = rt.rideTime + LIFT_QUEUE_COST;
      const ei = this._addEdge('lift', this._find(a), this._find(b), rt.length, cost, { liftId: l.id });
      this._liftEdge.set(l.id, ei);
    }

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
          pisteId: info.p.id, s0: c0.s, s1: c1.s, difficulty: info.rt.difficulty | 0,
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
      if (free || rise <= MAX_WALK_RISE) this._addEdge('walk', a.id, b.id, d, d / SKIER.WALK_SPEED + Math.max(0, rise) * 1.2 / SKIER.WALK_SPEED);
      if (free || -rise <= MAX_WALK_RISE) this._addEdge('walk', b.id, a.id, d, d / SKIER.WALK_SPEED + Math.max(0, -rise) * 1.2 / SKIER.WALK_SPEED);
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
      else if (e.kind === 'lift') {
        e.served = lOpen.get(e.liftId) !== false;
        const rt = g.lifts.getRuntime(e.liftId);
        const windy = !!(rt && wind && wind.windClosed && wind.windClosed(rt.type));
        e.usable = e.served && !windy && !liftsDone;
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
    const cl = [0, 0, 0, 0];
    for (const e of edges) {
      if (e.kind === 'piste' && e.served && this._reachServed[e.from]) cl[Math.max(0, Math.min(3, e.difficulty))] += e.len;
    }
    this._connLen = cl;

    // lift masks: pistes reachable downhill from each top (no lifts, home not crossed)
    const seenN = new Int32Array(nodes.length).fill(-1);
    for (const e of edges) {
      if (e.kind !== 'lift') continue;
      let mask = 0;
      const stack = [e.to];
      seenN[e.to] = e.id;
      let guard = 0;
      while (stack.length && guard++ < 4000) {
        const u = stack.pop();
        for (const ei of this.out[u]) {
          const f = edges[ei];
          if (f.kind === 'lift') continue;
          if (f.kind === 'piste') { if (f.usable) mask |= 1 << f.difficulty; }
          else if (nodes[f.to].kind === 'home' || f.len > WALK_LINK_RADIUS) continue;
          if (seenN[f.to] !== e.id) { seenN[f.to] = e.id; stack.push(f.to); }
        }
      }
      e.mask = mask;
    }

    // route tables
    const targets = { home: [], food: [], cafe: [], rental: [], school: [] };
    for (const h of this.homeNodes) targets.home.push(h);
    for (const b of st.buildings) {
      if (b.open === false) continue;
      const n = this._bnode.get(b.id);
      if (n === undefined || b.type === 'home') continue;
      if (b.type === 'restaurant' || b.type === 'summitRestaurant') targets.food.push(n);
      else if (b.type === 'cafe') targets.cafe.push(n);
      else if (b.type === 'rental') targets.rental.push(n);
      else if (b.type === 'school') targets.school.push(n);
    }
    for (const k of KINDS) this._routes[k] = this._dijkstra(targets[k]);
  }

  _dijkstra(targets) {
    const N = this.nodes.length;
    const dist = new Float32Array(N).fill(INF);
    const next = new Int32Array(N).fill(-1);
    const heap = this._heap;
    heap.clear();
    for (const t of targets) { dist[t] = 0; heap.push(0, t); }
    const edges = this.edges, inc = this.inc;
    while (heap.size) {
      const u = heap.popVal();
      const du = dist[u];
      // lazy deletion: skip stale entries by re-checking via a visited trick
      for (const ei of inc[u]) {
        const e = edges[ei];
        if (!e.usable) continue;
        const nd = du + e.cost;
        if (nd < dist[e.from]) { dist[e.from] = nd; next[e.from] = ei; heap.push(nd, e.from); }
      }
    }
    return { dist, next };
  }
}

const EMPTY = [];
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
  const y0 = opts.y ?? (T ? T.heightAt(x, z) : 0);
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
        const py = T ? T.heightAt(np.x, np.z) : y0;
        push(kind, p.id, np.x, py, np.z, { ...extra, line: true }, WALK_LINK_RADIUS, R.piste);
      }
    }
  }
  // villages (door of each home building)
  for (const b of st.buildings || []) {
    if (b.type !== 'home') continue;
    const d = game.buildings?.doorPosition?.(b.id, _door);
    const hx = d ? d.x : b.x, hz = d ? d.z : b.z;
    const hy = d && Number.isFinite(d.y) ? d.y : (T ? T.heightAt(hx, hz) : y0);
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
    cand.push({ kind, id, x: px, y: T ? T.heightAt(px, pz) : 0, z: pz, fx: f.x, fz: f.z, dist, rise: 0, walk: true,
      live: kind === 'home' ? true : live(key), why: dist > radius ? 'far' : null, ...extra });
  };
  for (const b of st.buildings || []) {
    if (b.type !== 'home' || b.id === opts.ignoreBuilding) continue;
    const hd = BUILDINGS.home || { w: 18, d: 18 };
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
