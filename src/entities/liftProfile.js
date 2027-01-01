// Lift line profile: terrain sampling, cable + towers (cable lifts) or terrain-following track (ground lifts).
// Pure and Node-compatible (only imports balance.js) so tools/lift-check.mjs can test it on the real maps.
// Owned by the lifts module (used by src/entities/lifts.js and src/input/tools/liftTool.js through lifts.preview()).
//
// Cable lifts: the cable FOLLOWS the terrain. Towers are placed greedily from the bottom station: the next tower goes
// as far as possible (span <= `span`) while its height stays reasonable (<= okH); tower tops are clamped to
// [ground + MIN_PYLON, ground + maxH] and may be BELOW the straight station-to-station line (the cable bends down over
// crests and dips into hollows, like real support / compression towers). Between two supports the cable is a chord minus
// a parabolic sag and must stay MIN_CLEAR above the ground. Gondolas may jump a valley with one long span.
// Ground lifts (carpet, T-bar): the track follows the ground; refused only for humps / dips of more than BUMP_MAX m
// relative to a smoothed profile, or local slopes clearly beyond the lift's limits.
import { LIFTS } from '../config/balance.js';

export const STEP = 2;            // profile sampling step (m)
export const MIN_CLEAR = 3.5;     // min cable height above the terrain between towers (m)
export const MIN_PYLON = 6;       // tower tops never lower than this above the ground (m)
export const MAX_PYLON = 25;      // default max tower height (m) — gondola: CABLE.gondola.maxH
export const SAG_K = 0.008;       // cable sag at mid-span = SAG_K * span length
export const MIN_SPAN = 12;       // shortest span between two supports (m)
/** height of the hauling cable / belt above the ground for ground lifts */
export const GROUND_CABLE = { carpet: 0.15, tbar: 3.6 };

/** tower layout per cable lift: preferred tower height, "comfortable" max, hard max, usual span, long valley span */
export const CABLE = {
  chair2: { towerH: 8, okH: 15, maxH: MAX_PYLON, span: 60 },
  chair4: { towerH: 9, okH: 16, maxH: MAX_PYLON, span: 70 },
  chair6: { towerH: 9, okH: 16, maxH: MAX_PYLON, span: 70 },
  gondola: { towerH: 11, okH: 20, maxH: 35, span: 85, longSpan: 360, longGap: 30 },
};

/** ground lifts */
export const GROUND = {
  BUMP_MAX: 12,        // hump / dip relative to the smoothed profile (m)
  SMOOTH_R: 30,        // half-width of the smoothing window (m): broad valleys / ridges are fine, sharp ones are not
  SLOPE_WIN: 10,       // local slope measured over this window (m), like the piste tool
  CARPET_TOL: 0.15,    // carpet: local slope may exceed maxSlope by this much (25 % avg -> 40 % locally)
  TBAR_LOCAL: 1.1,     // T-bar: local uphill slope limit (110 %)
  TBAR_DOWN: 0.6,      // T-bar: local downhill slope limit (60 %) — skiers can't be dragged down a wall
  TOWER_EVERY: 45,     // small T-bar towers spacing (m)
};

const STATION_ROCK_R = 6; // stations (+-6 m) may not stand on rock

/** linear interpolation in a sampled profile array */
export function interpProfile(arr, s, step, n) {
  const f = s / step;
  const i = f | 0;
  if (i < 0) return arr[0];
  if (i >= n) return arr[n];
  return arr[i] + (arr[i + 1] - arr[i]) * (f - i);
}

/**
 * Compute the profile of a lift line from (ax,az) (bottom) to (bx,bz) (top).
 * Always returns usable arrays; `err` (+ `errParams`, `errD` = distance from the bottom of the failing spot, -1 if
 * global) is set when the line is not buildable.
 * @param {string} type LIFTS key
 * @param {{heightAt:Function, isRock?:Function}} terr
 * @returns {{Lh:number, dx:number, dz:number, n:number, step:number, gy:Float32Array, cy:Float32Array, ay:number, by:number,
 *   pylons:{d:number,base:number,top:number}[], err:string|null, errParams:object|null, errD:number, length:number, ground:boolean}}
 */
