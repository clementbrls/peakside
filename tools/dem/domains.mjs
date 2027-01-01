// Offline build of the REAL ski areas of the "Real Resorts" (OpenStreetMap, ODbL): lifts and pistes of each resort
// window, fitted to the game (terrain, connection rule, lift types), written to public/domains/<id>.json. The sandbox
// can start with them already built (src/world/domain.js).
//   node tools/dem/domains.mjs <osm.json> [--only id,id] [--dry] [--set id=lat,lon]
// Input: Overpass API JSON (`[out:json]; (way["aerialway"](bbox); way["piste:type"](bbox);); out tags geom;`) or the
// same shape extracted from Overture Maps (tools/dem/overture.py). NOT part of the repo. Run after tools/dem/build.mjs
// and roads.mjs: everything is fitted to public/terrain/r-<id>.bin; re-run when a resort's window changes.
//
// Per resort:
//  - lifts: straight lines between the two stations (a bent line = mid station: one lift per leg), the nearest game
//    type (by kind and seats), moved a few metres when a station stands on rock, a stronger type when the line needs it;
//  - pistes: OSM ways chained by name / colour into whole runs, cut where they climb, oriented downhill, simplified;
//    width from the mapped piste area when there is one;
//  - links: run ends a little too far from the next lift or run for the game's walking rule are extended to it;
//  - bases: a welcome centre at the real departures the game villages are too far from, short link runs where skiers
//    walk or take a road in reality; what stays out of reach is left out;
//  - services (rental, food, school, patrol) placed by the game's rules: those are NOT the real ones.
// Data © OpenStreetMap contributors, ODbL (see README.md).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

await import('../playtest/env.mjs');
const { DEM_RESORTS, DEM_GRID } = await import('../../src/config/demZones.js');
const { getMap } = await import('../../src/config/maps.js');
const { PISTE, LIFTS, LIFT_ORDER, WALK_LINK_RADIUS, WALK_MAX_RISE } = await import('../../src/config/balance.js');
const { createState } = await import('../../src/core/state.js');
const { createGame } = await import('../../src/core/game.js');
const { applyDomain, levelled } = await import('../../src/world/domain.js');
const { buildCenterline, analyzePolyline } = await import('../../src/entities/pistes.js');
const { Planner } = await import('../playtest/bot/planner.mjs');
const { mulberry32 } = await import('../../src/core/rng.js');
const { loadDemSync } = await import('./node.mjs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'public/domains');
const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i < 0 ? null : argv.splice(i, 2)[1]; };
const only = (opt('--only') || '').split(',').filter(Boolean);
const dry = argv.includes('--dry') && !!argv.splice(argv.indexOf('--dry'), 1);
if (!argv.length) { console.error('usage: node tools/dem/domains.mjs <osm.json> [--only id,id] [--dry]'); process.exit(1); }
const ways = new Map();
for (const f of argv) for (const e of JSON.parse(fs.readFileSync(f, 'utf8')).elements || []) if (e.type === 'way' && e.geometry && e.tags) ways.set(e.id, e);

const SIZE = getMap('stations').size, K = SIZE / DEM_GRID.size;
const EDGE = 14;                 // m kept between the network and the map border
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const mPerDeg = (lat) => {
  const p = (lat * Math.PI) / 180;
  return [111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p), 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p)];
};
function segPoint(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1e-9;
  const f = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2));
  return { x: a.x + dx * f, z: a.z + dz * f, f };
}
function farthest(P) {
  let d = 0, k = -1;
  for (let i = 1; i < P.length - 1; i++) { const e = dist(P[i], segPoint(P[i], P[0], P[P.length - 1])); if (e > d) { d = e; k = i; } }
  return { d, k };
}
function simplify(P, tol) {
  const { d, k } = farthest(P);
  return d > tol ? [...simplify(P.slice(0, k + 1), tol).slice(0, -1), ...simplify(P.slice(k), tol)] : P.length < 2 ? P : [P[0], P[P.length - 1]];
}
const lenOf = (P) => { let s = 0; for (let i = 1; i < P.length; i++) s += dist(P[i], P[i - 1]); return s; };
const round = (p) => ({ x: Math.round(p.x), z: Math.round(p.z) });

