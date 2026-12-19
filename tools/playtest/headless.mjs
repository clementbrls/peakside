// Peakside — the REAL game, headless, in Node (tools/playtest). createGame({headless: true}) builds every gameplay
// system (terrain, graph, skiers, lifts, buildings, pistes and snow, economy, events, objectives, investors,
// weather, seasons) and skips the renderer, the UI, the audio, the input tools and the camera (src/core/game.js).
// The main loop is stepped like the in-game turbo (src/ui/dev/tools.js startTurbo): game.update(0.1) at the top
// speed (x4), i.e. 600 steps for one week (TIME.DAY_SECONDS = 240 s of simulation).
//
// Determinism: one seed drives the gameplay RNG (game.rng) and Math.random (events, weather noise, names). The same
// map + seed + bot gives the same game, bit for bit, on the same Node version.
// (env.mjs installs module hooks: the game modules are imported after it, dynamically)
await import('./env.mjs');
const { mulberry32 } = await import('../../src/core/rng.js');
const { getMap } = await import('../../src/config/maps.js');
const { TIME } = await import('../../src/config/balance.js');
const { isRealTerrain, demSource } = await import('../../src/world/procgen.js');
const { createState } = await import('../../src/core/state.js');
const { createGame } = await import('../../src/core/game.js');
const { migrateState } = await import('../../src/core/saveCore.js');
const { loadDemSync } = await import('../dem/node.mjs');

export const STEP = 0.1;                         // real seconds per update, like the turbo
export const TOP_SPEED = TIME.SPEEDS.length - 1; // x4

/**
 * New game, or a saved state (opts.state, e.g. a save fixture: parseSave(text).state).
 * @param {{map?: string, seed?: number, mapSeed?: number, site?: string, state?: object, quality?: string}} opts
 */
export function createHeadlessGame(opts = {}) {
  const seed = (opts.seed ?? 1) >>> 0;
  Math.random = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  let state = opts.state ? migrateState(JSON.parse(JSON.stringify(opts.state))) : null;
  const mapId = state ? state.mapId : opts.map || 'petitbois';
  const base = getMap(mapId);
  if (!base) throw new Error(`unknown map "${mapId}"`);
  const sel = state ? { seed: state.mapSeed, site: state.mapSite } : { seed: opts.mapSeed, site: opts.site };
  if (isRealTerrain(base)) loadDemSync(demSource(base, sel).file);
  if (!state) state = createState(mapId, { seed: opts.mapSeed, site: opts.site });
  const game = createGame(state, { headless: true, rngSeed: seed, quality: opts.quality || 'high' });
  // no night card to click through: the night ends by itself after TIME.NIGHT_SECONDS (src/sim/simulation.js)
  state.options = { ...(state.options || {}), nightReport: false };
  game.clock.setSpeed(TOP_SPEED);
  return game;
}

/**
 * Plays until the next morning (or the end of the season). Returns the number of updates.
 * Throws if the week does not end (a stuck clock).
 */
export function playWeek(game, maxSteps = 20000) {
  const t = game.state.time;
  if (t.phase === 'offseason') return 0;
  const day0 = t.day, season0 = t.season;
  if (game.clock.speedIndex !== TOP_SPEED) game.clock.setSpeed(TOP_SPEED);
  let n = 0;
  // the day, then the night; done when a new day has started (day or season changed) or the season ended
  while (n < maxSteps) {
    game.update(STEP);
    n++;
    if (t.phase === 'offseason') return n;
    if (t.phase === 'day' && (t.day !== day0 || t.season !== season0)) return n;
  }
  throw new Error(`week ${season0}.${day0} did not end after ${maxSteps} steps (phase ${t.phase}, ${Math.round(t.minutes)} min)`);
}

/** offseason -> the first week of the next season */
export function nextSeason(game) {
  if (game.state.time.phase !== 'offseason') return false;
  return !!game.simulation.startNextSeason();
}
