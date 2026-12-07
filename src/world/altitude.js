// Displayed altitude: the single source of truth for "real altitude = altBase + terrain y".
// map.altBase (resolved map) is the real altitude of y = 0: the measured minimum of the crop on the real-terrain maps
// (src/world/procgen.js), WEATHER.VILLAGE_ALTITUDE on the hand-made maps. game.js sets it once per game (like the
// snow datum); fmtAlt, the contour overlay, the domain stats, the zone / building tooltips all read it from here.
// Display only: the climate (snow, treeline of the hand-made maps) stays relative to the terrain (src/sim/snow.js).
import { WEATHER } from '../config/balance.js';

/** shader uniform of the contour overlay (src/world/contours.js), kept in sync */
export const altUniform = { value: WEATHER.VILLAGE_ALTITUDE };

/** real altitude (m) of terrain y = 0 for a (resolved) map */
export function mapAltBase(map) {
  return map && Number.isFinite(map.altBase) ? map.altBase : WEATHER.VILLAGE_ALTITUDE;
}

/** set the current game's base altitude (game.js) */
export function setAltBase(m) {
  altUniform.value = Number.isFinite(m) ? m : WEATHER.VILLAGE_ALTITUDE;
}

/** real altitude (m) of the current game at terrain height y */
export function realAlt(y) { return altUniform.value + (y || 0); }