// ------------------------------------------------------------------ lifts
const SURFACE = new Set(['platter', 't-bar', 'j-bar', 'drag_lift', 'rope_tow']);
const CABIN = new Set(['gondola', 'cable_car', 'mixed_lift', 'funicular']);
function liftKind(t) {
  const a = t.aerialway, seats = parseInt(t['aerialway:occupancy'], 10) || 0;
  if (a === 'magic_carpet') return 'carpet';
  if (SURFACE.has(a)) return 'tbar';
  if (CABIN.has(a)) return 'gondola';
  if (a === 'chair_lift') {
    if (seats >= 5) return 'chair6';
    if (seats >= 3) return 'chair4';
    if (seats > 0) return 'chair2';
    return (parseInt(t['aerialway:capacity'], 10) || 0) >= 2400 || t['aerialway:detachable'] === 'yes' ? 'chair6' : 'chair4';
  }
  return null; // goods, zip lines, pylons
}
const closed = (t) => ['private', 'no'].includes(t.access) || ['private', 'no'].includes(t['aerialway:access']) || t['piste:abandoned'] === 'yes' || t.abandoned === 'yes' || t.disused === 'yes';
const cleanName = (s) => (s || '').split(';')[0].replace(/\s+/g, ' ').trim().slice(0, 40);

function buildLifts(src, game, log) {
  const H = (p) => game.terrain.heightAt(p.x, p.z), out = [];
  const legs = [];
  const split = (P, name, type) => {
    const { d, k } = farthest(P);
    if (d > 30 && lenOf(P.slice(0, k + 1)) > 120 && lenOf(P.slice(k)) > 120) { split(P.slice(0, k + 1), name, type); split(P.slice(k), name, type); return; }
    legs.push({ type, name, a: P[0], b: P[P.length - 1] });
  };
  for (const w of src) {
    const type = liftKind(w.tags);
    if (!type || closed(w.tags) || w.P.length < 2) continue;
    if (![w.P[0], w.P[w.P.length - 1]].every(inMap)) { log.cut++; continue; }
    split(w.P, cleanName(w.tags.name), type);
  }
  for (const l of legs) {
    if (H(l.a) > H(l.b)) [l.a, l.b] = [l.b, l.a];
    if (out.some((o) => dist(o.a, l.a) < 12 && dist(o.b, l.b) < 12 && o.type === l.type)) continue; // mapped twice
    // the real type first, then the types that can do more; each with the stations moved by up to 28 m
    const types = [l.type, ...LIFT_ORDER.slice(Math.max(2, LIFT_ORDER.indexOf(l.type) + 1))];
    let best = null;
    for (const type of types) {
      const near = [{ x: 0, z: 0 }];
      for (const r of [7, 14, 21, 28]) for (let i = 0; i < 12; i++) near.push({ x: Math.cos(i * Math.PI / 6) * r, z: Math.sin(i * Math.PI / 6) * r });
      const at = (p, o) => round({ x: p.x + o.x, z: p.z + o.z });
      // stations move one at a time: first the pair as is, then the end the terrain refuses
      for (const oa of near) { const a = at(l.a, oa); if (game.lifts.preview(type, a, at(l.b, near[0])).valid) { best = { a, b: at(l.b, near[0]) }; break; } }
      if (!best) for (const ob of near) { const b = at(l.b, ob); if (game.lifts.preview(type, at(l.a, near[0]), b).valid) { best = { a: at(l.a, near[0]), b }; break; } }
      if (!best) for (const oa of near.slice(0, 25)) { for (const ob of near.slice(0, 25)) { const a = at(l.a, oa), b = at(l.b, ob); if (game.lifts.preview(type, a, b).valid) { best = { a, b }; break; } } if (best) break; }
      if (best) { best.type = type; break; }
    }
    if (!best) {
      const r = game.lifts.preview(l.type, round(l.a), round(l.b));
      log.refused.push(`${l.type} ${l.name || '?'} ${Math.round(r.length)} m: ${r.reasonKey}`);
      continue;
    }
    if (best.type !== l.type) log.retyped++;
    out.push({ ...best, name: l.name });
  }
  return out;
}

// ------------------------------------------------------------------ pistes
const inMap = (p) => p.x >= EDGE && p.z >= EDGE && p.x <= SIZE - EDGE && p.z <= SIZE - EDGE;
const COLOUR = { novice: 0, easy: 1, intermediate: 2, advanced: 3, expert: 3, freeride: 3, extreme: 3 };
const keyOf = (p) => `${p.x.toFixed(1)},${p.z.toFixed(1)}`;

