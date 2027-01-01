// Peakside playtest — placement planner of the bots. Finds lifts, pistes and buildings on the real terrain and
// validates every proposal with the game's own preview() (src/entities/lifts.js, pistes.js, buildings.js) and land
// rules (src/sim/zones.js), exactly like the player's tools. Generalises the "Montre-moi" suggestions
// (src/entities/hints.js): lifts from ANY base or lift top, pistes of a wanted colour from a lift top to a chosen base.
//
// Proposals: {kind:'lift', type, a, b, cost, ...} | {kind:'piste', points, width, difficulty, cost, length, ...} |
// {kind:'building', type, x, z, rot, cost}. Build them with BotContext.build() (bot/api.mjs).
import { LIFTS, PISTE, BUILDINGS, WALK_MAX_RISE, HOME_WALK_RADIUS, WALK_LINK_RADIUS, LIFT_TREE_CORRIDOR } from '../../../src/config/balance.js';

/** mean slope of a lift line that suits a piste of each colour beside it (the colour is the piste's steepest 50 m) */
export const SLOPE_FOR = [0.13, 0.27, 0.38, 0.5];
const END_OFFSET = 12;            // a piste starts / ends this far beside a station (hints.js)
const PISTE_W = PISTE.WIDTH_DEFAULT;

export class Planner {
  constructor(game) {
    this.game = game;
    this._cache = null;
  }

  invalidate() { this._cache = null; }

  get terr() { return this.game.terrain; }
  h(x, z) { return this.game.terrain.heightAt(x, z); }
  rock(x, z) { const t = this.game.terrain; return !!(t.isRock && (t.isRock(x, z) || t.isWater(x, z))); }

  // ------------------------------------------------------------------ the network as the bot sees it
  /** bases: villages (owned land) and parkings, [{id, type, x, z, y, door, idx}] (idx = graph.homeNodes index) */
  bases() {
    const g = this.game, out = [];
    const idxOf = new Map();
    (g.graph.homeNodes || []).forEach((n, i) => { const node = g.graph.nodes[n]; if (node) idxOf.set(node.ref, i); });
    for (const b of g.state.buildings) {
      if (b.type !== 'home' && !BUILDINGS[b.type]?.base) continue;
      if (g.zones && g.zones.enabled && !g.zones.ownedAt(b.x, b.z)) continue;
      const d = { x: b.x, y: 0, z: b.z };
      g.buildings.doorPosition(b.id, d);
      out.push({ id: b.id, type: b.type, x: b.x, z: b.z, y: this.h(d.x, d.z), door: { x: d.x, z: d.z }, idx: idxOf.get(b.id) ?? -1 });
    }
    return out;
  }

  /** lifts with their stations, [{id, type, ax, az, ay, bx, bz, by, len, base}] (base = id of the base at its bottom) */
  lifts() {
    const g = this.game, out = [];
    const bases = this.bases();
    for (const l of g.state.lifts) {
      const rt = g.lifts.getRuntime(l.id);
      if (!rt) continue;
      const ay = rt.ay ?? this.h(rt.ax, rt.az), by = rt.by ?? this.h(rt.bx, rt.bz);
      let base = null, bd = Infinity;
      for (const b of bases) {
        const d = Math.hypot(b.door.x - rt.ax, b.door.z - rt.az);
        if (d < HOME_WALK_RADIUS && d < bd && ay - b.y <= WALK_MAX_RISE) { bd = d; base = b.id; }
      }
      out.push({ id: l.id, type: l.type, ax: rt.ax, az: rt.az, ay, bx: rt.bx, bz: rt.bz, by, len: Math.hypot(rt.bx - rt.ax, rt.bz - rt.az), base });
    }
    return out;
  }

