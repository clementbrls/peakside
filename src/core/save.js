// Save / load (localStorage slots, autosave, file export/import) and persisted settings.
//
// Slots: 'auto' + '1' '2' '3' under localStorage key `peakside.save.<slot>`.
// Envelope (v1): { v, savedAt, meta: {mapId, season, day, money, stars, sandbox, reputation, thumb}, state }.
// The legacy shape { savedAt, mapId, state } is still readable.
import { getMap } from '../config/maps.js';
import { emptyDayStats, dayLiftStats } from './state.js';
import { getLang, setLang, LANGS } from './i18n.js';
import { WEATHER, TIME } from '../config/balance.js';
import { bandsFromVillage } from '../sim/snow.js';

const PREFIX = 'peakside.save.';
export const SLOTS = ['auto', '1', '2', '3', 'mp']; // 'mp': autosave of a multiplayer game (every player keeps one)
export const MANUAL_SLOTS = ['1', '2', '3'];
/** version of the save envelope */
export const SAVE_VERSION = 1;
/** version of the GameState layout (state.version) */
export const STATE_VERSION = 1;

export const SETTINGS_KEY = 'peakside.settings';
export const QUALITY_KEY = 'peakside.quality';
export const VOLUME_KEY = 'peakside.volume';

function lsGet(k) {
  try { return localStorage.getItem(k); } catch (e) { return null; }
}
function lsSet(k, v) {
  try { localStorage.setItem(k, v); return true; } catch (e) { return false; }
}
function lsJson(k) {
  try { const r = lsGet(k); return r ? JSON.parse(r) : null; } catch (e) { return null; }
}

// ------------------------------------------------------------------ state validation / migration
/**
 * True when a saved state was made on another terrain of its map (map.terrainVersion changed since: the
 * pistes, lifts and buildings would no longer fit the ground). Such saves are listed but cannot be loaded.
 * States without `terrainVersion` predate the field (version 1).
 * @param {any} state
 */
export function isOutdatedState(state) {
  const map = state && typeof state.mapId === 'string' ? getMap(state.mapId) : null;
  if (!map) return false;
  return ((state.terrainVersion | 0) || 1) !== (map.terrainVersion ?? 1);
}

/**
 * Migration hook: brings a state of any older version up to STATE_VERSION and fills missing fields
 * with defaults so that older saves keep loading. Returns null for something that is not a state.
 * @param {any} state
 * @returns {object|null}
 */
export function migrateState(state) {
  if (!state || typeof state !== 'object' || typeof state.mapId !== 'string' || !getMap(state.mapId)) return null;
  const s = state;
  let v = (s.version | 0) || 1;
  // while (v < STATE_VERSION) { switch (v) { case 1: /* ...convert to 2... */ break; } v++; }
  v = STATE_VERSION;
  if (!s.time || typeof s.time !== 'object') return null;
  if (typeof s.money !== 'number' || !isFinite(s.money)) return null;
  for (const k of ['pistes', 'lifts', 'buildings', 'decorations', 'terrainEdits', 'removedTrees', 'loans']) {
    if (!Array.isArray(s[k])) s[k] = [];
  }
  s.options = Object.assign({ nightReport: true }, s.options || {});
  s.prices = Object.assign({ ticket: 18, foodMult: 1, lodgingMult: 1 }, s.prices || {});
  if (typeof s.prices.followAdvised !== 'boolean') s.prices.followAdvised = false;   // older saves keep the price the player chose
  s.missions = s.missions || {};
  s.stats = s.stats || {};
  s.stats.today = Object.assign(emptyDayStats(), s.stats.today || {});
  dayLiftStats(s); // lift model day stats (LIFT_MODEL §5 step 10): optional block, default added for older saves
  if (!Array.isArray(s.stats.history)) s.stats.history = [];
  s.stats.seasonNet = s.stats.seasonNet || 0;
  s.stats.bestDayVisitors = s.stats.bestDayVisitors || 0;
  // F4 daily events (src/sim/events.js): optional block, older saves have none (re-created lazily)
  if (!s.events || typeof s.events !== 'object') s.events = { seed: 0, next: null, active: null, recent: [] };
  else if (!Array.isArray(s.events.recent)) s.events.recent = [];
  if (s.stats.today.events != null && !Array.isArray(s.stats.today.events)) delete s.stats.today.events;
  migrateWeeks(s);
  migrateSnow(s);
  s.stars = s.stars | 0;
  if (typeof s.reputation !== 'number') s.reputation = 40;
  if (!s.nextId) {
    let m = 0;
    for (const k of ['pistes', 'lifts', 'buildings', 'decorations', 'loans']) for (const e of s[k]) if (e && e.id > m) m = e.id;
    s.nextId = m + 1;
  }
  s.version = v;
  return s;
}