/** width (game m) of the mapped piste area around a line, 0 when there is none */
function areaWidth(P, areas) {
  const widths = [];
  for (let i = 1; i < P.length; i++) {
    const a = P[i - 1], b = P[i], l = dist(a, b);
    if (l < 1) continue;
    const m = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l;
    for (const A of areas) {
      if (m.x < A.x0 || m.x > A.x1 || m.z < A.z0 || m.z > A.z1) continue;
      let lo = -Infinity, hi = Infinity, odd = 0;
      for (let k = 0, j = A.P.length - 1; k < A.P.length; j = k++) {
        const p = A.P[j], q = A.P[k];
        const u = (p.x - m.x) * nz - (p.z - m.z) * nx, v = (q.x - m.x) * nz - (q.z - m.z) * nx; // side of the cross line
        if ((u > 0) === (v > 0)) continue;
        const f = u / (u - v), s = (p.x + (q.x - p.x) * f - m.x) * nx + (p.z + (q.z - p.z) * f - m.z) * nz;
        if (s > 0) { odd++; hi = Math.min(hi, s); } else lo = Math.max(lo, s);
      }
      if (odd % 2 && lo > -Infinity && hi < Infinity) { widths.push(hi - lo); break; }
    }
  }
  if (widths.length < Math.max(2, (P.length - 1) * 0.4)) return 0;
  widths.sort((p, q) => p - q);
  return widths[widths.length >> 1];
}

/** ways -> whole runs: joined end to end where the name (or, unnamed, the colour) carries on */
function chain(src) {
  const segs = [];
  for (const w of src) {
    // the parts of the way inside the map
    let cur = [];
    const flush = () => { if (cur.length > 1) segs.push({ P: cur, name: cleanName(w.tags['piste:name'] || w.tags.name), d: COLOUR[w.tags['piste:difficulty']] ?? -1 }); cur = []; };
    for (const p of w.P) { if (inMap(p)) cur.push(p); else flush(); }
    flush();
  }
  for (;;) {
    const at = new Map();
    segs.forEach((s) => { for (const e of [0, 1]) { const k = keyOf(e ? s.P[s.P.length - 1] : s.P[0]); if (!at.has(k)) at.set(k, []); at.get(k).push({ s, e }); } });
    let done = true;
    for (const L of at.values()) {
      let pair = null;
      for (let i = 0; i < L.length && !pair; i++) for (let j = i + 1; j < L.length; j++) {
        const p = L[i], q = L[j];
        if (p.s === q.s) continue;
        const same = p.s.name || q.s.name ? p.s.name === q.s.name : L.length === 2 && p.s.d === q.s.d;
        if (same && (L.filter((o) => o.s.name === p.s.name).length === 2)) { pair = [p, q]; break; }
      }
      if (!pair) continue;
      const [p, q] = pair;
      const A = p.e ? p.s.P : p.s.P.slice().reverse(), B = q.e ? q.s.P.slice().reverse() : q.s.P;
      p.s.P = [...A, ...B.slice(1)]; p.s.d = Math.max(p.s.d, q.s.d);
      segs.splice(segs.indexOf(q.s), 1);
      done = false;
      break;
    }
    if (done) return segs;
  }
}