  /** served piste metres each level enjoys from each base: Map baseId -> [L0..L3] (graph._homeReachL) */
  reach() {
    const g = this.game, out = new Map();
    g.graph.connectedPisteLength(); // flushes the graph
    const rl = g.graph._homeReachL || [];
    for (const b of this.bases()) out.set(b.id, b.idx >= 0 && rl[b.idx] ? rl[b.idx].slice() : [0, 0, 0, 0]);
    return out;
  }

  // ------------------------------------------------------------------ lifts
  /** land check of a lift line (maps with zones): {ok, cost} */
  landFor(a, b) {
    const z = this.game.zones;
    if (!z || !z.enabled) return { ok: true, cost: 0, q: null };
    const q = z.landForSegment(a, b, LIFT_TREE_CORRIDOR);
    return { ok: !q.locked, cost: q.cost || 0, q };
  }

  /**
   * Best lift of `type` whose bottom is within walking distance of one of `starts` ({x, z, y, rMin, rMax, maxRise}),
   * going uphill on ground of mean slope near opts.slope. Validated with lifts.preview + land.
   * opts: slope (target mean slope), lenPref (m), maxCost, avoid (penalise lines near existing lifts: true),
   *       higher (prefer high tops: 0..1), validate (max previews, 50)
   */
  liftFrom(starts, type, opts = {}) {
    const g = this.game, def = LIFTS[type], terr = this.terr;
    if (!def || !starts.length) return null;
    const chair = !def.ground;
    const lens = type === 'carpet' ? [55, 80, 110] : chair ? [300, 420, 560, 720, 900, 1150, 1400] : [160, 230, 300, 380, 470, 580];
    const slopeT = opts.slope ?? (type === 'carpet' ? 0.12 : chair ? 0.3 : 0.17);
    const lenPref = opts.lenPref ?? (type === 'carpet' ? 90 : chair ? 650 : 300);
    const maxStep = Math.min(def.maxSlope, Math.max(slopeT * 1.9, 0.3));
    const existing = this.lifts();
    const relief = Math.max(50, (terr.maxHeight || 300) - (starts[0].y ?? 0));
    const cands = [];
    const N = 12;
    starts.forEach((s0, si) => {
      const sy = s0.y ?? this.h(s0.x, s0.z);
      const rings = s0.rings || [30, 48, 66];
      for (const r of rings) {
        const na = r < 20 ? 8 : 16;
        for (let ai = 0; ai < na; ai++) {
          const ang = (ai / na) * Math.PI * 2;
          const ax = s0.x + Math.cos(ang) * r, az = s0.z + Math.sin(ang) * r;
          if (!terr.isInside(ax, az, 30) || this.rock(ax, az)) continue;
          const ay = this.h(ax, az);
          if (ay - sy > (s0.maxRise ?? WALK_MAX_RISE * 0.6)) continue;
          if (s0.maxDrop != null && sy - ay > s0.maxDrop) continue;   // from a lift top: the walk back up must exist too
          for (let di = 0; di < 24; di++) {
            const dir = (di / 24) * Math.PI * 2, dx = Math.cos(dir), dz = Math.sin(dir);
            for (const L of lens) {
              if (L > def.maxLen * 0.95) continue;
              const bx = ax + dx * L, bz = az + dz * L;
              if (!terr.isInside(bx, bz, 30)) continue;
              const by = this.h(bx, bz), rise = by - ay;
              if (rise < Math.max(8, L * 0.06)) continue;
              if (def.maxRise && rise > def.maxRise * 0.95) continue;
              const slope = rise / L;
              if (slope > def.maxSlope * 0.92) continue;
              let prev = ay, maxS = 0, dips = 0, rock = false;
              const step = L / N;
              for (let k = 1; k <= N; k++) {
                const x = ax + dx * step * k, z = az + dz * step * k;
                if (this.rock(x, z)) { rock = true; break; }
                const hh = this.h(x, z), sl = (hh - prev) / step;
                if (sl > maxS) maxS = sl;
                if (sl < -0.02) dips++;
                prev = hh;
              }
              if (rock) continue;
              let score = Math.abs(slope - slopeT) * 5 + Math.max(0, maxS - maxStep) * 3 + dips * 0.25
                + (Math.abs(L - lenPref) / lenPref) * 0.5 + r / 150 + (s0.penalty || 0) + si * 0.01;
              if (opts.higher) score -= opts.higher * (by - sy) / relief;
              if (opts.avoid !== false) {
                // a new line far from the others opens new ground (and does not cross them)
                for (const e of existing) {
                  const d = segDist(ax, az, bx, bz, e.ax, e.az, e.bx, e.bz);
                  if (d < 25) score += 3; else if (d < 70) score += (70 - d) / 45;
                }
              }
              cands.push({ score, a: { x: ax, z: az }, b: { x: bx, z: bz }, start: s0 });
            }
          }
        }
      }
    });
    cands.sort((p, q) => p.score - q.score);
    const maxV = opts.validate ?? 50;
    for (let i = 0, v = 0; i < cands.length && v < maxV; i++) {
      const c = cands[i];
      // skip near-duplicates of a candidate already refused
      v++;
      const land = this.landFor(c.a, c.b);
      if (!land.ok) continue;
      const res = g.lifts.preview(type, c.a, c.b);
      if (!res.valid) continue;
      const cost = res.cost + land.cost;
      if (opts.maxCost != null && cost > opts.maxCost) continue;
      return { kind: 'lift', type, a: c.a, b: c.b, cost, landCost: land.cost, length: res.length, rise: res.rise, slope: res.slope, ay: res.ay, by: res.by, from: c.start.label || null, score: c.score };
    }
    return null;
  }

