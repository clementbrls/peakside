// Peakside — save compatibility check (Node, CI). docs/ARCHITECTURE.md "Save compatibility (0.9 / 1.x)".
// Usage: node tools/save-check.mjs            checks, exit code 1 on any FAIL
//        node tools/save-check.mjs --update   rewrites tools/fixtures/saves/terrain.json (ONLY with a migration plan:
//                                             a terrain change breaks every released save of that map)
//
// 1. Witness saves (tools/fixtures/saves/*.json, exported from real games: a new game per map + one played a few
//    weeks) still parse, are not "outdated" (terrainVersion), migrate in the state layer (src/core/saveCore.js), and
//    the migration is stable. Every map of maps.js needs at least one witness.
// 2. The terrain under each witness is unchanged: heights sampled on a 17 x 17 grid (headless Terrain, real-terrain
//    maps read public/terrain/*.bin) and the village positions, against tools/fixtures/saves/terrain.json.
// 3. The storage layer: the single 'auto' slot of older builds is migrated without loss, one autosave per game, the
//    AUTO_KEEP most recent games kept, saves of a game whose autosave went further continue as a new game.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// localStorage shim (the save layer reads globalThis.localStorage)
class MemStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
globalThis.localStorage = new MemStorage();

const S = await import('../src/core/saveCore.js');
const { MAPS, getMap, getHomes } = await import('../src/config/maps.js');
const { buildWorld } = await import('./terrain-lib.mjs');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(ROOT, 'fixtures', 'saves');
const TERRAIN_FILE = path.join(DIR, 'terrain.json');
const UPDATE = process.argv.includes('--update');

let fails = 0;
const pass = (msg) => console.log(`PASS ${msg}`);
const fail = (msg) => { fails++; console.log(`FAIL ${msg}`); };
const check = (ok, msg) => (ok ? pass(msg) : fail(msg));
const clone = (o) => JSON.parse(JSON.stringify(o));

// ------------------------------------------------------------------ 1. witness saves
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && f !== 'terrain.json').sort();
const witnesses = [];
for (const f of files) {
  const text = fs.readFileSync(path.join(DIR, f), 'utf8');
  let env = null;
  try { env = S.parseSave(text); } catch (e) { fail(`${f}: not JSON (${e.message})`); continue; }
  if (!env) { fail(`${f}: not a Peakside save`); continue; }
  const mapId = env.state.mapId;
  if (!getMap(mapId)) { fail(`${f}: unknown map "${mapId}"`); continue; }
  if (S.isOutdatedState(env.state)) {
    fail(`${f}: OUTDATED — ${mapId} terrainVersion is ${getMap(mapId).terrainVersion}, the save has ${env.state.terrainVersion}. `
      + 'Terrains are frozen from 0.9 on: revert the change or add a migration (docs/ARCHITECTURE.md "Save compatibility").');
    continue;
  }
  const once = S.migrateState(clone(env.state));
  if (!once) { fail(`${f}: migrateState refused it`); continue; }
  const twice = S.migrateState(clone(once));
  const problems = [];
  if (once.version !== S.STATE_VERSION) problems.push(`version ${once.version}`);
  if (!/^[0-9a-z]{4,24}$/.test(once.gameId || '')) problems.push('no gameId');
  for (const k of ['pistes', 'lifts', 'buildings', 'decorations', 'terrainEdits', 'removedTrees', 'loans']) if (!Array.isArray(once[k])) problems.push(`${k} not an array`);
  if (!once.buildings.some((b) => b && b.type === 'home')) problems.push('no village');
  if (!Array.isArray(once.weather?.snowBands) || !once.weather.snowBands.length) problems.push('no snow bands');
  if (JSON.stringify(twice) !== JSON.stringify(once)) problems.push('migration not stable (a second pass changes it)');
  if (env.state.gameId && once.gameId !== env.state.gameId) problems.push('gameId changed');
  // the save layer reads it back the same through a slot
  localStorage.clear();
  localStorage.setItem(`${S.PREFIX}1`, text);
  const viaSlot = S.loadSlot('1');
  if (!viaSlot || JSON.stringify(viaSlot) !== JSON.stringify(once)) problems.push('loadSlot gives another state');
  if (problems.length) fail(`${f}: ${problems.join(', ')}`);
  else pass(`${f}: ${mapId} S${once.time.season} W${once.time.day}, ${once.pistes.length} pistes, ${once.lifts.length} lifts, migrates and loads`);
  witnesses.push({ file: f, state: once });
}
// the real ski areas of the sandbox (public/domains, tools/dem/domains.mjs) are fitted to one terrain version: one file per
// resort, made for the current terrain
{
  const { DEM_RESORTS, DEM_RESORTS_OLD } = await import('../src/config/demZones.js');
  // former framings are no longer offered, but saves refer to them: their terrain must stay
  const { resolveMap } = await import('../src/world/procgen.js');
  const { loadDemSync } = await import('./dem/node.mjs');
  for (const r of DEM_RESORTS_OLD) {
    let site = null;
    try { loadDemSync(`r-${r.id}`); site = resolveMap(getMap('stations'), { site: r.id }).site; } catch (e) { /* missing */ }
    check(site === r.id, `${r.id}: former framing still loads for old saves`);
  }
  for (const r of DEM_RESORTS) {
    let d = null;
    try { d = JSON.parse(fs.readFileSync(path.join(ROOT, '../public/domains', `${r.id}.json`), 'utf8')); } catch (e) { /* missing */ }
    check(d && d.site === r.id && d.terrainVersion === getMap('stations').terrainVersion && d.lifts.length > 0 && d.pistes.length > 0, `${r.id}: real ski area made for the current terrain (else run tools/dem/domains.mjs)`);
  }
}
for (const m of MAPS) check(witnesses.some((w) => w.state.mapId === m.id), `map ${m.id} has a witness save`);

