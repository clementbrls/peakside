// GameState factory (plain serializable JSON). See docs/ARCHITECTURE.md.
import { getMap, getHomes, SANDBOX } from '../config/maps.js';
import { PRICES, REPUTATION, WEATHER, TIME } from '../config/balance.js';
import { resolveMap, isProcedural, isResortMap, normalizeSeed, normalizeSite, randomSeed } from '../world/procgen.js';
import { initialZones } from '../sim/zoneRules.js';

function nextWeather(today) {
  const i = WEATHER.STATES.indexOf(today);
  const row = WEATHER.TRANSITIONS[i < 0 ? 0 : i];
  let r = Math.random();
  for (let k = 0; k < row.length; k++) {
    r -= row[k];
    if (r <= 0) return WEATHER.STATES[k];
  }
  return WEATHER.STATES[0];
}

/** a fresh game id ([0-9a-z]: time-ordered prefix + random tail). One per game: its autosave slot (core/saveCore.js). */
export function newGameId() {
  return Date.now().toString(36) + Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, '0');
}

export function emptyDayStats() {
  return {
    visitors: 0,
    revenue: { ticket: 0, food: 0, rental: 0, school: 0, lodging: 0, grant: 0 },
    expenses: { build: 0, liftUpkeep: 0, buildingUpkeep: 0, grooming: 0, snowmaking: 0, marketing: 0, loan: 0, interest: 0 },
    moodSum: 0,
    moodCount: 0,
    complaints: {},
    compliments: {},
  };
}

/**
 * Lift-queue statistics of the current day (LIFT_MODEL §3.7), created lazily so older saves need no migration:
 * waitSum (s-sim, summed over boardings), rides, presenceSum (skier-seconds on the slopes), balks (skiers turned away
 * by a line), missedReturns, missedBy {liftId: n} and missedVillage {homeIdx: n}, downloads (rides DOWN a lift on the way home). Readers use `|| 0`.
 * @param {object} state
 */
export function dayLiftStats(state) {
  const today = state.stats.today;
  return today.lift || (today.lift = { waitSum: 0, rides: 0, presenceSum: 0, balks: 0, missedReturns: 0, missedBy: {}, missedVillage: {}, downloads: 0 });
}

/**
 * Ski patrol statistics of the current day (src/sim/patrol.js, injuries in src/sim/skiers.js), created lazily:
 * injuries, rescued (picked up by a patroller), respSum (s-sim from injury to pick-up, summed over rescues), limped
 * (limped down alone: no patrol came), healed, byPiste {pisteId: injuries}, slowByPiste {pisteId: limped or slow rescues}.
 * @param {object} state
 */
export function dayPatrolStats(state) {
  const today = state.stats.today;
  return today.patrol || (today.patrol = { injuries: 0, rescued: 0, respSum: 0, limped: 0, healed: 0, heli: 0, byPiste: {}, slowByPiste: {} });
}

/**
 * @param {string} mapId
 * @param {{sandbox?: boolean, seed?: number, site?: string}} [opts] seed: procedural map only (random when omitted);
 *   site: famous-resorts map only (resort id, src/config/demZones.js). The real terrain must be preloaded
 *   (procgen.preloadMapTerrain, main.js).
 */
export function createState(mapId, { sandbox = false, seed, site } = {}) {
  const base = getMap(mapId);
  if (!base) throw new Error(`Unknown map: ${mapId}`);
  // procedural map: the seed is part of the state (same seed = same terrain on load), the village depends on it
  const mapSeed = isProcedural(base) ? normalizeSeed(seed ?? randomSeed()) : null;
  // famous-resorts map: the resort is part of the state too
  const mapSite = isResortMap(base) ? normalizeSite(site) : null;
  const map = resolveMap(base, { seed: mapSeed, site: mapSite, lakes: mapSite != null });
  // land ownership (maps with zones, not in sandbox): only the start tiles around the village are owned
  const zones = initialZones(map, sandbox);
  let nextId = 1;
  const today = 'sunny';
  const forecast = [];
  let w = today;
  for (let i = 0; i < WEATHER.FORECAST_DAYS; i++) {
    w = nextWeather(w);
    forecast.push(w);
  }
  // One 'home' building (village / ticket office) per base area. Most maps have one; some have several.
  const homes = getHomes(map).map((h) => ({
    id: nextId++, type: 'home', x: h.x, z: h.z, rot: h.rot || 0, open: true,
    ...(h.nameKey ? { nameKey: h.nameKey } : {}),
  }));
  return {
    version: 1,
    gameId: newGameId(), // stable id of this game (its autosave slot 'auto-<gameId>', core/saveCore.js)
    mapId,
    terrainVersion: map.terrainVersion ?? 1, // saves of another terrain version of the map cannot be loaded
    sandbox: !!sandbox,
    money: sandbox ? SANDBOX.startMoney : map.startMoney,
    time: { season: 1, day: 1, minutes: TIME.DAY_START_MIN, speed: 1, phase: 'day', weeks: true }, // day = week of the season
    prices: { ticket: PRICES.TICKET_DEFAULT, foodMult: 1, lodgingMult: 1, followAdvised: true },   // followAdvised: the ticket follows the advised price (new games)
    reputation: REPUTATION.START,
    stars: 0,
    weather: {
      today,
      forecast,
      // real-terrain maps: the real-altitude climate (WEATHER.REAL); villageDepthCm null = the start profile of that
      // climate (src/sim/weather.js ensureBands, once setSnowClimate ran), not the hand-made village depth
      tempBase: Math.round(map.climate ? WEATHER.REAL.tempBase(0) : WEATHER.tempBase(0)),
      freshSnowCm: 0,
      villageDepthCm: map.climate ? null : WEATHER.START_DEPTH_CM,
    },
    pistes: [],
    lifts: [],
    buildings: homes,
    decorations: [],
    terrainEdits: [],
    removedTrees: [],
    loans: [],
    goal: null,          // pinned savings goal {tool, type, name, cost, base, notified} (economy.setGoal, src/ui/goal.js)
    missions: {},
    stats: {
      today: emptyDayStats(),
      history: [],
      seasonNet: 0,
      bestDayVisitors: 0,
    },
    nextId,
    options: { nightReport: true },
    ...(mapSeed != null ? { mapSeed } : {}),
    ...(mapSite != null ? { mapSite, mapLakes: 1 } : {}), // mapLakes: the map has its real lakes (src/world/lakes.js)
    ...(zones ? { zones } : {}),
  };
}

// ------------------------------------------------------------------ ids (multiplayer-safe)
let idSlot = 0;
/** Multiplayer (src/net/sync.js): the local player's slot. 0 = state.nextId, k >= 1 = ids k * 1e6 + counter. */
export function setIdSlot(slot) { idSlot = Math.max(0, slot | 0); }

/**
 * New entity id. Solo / player 0: `state.nextId++`. Player k >= 1 of a multiplayer game draws from its own range
 * (k * 1e6 + state.idSlots[k]) so that two players building at the same moment never get the same id.
 * @param {object} s GameState
 */
export function allocId(s) {
  if (!idSlot) return s.nextId++;
  const c = s.idSlots || (s.idSlots = {});
  c[idSlot] = (c[idSlot] || 0) + 1;
  return idSlot * 1e6 + c[idSlot];
}