  /** lift from a base (village / parking) */
  liftFromBase(base, type, opts = {}) {
    return this.liftFrom([{ x: base.door.x, z: base.door.z, y: base.y, label: 'base' + base.id }], type, opts);
  }

  /** lift starting beside the top of lift L (skiers walk over from its top), going higher */
  liftFromTop(L, type, opts = {}) {
    // the top exit: a few metres past the station, along the line
    const ux = (L.bx - L.ax) / (L.len || 1), uz = (L.bz - L.az) / (L.len || 1);
    const s = { x: L.bx + ux * 6, z: L.bz + uz * 6, y: L.by, rings: [10, 18, 25], maxRise: WALK_MAX_RISE * 0.5, maxDrop: WALK_MAX_RISE * 0.5, label: 'top' + L.id };
    return this.liftFrom([s], type, { higher: 0.6, ...opts });
  }

  /**
   * A long link lift (gondola, long chair) towards new ground: from near one of `starts` ({x, z, y?, r?: rings}) in
   * every direction, the longest valid line whose top is at least opts.gap metres from every existing station and has
   * room for a chair above it (a sector can grow there). opts: lens (m, longest first), gap (900), maxCost, tries (40).
   * @returns {object|null} lift proposal (+ start: index in `starts`)
   */
  linkFrom(starts, type, opts = {}) {
    const g = this.game, def = LIFTS[type], terr = this.terr;
    if (!def || !starts.length) return null;
    const max = def.maxLen * 0.93;
    const lens = (opts.lens || [2400, 2000, 1700, 1500, 1300, 1100, 900]).filter((l) => l <= max);
    const gap = opts.gap ?? 900;
    const existing = this.lifts();
    const cands = [];
    starts.forEach((s0, si) => {
      const sy = s0.y ?? this.h(s0.x, s0.z);
      for (const r of s0.rings || [30, 50, 70]) {
        for (let ai = 0; ai < 12; ai++) {
          const ang = (ai / 12) * Math.PI * 2;
          const ax = s0.x + Math.cos(ang) * r, az = s0.z + Math.sin(ang) * r;
          if (!terr.isInside(ax, az, 30) || this.rock(ax, az)) continue;
          const ay = this.h(ax, az);
          if (Math.abs(ay - sy) > WALK_MAX_RISE * 0.6) continue;
          for (let di = 0; di < 36; di++) {
            const dir = (di / 36) * Math.PI * 2, dx = Math.cos(dir), dz = Math.sin(dir);
            for (const L of lens) {
              const bx = ax + dx * L, bz = az + dz * L;
              if (!terr.isInside(bx, bz, 350) || this.rock(bx, bz)) continue;
              const rise = this.h(bx, bz) - ay;
              if (rise < 50 || (def.maxRise && rise > def.maxRise * 0.95)) continue;
              let near = false;
              for (const e of existing) if (Math.hypot(e.bx - bx, e.bz - bz) < gap || Math.hypot(e.ax - bx, e.az - bz) < gap) { near = true; break; }
              if (near) continue;
              cands.push({ a: { x: ax, z: az }, b: { x: bx, z: bz }, L, si, score: -L + si * 300 + r });
            }
          }
        }
      }
    });
    cands.sort((p, q) => p.score - q.score);
    const tries = opts.tries ?? 30;
    for (let i = 0, v = 0; i < cands.length && v < tries; i++) {
      const c = cands[i];
      const land = this.landFor(c.a, c.b);
      if (!land.ok) continue;
      const res = g.lifts.preview(type, c.a, c.b);
      if (!res.valid) continue;
      v++;
      const cost = res.cost + land.cost;
      if (opts.maxCost != null && cost > opts.maxCost) continue;
      // room for a chair above the top (else the link leads nowhere)
      const fake = { id: -1, type, ax: c.a.x, az: c.a.z, ay: res.ay, bx: c.b.x, bz: c.b.z, by: res.by, len: c.L, base: null };
      const up = this.liftFromTop(fake, 'chair2', { slope: 0.27, validate: 25 });
      if (!up) continue;
      // ... and a piste down from that chair (rock, cliffs and locked land refuse many)
      const upL = { id: -2, type: 'chair2', ax: up.a.x, az: up.a.z, ay: up.ay, bx: up.b.x, bz: up.b.z, by: up.by, len: Math.hypot(up.b.x - up.a.x, up.b.z - up.a.z), base: null };
      if (!this.pisteFrom(upL, 1, { to: 'own', budget: 60 })) continue;
      return { kind: 'lift', type, a: c.a, b: c.b, cost, landCost: land.cost, length: res.length, rise: res.rise, slope: res.slope, ay: res.ay, by: res.by, start: c.si };
    }
    return null;
  }

