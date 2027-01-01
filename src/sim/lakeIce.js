// Ice on the lakes, by altitude (pure functions, Node-compatible). Display only: nothing in the simulation reads it, it
// draws no random number, and a lake stays closed to building whether it is frozen or not.
//
// Like the snow, the ice is a profile: `state.weather.iceBands` = cm of ice every BAND_M metres of altitude. Each night it
// grows with the cold of the week (Stefan: thickness² grows with the degrees below zero) or melts with its warmth. A lake
// reads the profile at its own level, and a large lake needs more cold than a pond to close (iceCover).
import { TIME, WEATHER } from '../config/balance.js';
import { BAND_M, bandCount, depthAtBands, tempAt } from './snow.js';

const DAYS = 7;                  // one night of the game = one week
const GROW = 4;                  // cm² of thickness² per degree-day below zero
const MELT = 0.9;                // cm per degree-day above zero
const AUTUMN_DAYS = 14;          // freezing days before the season opens, at the temperature of week 1
const MAX_CM = 90;

/** mean temperature (°C) of a day and its night at altitude y, for the day's reference temperature */
const meanTemp = (tempBase, y) => tempAt(tempBase, y) - WEATHER.NIGHT_COOLING / 2;

function stepIce(cm, tempC, days) {
  const v = tempC < 0 ? Math.sqrt(cm * cm - GROW * tempC * days) : cm - MELT * tempC * days;
  return Math.round(Math.min(MAX_CM, Math.max(0, v)) * 10) / 10;
}

/** one week at the reference temperature `tempBase` (mutates `bands`) */
export function stepIceBands(bands, tempBase) {
  for (let b = 0; b < bands.length; b++) bands[b] = stepIce(bands[b], meanTemp(tempBase, b * BAND_M), DAYS);
  return bands;
}

/** ice at the start of week `day`: the season's usual temperatures so far (a new season, or a save without iceBands) */
export function usualIceBands(maxH, day = 1) {
  const curve = WEATHER.REAL.tempBase, out = [];   // lakes: real-terrain maps only
  for (let b = 0, n = bandCount(maxH); b < n; b++) out.push(stepIce(0, meanTemp(curve(0), b * BAND_M), AUTUMN_DAYS));
  for (let d = 1; d < day; d++) stepIceBands(out, curve((d - 1) / (TIME.SEASON_WEEKS - 1)));
  return out;
}

/** ice (cm) at altitude y */
export const iceAt = (bands, y) => depthAtBands(bands, y);

/**
 * Share of a lake under ice, 0 (open water) .. 1 (closed): thin ice along the shore first, the middle last.
 * @param {number} cm ice at the lake's altitude @param {number} areaM2 real surface of the lake
 */
export function iceCover(cm, areaM2) {
  const full = Math.min(34, 7 + 15 * Math.sqrt(areaM2 / 1e6)); // a pond closes at 7 cm, 1 km² at 22 cm
  const t = Math.min(1, Math.max(0, (cm / full - 0.2) / 0.8));
  return t * t * (3 - 2 * t);
}
