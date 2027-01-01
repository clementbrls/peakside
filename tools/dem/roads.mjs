// Offline build of the REAL roads of the "Real Resorts" (OpenStreetMap, ODbL): the valley road and the access road
// to the resort village, in window metres, written to src/config/resortRoads.js (generated, a few tens of KB).
//   node tools/dem/roads.mjs <overpass.json> [more.json ...]
// Input: Overpass API JSON (`[out:json]; way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified)$"]
// (bbox of each resort window); out geom;`), NOT part of the repo. Run after tools/dem/build.mjs (it reads the windows
// from src/config/demZones.js and their heights from public/terrain/r-<id>.bin).
//
// Per resort:
//  - graph of the OSM ways (shared node ids), edges weighted by length x road class (main roads preferred);
//  - EXIT points where a road leaves the 9.6 km window (clipped on the border);
//  - the outlet = the LOWEST exit connected to the village (the road the resort is reached by, e.g. the lacets of
//    Alpe d'Huez up from the Romanche valley); the route village -> outlet by least cost;
//  - VALLEY road = outlet -> another exit (through valley, the one sharing the longest stretch with the route), else
//    a dead end; ACCESS road = from where the route leaves the valley road up to the village (may be empty when the
//    village lies on the valley road: the game then joins it with a short straight spur);
//  - simplified (Douglas-Peucker ~4 m), integer metres.
// Data © OpenStreetMap contributors, ODbL (see README.md); the game credits it (panel.credits.osm).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEM_RESORTS, DEM_GRID } from '../../src/config/demZones.js';
import { loadDemSync } from './node.mjs';
import { demGrid } from '../../src/world/dem.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'src/config/resortRoads.js');
const SIZE = DEM_GRID.size, INSET = 2, TOL = 4;
const CLASS = { motorway: 0.7, trunk: 0.7, primary: 0.8, secondary: 0.9, tertiary: 1, unclassified: 1.4 };

const files = process.argv.slice(2);
if (!files.length) { console.error('usage: node tools/dem/roads.mjs <overpass.json> [...]'); process.exit(1); }
const ways = new Map();
for (const f of files) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const e of j.elements || []) if (e.type === 'way' && e.geometry && e.nodes && e.geometry.length === e.nodes.length) ways.set(e.id, e);
}
console.log(`${ways.size} ways from ${files.length} file(s)`);

