// Peakside playtest — fidelity check of the headless (Node) game against the real game in a browser page.
// The same save and the same seeds are played for N weeks WITHOUT building anything on both sides; the weekly
// outcomes (visitors, net, mood, waits, runs, rides, reputation, stars, time shares) are compared.
//
//   node tools/playtest/fidelity.mjs [--save tools/fixtures/saves/petitbois-played.json] [--weeks 8] [--seeds 1,2,3,4,5]
//   node tools/playtest/fidelity.mjs --make-save valmeleze --weeks-before 20 [--bot grow|idle|good] [--map-seed N]
//       first plays a headless game with that bot, writes the state as a save to playtest-out/ (git-ignored) and
//       compares on it (--save is then ignored; the file is playtest-out/<map>-after<N>.json). Bot 'grow' (default) is
//       a small builder local to this file: lifts, a piste of each colour per lift, a cafe, as cash allows (the
//       strategies of tools/playtest/strategies may still be placeholders).
//
// Reading the result: per metric, the mean over weeks and seeds on each side, the difference in %, and the noise
// reference = the sd between seeds of the per-seed means on the headless side. |diff| < 2 sd counts as "same within
// noise". Exact equality is NOT expected even with the same seed: in the browser the rendering code also draws from
// Math.random (smoke, snow guns, ...), which shifts the random stream the gameplay shares. The report is exit code 0
// unless something crashed.
import fs from 'node:fs';
import path from 'node:path';
import { createRng, mulberry32 } from '../../src/core/rng.js';
import { createHeadlessGame, playWeek, nextSeason } from './headless.mjs';
import { Metrics } from './metrics.mjs';
import { playInBrowser } from './browser.mjs';
import { startSession, ROOT } from './cdp.mjs';

// ------------------------------------------------------------------ options
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i < 0 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const O = {
  save: String(opt('save', 'tools/fixtures/saves/petitbois-played.json')),
  weeks: +opt('weeks', 8),
  seeds: String(opt('seeds', '1,2,3,4,5')).split(',').map((x) => +x.trim()).filter((x) => x > 0),
  makeSave: opt('make-save', null),
  weeksBefore: +opt('weeks-before', 20),
  bot: String(opt('bot', 'grow')),
  mapSeed: opt('map-seed', null),
  verbose: args.includes('--verbose'),
};

// ------------------------------------------------------------------ headless side
/** the seeds are fixed after the game is built, exactly like the page does (browser.mjs) */
function seeded(game, seed) {
  game.rng = createRng(seed);
  Math.random = mulberry32((seed ^ 0x9e3779b9) >>> 0);
}

function playHeadless(state, seed, weeks) {
  const game = createHeadlessGame({ state, seed });
  seeded(game, seed);
  const metrics = new Metrics(game);
  const rows = [], ms = [];
  for (let w = 0; w < weeks; w++) {
    if (game.state.time.phase === 'offseason') break;
    const t0 = performance.now();
    playWeek(game);
    ms.push(performance.now() - t0);
    rows.push(metrics.endWeek([]));
  }
  metrics.dispose();
  try { game.dispose(); } catch { /* ignore */ }
  return { rows, ms };
}

/** local builder: up to 4 t-bar lifts (the first from a base, the next from the top of the previous one), 3 pistes each, a cafe */
const GROW = {
  name: 'grow',
  week(ctx) {
    const m = (ctx.memory.pistes ||= new Map());
    const lifts = ctx.plan.lifts();
    const tries = [];
    if (lifts.length < 4) {
      const base = ctx.plan.bases()[0];
      tries.push(() => ctx.build(lifts.length ? ctx.plan.liftFromTop(lifts[lifts.length - 1], 'tbar') : ctx.plan.liftFromBase(base, 'tbar'), 'lift'));
    }
    for (const L of lifts) for (const d of [0, 1, 2]) {
      if (!m.has(L.id + ':' + d)) tries.push(() => { m.set(L.id + ':' + d, 1); return ctx.build(ctx.plan.pisteFrom(L, d, { to: 'own' }), 'piste'); });
    }
    if (ctx.unlocked('building', 'cafe') && !ctx.state.buildings.some((b) => b.type === 'cafe')) tries.push(() => ctx.build(ctx.plan.building('cafe'), 'cafe'));
    for (const t of tries) { if (ctx.spendable(1) < 20000) break; t(); }
  },
};

/** plays a fresh headless game with a bot and writes its state as a save envelope; returns the file */
async function makeSave() {
  const { createBot, STRATEGIES } = await import('./bot/api.mjs');
  STRATEGIES.grow = GROW;
  const { makeEnvelope } = await import('../../src/core/saveCore.js');
  const map = String(O.makeSave);
  const game = createHeadlessGame({ map, seed: 1, mapSeed: O.mapSeed == null ? undefined : +O.mapSeed });
  const bot = createBot(O.bot, game, { seed: 1 });
  const t = game.state.time;
  const t0 = performance.now();
  for (let w = 0; w < O.weeksBefore; w++) {
    if (t.phase === 'offseason') { bot.seasonEnd?.(); nextSeason(game); }
    bot.week();
    playWeek(game);
  }
  if (t.phase === 'offseason') nextSeason(game);   // the save must be a playable day
  console.log(`made a ${map} save with the "${O.bot}" bot after ${O.weeksBefore} weeks (S${t.season} W${t.day}, ${Math.round(game.state.money)} EUR, ${game.state.lifts.length} lifts, ${game.state.pistes.length} pistes, ${game.state.buildings.length} buildings) in ${Math.round((performance.now() - t0) / 1000)} s`);
  const out = path.join(ROOT, 'playtest-out');
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `${map}-after${O.weeksBefore}.json`);
  fs.writeFileSync(file, JSON.stringify(makeEnvelope(game.state)));
  bot.dispose();
  try { game.dispose(); } catch { /* ignore */ }
  return path.relative(ROOT, file);
}