export function computeLiftProfile(type, terr, ax, az, bx, bz) {
  const def = LIFTS[type];
  const Lh = Math.max(0.01, Math.hypot(bx - ax, bz - az));
  const dx = (bx - ax) / Lh, dz = (bz - az) / Lh;
  const n = Math.max(2, Math.ceil(Lh / STEP));
  const step = Lh / n;
  const gy = new Float32Array(n + 1), cy = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) gy[i] = terr.heightAt(ax + dx * step * i, az + dz * step * i);
  const out = {
    Lh, dx, dz, n, step, gy, cy, ay: gy[0], by: gy[n], pylons: [], err: null, errParams: null, errD: -1, length: 0,
    ground: !!def.ground,
  };

  // --- rock: stations never on rock; ground lifts never across rock (cable lifts fly over it)
  if (typeof terr.isRock === 'function') {
    for (const s of [0, Lh]) {
      const x = ax + dx * s, z = az + dz * s, r = STATION_ROCK_R;
      if (terr.isRock(x, z) || terr.isRock(x + dx * r, z + dz * r) || terr.isRock(x - dx * r, z - dz * r)
        || terr.isRock(x - dz * r, z + dx * r) || terr.isRock(x + dz * r, z - dx * r)) { setErr(out, 'stationOnRock', s); break; }
    }
    if (def.ground && !out.err) {
      const cnt = Math.max(1, Math.ceil(Lh / 3));
      for (let k = 0; k <= cnt; k++) {
        const s = (Lh * k) / cnt;
        if (terr.isRock(ax + dx * s, az + dz * s)) { setErr(out, 'groundRock', s); break; }
      }
    }
  }

  // --- lakes and dams: same rule (cable lifts fly over them, their towers stand on the shore when the span allows it)
  if (terr.lakes) {
    out.wet = new Uint8Array(n + 1);
    for (let i = 0; i <= n; i++) if (terr.isWater(ax + dx * step * i, az + dz * step * i)) out.wet[i] = 1;
    for (const s of [0, Lh]) {
      const x = ax + dx * s, z = az + dz * s, r = STATION_ROCK_R;
      if (terr.isWater(x, z) || terr.isWater(x + dx * r, z + dz * r) || terr.isWater(x - dx * r, z - dz * r)
        || terr.isWater(x - dz * r, z + dx * r) || terr.isWater(x + dz * r, z - dx * r)) { setErr(out, 'stationOnWater', s); break; }
    }
    if (def.ground && !out.err) { const k = out.wet.indexOf(1); if (k >= 0) setErr(out, 'groundWater', k * step); }
  }

  if (def.ground) groundProfile(type, def, out);
  else cableProfile(type, def, out);

  // polyline length along the carrier path
  let len = 0;
  for (let i = 0; i < n; i++) len += Math.hypot(step, cy[i + 1] - cy[i]);
  out.length = len;
  return out;
}

function setErr(out, key, d, params) {
  if (out.err) return;
  out.err = key; out.errD = d; out.errParams = params || null;
}

