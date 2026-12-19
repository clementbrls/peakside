// Peakside playtest — one whole game: a map, a bot strategy, a seed, N seasons, headless (tools/playtest/headless.mjs).
// Returns a plain JSON record (week rows, season rows, assets, bot log, exceptions); never throws.
//
//   const rec = await runGame({ map: 'petitbois', strategy: 'good', seed: 1, seasons: 3 });
//
// Exceptions: anything thrown by the game or the bot, AND every console.error the game logs (the game catches and
// logs its own failures: '[events] resolve failed' ...) are recorded with the week they happened in.
import { createHeadlessGame, playWeek, nextSeason } from './headless.mjs';
import { Metrics, seasonRows } from './metrics.mjs';
import { createBot } from './bot/api.mjs';
import { applyOverrides } from './overrides.mjs';

/**
 * @param {{map:string, mapSeed?:number, site?:string, strategy:string, seed?:number, seasons?:number,
 *   overrides?:object, verbose?:boolean, state?:object}} o
 */
export async function runGame(o) {
  const t0 = performance.now();
  const rec = {
    key: `${o.map}${o.mapSeed != null ? '#' + o.mapSeed : ''}${o.site ? '@' + o.site : ''}/${o.strategy}/${o.seed ?? 1}`,
    map: o.map, mapSeed: o.mapSeed ?? null, site: o.site ?? null, strategy: o.strategy, seed: o.seed ?? 1,
    seasonsRequested: o.seasons ?? 3, overrides: o.overrides || null,
    ok: false, error: null, exceptions: [], weeks: [], seasons: [], assets: [], log: [], ms: 0, simMs: 0, botMs: 0,
  };
  const where = { s: 0, w: 0, phase: 'setup' };
  const origError = console.error, origWarn = console.warn;
  const note = (kind, args) => {
    const msg = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    if (rec.exceptions.length < 200) rec.exceptions.push({ kind, ...where, msg: msg.slice(0, 2000) });
  };
  console.error = (...a) => { note('console.error', a); if (o.verbose) origError(...a); };
  console.warn = (...a) => { if (o.verbose) origWarn(...a); };
  let game = null, metrics = null;
  try {
    if (o.overrides) applyOverrides(o.overrides);
    game = createHeadlessGame({ map: o.map, mapSeed: o.mapSeed, site: o.site, seed: o.seed ?? 1, state: o.state });
    metrics = new Metrics(game);
    const bot = createBot(o.strategy, game, { seed: o.seed ?? 1, log: (m) => rec.log.length < 3000 && rec.log.push(`S${game.state.time.season}W${game.state.time.day} ${m}`) });
    const seasons = o.seasons ?? 3;
    const t = game.state.time;
    const startSeason = t.season;
    while (t.season < startSeason + seasons) {
      if (t.phase === 'offseason') {
        if (t.season + 1 >= startSeason + seasons) break;
        where.phase = 'season';
        try { bot.seasonEnd?.(); } catch (e) { note('bot', [e]); }
        nextSeason(game);
        continue;
      }
      where.s = t.season; where.w = t.day; where.phase = 'bot';
      const b0 = performance.now();
      let built = [];
      try { built = bot.week() || []; } catch (e) { note('bot', [e]); }
      const b1 = performance.now();
      rec.botMs += b1 - b0;
      where.phase = 'sim';
      try { playWeek(game); } catch (e) { note('sim', [e]); rec.error = `sim: ${e.message}`; break; }
      rec.simMs += performance.now() - b1;
      const row = metrics.endWeek(built, { wanting: bot.wanting || null });
      if (o.verbose) origError(`[${rec.key}] S${row.s}W${row.w} ${row.money}€ net ${row.net} vis ${row.visitors} ★${row.stars} rep ${row.rep} lifts ${row.lifts} km ${row.km} runs ${row.runs} ${built.join(', ')}`);
    }
    rec.ok = !rec.error;
  } catch (e) {
    rec.error = `${where.phase}: ${e.message}`;
    note('fatal', [e]);
  } finally {
    console.error = origError; console.warn = origWarn;
    if (metrics) {
      rec.weeks = metrics.weeks;
      rec.seasons = seasonRows(metrics.weeks);
      rec.assets = metrics.assetRows();
      rec.services = metrics.serviceRows();
      metrics.dispose();
    }
    try { game?.dispose(); } catch (e) { /* ignore */ }
    rec.ms = Math.round(performance.now() - t0);
    rec.simMs = Math.round(rec.simMs); rec.botMs = Math.round(rec.botMs);
  }
  return rec;
}