const climbOf = (P, h) => { const { poly, n } = buildCenterline(P, h); const a = analyzePolyline(poly, n); return { ...a, poly, n }; };
/** biggest climb (m) along a line walked from its first point, and where its foot and its top are */
function worstClimb(c) {
  let low = Infinity, li = 0, best = 0, i0 = 0, i1 = 0;
  for (let i = 0; i < c.n; i++) { const y = c.poly[i * 3 + 1]; if (y < low) { low = y; li = i; } if (y - low > best) { best = y - low; i0 = li; i1 = i; } }
  return { best, i0, i1 };
}
const CLIMB_OK = 5;             // m a run may climb back in all (the DEM blurs the tracks cut in a slope)
/** downhill runs of a line: reversed when mapped uphill, cut at the foot and at the top of a real climb */
function downhill(P, h, depth = 0) {
  if (P.length < 2 || lenOf(P) < PISTE.MIN_LENGTH) return [];
  const a = P[0], b = P[P.length - 1];
  if (h(b.x, b.z) > h(a.x, a.z)) P = P.slice().reverse();
  const c = climbOf(P, h), w = worstClimb(c);
  if (w.best <= CLIMB_OK || depth > 6) return w.best <= CLIMB_OK * 2 ? [P] : [];
  // cut points on the polyline -> nearest vertices of P
  const cutAt = (i) => {
    const q = { x: c.poly[i * 3], z: c.poly[i * 3 + 2] };
    let bi = 0, bd = Infinity;
    for (let k = 1; k < P.length; k++) { const s = segPoint(q, P[k - 1], P[k]), d = dist(q, s); if (d < bd) { bd = d; bi = k; } }
    return { k: bi, q };
  };
  const A = cutAt(w.i0), B = cutAt(w.i1);
  const mid = A.k <= B.k ? [A.q, ...P.slice(A.k, B.k), B.q] : [A.q, B.q];
  return [[...P.slice(0, A.k), A.q], mid, [B.q, ...P.slice(B.k)]].flatMap((Q) => downhill(Q.filter((p, i) => !i || dist(p, Q[i - 1]) > 1), h, depth + 1));
}

/** a run mapped a few metres into a lake follows its shore instead (both ends stay) */
function alongShore(P, width, T) {
  const code = (q, r) => T.lakeAt(q.x, q.z) || T.lakeAt(q.x + r, q.z) || T.lakeAt(q.x - r, q.z) || T.lakeAt(q.x, q.z + r) || T.lakeAt(q.x, q.z - r);
  if (!T.lakes) return P;
  const r = width / 2, D = [];
  let hit = false;
  for (let i = 0; i < P.length; i++) {
    const n = i + 1 < P.length ? Math.max(1, Math.ceil(dist(P[i], P[i + 1]) / 8)) : 1;
    for (let k = 0; k < n; k++) {
      const q = k ? { x: P[i].x + (P[i + 1].x - P[i].x) * k / n, z: P[i].z + (P[i + 1].z - P[i].z) * k / n } : { ...P[i] };
      let wet = false;
      if (i + k > 0 && i < P.length - 1) for (let t = 0; t < 60; t++) {
        const l = code(q, r);
        if (!l) break;
        const g = l.grid, c = T.cell, s = (x, z) => g.s[Math.min(g.h - 1, Math.max(0, Math.round(z / c) - g.oz)) * g.w + Math.min(g.w - 1, Math.max(0, Math.round(x / c) - g.ox))];
        const gx = s(q.x + 6, q.z) - s(q.x - 6, q.z), gz = s(q.x, q.z + 6) - s(q.x, q.z - 6), d = Math.hypot(gx, gz);
        if (d < 1e-3) break;
        q.x -= (gx / d) * 2; q.z -= (gz / d) * 2; wet = hit = true;
      }
      if (!k || wet) D.push(q);
    }
  }
  return hit ? simplify(D, 1.5) : P;
}

function buildPistes(src, areas, game) {
  const h = (x, z) => game.terrain.heightAt(x, z), out = [];
  for (const s of chain(src)) {
    for (const P of downhill(s.P, h)) {
      const wide = areaWidth(P, areas);
      const width = Math.round(Math.max(12, Math.min(PISTE.WIDTH_MAX, wide || (s.d === 0 ? 24 : 20))));
      out.push({ name: s.name, width, P: alongShore(simplify(P, 2.5), width, game.terrain) });
    }
  }
  // the same run mapped twice (parallel copies): keep the longest
  out.sort((p, q) => lenOf(q.P) - lenOf(p.P));
  const keep = [];
  for (const p of out) {
    const dense = []; for (let i = 1; i < p.P.length; i++) { const n = Math.ceil(dist(p.P[i], p.P[i - 1]) / 12); for (let k = 0; k < n; k++) dense.push({ x: p.P[i - 1].x + (p.P[i].x - p.P[i - 1].x) * k / n, z: p.P[i - 1].z + (p.P[i].z - p.P[i - 1].z) * k / n }); }
    const near = (q) => keep.some((o) => { for (let i = 1; i < o.P.length; i++) if (dist(q, segPoint(q, o.P[i - 1], o.P[i])) < 7) return true; return false; });
    if (dense.filter(near).length > dense.length * 0.85) continue;
    keep.push(p);
  }
  return keep;
}