  // ------------------------------------------------------------------ pistes
  /**
   * Best piste from the top of lift L down to a destination: its own bottom, the bases (villages / parkings) or the
   * bottom of a lower lift. opts: target colour (0..3), to: 'any' | 'own' | baseId (only ends at that base or at a
   * lift whose bottom is at that base), long (prefer long pistes: km), budget (previews, 220), maxCost.
   * The colour closest to the target wins, then: short (or long), cheap, few bends.
   * @returns {object|null} proposal (difficulty may differ from the target: check it)
   */
  pisteFrom(L, target, opts = {}) {
    const g = this.game, terr = this.terr;
    const bases = this.bases(), lifts = this.lifts();
    let ux = L.bx - L.ax, uz = L.bz - L.az;
    const ul = Math.hypot(ux, uz) || 1;
    ux /= ul; uz /= ul;
    const nx = -uz, nz = ux;
    const to = opts.to ?? 'any';
    const bends = target === 1 ? [-60, 0, 60] : [-100, -50, 0, 50, 100];
    const budget = opts.budget ?? 220;
    let previews = 0, best = null, bestScore = Infinity;
    const triedEnds = [];
    for (const side of [1, -1]) {
      const start = { x: L.bx + nx * side * END_OFFSET + ux * 2, z: L.bz + nz * side * END_OFFSET + uz * 2 };
      if (!terr.isInside(start.x, start.z, 10) || this.rock(start.x, start.z)) continue;
      const sy = this.h(start.x, start.z);
      const ends = [];
      if (to === 'any' || to === 'own' || to === L.base) ends.push({ x: L.ax + nx * side * END_OFFSET - ux * 4, z: L.az + nz * side * END_OFFSET - uz * 4, w: 0 });
      if (to !== 'own') {
        for (const b of bases) {
          if (to !== 'any' && b.id !== to) continue;
          let dx = start.x - b.x, dz = start.z - b.z;
          const dl = Math.hypot(dx, dz) || 1;
          dx /= dl; dz /= dl;
          ends.push({ x: b.x + dx * 34, z: b.z + dz * 34, w: 0.1 });
        }
        for (const o of lifts) {
          if (o.id === L.id || o.ay > sy - 25 || Math.hypot(o.ax - start.x, o.az - start.z) > 1600) continue;
          if (to !== 'any' && o.base !== to) continue;
          const ox = (o.bx - o.ax) / (o.len || 1), oz = (o.bz - o.az) / (o.len || 1);
          for (const sd of [1, -1]) ends.push({ x: o.ax - oz * sd * END_OFFSET - ox * 4, z: o.az + ox * sd * END_OFFSET - oz * 4, w: 0.2 });
        }
      }
      for (const e of ends) {
        if (!terr.isInside(e.x, e.z, 10) || this.h(e.x, e.z) > sy - 8) continue;
        const ex = e.x - start.x, ez = e.z - start.z, el = Math.hypot(ex, ez) || 1;
        if (el < PISTE.MIN_LENGTH) continue;
        triedEnds.push(e);
        const px = -ez / el, pz = ex / el;
        for (const o1 of bends) {
          for (const o2 of bends) {
            if (previews >= budget) break;
            const p1 = { x: start.x + ex / 3 + px * o1, z: start.z + ez / 3 + pz * o1 };
            const p2 = { x: start.x + (2 * ex) / 3 + px * o2, z: start.z + (2 * ez) / 3 + pz * o2 };
            if (!terr.isInside(p1.x, p1.z, 12) || !terr.isInside(p2.x, p2.z, 12)) continue;
            const pts = o1 === 0 && o2 === 0 ? [start, { x: e.x, z: e.z }] : [start, p1, p2, { x: e.x, z: e.z }];
            previews++;
            const res = g.pistes.preview(pts, PISTE_W);
            if (!res.valid) continue;
            const landCost = res.land?.cost || 0;
            const cost = (res.cost || 0) + landCost;
            if (opts.maxCost != null && cost > opts.maxCost) continue;
            const d = res.difficulty | 0;
            const lenTerm = opts.long ? -res.length / 1200 : res.length / 900;
            const generic = lenTerm + cost / 60000 + (Math.abs(o1) + Math.abs(o2)) / 500 + e.w + (opts.avoidDup ? this._dupPenalty(res) : 0);
            const score = Math.abs(d - target) * 10 + (target <= 1 && d > target ? 8 : 0) + generic;
            if (score < bestScore) { bestScore = score; best = { kind: 'piste', points: (res.points || pts).map((p) => ({ x: p.x, z: p.z })), width: PISTE_W, difficulty: d, cost, landCost, length: res.length, from: L.id, score }; }
          }
        }
      }
    }
    return best;
  }

