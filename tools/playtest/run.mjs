// Peakside playtest — command-line runner: plays maps x strategies x seeds headless in a pool of worker processes
// (worker.mjs), then prints the summary and writes the reports (report.mjs).
//
//   npm run playtest -- [--maps petitbois,valmeleze,aiguille,troishameaux,procedural,tignes]
//     [--strategies good,average,idle,greedy] [--seeds 1,2] [--seasons 3] [--jobs N] [--out playtest-out]
//     [--override '{"maps.petitbois.startMoney": 50000}' | file.json] [--map-seed 4242] [--verbose] [--quick] [--json-only]
//   --quick = maps petitbois,valmeleze,troishameaux, strategies good,idle,greedy, seed 1, 2 seasons (flags still win).
//   Map names: petitbois valmeleze aiguille troishameaux, procedural (map 'procedural' + --map-seed), any resort
//   id (tignes, valthorens...) = map 'stations' with that site.
// Exit code 1 if a target fails or a game has an error / exception, else 0.
import { fork } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOverrides } from './overrides.mjs';
import { RESORT_IDS } from '../../src/world/procgen.js';
import { evaluateTargets } from './targets.mjs';
import { aggregate, terminalReport, writeReports } from './report.mjs';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'worker.mjs');
const PLAIN = ['petitbois', 'valmeleze', 'aiguille', 'troishameaux'];
const ALL_MAPS = [...PLAIN, 'procedural', 'tignes'];
const ALL_STRATS = ['good', 'average', 'idle', 'greedy'];
const SIZE = { petitbois: 1, valmeleze: 2, troishameaux: 3, aiguille: 4, procedural: 3, tignes: 5 }; // rough cost, for the ordering

function parseArgs(argv) {
  const o = { flags: new Set(), vals: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    const [k, inline] = a.slice(2).split(/=(.*)/s);
    if (['quick', 'verbose', 'json-only'].includes(k)) { o.flags.add(k); continue; }
    const v = inline ?? argv[++i];
    if (v == null) throw new Error(`--${k} needs a value`);
    o.vals[k] = v;
  }
  return o;
}
/** tignes -> tignes-2: the framing offered today */
const currentSite = (m) => RESORT_IDS.find((id) => id === m || id.replace(/-\d+$/, '') === m) || m;
const list = (s) => String(s).split(',').map((x) => x.trim()).filter(Boolean);

function buildJobs(opt) {
  const jobs = [];
  for (const m of opt.maps) for (const strategy of opt.strategies) for (const seed of opt.seeds) {
    const base = PLAIN.includes(m) ? { map: m } : m === 'procedural' ? { map: 'procedural', mapSeed: opt.mapSeed } : { map: 'stations', site: currentSite(m) };
    jobs.push({ ...base, strategy, seed, seasons: opt.seasons, overrides: opt.overrides || undefined, verbose: opt.verbose, _size: SIZE[m] ?? 3 });
  }
  return jobs.sort((a, b) => b._size - a._size);
}

async function main() {
  const t0 = Date.now(), startedAt = new Date().toISOString();
  const { flags, vals } = parseArgs(process.argv.slice(2));
  const quick = flags.has('quick');
  const opt = {
    maps: list(vals.maps ?? (quick ? 'petitbois,valmeleze,troishameaux' : ALL_MAPS.join(','))),
    strategies: list(vals.strategies ?? (quick ? 'good,idle,greedy' : ALL_STRATS.join(','))),
    seeds: list(vals.seeds ?? (quick ? '1' : '1,2')).map(Number),
    seasons: Number(vals.seasons ?? (quick ? 2 : 3)),
    jobs: Number(vals.jobs ?? Math.max(1, Math.min(8, os.cpus().length - 2))),
    out: vals.out ?? 'playtest-out',
    mapSeed: Number(vals['map-seed'] ?? 4242),
    overrides: vals.override ? parseOverrides(vals.override) : null,
    verbose: flags.has('verbose'), quick, jsonOnly: flags.has('json-only'),
  };
  const jobs = buildJobs(opt);
  const nWorkers = Math.max(1, Math.min(opt.jobs, jobs.length));
  console.log(`playtest: ${jobs.length} games (${opt.maps.length} maps x ${opt.strategies.length} strategies x ${opt.seeds.length} seeds, ${opt.seasons} seasons), ${nWorkers} workers${opt.overrides ? ', OVERRIDES: ' + JSON.stringify(opt.overrides) : ''}`);

  const children = [];
  const killAll = () => { for (const c of children) { try { c.kill(); } catch { /* gone */ } } };
  process.on('SIGINT', () => { killAll(); process.exit(130); });
  process.on('exit', killAll);

  const records = [];
  let next = 0, done = 0;
  await new Promise((resolve) => {
    const spawn = () => {
      const child = fork(WORKER, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      children.push(child);
      let current = null;
      const feed = () => {
        if (next >= jobs.length) { child.send({ type: 'stop' }); return; }
        const job = jobs[next], id = next++;
        const { _size, ...payload } = job;
        current = { id, job };
        child.send({ id, job: payload });
      };
      child.on('message', (msg) => {
        const r = msg.record;
        records.push(r);
        done++;
        const last = r.seasons[r.seasons.length - 1];
        console.log(`[${done}/${jobs.length}] ${r.key.padEnd(34)} ${String(r.ms).padStart(6)} ms  ★${last ? last.stars : '-'}  ${last ? k1(last.money) : '-'}k€  ${r.ok && !r.exceptions.length ? 'ok' : `${r.error ? 'ERROR ' : ''}${r.exceptions.length} exception(s)`}`);
        current = null;
        if (done === jobs.length) resolve(); else feed();
      });
      child.on('exit', () => {
        if (current) { // died mid-game: record the failure
          const j = current.job;
          records.push({ key: `${j.map}${j.site ? '@' + j.site : ''}/${j.strategy}/${j.seed}`, ...j, ok: false, error: 'worker process died', exceptions: [], weeks: [], seasons: [], assets: [], log: [], ms: 0, simMs: 0, botMs: 0 });
          done++; current = null;
          if (done === jobs.length) resolve();
        }
      });
      feed();
    };
    if (!jobs.length) resolve();
    for (let i = 0; i < nWorkers; i++) spawn();
  });
  killAll();

  const wallMs = Date.now() - t0;
  const { overrides, ...rest } = opt;
  const targets = evaluateTargets(records, { quick });
  const data = { options: { ...rest, overrides }, startedAt, wallMs, records, aggregates: aggregate(records), targets, jsonOnly: opt.jsonOnly };
  console.log('\n' + terminalReport(data));
  const files = writeReports(opt.out, data);
  console.log(`\nwritten: ${files.join(', ')}\ntotal wall time: ${(wallMs / 1000).toFixed(1)} s`);
  const bad = records.some((r) => r.error || r.exceptions.length || !r.ok) || targets.some((t) => !t.pass);
  process.exit(bad ? 1 : 0);
}
const k1 = (v) => (Math.round(((v || 0) / 1000) * 10) / 10).toFixed(1);

main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