/**
 * Weekly cycle: saves made before it counted 30 DAYS per season; a round is now a week (TIME.SEASON_WEEKS per season).
 * Map the day onto the same point of the season, and forget the absolute-day counters (event repeats, investor gap).
 */
function migrateWeeks(s) {
  const t = s.time;
  if (t.weeks) return;
  t.weeks = true;
  t.day = Math.max(1, Math.min(TIME.SEASON_WEEKS, Math.ceil(((t.day | 0) || 1) * TIME.SEASON_WEEKS / 30)));
  if (s.events) { s.events.recent = []; s.events.next = null; }
  if (s.investors && typeof s.investors === 'object') { s.investors.lastDay = -999; s.investors.offer = null; s.investors.cooldownUntil = -999; }
}

/**
 * Snow by altitude (docs/ARCHITECTURE.md "Amendment: snow by altitude"): saves made before it only have one village
 * depth and one depth per piste. Build the altitude profile from the village depth (the weather system extends it to
 * the real terrain height on load) and turn what snowmaking had added on a piste into its resort-made layer.
 */
function migrateSnow(s) {
  const w = s.weather && typeof s.weather === 'object' ? s.weather : (s.weather = {});
  const village = typeof w.villageDepthCm === 'number' && isFinite(w.villageDepthCm) ? Math.max(0, w.villageDepthCm) : WEATHER.START_DEPTH_CM;
  w.villageDepthCm = village;
  if (!Array.isArray(w.snowBands) || !w.snowBands.length || w.snowBands.some((v) => typeof v !== 'number' || !isFinite(v))) {
    const relief = getMap(s.mapId)?.terrain?.relief || 300;
    w.snowBands = bandsFromVillage(village, relief);
    for (const p of s.pistes) {
      if (!p || typeof p !== 'object') continue;
      if (typeof p.snowExtra !== 'number') p.snowExtra = p.snowmaking && typeof p.snowDepth === 'number' ? Math.max(0, Math.round(p.snowDepth - village)) : 0;
    }
  }
  if (typeof w.tempAnom !== 'number') w.tempAnom = 0;
  for (const p of s.pistes) if (p && typeof p === 'object' && typeof p.snowExtra !== 'number') p.snowExtra = 0;
}

function metaOf(state, thumb) {
  return {
    mapId: state.mapId, terrainVersion: (state.terrainVersion | 0) || 1, season: state.time?.season, day: state.time?.day, money: Math.round(state.money),
    stars: state.stars | 0, sandbox: !!state.sandbox, reputation: Math.round(state.reputation || 0), thumb: thumb || null,
    ...(state.mapSeed != null ? { mapSeed: state.mapSeed } : {}), // procedural map (shown in the save list)
    ...(state.mapSite != null ? { mapSite: state.mapSite } : {}), // famous-resorts map (shown in the save list)
  };
}

function readEnvelope(raw) {
  const d = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!d || typeof d !== 'object') return null;
  if (d.state) {
    const meta = d.meta || metaOf(d.state);
    return { savedAt: d.savedAt || 0, meta, state: d.state };
  }
  // a bare GameState (hand-made export)
  if (d.mapId && d.time) return { savedAt: 0, meta: metaOf(d), state: d };
  return null;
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
 * @param {object} game running game
 * @param {string} [slot] 'auto' | '1' | '2' | '3'
 * @returns {boolean} success
 */
export function saveGame(game, slot = 'auto') {
  try {
    const state = game.state;
    const data = { v: SAVE_VERSION, savedAt: Date.now(), meta: metaOf(state, captureThumb(game)), state };
    return lsSet(PREFIX + slot, JSON.stringify(data));
  } catch (e) {
    console.warn('[save] failed', e);
    return false;
  }
}

/** @returns {object|null} a migrated GameState (safe to hand to createGame); null if missing, invalid or outdated */
export function loadGame(slot = 'auto') {
  try {
    const raw = lsGet(PREFIX + slot);
    if (!raw) return null;
    const env = readEnvelope(raw);
    if (!env || isOutdatedState(env.state)) return null;
    return migrateState(env.state);
  } catch (e) {
    console.warn('[save] load failed', e);
    return null;
  }
}

