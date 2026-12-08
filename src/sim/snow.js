// Peakside — snowpack by altitude (pure functions, Node-compatible: used by the game AND tools/balance-sim.mjs).
// See docs/ARCHITECTURE.md "Amendment: snow by altitude" and GDD §8.
//
// Natural snow is a profile `state.weather.snowBands`: depth (cm) sampled every WEATHER.SNOW_BAND_M meters of
// altitude, band 0 = the village floor (y = 0), linear in between. A piste's snow at altitude y is
//   natural(y) + p.snowExtra        (snowExtra = machine snow / protective grooming laid by the resort, uniform)
// and the piste's limiting value `p.snowDepth` is that sum at its LOWEST point (`p.snowTop` at its highest point).
import { WEATHER } from '../config/balance.js';

export const BAND_M = WEATHER.SNOW_BAND_M;

// Climate reference. Hand-made maps: the snow datum (m of terrain y) is the altitude the climate refers to ("the
// village" for depth / temperature), 0 = the village floor, gradients per 100 m of terrain y (WEATHER).
// Real-terrain maps (map.climate {altBase, scale, ref, offset}, src/world/procgen.js): an Alpine climate on the REAL
// altitude A = altBase + y x scale (+ offset: the Pyrenees are a bit warmer / drier, like a lower Alpine slope), with
// its own calibration (WEATHER.REAL: start depth, temperature at REAL.REF_M, lapse rate, orographic snowfall, per real
// 100 m); REF_Y = the start village (village depth / temperature shown). Set once per game before the terrain is
// built (game.js, tools).
let DATUM = 0, REAL = null, REF_Y = 0;
// season progress (0..1, tenths) for the exposure on real-terrain maps (south faces lose more as the sun climbs);
// ASPECT_V bumps when the exposure changes, so the cached "snow altitudes" (piste points, trees) are rebuilt
let ASPECT_T = 0, ASPECT_V = 0;
/** @param {number} m terrain y of the climate reference (0 = lowest point); hand-made climate */
export function setSnowDatum(m) { DATUM = Number.isFinite(m) && m > 0 ? m : 0; REAL = null; REF_Y = DATUM; }
/**
 * Climate of a (resolved) map: map.climate on the real-terrain maps, else map.snowDatum (hand-made).
 * @param {object} map
 */
export function setSnowClimate(map) {
  const c = map && map.climate;
  if (c && Number.isFinite(c.altBase) && c.scale > 0) {
    REAL = { base: c.altBase + (c.offset || 0), scale: c.scale };
    REF_Y = Number.isFinite(c.ref) ? c.ref : 0;
  } else setSnowDatum((map && map.snowDatum) || 0);
  ASPECT_T = 0; ASPECT_V++;
}
/**
 * Day of the season for the exposure (real-terrain maps: the sunny-face penalty grows towards spring). Cheap to call
 * every day: the exposure only changes in tenths of the season.
 */
export function setAspectSeason(day, seasonDays) {
  if (!REAL) return;
  const t = Math.round(clamp((day - 1) / Math.max(1, seasonDays - 1), 0, 1) * 10) / 10;
  if (t !== ASPECT_T) { ASPECT_T = t; ASPECT_V++; }
}
/** changes whenever aspectShift() gives other values (cache key) */
export function aspectVersion() { return ASPECT_V; }
/** terrain y of the "village" the reported village depth / temperature refer to */
export function snowDatum() { return REF_Y; }
/** altitude above the climate reference (hand-made maps, terrain m) */
function rel(y) { return DATUM > 0 ? y - DATUM : Math.max(0, y); }
/** real-terrain maps: climate altitude (real m, Pyrenees offset included) of a terrain height */
function realAlt(y) { return REAL.base + y * REAL.scale; }

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

/** number of bands needed to cover terrain heights up to maxH (one spare band on top) */
export function bandCount(maxH) {
  return Math.max(2, Math.ceil(Math.max(0, maxH || 0) / BAND_M) + 2);
}

/**
 * Exposure as an altitude shift (m) from the terrain gradient (dH/dx, dH/dz): + on shady north faces (they keep their
 * snow like a higher slope), - on sunny south faces (+z = south: the sun crosses east -> south -> west). 0 when flat.
 * Snow on a slope = profile at (y + aspectShift): no extra state, and every view (terrain, pistes, trees) agrees.
 */