// ------------------------------------------------------------------ comparison
const METRICS = [
  ['visitors', (r) => r.visitors], ['net', (r) => r.net], ['mood', (r) => r.mood], ['wait', (r) => r.wait],
  ['runs', (r) => r.runs], ['rides', (r) => r.rides], ['rep', (r) => r.rep], ['stars', (r) => r.stars],
  ['share ski %', (r) => r.share?.ski ?? 0], ['share ride %', (r) => r.share?.ride ?? 0],
  ['share queue %', (r) => r.share?.queue ?? 0], ['share walk %', (r) => r.share?.walk ?? 0],
  ['balks', (r) => r.balks], ['abandons', (r) => r.abandons],
];
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sd = (a) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
const fmt = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 100) / 100);
const pad = (v, n) => String(v).padStart(n);

/** per-seed means over weeks, then mean and sd across seeds */
function summarize(runs, f) {
  const perSeed = runs.map((r) => mean(r.rows.map(f)));
  return { mean: mean(perSeed), sd: sd(perSeed) };
}

function compareTable(H, B) {
  const head = ['metric', 'headless', 'browser', 'diff %', 'sd (hl)', 'sd (br)', '|d|/sd', 'verdict'];
  const lines = [head];
  for (const [name, f] of METRICS) {
    const h = summarize(H, f), b = summarize(B, f);
    const d = b.mean - h.mean;
    const pct = Math.abs(h.mean) > 1e-9 ? (100 * d) / Math.abs(h.mean) : (Math.abs(d) < 1e-9 ? 0 : NaN);
    const z = h.sd > 1e-9 ? Math.abs(d) / h.sd : (Math.abs(d) < 1e-9 ? 0 : Infinity);
    lines.push([name, fmt(h.mean), fmt(b.mean), Number.isNaN(pct) ? 'n/a' : (pct >= 0 ? '+' : '') + pct.toFixed(1), fmt(h.sd), fmt(b.sd),
      Number.isFinite(z) ? z.toFixed(1) : 'inf', z <= 2 ? 'same (within noise)' : 'DIFFERENT']);
  }
  const w = head.map((_, i) => Math.max(...lines.map((l) => String(l[i]).length)));
  return lines.map((l) => l.map((c, i) => (i === 0 || i === 7 ? String(c).padEnd(w[i]) : pad(c, w[i]))).join('  ')).join('\n');
}

function weekTable(h, b) {
  const cols = [['visitors', (r) => r.visitors], ['net', (r) => r.net], ['mood', (r) => r.mood], ['wait', (r) => r.wait],
    ['runs', (r) => r.runs], ['rides', (r) => r.rides], ['rep', (r) => r.rep], ['stars', (r) => r.stars]];
  const head = ['week', ...cols.flatMap(([n]) => [n + ' H', n + ' B'])];
  const lines = [head];
  for (let i = 0; i < Math.max(h.rows.length, b.rows.length); i++) {
    const rh = h.rows[i], rb = b.rows[i];
    lines.push([rh ? `S${rh.s}W${rh.w}` : rb ? `S${rb.s}W${rb.w}` : '?', ...cols.flatMap(([, f]) => [rh ? fmt(f(rh)) : '-', rb ? fmt(f(rb)) : '-'])]);
  }
  const w = head.map((_, i) => Math.max(...lines.map((l) => String(l[i]).length)));
  return lines.map((l) => l.map((c, i) => pad(c, w[i])).join(' ')).join('\n');
}

// ------------------------------------------------------------------ main
async function compare(saveFile) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(ROOT, saveFile), 'utf8'));
  const state = raw.state || raw;
  console.log(`\n=== ${saveFile}: ${state.mapId}, S${state.time.season} W${state.time.day} (${state.time.phase}), ${state.lifts.length} lifts, ${state.pistes.length} pistes; ${O.weeks} weeks x seeds ${O.seeds.join(',')} ===`);
  const H = [];
  for (const seed of O.seeds) {
    const r = playHeadless(state, seed, O.weeks);
    H.push(r);
    console.log(`  headless seed ${seed}: ${r.rows.length} weeks, ${Math.round(mean(r.ms))} ms/week`);
  }
  const session = await startSession({ verbose: O.verbose });
  const B = [];
  try {
    for (const seed of O.seeds) {
      const r = await playInBrowser({ saveFile, seed, weeks: O.weeks, session });
      B.push(r);
      console.log(`  browser  seed ${seed}: ${r.rows.length} weeks, ${Math.round(r.msPerWeek)} ms/week${r.errors.length ? `, ${r.errors.length} page error(s): ${r.errors[0]}` : ''}`);
    }
  } finally { await session.close(); }
  console.log('\nMean over weeks and seeds (sd = spread between seeds of the per-seed means; same within noise = |diff| <= 2 sd of the headless side):');
  console.log(compareTable(H, B));
  console.log('\nWeek by week, seed ' + O.seeds[0] + ' (H = headless, B = browser):');
  console.log(weekTable(H[0], B[0]));
  const hw = mean(H.map((r) => mean(r.ms))), bw = mean(B.map((r) => r.msPerWeek));
  console.log(`\nWall time per simulated week: headless ${Math.round(hw)} ms, browser ${Math.round(bw)} ms (x${(bw / hw).toFixed(1)}); the browser also draws every frame between simulation steps.`);
  console.log('Note: exact equality is not expected even with the same seed: in the browser the rendering code also draws from Math.random (smoke, snow guns, ...), which shifts the random stream shared with the gameplay.');
}

async function main() {
  const file = O.makeSave ? await makeSave() : O.save;
  await compare(file);
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