// an old-format save (no gameId, 30-day season, no snow bands) still loads
{
  const w = witnesses.find((x) => x.state.pistes.length) || witnesses[0];
  if (w) {
    const old = clone(w.state);
    delete old.gameId; delete old.version; delete old.weather.snowBands; delete old.events;
    old.time = { ...old.time, day: 25 }; delete old.time.weeks;
    const legacy = JSON.stringify({ savedAt: 1, mapId: old.mapId, state: old });
    localStorage.clear();
    localStorage.setItem(`${S.PREFIX}2`, legacy);
    const a = S.loadSlot('2'), b = S.loadSlot('2');
    check(!!a && a.time.weeks && a.time.day <= 20 && a.weather.snowBands.length > 0 && a.gameId && a.gameId === b.gameId,
      `legacy save (no game id, 30-day season) of ${w.file} migrates, with the same game id at each load`);
  }
}

// ------------------------------------------------------------------ 2. terrain fingerprints
function fingerprint(state) {
  const base = getMap(state.mapId);
  const { terrain, map } = buildWorld(base, { seed: state.mapSeed, site: state.mapSite, lakes: state.mapLakes });
  const N = 16, h = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const x = Math.min(map.size - 1, Math.max(1, (i / N) * map.size)), z = Math.min(map.size - 1, Math.max(1, (j / N) * map.size));
    h.push(Math.round(terrain.heightAt(x, z) * 100) / 100);
  }
  const homes = getHomes(map).map((p) => [Math.round(p.x), Math.round(p.z)]);
  return { mapId: state.mapId, seed: state.mapSeed ?? null, site: state.mapSite ?? null, terrainVersion: map.terrainVersion ?? 1, size: map.size, homes, h };
}
const known = fs.existsSync(TERRAIN_FILE) ? JSON.parse(fs.readFileSync(TERRAIN_FILE, 'utf8')) : {};
const fresh = {};
const seen = new Set();
for (const w of witnesses) {
  const key = `${w.state.mapId}${w.state.mapSeed != null ? `#${w.state.mapSeed}` : ''}${w.state.mapSite ? `@${w.state.mapSite}` : ''}${w.state.mapLakes ? '+lakes' : ''}`;
  if (seen.has(key)) continue;
  seen.add(key);
  let fp;
  try { fp = fingerprint(w.state); } catch (e) { fail(`terrain ${key}: could not be built (${e.message})`); continue; }
  fresh[key] = fp;
  const old = known[key];
  if (!old) { if (UPDATE) pass(`terrain ${key}: recorded`); else fail(`terrain ${key}: no fingerprint (node tools/save-check.mjs --update)`); continue; }
  let worst = 0;
  for (let i = 0; i < fp.h.length; i++) worst = Math.max(worst, Math.abs(fp.h[i] - (old.h[i] ?? Infinity)));
  const same = fp.size === old.size && JSON.stringify(fp.homes) === JSON.stringify(old.homes) && worst <= 0.05;
  if (same) pass(`terrain ${key}: unchanged (max height difference ${worst.toFixed(2)} m)`);
  else fail(`terrain ${key}: CHANGED (size ${old.size} -> ${fp.size}, villages ${JSON.stringify(old.homes) === JSON.stringify(fp.homes) ? 'same' : 'moved'}, `
    + `heights up to ${Number.isFinite(worst) ? worst.toFixed(2) : '?'} m). Terrains are frozen from 0.9 on: released saves would no longer fit `
    + '(docs/ARCHITECTURE.md "Save compatibility").');
}
if (UPDATE) { fs.writeFileSync(TERRAIN_FILE, `${JSON.stringify(fresh, null, 1)}\n`); console.log(`wrote ${path.relative(process.cwd(), TERRAIN_FILE)}`); }