export function deleteSlot(slot) {
  try { localStorage.removeItem(PREFIX + slot); } catch (e) { /* ignore */ }
}
/** @deprecated alias of deleteSlot */
export const deleteSave = deleteSlot;

/**
 * `outdated`: the save was made on an older terrain of its map (see isOutdatedState): shown, not loadable.
 * @returns {{slot:string, exists:boolean, outdated?:boolean, savedAt?:number, mapId?:string, season?:number, day?:number,
 *   money?:number, stars?:number, sandbox?:boolean, reputation?:number, thumb?:string|null}[]}
 */
export function listSlots() {
  return SLOTS.map((slot) => {
    try {
      const raw = lsGet(PREFIX + slot);
      if (!raw) return { slot, exists: false };
      const env = readEnvelope(raw);
      if (!env || !getMap(env.meta?.mapId)) return { slot, exists: false };
      return { slot, exists: true, savedAt: env.savedAt, ...env.meta, outdated: isOutdatedState(env.state) };
    } catch (e) {
      return { slot, exists: false };
    }
  });
}

/** most recently written loadable slot, or null */
export function latestSlot() {
  let best = null;
  for (const s of listSlots()) if (s.exists && !s.outdated && (!best || (s.savedAt || 0) > (best.savedAt || 0))) best = s;
  return best;
}

// ------------------------------------------------------------------ files
/** Downloads the current game as a .json file. */
export function exportToFile(game) {
  const state = game.state;
  const data = { v: SAVE_VERSION, savedAt: Date.now(), meta: metaOf(state), state };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `peakside-${state.mapId}-s${state.time.season}j${state.time.day}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Reads an exported save. Rejects with Error('invalid') when the file is not a Peakside save, Error('outdated') when
 * it was made on an older terrain of its map.
 * @param {File} file
 * @returns {Promise<object>} migrated GameState
 */
export async function importFromFile(file) {
  const text = await file.text();
  let env;
  try { env = readEnvelope(text); } catch (e) { throw new Error('invalid'); }
  if (env && isOutdatedState(env.state)) throw new Error('outdated');
  const state = env ? migrateState(env.state) : null;
  if (!state) throw new Error('invalid');
  return state;
}

// ------------------------------------------------------------------ autosave
const lastAuto = { key: '' };
/**
 * Autosaves to the 'auto' slot every night report ('mp' in a multiplayer game). Returns the unsubscribe function.
 * @param {object} game
 */
export function attachAutosave(game) {
  return game.events.on('night:report', (r) => {
    const key = `${game.state.time.season}:${game.state.time.day}:${game.state.money}`;
    if (key === lastAuto.key) return; // the report can be emitted twice (economy + simulation)
    lastAuto.key = key;
    const slot = game.net ? 'mp' : 'auto';
    if (saveGame(game, slot)) game.events.emit('autosaved', { slot });
  });
}

// ------------------------------------------------------------------ settings
const SETTINGS_DEFAULT = { nightReport: true, uiScale: 1 };

/**
 * Persisted preferences: language (i18n), quality, volumes (audio.js key) and the night-report toggle.
 * @returns {{lang:string, quality:string|null, volume:object|null, nightReport:boolean}}
 */
export function getSettings() {
  const own = Object.assign({}, SETTINGS_DEFAULT, lsJson(SETTINGS_KEY) || {});
  const q = lsGet(QUALITY_KEY);
  return { lang: getLang(), quality: q === 'low' || q === 'medium' || q === 'high' ? q : null, volume: lsJson(VOLUME_KEY), nightReport: !!own.nightReport, uiScale: +own.uiScale || 1 };
}

/** @param {{lang?:string, quality?:string, volume?:object, nightReport?:boolean, uiScale?:number}} patch */
export function setSettings(patch) {
  if (patch.lang && LANGS.includes(patch.lang)) setLang(patch.lang);
  if (patch.quality) lsSet(QUALITY_KEY, patch.quality);
  if (patch.volume) lsSet(VOLUME_KEY, JSON.stringify(Object.assign(lsJson(VOLUME_KEY) || {}, patch.volume)));
  if (patch.nightReport !== undefined || patch.uiScale !== undefined) {
    const own = Object.assign({}, SETTINGS_DEFAULT, lsJson(SETTINGS_KEY) || {});
    if (patch.nightReport !== undefined) own.nightReport = !!patch.nightReport;
    if (patch.uiScale !== undefined) own.uiScale = +patch.uiScale || 1;
    lsSet(SETTINGS_KEY, JSON.stringify(own));
  }
}
