// Dev helper: refusal rates of lift lines on the real maps (old vs new profile algorithm).
//   node tools/lift-check.mjs [mapId] [linesPerType]
// For each map and lift type, draws random uphill lines inside the map (length 150..maxLen, carpet 15..120) whose
// average slope is within maxSlope (= lines the preview would accept before the terrain check) and reports how many
// the terrain profile refuses, by reason. Also sanity-checks towers (heights, spans) and timing.
// Rock: uses terrain.isRock when it exists, else a stub (10 m slope > 100 %) so the rock rules can be estimated.
import { MAPS } from '../src/config/maps.js';
import { LIFTS, LIFT_ORDER } from '../src/config/balance.js';
import { Terrain } from '../src/world/terrain.js';
import { computeLiftProfile, CABLE, MIN_PYLON, MIN_CLEAR } from '../src/entities/liftProfile.js';
import { mulberry32 } from '../src/core/rng.js';

// ------------------------------------------------------------------ the OLD algorithm (verbatim from lifts.js before the rewrite)
function oldProfile(type, terr, ax, az, bx, bz) {
  const STEP = 2, MIN_CLEAR0 = 3.5, MAX_PYLON = 25, MIN_PYLON0 = 8, SAG_K = 0.008, MAX_BUMP = 4;
  const def = LIFTS[type];
  const interp = (arr, s, step, n) => { const f = s / step; const i = f | 0; if (i < 0) return arr[0]; if (i >= n) return arr[n]; return arr[i] + (arr[i + 1] - arr[i]) * (f - i); };
  const Lh = Math.max(0.01, Math.hypot(bx - ax, bz - az));
  const dx = (bx - ax) / Lh, dz = (bz - az) / Lh;
  const n = Math.max(2, Math.ceil(Lh / STEP));
  const step = Lh / n;
  const gy = new Float32Array(n + 1), cy = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) gy[i] = terr.heightAt(ax + dx * step * i, az + dz * step * i);
  const ay = gy[0], by = gy[n];
  const out = { err: null };
  if (def.ground) {
    let bump = 0;
    for (let i = 0; i <= n; i++) bump = Math.max(bump, gy[i] - (ay + (by - ay) * (i / n)));
    if (bump > MAX_BUMP) out.err = 'bumpy';
    if (type === 'carpet') {
      let maxS = 0;
      for (let i = 0; i + 2 <= n; i++) maxS = Math.max(maxS, Math.abs(gy[i + 2] - gy[i]) / (2 * step));
      if (maxS > def.maxSlope + 1e-6) out.err = 'carpetSteep';
    }
    return out;
  }
  const clr = def.clearance;
  const spans = Math.max(2, Math.round(Lh / 50));
  const nodeD = new Float32Array(spans + 1), top = new Float32Array(spans + 1);
  const ya = ay + clr, yb = by + clr;
  for (let k = 0; k <= spans; k++) {
    nodeD[k] = (Lh * k) / spans;
    const line = ya + (yb - ya) * (k / spans);
    if (k === 0) top[k] = ya; else if (k === spans) top[k] = yb;
    else top[k] = Math.max(line, interp(gy, nodeD[k], step, n) + MIN_PYLON0);
  }
  const spanY = (k, d) => { const L = nodeD[k + 1] - nodeD[k]; const f = (d - nodeD[k]) / L; return top[k] + (top[k + 1] - top[k]) * f - SAG_K * L * 4 * f * (1 - f); };
  let failed = false;
  for (let pass = 0; pass < 80 && !failed; pass++) {
    let changed = false;
    for (let k = 0; k < spans && !failed; k++) {
      const i0 = Math.ceil(nodeD[k] / step), i1 = Math.min(n, Math.floor(nodeD[k + 1] / step));
      for (let i = i0; i <= i1; i++) {
        const need = Math.max(gy[Math.max(0, i - 1)], gy[i], gy[Math.min(n, i + 1)]) + MIN_CLEAR0;
        const y = spanY(k, i * step);
        if (y < need) {
          const defi = need - y + 0.05;
          if (k > 0) top[k] += defi;
          if (k + 1 < spans) top[k + 1] += defi;
          if (k === 0 && k + 1 === spans) { failed = true; break; }
          changed = true; break;
        }
      }
    }
    for (let k = 1; k < spans; k++) if (top[k] - interp(gy, nodeD[k], step, n) > MAX_PYLON + 0.01) failed = true;
    if (!changed) break;
  }
  for (let k = 0; k < spans; k++) {
    const i0 = Math.ceil(nodeD[k] / step - 1e-6), i1 = Math.min(n, Math.floor(nodeD[k + 1] / step + 1e-6));
    for (let i = i0; i <= i1; i++) cy[i] = spanY(k, Math.min(nodeD[k + 1], i * step));
  }
  cy[0] = ya; cy[n] = yb;
  for (let i = 0; i <= n && !failed; i++) {
    const need = Math.max(gy[Math.max(0, i - 1)], gy[i], gy[Math.min(n, i + 1)]) + MIN_CLEAR0;
    if (cy[i] < need - 0.02) failed = true;
  }
  if (failed) out.err = 'terrain';
  return out;
}

