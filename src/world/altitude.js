// Displayed units: the single source of truth for "real altitude = altBase + terrain y x scale" and for every displayed
// length / distance / height difference.
// - map.altBase (resolved map) is the real altitude of y = 0: the measured minimum of the window on the real-terrain
//   maps (src/world/procgen.js), WEATHER.VILLAGE_ALTITUDE on the hand-made maps.
// - map.displayScale = real metres per game metre: every map is a model at 3/4 scale (real-terrain maps: 9.6 km of
//   real terrain in a 7.2 km map, horizontal AND vertical, slopes unchanged), so the UI "lies" in real metres (x 4/3):
//   altitudes, rises, lengths, km of pistes, walking distances, widths, contour intervals. The hand-made maps use the
//   same 4/3 (src/config/maps.js MODEL_DISPLAY) so their vertical drops read like a real resort's.
//   Ratios (slopes %, degrees) are unchanged; the simulation, costs (per game metre) and objectives stay in game
//   metres, only their display goes through here.
// game.js sets both once per game (setDisplay); fmtAlt / fmtMeters / fmtKm (src/ui/kit.js), the contour overlay, the
// domain stats and every tooltip / message read them from here.
import { WEATHER } from '../config/balance.js';

/** shader uniforms of the contour overlay (src/world/contours.js), kept in sync: real altitude = offset + y x scale */
export const altUniform = { value: WEATHER.VILLAGE_ALTITUDE };
export const altScaleUniform = { value: 1 };

/** real altitude (m) of terrain y = 0 for a (resolved) map */
export function mapAltBase(map) {
  return map && Number.isFinite(map.altBase) ? map.altBase : WEATHER.VILLAGE_ALTITUDE;
}
/** real metres per game metre of a (resolved) map (1 on the hand-made maps) */
export function mapDisplayScale(map) {
  return map && map.displayScale > 0 ? map.displayScale : 1;
}

/** set the current game's base altitude (kept for callers that only know the altitude) */
export function setAltBase(m) {
  altUniform.value = Number.isFinite(m) ? m : WEATHER.VILLAGE_ALTITUDE;
}
/** set the current game's display units from its resolved map (game.js, tools) */
export function setDisplay(map) {
  setAltBase(mapAltBase(map));
  altScaleUniform.value = mapDisplayScale(map);
}

/** real metres per game metre of the current game */
export function dispScale() { return altScaleUniform.value; }
/** real altitude (m) of the current game at terrain height y */
export function realAlt(y) { return altUniform.value + (y || 0) * altScaleUniform.value; }
/** displayed length / distance / height difference (real m) of a game length (unrounded) */
export function dispLen(m) { return (m || 0) * altScaleUniform.value; }
/** displayed length rounded to the metre (message parameters: "{len} m") */
export function dispM(m) { return Math.round(dispLen(m)); }
/** game height (terrain y) of a real altitude (inverse of realAlt) */
export function gameY(alt) { return (alt - altUniform.value) / altScaleUniform.value; }