// ------------------------------------------------------------------ 3. storage layer
{
  const base = witnesses.find((w) => w.state.mapId === 'petitbois')?.state || witnesses[0]?.state;
  const stateOf = (over = {}) => Object.assign(clone(base), over);
  const env = (st, savedAt) => JSON.stringify({ v: 1, savedAt, meta: S.metaOf(st), state: st });
  const autos = () => S.autoSlots().map((a) => a.slot);

  // legacy single 'auto' slot of older builds -> per-game slot, content kept
  localStorage.clear();
  const legacy = stateOf({ money: 4242 });
  delete legacy.gameId;
  localStorage.setItem(`${S.PREFIX}auto`, env(legacy, 1000));
  const list = S.listSlots().filter((s) => s.exists);
  const moved = autos();
  const loaded = moved.length === 1 ? S.loadSlot(moved[0]) : null;
  check(moved.length === 1 && !localStorage.getItem(`${S.PREFIX}auto`) && loaded && loaded.money === 4242 && list.length === 1,
    'legacy "auto" slot moved to its game\'s autosave slot without loss');

  // an unreadable legacy slot is left alone
  localStorage.clear();
  localStorage.setItem(`${S.PREFIX}auto`, '{broken');
  S.listSlots();
  check(localStorage.getItem(`${S.PREFIX}auto`) === '{broken', 'unreadable legacy slot left untouched');

  // one autosave per game, AUTO_KEEP kept, the oldest dropped and reported
  localStorage.clear();
  const games = ['aaaa1', 'bbbb2', 'cccc3', 'dddd4'].map((id) => stateOf({ gameId: id }));
  let r = null;
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) { r = S.writeAutosave(games[i]); }
  check(autos().length === 3 && r.ok && !r.dropped.length, 'three games keep three autosaves');
  // make the dates distinct (writes in the same millisecond)
  for (const [i, id] of ['aaaa1', 'bbbb2', 'cccc3'].entries()) {
    const k = `${S.PREFIX}auto-${id}`, e = JSON.parse(localStorage.getItem(k));
    e.savedAt = t0 - 10000 + i * 1000;
    localStorage.setItem(k, JSON.stringify(e));
  }
  const victim = S.autoRotationVictim(null);
  check(!!victim && victim.gameId === 'aaaa1' && S.autoRotationVictim('bbbb2') === null, 'a fourth game would push the oldest out (and an existing one would not)');
  r = S.writeAutosave(games[3]);
  check(r.ok && r.dropped.length === 1 && r.dropped[0].gameId === 'aaaa1' && autos().length === 3 && !autos().includes('auto-aaaa1'),
    'the fourth game drops the oldest autosave and says which');
  check(S.latestSlot()?.slot === 'auto-dddd4', 'Continue = the most recent save');
  r = S.writeAutosave(games[1]);
  check(r.ok && !r.dropped.length && autos()[0] === 'auto-bbbb2', 'saving a kept game again drops nothing');

  // a manual save behind its game's autosave continues as a new game
  localStorage.setItem(`${S.PREFIX}1`, env(stateOf({ gameId: 'bbbb2' }), 5));
  const st1 = S.loadSlot('1');
  check(st1 && st1.gameId !== 'bbbb2', 'a manual save older than its autosave forks (the autosave is never overwritten)');
  localStorage.setItem(`${S.PREFIX}2`, env(stateOf({ gameId: 'bbbb2' }), Date.now() + 60000));
  check(S.loadSlot('2')?.gameId === 'bbbb2', 'a manual save newer than its autosave keeps its game');
  check(S.loadSlot('auto-bbbb2')?.gameId === 'bbbb2', 'an autosave keeps its game');
}

console.log(fails ? `\n${fails} FAIL` : '\nsave-check: all PASS');
process.exit(fails ? 1 : 0);