// ------------------------------------------------------------------ ground lifts
function groundProfile(type, def, out) {
  const { n, step, gy, cy } = out;
  const off = GROUND_CABLE[type] ?? 0.5;
  for (let i = 0; i <= n; i++) cy[i] = gy[i] + off;
  // local slope over SLOPE_WIN (centered)
  const w = Math.max(1, Math.round(GROUND.SLOPE_WIN / 2 / step));
  let up = 0, upI = 0, down = 0, downI = 0;
  for (let i = 0; i <= n; i++) {
    const i0 = Math.max(0, i - w), i1 = Math.min(n, i + w);
    if (i1 - i0 < w) continue; // window too short at the very ends
    const s = (gy[i1] - gy[i0]) / ((i1 - i0) * step);
    if (s > up) { up = s; upI = i; }
    if (-s > down) { down = -s; downI = i; }
  }
  if (type === 'carpet') {
    const lim = def.maxSlope + GROUND.CARPET_TOL;
    if (up > lim) setErr(out, 'carpetSteep', upI * step, { max: Math.round(lim * 100) });
    else if (down > lim) setErr(out, 'carpetSteep', downI * step, { max: Math.round(lim * 100) });
    return;
  }
  // T-bar
  if (up > GROUND.TBAR_LOCAL) setErr(out, 'tbarSteep', upI * step, { max: Math.round(GROUND.TBAR_LOCAL * 100) });
  if (down > GROUND.TBAR_DOWN) setErr(out, 'bumpy', downI * step, { h: Math.round(down * GROUND.SLOPE_WIN), kind: 'down' });
  // humps / dips relative to a smoothed profile: residual from the straight line, box-filtered (prefix sums)
  const ay = gy[0], by = gy[n];
  const pre = new Float64Array(n + 2);
  for (let i = 0; i <= n; i++) pre[i + 1] = pre[i] + (gy[i] - (ay + (by - ay) * (i / n)));
  const R = Math.max(1, Math.round(GROUND.SMOOTH_R / step));
  let worst = 0, worstI = 0;
  for (let i = 0; i <= n; i++) {
    const i0 = Math.max(0, i - R), i1 = Math.min(n, i + R);
    const mean = (pre[i1 + 1] - pre[i0]) / (i1 - i0 + 1);
    const dev = Math.abs(gy[i] - (ay + (by - ay) * (i / n)) - mean);
    if (dev > worst) { worst = dev; worstI = i; }
  }
  if (worst > GROUND.BUMP_MAX) setErr(out, 'bumpy', worstI * step, { h: Math.round(worst), kind: 'hump' });
  // small towers
  const cnt = Math.floor(out.Lh / GROUND.TOWER_EVERY);
  for (let k = 1; k <= cnt; k++) {
    const d = (out.Lh * k) / (cnt + 1);
    out.pylons.push({ d, base: interpProfile(gy, d, step, n), top: interpProfile(cy, d, step, n) });
  }
}

// ------------------------------------------------------------------ cable lifts
let _crit = 0; // critical sample of the last reqTop() call (the terrain point that dictated the height)

/**
 * Lowest cable height at sample j so that the span (i0,y0) -> (j, y) clears every ground sample in between by
 * MIN_CLEAR, sag included. Sets _crit.
 */
function reqTop(gy, step, i0, y0, j) {
  const m = j - i0;
  const sag4 = 4 * SAG_K * m * step;
  let req = -Infinity;
  _crit = j;
  for (let i = i0 + 1; i < j; i++) {
    const f = (i - i0) / m;
    const r = y0 + (gy[i] + MIN_CLEAR + sag4 * f * (1 - f) - y0) / f;
    if (r > req) { req = r; _crit = i; }
  }
  return req;
}

/** max height of the cable above the ground along the span (i0,y0) -> (j,y1) */
function spanGap(gy, step, i0, y0, j, y1) {
  const m = j - i0, sag4 = 4 * SAG_K * m * step;
  let gap = 0;
  for (let i = i0 + 1; i < j; i++) {
    const f = (i - i0) / m;
    const g = y0 + (y1 - y0) * f - sag4 * f * (1 - f) - gy[i];
    if (g > gap) gap = g;
  }
  return gap;
}