// ------------------------------------------------------------------ links
/** extend a run end to the lift station / run it misses by a few metres more than skiers walk in the game */
function linkEnds(lifts, pistes, homes, game) {
  const H = (p) => game.terrain.heightAt(p.x, p.z);
  let n = 0;
  const REACH = 95;
  for (const p of pistes) {
    for (const end of [0, 1]) {
      const e = end ? p.P[p.P.length - 1] : p.P[0];
      const cands = [];
      for (const l of lifts) { cands.push({ q: l.a, w: end ? 0 : 20 }); cands.push({ q: l.b, w: end ? 20 : 0 }); }
      for (const o of pistes) if (o !== p) for (let i = 1; i < o.P.length; i++) cands.push({ q: segPoint(e, o.P[i - 1], o.P[i]), w: 5 });
      if (end) for (const q of homes) cands.push({ q, w: 0, home: true });
      const ok = (c) => Math.abs(H(c.q) - H(e)) <= WALK_MAX_RISE;
      if (cands.some((c) => dist(c.q, e) <= (c.home ? 100 : WALK_LINK_RADIUS - 4) && ok(c))) continue;
      let best = null;
      for (const c of cands) {
        const d = dist(c.q, e);
        if (c.home || d > REACH || d < 1) continue;
        const drop = end ? H(e) - H(c.q) : H(c.q) - H(e);
        if (drop < -2 || drop > d * 0.9) continue;
        if (!best || d + c.w < best.s) best = { s: d + c.w, c, d };
      }
      if (!best) continue;
      // stop short of a station (9 m): the run ends beside it
      const k = Math.max(0, best.d - 9) / best.d;
      const q = { x: e.x + (best.c.q.x - e.x) * k, z: e.z + (best.c.q.z - e.z) * k };
      const P = end ? [...p.P, q] : [q, ...p.P];
      if (worstClimb(climbOf(P, (x, z) => game.terrain.heightAt(x, z))).best > CLIMB_OK * 2) continue;
      p.P = P;
      n++;
    }
  }
  return n;
}

// ------------------------------------------------------------------ bases, missing links
/**
 * Works in a running game that already has the lifts and the runs, and adds what the skiers need to use them:
 *  - welcome centres at the real lift departures the game villages are too far from (Médran in Verbier, Champagny...);
 *  - short link runs to a lift bottom (or from a dead end) that the real map reaches on foot or by a road.
 * @returns {{bases: object[], links: object[]}}
 */
