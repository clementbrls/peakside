// Save layer without any browser-only import (runs in Node: tools/save-check.mjs). src/core/save.js re-exports all of
// it and adds the browser parts (thumbnails, files, autosave wiring, settings).
//
// localStorage keys `peakside.save.<slot>`:
//   '1' '2' '3'      manual slots
//   'mp'             autosave of a multiplayer game (every player keeps one, docs/MULTIPLAYER.md)
//   'auto-<gameId>'  autosave of one solo game. Each game has a stable `state.gameId`; the AUTO_KEEP most recent
//                    games keep theirs, the oldest is dropped when a further game saves (writeAutosave).
//   'auto'           the single autosave of builds before per-game autosaves: moved to 'auto-<gameId>' on first read.
// Envelope (v1): { v, savedAt, meta: {mapId, gameId, season, day, money, stars, sandbox, reputation, thumb, ...}, state }.
// The legacy shape { savedAt, mapId, state } and a bare GameState are still readable.
import { getMap } from '../config/maps.js';
import { emptyDayStats, dayLiftStats, newGameId } from './state.js';

export { newGameId };
import { WEATHER, TIME } from '../config/balance.js';
import { bandsFromVillage } from '../sim/snow.js';

export const PREFIX = 'peakside.save.';
/** fixed slots (the autosaves of solo games come on top: autoSlots()) */
export const SLOTS = ['mp', '1', '2', '3'];
export const MANUAL_SLOTS = ['1', '2', '3'];
/** solo games that keep an autosave */
export const AUTO_KEEP = 3;
const AUTO = 'auto-';
const LEGACY_AUTO = 'auto';
/** version of the save envelope */
export const SAVE_VERSION = 1;
/** version of the GameState layout (state.version) */
export const STATE_VERSION = 1;

// ------------------------------------------------------------------ storage (globalThis.localStorage: a shim in Node)
export function lsGet(k) {
  try { return globalThis.localStorage.getItem(k); } catch (e) { return null; }
}
export function lsSet(k, v) {
  try { globalThis.localStorage.setItem(k, v); return true; } catch (e) { return false; }
}
function lsDel(k) {
  try { globalThis.localStorage.removeItem(k); } catch (e) { /* ignore */ }
}
function lsKeys() {
  const out = [];
  try {
    const ls = globalThis.localStorage;
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k != null) out.push(k); }
  } catch (e) { /* ignore */ }
  return out;
}

// ------------------------------------------------------------------ game ids
/** stable id for a state saved before game ids existed: a hash of what identifies that save (same save, same id) */
function legacyGameId(s) {
  const t = s.time || {};
  const key = [s.mapId, s.mapSeed ?? '', s.mapSite ?? '', t.season, t.day, Math.round(t.minutes || 0), Math.round(s.money || 0), s.nextId || 0,
    (s.pistes || []).length, (s.lifts || []).length, (s.buildings || []).length].join('|');
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `l${h1.toString(36)}${h2.toString(36)}`;
}

const validId = (id) => typeof id === 'string' && /^[0-9a-z]{4,24}$/.test(id);

/** the autosave slot of a game */
export function autoSlotOf(state) { return AUTO + state.gameId; }
/** true for an autosave slot of a solo game ('auto-<id>', or the legacy 'auto') */
export function isAutoSlot(slot) { return typeof slot === 'string' && (slot === LEGACY_AUTO || slot.startsWith(AUTO)); }

