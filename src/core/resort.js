// Resort name: shown on the resort signs (DECORATIONS.sign, src/entities/decorations.js). The player may rename the
// resort (state.resortName, saved); until then it is the map's name, or the real resort's name on the
// "Stations des Alpes" map (state.mapSite), translated in the current language.
import { t, hasKey } from './i18n.js';
import { getMap } from '../config/maps.js';

export const RESORT_NAME_MAX = 30;

/** the name the resort has when the player has not renamed it */
export function defaultResortName(state) {
  if (state.mapSite && hasKey(`map.stations.site.${state.mapSite}`)) return t(`map.stations.site.${state.mapSite}`);
  const map = getMap(state.mapId);
  return map && map.nameKey ? t(map.nameKey) : 'Peakside';
}

/** @returns {string} the resort name (custom or default) */
export function resortName(state) {
  return state.resortName || defaultResortName(state);
}

/**
 * Rename the resort (empty = back to the default name). Emits 'resort:renamed' {name}.
 * @returns {string} the name now shown
 */
export function setResortName(game, name) {
  const st = game.state;
  const n = String(name ?? '').trim().slice(0, RESORT_NAME_MAX);
  if (n && n !== defaultResortName(st)) st.resortName = n; else delete st.resortName;
  const now = resortName(st);
  game.events.emit('resort:renamed', { name: now });
  return now;
}