function connect(game, room) {
  const gr = game.graph, H = (x, z) => game.terrain.heightAt(x, z), bases = [], links = [];
  const node = (n) => gr.nodes[n];
  const lifts = () => game.state.lifts.map((l) => ({ l, e: gr.edges[gr._liftEdge.get(l.id)] })).filter((o) => o.e);
  const lost = () => { gr.connectedPisteLength(); return lifts().filter((o) => !gr.nodeReached(o.e.from)); };
  /** what a base at lift o's bottom would open: lifts and run metres nobody reaches, or nobody gets home from, yet */
  const gain = (o, back) => {
    const ls = new Set(), es = new Set(), big = (e) => { const l = game.state.lifts.find((q) => q.id === e.liftId); return !LIFTS[l.type].ground && dist(l.a, l.b) / K > 800; };
    let m = 0, cable = false;
    for (const [adj, end, done] of [[gr.out, 'to', (n) => gr.nodeReached(n)], [gr.inc, 'from', (n) => back[n] < 1e9]]) {
      if (done(o.e.from)) continue;
      const seen = new Set([o.e.from]), q = [o.e.from];
      while (q.length) for (const ei of adj[q.pop()]) {
        const e = gr.edges[ei], n = e[end];
        if (done(n) && e.kind !== 'down') continue;
        if (!es.has(ei)) { es.add(ei); if (e.kind === 'piste') m += e.len; else if (e.liftId) { ls.add(e.liftId); cable ||= big(e); } }
        if (!done(n) && !seen.has(n)) { seen.add(n); q.push(n); }
      }
    }
    return { lifts: ls.size, km: m / K / 1000, cable };
  };
  const skipped = new Set();
  while (bases.length < room) {
    gr.connectedPisteLength();
    const back = gr._dijkstraInto([...gr.homeNodes], null).dist;
    const open = lifts().filter((o) => !gr.nodeReached(o.e.from) || !(back[o.e.from] < 1e9));
    const best = open.filter((o) => !skipped.has(o.l.id)).map((o) => ({ o, g: gain(o, back) })).filter((c) => c.g.lifts >= 1 && (c.g.km >= 2.5 || c.g.cable))
      .sort((p, q) => q.g.lifts * 2 + q.g.km - p.g.lifts * 2 - p.g.km || node(p.o.e.from).y - node(q.o.e.from).y)[0];
    if (!best) break;
    const { l } = best.o, y = H(l.a.x, l.a.z), bottoms = open.map((o) => o.l.a);
    let spot = null;
    for (let r = 22; r <= 96; r += 8) for (let i = 0; i < 24; i++) {
      const x = Math.round(l.a.x + Math.cos(i * Math.PI / 12) * r), z = Math.round(l.a.z + Math.sin(i * Math.PI / 12) * r);
      const rot = Math.round(Math.atan2(l.a.x - x, l.a.z - z) * 1000) / 1000;
      if (Math.abs(H(x, z) - y) > 8) continue;
      const s = bottoms.filter((b) => Math.hypot(b.x - x, b.z - z) < 95 && Math.abs(H(b.x, b.z) - H(x, z)) < 9).length * 30 - r;
      if ((!spot || s > spot.s) && game.buildings.preview('hotel', x, z, rot, { investor: true }).valid) spot = { s, x, z, rot, h: Math.round(H(x, z) * 100) / 100 }; // 'hotel': a footprint a little larger than the welcome centre's
    }
    if (!spot) { skipped.add(l.id); continue; }
    bases.push(['home', spot.x, spot.z, spot.rot, spot.h]);
    game.terrain.flatten(levelled('home', spot.x, spot.z, spot.rot, spot.h));
    game.buildings.netAdd({ id: game.state.nextId++, type: 'home', x: spot.x, z: spot.z, rot: spot.rot, open: true });
  }
  const link = (a, b) => {
    const P = [a, b], d = dist(a, b), c = climbOf(P, H);
    if (d < PISTE.MIN_LENGTH || worstClimb(c).best > 2 || c.wall.slope > 0.75) return false;
    links.push({ name: '', width: 12, P });
    game.pistes.netAdd({ id: game.state.nextId++, name: 'link', points: P.map((p) => ({ ...p })), width: 12, groom: true, open: true, quality: 1, snowExtra: 0 });
    return true;
  };
  const MAX = 330, pick = (list, go) => list.sort((p, q) => p.d - q.d).slice(0, 60).some(go);
  // lift bottoms nobody reaches: from the nearest point of the network a little above
  for (let again = true; again;) {
    again = false;
    for (const { l, e } of lost()) {
      if (gr.nodeReached(e.from)) continue;
      const from = [];
      for (const p of game.state.pistes) {
        if (!gr.isConnected('piste', p.id)) continue;
        const rt = game.pistes.getRuntime(p.id);
        for (let i = 0; i < rt.n; i += 5) from.push({ x: rt.polyline[i * 3], z: rt.polyline[i * 3 + 2] });
      }
      for (const o of lifts()) if (gr.nodeReached(o.e.to)) from.push({ ...o.l.b });
      for (const h of gr.homeNodes) from.push({ x: node(h).x, z: node(h).z });
      const c = from.map((q) => ({ q, d: dist(q, l.a) })).filter((o) => o.d < MAX && H(o.q.x, o.q.z) > H(l.a.x, l.a.z) + 0.5);
      if (pick(c, ({ q }) => link(round(q), { ...l.a }))) { again = true; gr.connectedPisteLength(); }
    }
  }
  // dead ends: a run that leaves its skiers with no way on
  const stuck = () => { gr.connectedPisteLength(); const r = gr._dijkstraInto([...gr.homeNodes], null); return gr.nodes.filter((n) => !n.dead && n.kind !== 'building' && gr.nodeReached(n.id) && !(r.dist[n.id] < 1e9)); };
  for (let k = 0; k < 12; k++) {
    const S = stuck().sort((p, q) => p.y - q.y), bad = new Set(S.map((n) => n.id));
    const done = S.some((n) => {
      const to = gr.nodes.filter((o) => !o.dead && !bad.has(o.id) && o.kind !== 'building' && gr.nodeReached(o.id) && o.y < n.y - 0.5).map((o) => ({ q: o, d: dist(o, n) })).filter((o) => o.d < MAX);
      return pick(to, ({ q }) => link(round(n), round(q)));
    });
    if (!done) break;
  }
  return { bases, links };
}