// ------------------------------------------------------------------ state validation / migration
/**
 * True when a saved state was made on another terrain of its map (map.terrainVersion changed since: the
 * pistes, lifts and buildings would no longer fit the ground). Such saves are listed but cannot be loaded.
 * States without `terrainVersion` predate the field (version 1). 1.x policy: terrains are frozen (docs/ARCHITECTURE.md
 * "Save compatibility"), so a released save never becomes outdated; tools/save-check.mjs guards it.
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
  // per-game autosaves: saves made before game ids get a stable one (computed before any default is filled in)
  if (!validId(s.gameId)) s.gameId = legacyGameId(s);
  for (const k of ['pistes', 'lifts', 'buildings', 'decorations', 'terrainEdits', 'removedTrees', 'loans']) {
    if (!Array.isArray(s[k])) s[k] = [];
  }
  s.options = Object.assign({ nightReport: true, nightPause: false }, s.options || {});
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

// ------------------------------------------------------------------ envelopes
export function metaOf(state, thumb) {
  return {
    mapId: state.mapId, terrainVersion: (state.terrainVersion | 0) || 1, season: state.time?.season, day: state.time?.day, money: Math.round(state.money),
    stars: state.stars | 0, sandbox: !!state.sandbox, reputation: Math.round(state.reputation || 0), thumb: thumb || null,
    ...(state.gameId ? { gameId: state.gameId } : {}),
    ...(state.mapSeed != null ? { mapSeed: state.mapSeed } : {}), // procedural map (shown in the save list)
    ...(state.mapSite != null ? { mapSite: state.mapSite } : {}), // famous-resorts map (shown in the save list)
  };
}

/** @returns {{v:number, savedAt:number, meta:object, state:object}} a save envelope of `state` (written as is) */
export function makeEnvelope(state, thumb = null) {
  return { v: SAVE_VERSION, savedAt: Date.now(), meta: metaOf(state, thumb), state };
}

/**
 * Reads a save (envelope JSON text or object, legacy shape, or a bare GameState). Throws on invalid JSON.
 * @returns {{savedAt:number, meta:object, state:object}|null}
 */
export function parseSave(raw) {
  const d = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!d || typeof d !== 'object') return null;
  if (d.state) {
    const meta = d.meta || metaOf(d.state);
    if (!meta.gameId && validId(d.state.gameId)) meta.gameId = d.state.gameId;
    return { savedAt: d.savedAt || 0, meta, state: d.state };
  }
  // a bare GameState (hand-made export)
  if (d.mapId && d.time) return { savedAt: 0, meta: metaOf(d), state: d };
  return null;
}

function readSlot(slot) {
  const raw = lsGet(PREFIX + slot);
  if (!raw) return null;
  try { return parseSave(raw); } catch (e) { return null; }
}

// ------------------------------------------------------------------ autosave slots
let legacyBad = null; // the legacy slot text that could not be read (kept as is, not parsed again)
/**
 * Moves the single 'auto' slot of older builds to the per-game slot of its game. Never loses it: the old key is
 * removed only after the new one is written (or when that game's slot is already newer); an unreadable one stays.
 */
export function migrateLegacyAuto() {
  const raw = lsGet(PREFIX + LEGACY_AUTO);
  if (!raw || raw === legacyBad) return;
  let env = null;
  try { env = parseSave(raw); } catch (e) { env = null; }
  if (!env || !env.state || typeof env.state.mapId !== 'string' || !env.state.time) { legacyBad = raw; return; }
  if (!validId(env.state.gameId)) env.state.gameId = legacyGameId(env.state);
  const slot = autoSlotOf(env.state);
  const there = readSlot(slot);
  if (there && (there.savedAt || 0) >= (env.savedAt || 0)) { lsDel(PREFIX + LEGACY_AUTO); return; }
  const data = { v: SAVE_VERSION, savedAt: env.savedAt || Date.now(), meta: { ...env.meta, gameId: env.state.gameId }, state: env.state };
  if (lsSet(PREFIX + slot, JSON.stringify(data))) lsDel(PREFIX + LEGACY_AUTO);
  else legacyBad = raw; // storage full: the legacy slot stays, still listed and loadable under its old key
}

