// Procedural map ("Vallée inconnue", maps.js entry with `procedural: true`): a seeded alpine valley drawn with the
// same landform primitives as the hand-made designs of heightgen.js (valleys, ridges, carves, benches, rocks).
// Pure functions, Node-compatible. Same seed => same terrain (the seed is stored in the save: state.mapSeed).
//
// Layout (x grows east, z grows south; the camera looks north):
//  - LOW VALLEY along the south edge (trunk valley, y = 0 = map.home, the valley village "en bas"): the lowest, least
//    snowy ground, forested; map.snowDatum (plateau height) is meant for a snow-model hook that would put it below
//    the snowline (not wired: src/sim/snow.js is not touched; today zones use it to price that land low). A steady
//    forested step (~430-510 m) climbs from it to the mid-mountain plateau;
//  - the PLATEAU village (homes[0], start of the game, snowy) sits on the floor of a hanging valley above the step;
//    the player starts there and later links the valley village with an access lift (chair / gondola);
//  - main valley: from the plateau lip through the plateau village, meandering north to a cirque head; one flank gentle
//    (long blue/green slopes), the other steeper (red/black, rock band);
//  - combes: 2-4 grooves carved into the flanks of the main valley (pistes go down them), cols at their tops;
//  - side valley (usually): a parallel valley on one side that drains to the south edge on its own (second face);
//  - summit crest across the north with 2-3 peaks (crags) above the cirque, and a back valley behind it
//    draining west or east (north face);
//  - an optional shoulder (bench) on the gentle flank: mid-mountain plateau / summit-restaurant site.
// The plateau village is centred in its tile of the zone grid (map.zones.grid) so that the start area
// (src/sim/zones.js, around homes[0]) is centred on it.
import { mulberry32, clamp } from '../core/rng.js';

/** true for the map entry generated from a seed */
export function isProcedural(map) {
  return !!(map && map.procedural);
}

/** seeds are positive integers (shown in the menu) */
export const SEED_MAX = 999999;
export function normalizeSeed(seed) {
  const n = Math.floor(Math.abs(Number(seed)));
  if (!Number.isFinite(n) || n <= 0) return 1;
  return ((n - 1) % SEED_MAX) + 1;
}
/** a fresh random seed (menu "New seed") */
export function randomSeed() {
  return 1 + Math.floor(Math.random() * SEED_MAX);
}

/**
 * Seeded layout: low (trunk) valley, step height, plateau village and valley village. Heights in design units:
 * the plateau floor is 0, the low valley floor is -drop (the game shifts everything so the valley village is y = 0).
 */
export function procLayout(map, seed) {
  const r = mulberry32((normalizeSeed(seed) * 2246822519) ^ 0x51ed27);
  const R = (a, b) => a + (b - a) * r();
  const S = map.size;
  const g = (map.zones && map.zones.grid) || 12;
  const tile = S / g;
  const drop = Math.round(R(430, 510));               // plateau above the valley floor (m)
  const trunkZ = S - R(230, 280);                     // axis of the low valley
  const lipD = profileReach(STEP_PROFILE, drop);      // distance from the axis where the step reaches the plateau
  const row = Math.floor((trunkZ - lipD - 230) / tile);
  const col = Math.floor(g / 2) - 1 + (r() < 0.5 ? 0 : 1);
  const plateau = {
    x: Math.round((col + 0.5) * tile + (r() - 0.5) * tile * 0.4),
    z: Math.round(Math.min((row + 0.6) * tile, trunkZ - lipD - 230)), rot: 0,
  };
  const vs = r() < 0.5 ? -1 : 1;
  const valley = { x: Math.round(clamp(plateau.x + vs * R(180, 420), 400, S - 400)), z: Math.round(trunkZ + R(-15, 25)), rot: 0 };
  const flow = r() < 0.5 ? -1 : 1;                    // the low valley drains west (-1) or east (+1)
  return { drop, trunkZ, plateau, valley, flow, lipZ: trunkZ - lipD + 30 };
}

/**
 * North flank of the low valley (rise/run vs distance from its axis): flat floor, then a steady forested slope
 * (~60 %, steeper than a blue but no rock) that keeps rising until it meets the upper landforms (valleys merge by
 * smooth min, so the hanging valleys / plateau cut it at their own floor: that line is the lip of the step).
 */