/** the network without what skiers cannot use: parts of runs nobody reaches or nobody gets home from (map border) */
function trim(game, lifts, pistes) {
  const gr = game.graph;
  gr.connectedPisteLength();
  const back = gr._dijkstraInto([...gr.homeNodes], null).dist, home = (n) => back[n] < 1e9;
  const out = { lifts: [], pistes: [], left: [], changed: 0, loose: 0, stuck: 0 };
  game.state.lifts.forEach((l, i) => {
    const e = gr.edges[gr._liftEdge.get(l.id)];
    if (e && gr.nodeReached(e.from) && home(e.to)) out.lifts.push(lifts[i]);
    else { out.changed++; out.left.push(`${l.name || '?'} (${l.type} ${Math.round(dist(l.a, l.b) / K)} m${e && gr.nodeReached(e.from) ? ', no way down' : ''})`); }
  });
  game.state.pistes.forEach((rec, i) => {
    const p = pistes[i], es = (gr._pisteEdges.get(rec.id) || []).map((k) => gr.edges[k]);
    const good = es.filter((e) => gr.nodeReached(e.from) && home(e.to));
    if (!es.length || !good.length) { out.changed++; out.loose++; return; }
    const s0 = good[0].s0, s1 = good[good.length - 1].s1, rt = game.pistes.getRuntime(rec.id);
    if (s0 <= es[0].s0 && s1 >= es[es.length - 1].s1) { out.pistes.push(p); return; }
    out.changed++; out.stuck++;
    const P = [];
    for (let k = 0; k < rt.n; k++) if (rt.cumLen[k] >= s0 - 0.1 && rt.cumLen[k] <= s1 + 2) P.push({ x: rt.polyline[k * 3], z: rt.polyline[k * 3 + 2] });
    if (P.length > 1 && lenOf(P) >= PISTE.MIN_LENGTH) out.pistes.push({ ...p, P: simplify(P, 1.5) });
  });
  return out;
}

/**
 * Services, so that the resort runs from the first day: OSM does not say what is open, so they are placed by the game's
 * rules, not copied from the real resort. Each departure gets a rental, a restaurant and a café, the two busiest a
 * school, the first a main patrol station; restaurants and patrol posts are spread over the lift tops.
 */
function services(game) {
  const plan = new Planner(game), out = [], gr = game.graph;
  const put = (type, opts) => {
    const b = plan.building(type, opts);
    if (!b) return false;
    const x = Math.round(b.x), z = Math.round(b.z), rot = Math.round(b.rot * 1000) / 1000;
    const pv = game.buildings.preview(type, x, z, rot);
    if (!pv.valid) return false;
    const id = game.buildings.create(type, x, z, rot);
    if (!id) return false;
    gr.connectedPisteLength();
    if (!gr.isConnected('building', id)) { game.buildings.remove(id); return false; }
    out.push([type, x, z, rot, Math.round(pv.h * 100) / 100]);
    return true;
  };
  const lifts = game.state.lifts, near = (b) => lifts.filter((l) => dist(l.a, b) < 130).length;
  const bases = plan.bases().map((b) => ({ id: b.id, n: near(b) })).filter((b) => b.n > 0).sort((p, q) => q.n - p.n);
  bases.forEach((b, i) => {
    for (const t of ['rental', 'restaurant', 'cafe', ...(i < 2 ? ['school'] : []), ...(i < 1 ? ['patrolCenter'] : [])]) put(t, { base: b.id });
  });
  const spread = (type, gap, max) => {
    const at = [];
    for (const l of [...lifts].filter((o) => !LIFTS[o.type].ground).sort((p, q) => dist(q.a, q.b) - dist(p.a, p.b))) {
      if (at.length >= max) break;
      if (at.some((q) => dist(q, l.b) < gap)) continue;
      if (put(type, { at: l.b })) at.push(l.b);
    }
  };
  spread('patrolPost', 550, 10);
  spread('restaurant', 800, 8);
  spread('cafe', 1000, 5);
  return out;
}

