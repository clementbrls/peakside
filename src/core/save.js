// Save / load (browser side): thumbnails, slots of a running game, autosave wiring, file export/import, persisted
// settings. The storage layer (slots, per-game autosaves, envelopes, migration) is src/core/saveCore.js (Node-safe,
// re-exported here).
import { getLang, setLang, LANGS } from './i18n.js';
import {
  lsGet, lsSet, makeEnvelope, parseSave, isOutdatedState, migrateState, forkIfBehind, writeAutosave, writeSlot,
  loadSlot, isAutoSlot, autoSlotOf,
} from './saveCore.js';

export * from './saveCore.js';

export const SETTINGS_KEY = 'peakside.settings';
export const QUALITY_KEY = 'peakside.quality';
export const VOLUME_KEY = 'peakside.volume';

function lsJson(k) {
  try { const r = lsGet(k); return r ? JSON.parse(r) : null; } catch (e) { return null; }
}

function captureThumb(game) {
  try {
    const src = game?.renderer?.domElement;
    if (!src || !src.width) return null;
    game.render?.(); // same task as the capture: the drawing buffer is still valid
    const w = 176;
    const h = Math.max(1, Math.round((w * src.height) / src.width));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(src, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.6);
  } catch (e) {
    return null;
  }
}

// ------------------------------------------------------------------ slots
/**
 * Saves the running game. No slot: its own autosave ('auto-<gameId>', or 'mp' in a multiplayer game).
 * @param {object} game running game
 * @param {string} [slot] '1' | '2' | '3' | 'mp' (an 'auto…' slot = the game's autosave)
 * @returns {boolean} success
 */
export function saveGame(game, slot) {
  return saveGameEx(game, slot).ok;
}

/**
 * saveGame with details: {ok, slot, dropped} (dropped: autosaves of other games pushed out of the rotation).
 * @param {{thumb?:boolean}} [opts] thumb false: no thumbnail (keeps the call cheap)
 */
export function saveGameEx(game, slot, opts = {}) {
  try {
    const state = game.state;
    const thumb = opts.thumb === false ? null : captureThumb(game);
    if (!slot) slot = game.net ? 'mp' : 'auto';
    if (isAutoSlot(slot)) return writeAutosave(state, thumb);
    return { ok: writeSlot(slot, state, thumb), slot, dropped: [] };
  } catch (e) {
    console.warn('[save] failed', e);
    return { ok: false, slot, dropped: [] };
  }
}

/** @returns {object|null} a migrated GameState (safe to hand to createGame); null if missing, invalid or outdated */
export function loadGame(slot) {
  return loadSlot(slot);
}

/** @deprecated alias of deleteSlot */
export { deleteSlot as deleteSave } from './saveCore.js';

// ------------------------------------------------------------------ files
/** Downloads a GameState as a .json file (also used by the error screen, possibly before any game runs). */
export function exportStateToFile(state) {
  const blob = new Blob([JSON.stringify(makeEnvelope(state))], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `peakside-${state.mapId}-s${state.time?.season}j${state.time?.day}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Downloads the current game as a .json file. */
export function exportToFile(game) { exportStateToFile(game.state); }

/**
 * Reads an exported save. Rejects with Error('invalid') when the file is not a Peakside save, Error('outdated') when
 * it was made on an older terrain of its map.
 * @param {File} file
 * @returns {Promise<object>} migrated GameState
 */
export async function importFromFile(file) {
  const text = await file.text();
  let env;
  try { env = parseSave(text); } catch (e) { throw new Error('invalid'); }
  if (env && isOutdatedState(env.state)) throw new Error('outdated');
  const state = env ? migrateState(env.state) : null;
  if (!state) throw new Error('invalid');
  return forkIfBehind(state, env.savedAt);
}

// ------------------------------------------------------------------ autosave
/**
 * Autosaves every night report: the game's own autosave slot ('mp' in a multiplayer game). Emits 'autosaved'
 * {slot, dropped} (or a 'panel.saveFailed' toast). Returns the unsubscribe function.
 * @param {object} game
 */
export function attachAutosave(game) {
  let lastKey = '';
  return game.events.on('night:report', () => {
    const key = `${game.state.time.season}:${game.state.time.day}:${game.state.money}`;
    if (key === lastKey) return; // the report can be emitted twice (economy + simulation)
    lastKey = key;
    autosaveNow(game);
  });
}

/**
 * Writes the game's autosave now (night report, tab hidden, page closed, back to the menu). Emits 'autosaved'
 * {slot, dropped, reason} on success, a toast on failure.
 * @param {object} game
 * @param {{reason?:string, thumb?:boolean}} [opts]
 * @returns {boolean}
 */
export function autosaveNow(game, opts = {}) {
  const r = saveGameEx(game, undefined, opts);
  if (r.ok) game.events.emit('autosaved', { slot: r.slot, dropped: r.dropped, reason: opts.reason || 'night' });
  else game.events.emit('toast', { text: 'panel.saveFailed', kind: 'bad' });
  return r.ok;
}

/** the autosave slot the running game writes to */
export function autosaveSlotOf(game) { return game.net ? 'mp' : autoSlotOf(game.state); }

// ------------------------------------------------------------------ settings
const SETTINGS_DEFAULT = { nightReport: true, nightPause: false, uiScale: 1 };

/**
 * Persisted preferences: language (i18n), quality, volumes (audio.js key) and the night-report toggle.
 * @returns {{lang:string, quality:string|null, volume:object|null, nightReport:boolean, nightPause:boolean}}
 */
export function getSettings() {
  const own = Object.assign({}, SETTINGS_DEFAULT, lsJson(SETTINGS_KEY) || {});
  const q = lsGet(QUALITY_KEY);
  return { lang: getLang(), quality: q === 'low' || q === 'medium' || q === 'high' ? q : null, volume: lsJson(VOLUME_KEY), nightReport: !!own.nightReport, nightPause: !!own.nightPause, uiScale: +own.uiScale || 1 };
}

/** @param {{lang?:string, quality?:string, volume?:object, nightReport?:boolean, nightPause?:boolean, uiScale?:number}} patch */
export function setSettings(patch) {
  if (patch.lang && LANGS.includes(patch.lang)) setLang(patch.lang);
  if (patch.quality) lsSet(QUALITY_KEY, patch.quality);
  if (patch.volume) lsSet(VOLUME_KEY, JSON.stringify(Object.assign(lsJson(VOLUME_KEY) || {}, patch.volume)));
  if (patch.nightReport !== undefined || patch.nightPause !== undefined || patch.uiScale !== undefined) {
    const own = Object.assign({}, SETTINGS_DEFAULT, lsJson(SETTINGS_KEY) || {});
    if (patch.nightReport !== undefined) own.nightReport = !!patch.nightReport;
    if (patch.nightPause !== undefined) own.nightPause = !!patch.nightPause;
    if (patch.uiScale !== undefined) own.uiScale = +patch.uiScale || 1;
    lsSet(SETTINGS_KEY, JSON.stringify(own));
  }
}