const STEP_PROFILE = [[0, 0.02], [120, 0.04], [240, 0.18], [380, 0.44], [560, 0.6], [800, 0.62], [1100, 0.62], [1400, 0.68], [1700, 0.85]];
/** distance at which a profile has climbed `h` m */
function profileReach(knots, h) {
  let acc = 0;
  for (let d = 0; d < 3000; d += 2) {
    let s = knots[knots.length - 1][1];
    for (let i = 1; i < knots.length; i++) if (d <= knots[i][0]) { const [a, sa] = knots[i - 1], [b, sb] = knots[i]; s = sa + ((sb - sa) * (d - a)) / (b - a); break; }
    acc += s * 2;
    if (acc >= h) return d;
  }
  return 3000;
}

/**
 * The map definition actually played: for the procedural entry, a copy with the seed, the seeded villages (map.home
 * = the valley village at y = 0, the lowest base; homes = [plateau village (start), valley village]), startHome
 * (start of the game, camera, start plots) and snowDatum (plateau height: land below it is priced as non-skiable,
 * see zoneRules.skiableVert); other maps unchanged.
 * @param {object} map entry of MAPS
 * @param {number} [seed] state.mapSeed (default: map.seed)
 */
export function resolveMap(map, seed) {
  if (!isProcedural(map)) return map;
  const s = normalizeSeed(seed ?? map.seed);
  const L = procLayout(map, s);
  const plateau = { ...L.plateau, nameKey: 'map.procedural.village.1' };
  const valley = { ...L.valley, nameKey: 'map.procedural.village.2' };
  return { ...map, seed: s, home: valley, homes: [plateau, valley], startHome: plateau, snowDatum: L.drop - 15, proc: L };
}

// ------------------------------------------------------------------ design
const lerp = (a, b, t) => a + (b - a) * t;
/** multiply the slopes of a profile [[d, slope], ...] */
const scaleProf = (p, k) => p.map(([d, s]) => [d, s * k]);

/**
 * Seeded design (same format as the hand-made designs in heightgen.js), drawn at the map's own size.
 * Uses map.seed and map.home (resolveMap()).
 */