const mPerDeg = (lat) => {
  const p = (lat * Math.PI) / 180;
  return [111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p), 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p)];
};
const inside = (p) => p[0] >= 0 && p[1] >= 0 && p[0] <= SIZE && p[1] <= SIZE;
/** point where segment a (inside) -> b (outside) crosses the window border, moved INSET m inside */
function clip(a, b) {
  let t = 1;
  for (const k of [0, 1]) {
    const d = b[k] - a[k];
    if (b[k] < 0) t = Math.min(t, (0 - a[k]) / d);
    if (b[k] > SIZE) t = Math.min(t, (SIZE - a[k]) / d);
  }
  const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
  return [Math.min(SIZE - INSET, Math.max(INSET, x)), Math.min(SIZE - INSET, Math.max(INSET, z))];
}
function dp(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [i0, i1] = st.pop();
    const [ax, az] = pts[i0], [bx, bz] = pts[i1], dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
    let md = -1, mi = -1;
    for (let i = i0 + 1; i < i1; i++) { const d = Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / l; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([i0, mi], [mi, i1]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const len = (P) => { let s = 0; for (let i = 1; i < P.length; i++) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };

function dijkstra(adj, src) {
  const dist = new Map([[src, 0]]), prev = new Map(), done = new Set();
  const q = [[0, src]];
  while (q.length) {
    let bi = 0;
    for (let i = 1; i < q.length; i++) if (q[i][0] < q[bi][0]) bi = i;
    const [d, u] = q[bi]; q[bi] = q[q.length - 1]; q.pop();
    if (done.has(u)) continue;
    done.add(u);
    for (const e of adj.get(u) || []) {
      const nd = d + e.w;
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, u); q.push([nd, e.to]); }
    }
  }
  return { dist, prev };
}
const pathTo = (prev, src, t) => { const p = [t]; while (p[p.length - 1] !== src) { const u = prev.get(p[p.length - 1]); if (u === undefined) return null; p.push(u); } return p.reverse(); };

// former framings (ids no longer in DEM_RESORTS) keep their roads: saves refer to them
const { RESORT_ROADS: before } = await import('../../src/config/resortRoads.js');
const out = Object.fromEntries(Object.entries(before).filter(([id]) => !DEM_RESORTS.some((r) => r.id === id)));
let total = 0;
for (const r of DEM_RESORTS) {
  const [mLat, mLon] = mPerDeg(r.lat);
  const proj = (g) => [SIZE / 2 + (g.lon - r.lon) * mLon, SIZE / 2 - (g.lat - r.lat) * mLat];
  // graph: node id -> position (window m); exits are virtual nodes 'x<k>' on the border
  const pos = new Map(), adj = new Map(), exits = [];
  const link = (a, b, w) => { if (!adj.has(a)) adj.set(a, []); if (!adj.has(b)) adj.set(b, []); adj.get(a).push({ to: b, w }); adj.get(b).push({ to: a, w }); };
  for (const w of ways.values()) {
    const k = CLASS[w.tags && w.tags.highway] || 1.4;
    const P = w.geometry.map(proj);
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], ia = inside(a), ib = inside(b);
      if (!ia && !ib) continue;
      const na = w.nodes[i], nb = w.nodes[i + 1];
      if (ia) pos.set(na, a);
      if (ib) pos.set(nb, b);
      if (ia && ib) { link(na, nb, Math.hypot(b[0] - a[0], b[1] - a[1]) * k); continue; }
      const [u, p, q] = ia ? [na, a, b] : [nb, b, a];
      const e = clip(p, q), id = `x${exits.length}`;
      exits.push({ id, p: e });
      pos.set(id, e);
      link(u, id, Math.hypot(e[0] - p[0], e[1] - p[1]) * k);
    }
  }
  // the village: the nearest road node, preferring one connected to a window exit (within 1 km; a village street that
  // only links to the main road through a residential way would otherwise be a dead piece), else any within 700 m
  const linked = new Set(exits.map((e) => e.id)), stack = [...linked];
  while (stack.length) for (const e of adj.get(stack.pop()) || []) if (!linked.has(e.to)) { linked.add(e.to); stack.push(e.to); }
  let vNode = null, vd = Infinity;
  for (const pass of [true, false]) {
    for (const [id, p] of pos) { if (typeof id === 'string' || (pass && !linked.has(id))) continue; const d = Math.hypot(p[0] - r.village.x, p[1] - r.village.z); if (d < vd) { vd = d; vNode = id; } }
    if (vd <= (pass ? 1000 : 700)) break;
  }
  if (vNode === null || vd > 1000) { console.log(`${r.id}: no road near the village (${Math.round(vd)} m), computed road kept`); continue; }
  loadDemSync(`r-${r.id}`);
  const g = demGrid(`r-${r.id}`, 0, 1), n = g.V - 1;
  const alt = (p) => g.min + g.H[Math.min(n, Math.max(0, Math.round(p[1] / g.cell))) * g.V + Math.min(n, Math.max(0, Math.round(p[0] / g.cell)))];
  const fromV = dijkstra(adj, vNode);
  const reach = exits.filter((e) => fromV.dist.has(e.id));
  if (!reach.length) { console.log(`${r.id}: village road does not leave the window, computed road kept`); continue; }
  // outlet: the lowest exit (100 m altitude bands; then the cheapest route)
  reach.sort((a, b) => Math.round(alt(a.p) / 100) - Math.round(alt(b.p) / 100) || fromV.dist.get(a.id) - fromV.dist.get(b.id));
  const E1 = reach[0];
  const route = pathTo(fromV.prev, vNode, E1.id).reverse(); // outlet -> village
  const onRoute = new Map(route.map((id, i) => [id, i]));
  // through valley: from the outlet to another exit (>= 1.5 km away) staying LOW (never over the resort: highest
  // point in 100 m bands), then the one sharing the longest stretch of the route, then the shortest
  const fromE = dijkstra(adj, E1.id);
  let best = null;
  for (const e of exits) {
    if (e === E1 || !fromE.dist.has(e.id) || Math.hypot(e.p[0] - E1.p[0], e.p[1] - E1.p[1]) < 1500) continue;
    const p = pathTo(fromE.prev, E1.id, e.id);
    if (p.includes(vNode)) continue;
    let j = 0;
    while (j + 1 < p.length && onRoute.get(p[j + 1]) === j + 1) j++;
    let top = -Infinity;
    for (const id of p) top = Math.max(top, alt(pos.get(id)));
    const c = { band: Math.round(top / 100), j, pl: len(p.map((id) => pos.get(id))), p };
    if (!best || c.band < best.band || (c.band === best.band && (c.j > best.j || (c.j === best.j && c.pl < best.pl)))) best = c;
  }
  // a through road climbing far above the outlet is a pass road, not the valley road: dead end instead
  if (best && best.band * 100 > alt(E1.p) + 600) best = null;
  let valley, access, deadEnd;
  if (best) {
    valley = best.p; access = route.slice(best.j); deadEnd = false;
  } else {
    // dead-end valley: the valley road runs up to the last junction of the route before the village
    let j = 0;
    for (let i = 1; i < route.length - 1; i++) if ((adj.get(route[i]) || []).length >= 3) j = i;
    if (j === 0) j = Math.floor(route.length * 0.6);
    valley = route.slice(0, j + 1); access = route.slice(j); deadEnd = true;
  }
  const V = dp(valley.map((id) => pos.get(id)), TOL).map((p) => [Math.round(p[0]), Math.round(p[1])]);
  const A = access.length >= 2 ? dp(access.map((id) => pos.get(id)), TOL).map((p) => [Math.round(p[0]), Math.round(p[1])]) : [];
  out[r.id] = { valley: V.flat(), access: A.flat(), deadEnd };
  total += V.length + A.length;
  console.log(`${r.id}: outlet ${Math.round(alt(E1.p))} m at (${Math.round(E1.p[0])}, ${Math.round(E1.p[1])}), valley ${(len(V) / 1000).toFixed(1)} km${deadEnd ? ' (dead end)' : ''}, access ${(len(A) / 1000).toFixed(1)} km, village node ${Math.round(vd)} m away, ${V.length + A.length} points`);
}

const body = Object.entries(out).map(([id, o]) => `  ${/^\w+$/.test(id) ? id : `'${id}'`}: { deadEnd: ${o.deadEnd}, valley: [${o.valley.join(',')}], access: [${o.access.join(',')}] },`).join('\n');
fs.writeFileSync(OUT, `// GENERATED by tools/dem/roads.mjs — do not edit by hand.
// Real roads of the "Real Resorts" (src/world/procgen.js): window metres (x east, z south, north up, 9.6 km
// windows of src/config/demZones.js), flat [x0, z0, x1, z1, ...]. valley: road through / up the valley (outlet first);
// access: from the valley road to the resort village (may be empty); deadEnd: the valley road ends in the window.
// Road data © OpenStreetMap contributors, available under the Open Database License (ODbL), openstreetmap.org/copyright.
export const RESORT_ROADS = {
${body}
};
`);
console.log(`${Object.keys(out).length} resorts, ${total} points, ${(fs.statSync(OUT).size / 1024).toFixed(1)} KB -> ${path.relative(ROOT, OUT)}`);
