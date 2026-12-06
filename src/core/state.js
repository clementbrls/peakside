// GameState factory (plain serializable JSON). See docs/ARCHITECTURE.md.
import { getMap, getHomes, SANDBOX } from '../config/maps.js';
import { PRICES, REPUTATION, WEATHER, TIME } from '../config/balance.js';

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

export function emptyDayStats() {
  return {
    visitors: 0,
    revenue: { ticket: 0, food: 0, rental: 0, school: 0, lodging: 0, grant: 0 },
    expenses: { build: 0, liftUpkeep: 0, buildingUpkeep: 0, grooming: 0, snowmaking: 0, loan: 0, interest: 0 },
    moodSum: 0,
    moodCount: 0,
    complaints: {},
    compliments: {},
  };
}

/**
 * @param {string} mapId
 * @param {{sandbox?: boolean}} [opts]
 */
export function createState(mapId, { sandbox = false } = {}) {
  const map = getMap(mapId);
  if (!map) throw new Error(`Unknown map: ${mapId}`);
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
    mapId,
    terrainVersion: map.terrainVersion ?? 1, // saves of another terrain version of the map cannot be loaded
    sandbox: !!sandbox,
    money: sandbox ? SANDBOX.startMoney : map.startMoney,
    time: { season: 1, day: 1, minutes: TIME.DAY_START_MIN, speed: 1, phase: 'day' },
    prices: { ticket: PRICES.TICKET_DEFAULT, foodMult: 1, lodgingMult: 1 },
    reputation: REPUTATION.START,
    stars: 0,
    weather: {
      today,
      forecast,
      tempBase: Math.round(WEATHER.tempBase(0)),
      freshSnowCm: 0,
      villageDepthCm: WEATHER.START_DEPTH_CM,
    },
    pistes: [],
    lifts: [],
    buildings: homes,
    decorations: [],
    terrainEdits: [],
    removedTrees: [],
    loans: [],
    missions: {},
    stats: {
      today: emptyDayStats(),
      history: [],
      seasonNet: 0,
      bestDayVisitors: 0,
    },
    nextId,
    options: { nightReport: true },
  };
}