/** file format (src/world/domain.js): buildings [type, x, z, rot, h], lifts [type, ax, az, bx, bz, name], pistes [width, name, x0, z0, x1, z1, ...] */
const pack = (site, v, lifts, pistes, buildings = []) => ({
  site, terrainVersion: v, buildings,
  lifts: lifts.map((l) => [l.type, l.a.x, l.a.z, l.b.x, l.b.z, l.name]),
  pistes: pistes.map((p) => [p.width, p.name, ...p.P.map(round).flatMap((q) => [q.x, q.z])]),
});
function newGame(site, domain) {
  Math.random = mulberry32(7);
  const state = createState('stations', { sandbox: true, site });
  if (domain) applyDomain(state, domain);
  return createGame(state, { headless: true, rngSeed: 1, built: !!domain });
}

fs.mkdirSync(OUT, { recursive: true });
for (const r of DEM_RESORTS) {
  if (only.length && !only.includes(r.id)) continue;
  loadDemSync(`r-${r.id}`);
  const t0 = Date.now(), log = { cut: 0, retyped: 0, refused: [] };
  const [mLat, mLon] = mPerDeg(r.lat);
  const proj = (g) => ({ x: (DEM_GRID.size / 2 + (g.lon - r.lon) * mLon) * K, z: (DEM_GRID.size / 2 - (g.lat - r.lat) * mLat) * K });
  const near = [...ways.values()].map((w) => ({ tags: w.tags, P: w.geometry.map(proj) })).filter((w) => w.P.some(inMap));
  const game = newGame(r.id, null);
  const homes = game.state.buildings.filter((b) => b.type === 'home').map((b) => ({ x: b.x, z: b.z }));
  const runs = near.filter((w) => ['downhill', 'connection'].includes(w.tags['piste:type']) && !closed(w.tags));
  const areas = runs.filter((w) => w.tags.area === 'yes').map((w) => ({ P: w.P, x0: Math.min(...w.P.map((p) => p.x)), x1: Math.max(...w.P.map((p) => p.x)), z0: Math.min(...w.P.map((p) => p.z)), z1: Math.max(...w.P.map((p) => p.z)) }));
  let lifts = buildLifts(near.filter((w) => w.tags.aerialway), game, log);
  let pistes = buildPistes(runs.filter((w) => w.tags.area !== 'yes'), areas, game);
  const links = linkEnds(lifts, pistes, homes, game);
  game.dispose();
  const nl = lifts.length, np = pistes.length, add = { bases: [], links: 0 };
  let km = null, loose = 0, stuck = 0;
  const left = [];
  for (let pass = 0; pass < 6; pass++) {
    const g = newGame(r.id, pack(r.id, 0, lifts, pistes, add.bases));
    if (pass < 2) {
      const c = connect(g, 8 - add.bases.length);
      add.bases.push(...c.bases); add.links += c.links.length; pistes.push(...c.links);
    }
    const t = trim(g, lifts, pistes);
    left.push(...t.left);
    lifts = t.lifts; pistes = t.pistes; loose = t.loose; stuck = t.stuck;
    km = g.graph.connectedPisteLength().map((x) => +(x / 1000 / K).toFixed(1));
    g.dispose();
    if (pass && !t.changed) break;
  }
  const gs = newGame(r.id, pack(r.id, 0, lifts, pistes, add.bases));
  const served = services(gs);
  gs.dispose();
  const json = JSON.stringify(pack(r.id, getMap('stations').terrainVersion, lifts, pistes, [...add.bases, ...served]));
  if (!dry) fs.writeFileSync(path.join(OUT, `${r.id}.json`), `${json}\n`);
  console.log(`${r.id}: ${lifts.length}/${nl} lifts (${log.retyped} retyped, ${log.cut} cut by the border), ${pistes.length}/${np} pistes, +${add.bases.length} bases, ${served.length} services, +${add.links} link runs, ${links} ends joined, ${loose + stuck} still loose, served km G/B/R/N ${km.join('/')}, ${(json.length / 1024).toFixed(0)} KB, ${Date.now() - t0} ms`);
  if (log.refused.length) console.log('   refused: ' + log.refused.join(' | '));
  if (left.length) console.log('   left out: ' + left.join(' | '));
}