// ------------------------------------------------------------------ harness
const onlyMap = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2] : null;
const LINES = +(process.argv[3] || 300);
const MARGIN = 10;
const TERRAIN_KEYS = new Set(['terrain', 'bumpy', 'carpetSteep', 'tbarSteep']);
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)} %` : '-');

function buildTerrain(map) {
  const game = { map, state: { terrainEdits: [], removedTrees: [], weather: {} }, quality: { treeDensity: 1 } };
  const terrain = new Terrain(game);
  terrain._generate();
  let stub = false;
  if (typeof terrain.isRock !== 'function') {
    stub = true;
    const e = 5;
    terrain.isRock = (x, z) => {
      const gx = (terrain.heightAt(x + e, z) - terrain.heightAt(x - e, z)) / (2 * e);
      const gz = (terrain.heightAt(x, z + e) - terrain.heightAt(x, z - e)) / (2 * e);
      return Math.hypot(gx, gz) > 1.0;
    };
  }
  return { terrain, stub };
}

/** random uphill line accepted by the preview's global rules (inside, length, average slope) */
function randomLine(rng, terr, size, type) {
  const def = LIFTS[type];
  const lo = type === 'carpet' ? Math.max(def.minLen, 15) : Math.max(150, def.minLen);
  const hi = def.maxLen;
  for (let tries = 0; tries < 5000; tries++) {
    const ax = MARGIN + rng() * (size - 2 * MARGIN), az = MARGIN + rng() * (size - 2 * MARGIN);
    const ang = rng() * Math.PI * 2, L = lo + rng() * (hi - lo);
    const bx = ax + Math.cos(ang) * L, bz = az + Math.sin(ang) * L;
    if (!terr.isInside(bx, bz, MARGIN)) continue;
    let A = { x: ax, z: az }, B = { x: bx, z: bz };
    let ha = terr.heightAt(ax, az), hb = terr.heightAt(bx, bz);
    if (ha > hb) { [A, B] = [B, A]; [ha, hb] = [hb, ha]; }
    const Lh = Math.hypot(B.x - A.x, B.z - A.z), rise = hb - ha, len = Math.hypot(Lh, rise);
    if (rise < 1 || rise / Lh > def.maxSlope || len > def.maxLen || len < def.minLen) continue;
    return { A, B };
  }
  return null;
}

const types = LIFT_ORDER;
for (const map of MAPS) {
  if (onlyMap && map.id !== onlyMap) continue;
  const { terrain, stub } = buildTerrain(map);
  console.log(`\n=== ${map.id} (${map.size} m)${stub ? '  [rock = stub: slope10 > 100 %]' : ''}`);
  console.log('type     lines | OLD terrain-refused | NEW terrain-refused  NEW rock-refused | towers: n/line  span avg/max  h min/avg/max | ms/profile');
  for (const type of types) {
    const rng = mulberry32((map.seed || 1) * 7919 + types.indexOf(type) * 104729);
    let lines = 0, oldBad = 0, newBad = 0, newRock = 0;
    const byReason = {};
    let towers = 0, spanSum = 0, spanCnt = 0, spanMax = 0, hMin = Infinity, hMax = 0, hSum = 0, clearViol = 0;
    let ms = 0;
    for (let k = 0; k < LINES; k++) {
      const ln = randomLine(rng, terrain, map.size, type);
      if (!ln) break;
      lines++;
      const { A, B } = ln;
      const o = oldProfile(type, terrain, A.x, A.z, B.x, B.z);
      if (o.err) oldBad++;
      const t0 = performance.now();
      const p = computeLiftProfile(type, terrain, A.x, A.z, B.x, B.z);
      ms += performance.now() - t0;
      if (p.err) {
        { const rk = p.err + (p.errParams?.kind ? '.' + p.errParams.kind : ''); byReason[rk] = (byReason[rk] || 0) + 1; }
        if (TERRAIN_KEYS.has(p.err)) newBad++; else newRock++;
      }
      if (!p.ground) {
        towers += p.pylons.length;
        let prev = 0;
        for (const py of p.pylons) {
          const h = py.top - py.base;
          hMin = Math.min(hMin, h); hMax = Math.max(hMax, h); hSum += h;
          spanSum += py.d - prev; spanMax = Math.max(spanMax, py.d - prev); spanCnt++; prev = py.d;
        }
        spanSum += p.Lh - prev; spanMax = Math.max(spanMax, p.Lh - prev); spanCnt++;
        if (!p.err) for (let i = 1; i < p.n; i++) if (p.cy[i] < p.gy[i] + MIN_CLEAR - 0.06) { clearViol++; break; }
      }
    }
    const tw = !LIFTS[type].ground && towers
      ? `${(towers / lines).toFixed(1).padStart(5)}  ${(spanSum / spanCnt).toFixed(0).padStart(4)}/${spanMax.toFixed(0).padStart(4)}  ${hMin.toFixed(1)}/${(hSum / towers).toFixed(1)}/${hMax.toFixed(1)}`
      : '   -';
    const reasons = Object.entries(byReason).map(([k, v]) => `${k}:${v}`).join(' ');
    console.log(`${type.padEnd(8)} ${String(lines).padStart(5)} | ${pct(oldBad, lines).padStart(19)} | ${pct(newBad, lines).padStart(19)} ${pct(newRock, lines).padStart(17)} | ${tw} | ${(ms / Math.max(1, lines)).toFixed(2)}${clearViol ? `  CLEARANCE VIOLATIONS: ${clearViol}` : ''}   ${reasons}`);
    if (!LIFTS[type].ground && towers && (hMin < MIN_PYLON - 0.01 || hMax > (CABLE[type].maxH + 0.01) && !byReason.terrain)) console.log('   !! tower height out of range');
  }
}