export function designProcedural(map) {
  const S = map.size;
  const L = map.proc || procLayout(map, map.seed);
  const H = L.plateau; // the upper design is drawn around the plateau village (floor 0)
  const k = 1;         // distances tuned for the upper mountain (the map is wider / longer than it)
  const r = mulberry32((normalizeSeed(map.seed) * 2654435761) ^ 0xa11e5);
  const R = (a, b) => a + (b - a) * r();
  const side0 = r() < 0.5 ? -1 : 1; // side (x sign) of the steep flank of the main valley

  // --- lateral profiles (rise/run vs distance from the thalweg). They level off far from the axis so the
  // back-country stays below the summit crest.
  const gentle = scaleProf([[0, 0.02], [100, 0.04], [220, 0.16], [360, 0.26], [520, 0.33], [700, 0.4], [900, 0.4], [1150, 0.26], [1500, 0.08]], R(0.85, 1.1));
  const steep = scaleProf([[0, 0.02], [80, 0.05], [180, 0.24], [300, 0.4], [440, 0.52], [600, 0.56], [800, 0.48], [1050, 0.28], [1400, 0.08]], R(0.92, 1.08));
  const head = [[0, 0.03], [80, 0.12], [180, 0.4], [300, 0.62], [420, 0.7], [600, 0.5], [800, 0.2], [1000, 0.05]];
  const vside = [[0, 0.02], [70, 0.04], [160, 0.18], [270, 0.34], [400, 0.48], [550, 0.55], [750, 0.4], [1000, 0.12]];
  const vout = [[0, 0.02], [70, 0.05], [160, 0.24], [270, 0.44], [400, 0.6], [550, 0.66], [750, 0.45], [1000, 0.15]];
  const vhead = [[0, 0.03], [70, 0.1], [160, 0.32], [260, 0.55], [360, 0.66], [500, 0.45], [700, 0.12]];
  const nface = [[0, 0.02], [80, 0.05], [170, 0.22], [270, 0.42], [380, 0.52], [500, 0.5], [700, 0.25]];
  const nrim = [[0, 0.02], [90, 0.05], [190, 0.2], [300, 0.3], [420, 0.32], [600, 0.2]];
  const crest = [[0, 0.05], [15, 0.5], [60, 0.66], [150, 0.6], [260, 0.62], [400, 0.85], [600, 1.2]];
  const crestN = [[0, 0.05], [15, 0.45], [60, 0.6], [150, 0.55], [260, 0.5], [400, 0.6], [600, 1.0]];
  const peakP = [[0, 0.04], [12, 0.4], [40, 0.66], [90, 0.62], [160, 0.7], [300, 1.0]];
  const arete = [[0, 0.03], [30, 0.25], [80, 0.45], [150, 0.6], [230, 0.9], [320, 1.4]];

  // --- main valley: south edge -> village (floor 0) -> meandering north to the cirque head
  const headZ = Math.max(R(520, 640), H.z - R(1350, 1550)); // cirque head (room left for the crest behind it)
  const headX = clamp(H.x + R(-360, 360) * k, 700 * k, S - 700 * k);
  const headFloor = R(330, 450);
  const pexp = R(1.25, 1.7);
  const mA = R(50, 170) * k, mF = R(0.8, 1.7), mP = R(0, Math.PI * 2);
  const NA = 7;
  const axis = [[H.x + R(-50, 50) * k, L.lipZ, -12]];
  for (let i = 0; i <= NA; i++) {
    const t = i / NA;
    const x = lerp(H.x, headX, t) + Math.sin(t * Math.PI * mF + mP) * mA * Math.sin(Math.PI * t);
    axis.push([x, lerp(H.z, headZ, t), headFloor * Math.pow(t, pexp)]);
  }
  const axisAt = (t) => { // point, unit tangent (uphill, i.e. north-ish) and floor at parameter t of the village->head part
    const f = clamp(t, 0, 1) * NA;
    const i = Math.min(NA - 1, Math.floor(f)), u = f - i;
    const a = axis[1 + i], b = axis[2 + i];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    return { x: lerp(a[0], b[0], u), z: lerp(a[1], b[1], u), tx: dx / l, tz: dz / l, floor: lerp(a[2], b[2], u) };
  };
  const valleys = [{
    pts: axis,
    prof: side0 > 0 ? gentle : steep,
    alt: { dir: [side0, 0], prof: side0 > 0 ? steep : gentle, spread: 0.35 },
    head, k: 65,
  }];
  // normal of the axis pointing to side `s` (x sign)
  const normal = (p, s) => { let nx = -p.tz, nz = p.tx; if (nx * s < 0) { nx = -nx; nz = -nz; } return [nx, nz]; };

  // --- side valley (parallel, drains south on its own)
  let sideV = null;
  if (r() < 0.8) {
    let sv = r() < 0.5 ? -1 : 1;
    let mx = H.x + sv * R(820, 1000) * k;
    if (mx < 420 * k || mx > S - 420 * k) { sv = -sv; mx = H.x + sv * R(820, 1000) * k; }
    mx = clamp(mx, 420 * k, S - 420 * k);
    const hz = R(1000, 1300) * k, hx = clamp(mx + R(-220, 220) * k, 380 * k, S - 380 * k);
    const f0 = R(70, 150), f1 = f0 + R(260, 360);
    const pts = [[mx + R(-60, 60) * k, L.lipZ + R(0, 80), f0 - 12]];
    const NS = 5;
    for (let i = 0; i <= NS; i++) {
      const t = i / NS;
      const z = lerp(L.lipZ - 140, hz, t);
      pts.push([lerp(mx, hx, t) + Math.sin(t * 3.1 + mP) * 50 * k * Math.sin(Math.PI * t), z, lerp(f0, f1, Math.pow(t, 1.25))]);
    }
    valleys.push({ pts, prof: vside, alt: { dir: [sv, 0], prof: vout, spread: 0.4 }, head: vhead, k: 60 });
    sideV = { side: sv, pts };
  }

  // --- summit crest across the north (wavy, lower toward the map sides) + back valley behind it
  const zc = headZ - R(280, 380) * k;
  const crestH = R(640, 760);
  const cA1 = R(60, 140) * k, cF1 = (Math.PI * 2) / (R(900, 1500) * k), cP1 = R(0, 6.3);
  const cA2 = R(20, 60) * k, cF2 = (Math.PI * 2) / (R(350, 600) * k), cP2 = R(0, 6.3);
  const crestPts = [];
  const NC = 9;
  for (let i = 0; i <= NC; i++) {
    const x = lerp(-80 * k, S + 80 * k, i / NC);
    const dxh = Math.abs(x - headX) / S;
    const z = zc + cA1 * Math.sin(x * cF1 + cP1) + cA2 * Math.sin(x * cF2 + cP2);
    crestPts.push([x, z, crestH - dxh * R(80, 240) + R(-35, 35)]);
  }
  const crestZ = (x) => zc + cA1 * Math.sin(x * cF1 + cP1) + cA2 * Math.sin(x * cF2 + cP2);
  const ridges = [{ pts: crestPts, prof: crest, alt: { dir: [0, -1], prof: crestN, spread: 0.5 }, k: 70 }];
  const peaks = [];
  const nPeaks = 2 + (r() < 0.5 ? 1 : 0);
  for (let i = 0; i < nPeaks; i++) {
    // spread the peaks along the crest, the first one above the cirque
    const x = i === 0 ? clamp(headX + R(-250, 250) * k, 300 * k, S - 300 * k) : R(280, S / k - 280) * k;
    if (peaks.some((p) => Math.abs(p.x - x) < 500 * k)) continue;
    const z = crestZ(x) + R(-40, 30) * k;
    let ch = crestPts[0][2]; // crest height at x (the peak rises above the local crest)
    for (let j = 1; j < crestPts.length; j++) if (x <= crestPts[j][0]) { const a = crestPts[j - 1], b = crestPts[j]; ch = lerp(a[2], b[2], (x - a[0]) / (b[0] - a[0])); break; }
    const h = ch + R(70, 150);
    peaks.push({ x, z });
    ridges.push({ pts: [[x, z, h]], prof: peakP });
  }
  const backDir = r() < 0.5 ? -1 : 1; // the back valley drains west (-1) or east (+1)
  const bz = Math.min(zc - 240 * k, Math.max(zc - R(320, 430) * k, 60)); // may run along the north edge
  const bOut = R(300, 420), bIn = bOut + R(80, 150);
  const bpts = [];
  for (let i = 0; i <= 5; i++) {
    const t = i / 5; // 0 = outlet edge, 1 = upper end
    const x = backDir < 0 ? lerp(-60 * k, S - 120 * k, t) : lerp(S + 60 * k, 120 * k, t);
    bpts.push([x, bz + Math.sin(t * 4 + mP) * 50 * k, lerp(bOut, bIn, t)]);
  }
  valleys.push({ pts: bpts, prof: nface, alt: { dir: [0, -1], prof: nrim, spread: 0.5 }, k: 60 });

  // --- spurs (relative crests above the valley surfaces) from the summit crest down to the south: the divide
  // between the main and the side valley, and the outer rim of the main valley on the other side(s)
  const xAt = (pts, z) => { // x of a south->north polyline at latitude z (clamped to its ends)
    if (z >= pts[0][1]) return pts[0][0];
    for (let i = 1; i < pts.length; i++) {
      if (z >= pts[i][1]) { const a = pts[i - 1], b = pts[i]; return lerp(a[0], b[0], (z - a[1]) / (b[1] - a[1])); }
    }
    return pts[pts.length - 1][0];
  };
  const spur = (xOf, hTop, hEnd, wob) => {
    const pts = [];
    const z0 = crestZ(xOf(zc + 200 * k)) + 60 * k, z1 = L.lipZ + 120;
    const n = 7;
    for (let i = 0; i <= n; i++) {
      const t = i / n, z = lerp(z0, z1, t);
      pts.push([xOf(z) + Math.sin(t * 5 + wob) * 45 * k, z, lerp(hTop, hEnd, Math.pow(t, 0.8))]);
    }
    ridges.push({ pts, prof: arete, rel: true, k: 45 });
  };
  const rimSides = sideV ? [-sideV.side] : [-1, 1];
  if (sideV) spur((z) => (xAt(axis, z) + xAt(sideV.pts, z)) / 2, R(120, 180), R(20, 45), R(0, 6.3));
  for (const s of rimSides) {
    const D = R(720, 900) * k;
    spur((z) => clamp(xAt(axis, z) + s * D, 160 * k, S - 160 * k), R(70, 120), R(15, 35), R(0, 6.3));
  }

  // --- combes carved into the main valley flanks
  const carves = [];
  const nComb = 2 + Math.floor(r() * 3);
  const ts = [];
  for (let i = 0; i < nComb; i++) {
    let t = 0;
    for (let tries = 0; tries < 8; tries++) {
      t = R(0.25, 0.85);
      if (!ts.some((u) => Math.abs(u - t) < 0.14)) break;
    }
    ts.push(t);
    const s = i % 2 === 0 ? side0 : -side0;
    const p = axisAt(t);
    const [nx, nz] = normal(p, s);
    const dTop = R(430, 620) * k, sh = R(-60, 60) * k;
    const top = [p.x + nx * dTop - p.tx * sh, p.z + nz * dTop - p.tz * sh];
    const mid = [p.x + nx * dTop * 0.55, p.z + nz * dTop * 0.55];
    const bot = [p.x + nx * 140 * k + p.tx * 40 * k, p.z + nz * 140 * k + p.tz * 40 * k];
    const depth = R(45, 85), hw = R(120, 190) * k;
    carves.push({ pts: [[top[0], top[1], depth, hw], [mid[0], mid[1], depth * 0.5, hw * 0.8], [bot[0], bot[1], 0, hw * 0.5]], pow: 1.1 });
  }

  // --- shoulder on the gentle flank (plateau)
  const benches = [];
  if (r() < 0.7) {
    const p = axisAt(R(0.45, 0.7));
    const [nx, nz] = normal(p, -side0);
    const d = R(360, 480) * k;
    benches.push({ x: p.x + nx * d, z: p.z + nz * d, rx: R(110, 170) * k, rz: R(70, 110) * k, rot: R(0, Math.PI), edge: 90 * k, dl: 0, keep: 0.3, strength: 0.7 });
  }

  // --- rocks: steep-flank band, cirque band, side-valley wall, crags on the peaks
  const rocks = [];
  {
    const p = axisAt(R(0.5, 0.8));
    const [nx, nz] = normal(p, side0);
    const d = R(300, 400) * k;
    rocks.push({ x: p.x + nx * d, z: p.z + nz * d, len: R(220, 340) * k, h: R(38, 52), gaps: [[R(-40, 40) * k, 32 * k]] });
  }
  {
    const p = axisAt(1);
    const d = R(150, 230) * k;
    rocks.push({ x: p.x + p.tx * d, z: p.z + p.tz * d, len: R(360, 480) * k, h: R(40, 54), gaps: [[R(-40, 40) * k, 34 * k]] });
  }
  if (sideV && r() < 0.75) {
    const P = sideV.pts, a = P[3], b = P[4];
    const d = R(300, 400) * k;
    rocks.push({ x: (a[0] + b[0]) / 2 + sideV.side * d, z: (a[1] + b[1]) / 2, len: R(300, 420) * k, h: R(38, 50), gaps: [[R(-40, 40) * k, 30 * k]] });
  }
  peaks.forEach((pk, i) => { if (i === 0 || r() < 0.5) rocks.push({ crag: true, x: pk.x, z: pk.z + 30 * k, rx: R(110, 170) * k, rz: R(60, 95) * k, h: R(10, 13) }); });
  // --- low (trunk) valley along the south edge, -drop below the plateau, gently draining to one side. North flank =
  // the steep forested step up to the plateau (profile scaled to the drop), south flank = low wooded foothills.
  {
    const stepP = STEP_PROFILE;
    const foot = [[0, 0.02], [120, 0.05], [220, 0.16], [320, 0.26], [450, 0.3], [600, 0.2]];
    const pts = [];
    const NT = 6;
    for (let i = 0; i <= NT; i++) {
      const t = i / NT;
      const x = L.flow < 0 ? lerp(-80, S + 80, t) : lerp(S + 80, -80, t); // outlet first
      const fl = -L.drop + lerp(-22, 38, t);
      const wob = Math.sin(t * 5.3 + mP) * 40 * Math.sin(Math.PI * t);
      pts.push([x, L.trunkZ + wob + (x - L.valley.x) * 0, fl]);
    }
    // the valley village sits on the floor: pin the axis on it
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i][0] - L.valley.x) < Math.abs(pts[best][0] - L.valley.x)) best = i;
    const fv = pts[best][2];
    pts.splice(best, 1, [L.valley.x, L.valley.z, fv]);
    valleys.push({ pts, prof: stepP, alt: { dir: [0, 1], prof: foot, spread: 0.3 }, k: 70 });
    // a rock band in the step, away from the line between the two villages (the access lift goes there)
    const rx = clamp(L.valley.x + (L.valley.x < S / 2 ? 1 : -1) * R(700, 1000), 400, S - 400);
    rocks.push({ x: rx, z: L.trunkZ - 600, len: R(260, 380), h: R(30, 44), gaps: [[R(-40, 40), 32]] });
  }
  return { size: S, k: 60, kv: 65, valleys, ridges, carves, benches, rocks };
}