  /** a piste that would run on top of an existing one is worth less (variety) */
  _dupPenalty(res) {
    const g = this.game, P = res.polyline, n = res.n;
    if (!P || !n) return 0;
    let near = 0, tot = 0;
    for (let i = 0; i < n; i += 6) {
      tot++;
      const np = g.pistes.nearestPoint(P[i * 3], P[i * 3 + 2], 20);
      if (np) near++;
    }
    return tot ? (near / tot) * 1.5 : 0;
  }

  // ------------------------------------------------------------------ buildings
  /**
   * Best spot for a building of `type`: around a base door (opts.base, else the busiest base), or near the top of a
   * lift (opts.nearTop: summit restaurant, patrol posts). Facing the door; validated with buildings.preview + land.
   */
  building(type, opts = {}) {
    const g = this.game, def = BUILDINGS[type];
    if (!def) return null;
    const lifts = this.lifts();
    const spots = [];
    if (opts.at) spots.push({ x: opts.at.x, z: opts.at.z, rings: [26, 34, 44, 56, 70], face: opts.at, pen: 0 });
    else if (opts.nearTop) {
      const tops = lifts.slice().sort((p, q) => q.by - p.by);
      for (const L of tops.slice(0, 6)) spots.push({ x: L.bx, z: L.bz, rings: [26, 34, 44], face: { x: L.bx, z: L.bz }, pen: 0 });
    } else {
      let bases = this.bases();
      if (opts.base != null) bases = bases.filter((b) => b.id === opts.base);
      const near = (b) => lifts.reduce((n, l) => n + (l.base === b.id ? 1 : 0), 0);
      bases = bases.map((b, i) => ({ b, k: near(b) * 2 - i * 0.5 })).sort((p, q) => q.k - p.k).map((o) => o.b);
      bases.forEach((b, i) => spots.push({ x: b.x, z: b.z, rings: opts.wide ? [80, 100, 125, 150, 180] : [30, 36, 44, 54, 66], face: b.door, pen: i * 60, base: b }));
    }
    let best = null, bestScore = Infinity;
    for (const sp of spots) {
      for (const r of sp.rings) {
        for (let ai = 0; ai < 24; ai++) {
          const ang = (ai / 24) * Math.PI * 2;
          const x = sp.x + Math.cos(ang) * r, z = sp.z + Math.sin(ang) * r;
          const rot = Math.atan2(sp.face.x - x, sp.face.z - z);
          const res = g.buildings.preview(type, x, z, rot);
          if (!res.valid) continue;
          let dl = 200;
          for (const l of lifts) dl = Math.min(dl, Math.hypot(l.ax - x, l.az - z), opts.nearTop ? Math.hypot(l.bx - x, l.bz - z) : 200);
          // keep services apart (a second restaurant next to the first one shares its customers)
          let crowd = 0;
          for (const b of g.state.buildings) if (b.type === type && Math.hypot(b.x - x, b.z - z) < 120) crowd += 40;
          const score = r + sp.pen + Math.hypot(sp.face.x - x, sp.face.z - z) * 0.3 + Math.min(dl, 120) * 0.25 + crowd;
          if (score < bestScore) { bestScore = score; best = { kind: 'building', type, x, z, rot, cost: (res.cost || 0) + (res.landCost || 0), base: sp.base?.id ?? null }; }
        }
      }
      if (best && !opts.nearTop) break; // first base with a spot
    }
    return best;
  }
}

/** shortest distance between segments AB and CD (2D) */
export function segDist(ax, az, bx, bz, cx, cz, dx, dz) {
  const p = (px, pz, x1, z1, x2, z2) => {
    const vx = x2 - x1, vz = z2 - z1, l2 = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, ((px - x1) * vx + (pz - z1) * vz) / l2));
    return Math.hypot(px - (x1 + vx * t), pz - (z1 + vz * t));
  };
  // crossing segments
  const cr = (x1, z1, x2, z2, x3, z3) => (x2 - x1) * (z3 - z1) - (z2 - z1) * (x3 - x1);
  const d1 = cr(cx, cz, dx, dz, ax, az), d2 = cr(cx, cz, dx, dz, bx, bz), d3 = cr(ax, az, bx, bz, cx, cz), d4 = cr(ax, az, bx, bz, dx, dz);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(p(ax, az, cx, cz, dx, dz), p(bx, bz, cx, cz, dx, dz), p(cx, cz, ax, az, bx, bz), p(dx, dz, ax, az, bx, bz));
}

export { WALK_LINK_RADIUS };