export function aspectShift(gx, gz, seasonT = ASPECT_T) {
  const s = Math.sqrt(gx * gx + gz * gz);
  if (!(s > 1e-4)) return 0;
  const steep = smooth(0.04, WEATHER.ASPECT_FULL_SLOPE, s);
  const south = -gz / s; // downhill towards +z = facing south (sunny)
  let nM = WEATHER.ASPECT_NORTH_M, sM = WEATHER.ASPECT_SOUTH_M;
  if (REAL) {
    // real-terrain maps: real Alpine contrasts (real m, back to terrain m), the sunny side worse in spring
    const R = WEATHER.REAL;
    nM = R.ASPECT_NORTH_M / REAL.scale;
    sM = (R.ASPECT_SOUTH_M + R.ASPECT_SOUTH_SPRING_M * smooth(0.4, 1, seasonT)) / REAL.scale;
  }
  return steep * (south > 0 ? -sM * south : nM * -south); // terrain m
}

/** start-of-season natural depth (cm) at altitude y: thin at the village, deep up high */
export function startDepthAt(y) {
  if (REAL) { const R = WEATHER.REAL; return Math.max(0, R.START_CM + (R.START_PER_100M * (realAlt(y) - R.START_REF_M)) / 100); }
  const r = rel(y); // below the datum (low valley): thinner, down to bare ground
  return Math.max(0, WEATHER.START_DEPTH_CM + (WEATHER.START_DEPTH_PER_100M * r) / 100);
}

/** a fresh start-of-season profile for a terrain whose top is maxH */
export function startBands(maxH) {
  const n = bandCount(maxH);
  const out = new Array(n);
  for (let b = 0; b < n; b++) out[b] = Math.round(startDepthAt(b * BAND_M) * 10) / 10;
  return out;
}

/**
 * Profile rebuilt from a single village depth (old saves): village depth + the start-of-season altitude gradient.
 * @param {number} villageCm
 * @param {number} maxH
 */
export function bandsFromVillage(villageCm, maxH) {
  const n = bandCount(maxH);
  const v = Math.max(0, villageCm == null ? startDepthAt(REF_Y) : villageCm);
  const out = new Array(n);
  const s0 = startDepthAt(REF_Y);
  for (let b = 0; b < n; b++) out[b] = Math.round(Math.max(0, v + startDepthAt(b * BAND_M) - s0) * 10) / 10;
  return out;
}

/** make sure `bands` covers maxH (extends with the last value: maps may grow). Returns the same array. */
export function extendBands(bands, maxH) {
  const n = bandCount(maxH);
  const last = bands.length ? bands[bands.length - 1] : WEATHER.START_DEPTH_CM;
  while (bands.length < n) bands.push(last);
  return bands;
}

// Glaciers (src/world/glaciers.js mask, Terrain.glacierAt): permanent snow -- the depth never goes below this floor
// whatever the weather, so the ground stays white and a piste whose lowest point is on the ice always has snow.
export const GLACIER_FLOOR_CM = 140;
/** depth (cm) on ground with glacier amount g (0..1): natural depth, raised to the glacier floor on the ice */
export function glacierDepth(depth, g) {
  return g > 0.5 ? Math.max(depth, GLACIER_FLOOR_CM) : g > 0.2 ? Math.max(depth, GLACIER_FLOOR_CM * (g - 0.2) / 0.3) : depth;
}

/** depth (cm) at altitude y from a band array (linear interpolation, clamped at both ends) */
export function depthAtBands(bands, y) {
  const n = bands.length;
  if (!n) return 0;
  if (!(y > 0)) return bands[0];
  const f = y / BAND_M;
  const i = f | 0;
  if (i >= n - 1) return bands[n - 1];
  const k = f - i;
  return bands[i] + (bands[i + 1] - bands[i]) * k;
}

/**
 * Natural snow depth (cm) at altitude y from a weather state block (handles saves without bands).
 * @param {{snowBands?: number[], villageDepthCm?: number}} w state.weather
 * @param {number} y meters above the village floor
 */
export function naturalDepthAt(w, y) {
  const b = w && w.snowBands;
  if (b && b.length) return depthAtBands(b, y);
  const v = w && w.villageDepthCm != null ? w.villageDepthCm : startDepthAt(REF_Y);
  return Math.max(0, v + startDepthAt(y) - startDepthAt(REF_Y));
}

/** piste snow (cm) at altitude y: natural snow + what the resort added (machine snow, protective grooming) */
export function pisteDepthAt(w, p, y) {
  return naturalDepthAt(w, y) + Math.max(0, (p && p.snowExtra) || 0);
}

/** air temperature (°C) at altitude y for a village temperature (real-terrain maps: the one at WEATHER.REAL.REF_M) */
export function tempAt(villageC, y) {
  if (REAL) return villageC + (WEATHER.REAL.LAPSE_PER_100M * (realAlt(y) - WEATHER.REAL.REF_M)) / 100;
  return villageC + (WEATHER.LAPSE_PER_100M * (y - DATUM)) / 100;
}