/** autosave slots of solo games, most recent first: [{slot, savedAt}] */
export function autoSlots() {
  migrateLegacyAuto();
  const out = [];
  for (const k of lsKeys()) {
    if (!k.startsWith(PREFIX)) continue;
    const slot = k.slice(PREFIX.length);
    if (!isAutoSlot(slot)) continue;
    const env = readSlot(slot);
    out.push({ slot, savedAt: env ? env.savedAt || 0 : 0 });
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * The autosave a game would push out of the rotation by saving (its own slot does not exist yet and AUTO_KEEP other
 * games already have one), as a listSlots() entry; null when nothing would be dropped.
 * @param {string|null} gameId null: a game not started yet
 */
export function autoRotationVictim(gameId = null) {
  const autos = autoSlots();
  if (gameId && autos.some((a) => a.slot === AUTO + gameId)) return null;
  if (autos.length < AUTO_KEEP) return null;
  return slotInfo(autos[autos.length - 1].slot);
}

/**
 * Writes the autosave of a solo game ('auto-<gameId>') and keeps the AUTO_KEEP most recent games.
 * @param {object} state GameState with a gameId
 * @param {string|null} [thumb]
 * @returns {{ok:boolean, slot:string, dropped:object[]}} dropped: listSlots() entries of the autosaves removed
 */
export function writeAutosave(state, thumb = null) {
  if (!validId(state.gameId)) state.gameId = newGameId();
  const slot = autoSlotOf(state);
  const before = autoSlots();
  const isNew = !before.some((a) => a.slot === slot);
  const others = before.filter((a) => a.slot !== slot);
  const dropped = [];
  const drop = (a) => { const info = slotInfo(a.slot); lsDel(PREFIX + a.slot); if (info.exists) dropped.push(info); };
  const text = JSON.stringify(makeEnvelope(state, thumb));
  let ok = lsSet(PREFIX + slot, text);
  // storage full: a new game would push the oldest one out anyway, do it first and retry
  if (!ok && isNew && others.length >= AUTO_KEEP) { drop(others.pop()); ok = lsSet(PREFIX + slot, text); }
  if (ok) while (others.length > AUTO_KEEP - 1) drop(others.pop());
  return { ok, slot, dropped };
}

// ------------------------------------------------------------------ slots
/** @returns {object} a listSlots() entry for one slot */
export function slotInfo(slot) {
  try {
    const env = readSlot(slot);
    if (!env || !getMap(env.meta?.mapId)) return { slot, exists: false };
    return { slot, exists: true, savedAt: env.savedAt, ...env.meta, outdated: isOutdatedState(env.state) };
  } catch (e) {
    return { slot, exists: false };
  }
}

/**
 * The autosaves of solo games (most recent first), then the fixed slots. `outdated`: the save was made on an older
 * terrain of its map (see isOutdatedState): shown, not loadable.
 * @returns {{slot:string, exists:boolean, outdated?:boolean, savedAt?:number, mapId?:string, gameId?:string, season?:number,
 *   day?:number, money?:number, stars?:number, sandbox?:boolean, reputation?:number, thumb?:string|null}[]}
 */
export function listSlots() {
  return [...autoSlots().map((a) => slotInfo(a.slot)), ...SLOTS.map(slotInfo)];
}

/** most recently written loadable slot, or null */
export function latestSlot() {
  let best = null;
  for (const s of listSlots()) if (s.exists && !s.outdated && (!best || (s.savedAt || 0) > (best.savedAt || 0))) best = s;
  return best;
}

/**
 * A save of a game whose autosave went further (a manual slot, a file): it continues as a new game, so that playing
 * it never overwrites the more advanced autosave.
 */
export function forkIfBehind(state, savedAt) {
  if (!validId(state.gameId)) return state;
  const own = readSlot(AUTO + state.gameId);
  if (own && (own.savedAt || 0) > (savedAt || 0)) state.gameId = newGameId();
  return state;
}

/** @returns {object|null} a migrated GameState (safe to hand to createGame); null if missing, invalid or outdated */
export function loadSlot(slot) {
  try {
    if (isAutoSlot(slot)) migrateLegacyAuto();
    const env = readSlot(slot);
    if (!env || isOutdatedState(env.state)) return null;
    const state = migrateState(env.state);
    if (!state) return null;
    return isAutoSlot(slot) ? state : forkIfBehind(state, env.savedAt);
  } catch (e) {
    console.warn('[save] load failed', e);
    return null;
  }
}

/** writes a fixed slot ('1' '2' '3' 'mp') */
export function writeSlot(slot, state, thumb = null) {
  if (!validId(state.gameId)) state.gameId = newGameId();
  return lsSet(PREFIX + slot, JSON.stringify(makeEnvelope(state, thumb)));
}

export function deleteSlot(slot) { lsDel(PREFIX + slot); }