function cableProfile(type, def, out) {
  const P = CABLE[type] || CABLE.chair2;
  const { n, step, gy, cy, wet } = out;
  const ya = out.ay + def.clearance, yb = out.by + def.clearance;
  const minS = Math.max(1, Math.round(MIN_SPAN / step));
  const spanS = Math.max(minS + 1, Math.round(P.span / step));
  const longS = P.longSpan ? Math.round(P.longSpan / step) : 0;
  const nodes = [0], tops = [ya];
  let cur = 0, yc = ya;
  for (let guard = 0; cur < n && guard < 4000; guard++) {
    // 1. reach the top station directly?
    const left = n - cur;
    if (left <= spanS) {
      if (reqTop(gy, step, cur, yc, n) <= yb + 1e-3) { nodes.push(n); tops.push(yb); break; }
    }
    // 2. gondola: one long span across a valley (to a tower or straight to the top station)
    if (longS && left > spanS) {
      let took = false;
      const jTop = Math.min(n, cur + longS);
      for (let j = jTop; j > cur + spanS; j -= 3) {
        if (j !== n && n - j < minS) continue;
        const r = reqTop(gy, step, cur, yc, j);
        const y = j === n ? yb : Math.max(r, gy[j] + P.towerH);
        if (j === n ? r > yb + 1e-3 : y - gy[j] > P.okH) continue;
        if (spanGap(gy, step, cur, yc, j, y) < P.longGap) continue;
        nodes.push(j); tops.push(y); cur = j; yc = y; took = true;
        break;
      }
      if (took) { if (cur === n) break; continue; }
    }
    // 3. next tower: furthest position within `span` whose height stays <= okH, else the lowest one
    let good = -1, goodY = 0, any = -1, anyH = Infinity, anyY = 0, anyCrit = 0;
    const jMax = Math.min(n - 1, cur + spanS);
    const scan = (relaxed) => {
      for (let j = cur + (relaxed ? 1 : minS); j <= jMax; j++) {
        if (!relaxed && n - j < minS) continue; // would leave a stub span before the top station
        if (!relaxed && wet && wet[j]) continue; // no tower in a lake, unless nothing else fits
        const r = reqTop(gy, step, cur, yc, j);
        const y = Math.max(r, gy[j] + Math.max(MIN_PYLON, P.towerH));
        const h = y - gy[j];
        if (h <= P.okH) { good = j; goodY = y; }
        if (h < anyH) { anyH = h; any = j; anyY = y; anyCrit = _crit; }
      }
    };
    scan(false);
    if (any < 0) scan(true);
    if (good >= 0) { nodes.push(good); tops.push(goodY); cur = good; yc = goodY; continue; }
    if (any >= 0) {
      if (anyH > P.maxH + 0.01) setErr(out, 'terrain', anyCrit * step, { max: P.maxH });
      nodes.push(any); tops.push(anyY); cur = any; yc = anyY; continue;
    }
    // nothing fits between here and the top station: go straight to it, the verification below flags it
    nodes.push(n); tops.push(yb); break;
  }
  if (nodes[nodes.length - 1] !== n) { nodes.push(n); tops.push(yb); }

  // fill the cable table (chord minus parabolic sag), verify clearance
  for (let k = 0; k + 1 < nodes.length; k++) {
    const i0 = nodes[k], i1 = nodes[k + 1], m = i1 - i0, y0 = tops[k], y1 = tops[k + 1];
    const sag4 = 4 * SAG_K * m * step;
    for (let i = i0; i <= i1; i++) {
      const f = (i - i0) / m;
      cy[i] = y0 + (y1 - y0) * f - sag4 * f * (1 - f);
    }
  }
  cy[0] = ya; cy[n] = yb;
  if (!out.err) {
    for (let i = 1; i < n; i++) {
      if (cy[i] < gy[i] + MIN_CLEAR - 0.05) { setErr(out, 'terrain', i * step, { max: P.maxH }); break; }
    }
  }
  for (let k = 1; k + 1 < nodes.length; k++) out.pylons.push({ d: nodes[k] * step, base: gy[nodes[k]], top: tops[k] });
}