/** share of the precipitation that falls as snow at a temperature (1 = all snow, 0 = all rain) */
export function snowShare(tempC) {
  return 1 - smooth(WEATHER.RAIN_FROM_C, WEATHER.RAIN_FULL_C, tempC);
}

/** orographic factor: it snows more up high */
export function snowfallFactor(y) {
  if (REAL) return 1 + (WEATHER.REAL.OROGRAPHIC_PER_100M * Math.max(0, realAlt(y) - WEATHER.REAL.REF_M)) / 100; // valleys: as at REF_M
  return Math.max(0.3, 1 + (WEATHER.OROGRAPHIC_PER_100M * rel(y)) / 100);
}

/** melt (cm) during a day at a temperature, for the weather of that day */
export function meltCm(tempC, weatherId) {
  if (!(tempC > 0)) return 0;
  const k = (WEATHER.MELT_WEATHER && WEATHER.MELT_WEATHER[weatherId]) || 1;
  return WEATHER.MELT_CM_PER_DEGREE * tempC * k;
}

/**
 * One night of the natural snowpack at altitude y.
 * @param {number} depth cm before
 * @param {number} y altitude (m)
 * @param {{snowCm:number, dayTempC:number, weather:string}} day the day that just ended: snowfall rolled at the
 *   village (cm, 0 if none), village temperature, weather id
 * @returns {{depth:number, fall:number, melt:number}} new depth, snow added, melt (cm, incl. rain-on-snow)
 */
export function stepNatural(depth, y, day) {
  const T = tempAt(day.dayTempC, y);
  let fall = 0, melt = meltCm(T, day.weather);
  if (day.snowCm > 0) {
    const share = snowShare(T);
    fall = day.snowCm * snowfallFactor(y) * share * WEATHER.FRESH_PACK_RATIO; // fresh powder settles into the pack
    melt += (1 - share) * WEATHER.RAIN_MELT_CM;          // rain on snow
  }
  let d = depth + fall - melt;
  if (d > WEATHER.SETTLE_ABOVE_CM) d -= (d - WEATHER.SETTLE_ABOVE_CM) * WEATHER.SETTLE_PER_DAY; // deep snow settles
  d = clamp(d, 0, WEATHER.MAX_DEPTH_CM);
  return { depth: d, fall, melt };
}

/** advance every band of a profile by one night (mutates `bands`) */
export function stepBands(bands, day) {
  for (let b = 0; b < bands.length; b++) bands[b] = Math.round(stepNatural(bands[b], b * BAND_M, day).depth * 10) / 10;
  return bands;
}

/**
 * Machine-snow layer of a piste after a night: it only melts once the natural snow at the bottom is gone
 * (the melt left over, x WEATHER.MACHINE_MELT_FACTOR: dense snow melts slower).
 * @param {number} extra cm before
 * @param {number} lowBefore natural depth at the piste bottom before the night
 * @param {{fall:number, melt:number}} lowStep stepNatural() result at the piste bottom
 */
export function stepExtra(extra, lowBefore, lowStep) {
  if (!(extra > 0)) return 0;
  const left = lowStep.melt - (lowBefore + lowStep.fall);
  if (left > 0) extra -= left * WEATHER.MACHINE_MELT_FACTOR;
  return Math.max(0, extra);
}

/**
 * Village temperature of a day: seasonal curve + persistent anomaly (warm / cold spells) + weather offset.
 * @param {number} day 1..SEASON_WEEKS
 * @param {number} seasonDays
 * @param {string} weatherId weather of that day
 * @param {number} prevAnom anomaly of the previous day (°C)
 * @param {() => number} rand uniform [0,1)
 * @returns {{temp:number, anom:number}}
 */
export function rollTemp(day, seasonDays, weatherId, prevAnom, rand) {
  const t01 = clamp((day - 1) / Math.max(1, seasonDays - 1), 0, 1);
  const anom = (prevAnom || 0) * WEATHER.TEMP_PERSIST + (rand() * 2 - 1) * WEATHER.TEMP_NOISE;
  const off = (WEATHER.TEMP_WEATHER && WEATHER.TEMP_WEATHER[weatherId]) || 0;
  const base = REAL ? WEATHER.REAL.tempBase(t01) : WEATHER.tempBase(t01);
  return { temp: Math.round((base + anom + off) * 10) / 10, anom: Math.round(anom * 100) / 100 };
}

// ------------------------------------------------------------------ visual helpers (shared thresholds)
/** depth (cm) from which the ground is fully white; below SNOW_BARE_CM it is bare */
export const SNOW_FULL_CM = 50;
export const SNOW_BARE_CM = 8;

/** 0 (bare) .. 1 (fully white) snow cover for a depth, before local noise */
export function coverOf(depth) {
  return smooth(SNOW_BARE_CM, SNOW_FULL_CM, depth);
}
