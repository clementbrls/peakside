// Peakside — dev check of the morning spread of skiers over the lifts (browser console, running game).
//   const m = await import('/tools/morning-check.js');
//   const r = await m.morningCheck({ until: 630, spawn: 150, spawnAt: 495 });
//   const r = await m.morningCheck({ days: 5, weather: 'cloudy', noEvents: true });   // whole days (nights included,
//   no night report), totals; same weather each day and no daily event for A/B runs (skiers.dayPlan on / off)
// Runs the REAL simulation (fixed 0.1 s steps at the top clock speed, like DevTools.startTurbo) from the current time
// to `until` (clock minutes) and logs, per lift: first lift of the day of each skier, boardings in the first hour after
// the lifts open and up to `until`, average wait (s-sim) and peak line. `spawn` extra visitors arrive at `spawnAt`.
import { TIME } from '/src/config/balance.js';
import { DevTools } from '/src/ui/dev/tools.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function morningCheck(opts = {}) {
  const g = window.__peakside;
  if (!g) throw new Error('start a game first');
  const o = { until: 630, spawn: 0, spawnAt: 495, firstHour: TIME.LIFTS_OPEN_MIN + 60, log: true, days: 0, ...opts };
  if (!g.dev) g.dev = new DevTools(g);
  const sk = g.skiers, st = g.state;
  const rows = new Map();
  const row = (id) => {
    let r = rows.get(id);
    if (!r) {
      const l = st.lifts.find((x) => x.id === id);
      r = { id, name: l ? l.name : '?', type: l ? l.type : '?', first: 0, hour1: 0, total: 0, waitSum: 0, peak: 0, byLevel: [0, 0, 0, 0] };
      rows.set(id, r);
    }
    return r;
  };
  const orig = sk.onBoard;
  sk.onBoard = function (a, liftId) {
    orig.call(this, a, liftId);
    if (!a || !a.active) return;
    const r = row(liftId), m = st.time.minutes;
    r.total++; r.waitSum += a.waitTime || 0; r.byLevel[a.level]++;
    if (a.rides === 1) r.first++;
    if (m < o.firstHour) r.hour1++;
  };
  const runs = [0, 0, 0, 0], vert = [0, 0, 0, 0];
  const origRun = sk._finishRun;
  sk._finishRun = function (a) {
    runs[a.level]++;
    const rt = g.pistes.getRuntime(a.ePiste);
    if (rt) { const p0 = {}, p1 = {}; g.pistes.sampleAt(a.ePiste, a.es0, p0); g.pistes.sampleAt(a.ePiste, a.es1, p1); vert[a.level] += Math.max(0, p0.y - p1.y); }
    return origRun.call(this, a);
  };
  const arrived = [0, 0, 0, 0];
  const origSpawn = sk.spawn;
  sk.spawn = function (...args) { const a = origSpawn.apply(this, args); if (a) arrived[a.level]++; return a; };
  const moodL = [0, 0, 0, 0], goneL = [0, 0, 0, 0];
  const origDespawn = sk._despawn;
  sk._despawn = function (a, count) { if (a && a.active && count) { moodL[a.level] += a.mood; goneL[a.level]++; } return origDespawn.call(this, a, count); };
  let spawned = false;
  const c = g.clock;
  const prevSpeed = st.time.speed;
  c.setSpeed(TIME.SPEEDS.length - 1);
  const upd = g.dev?._origUpdate || g.update;
  let daysLeft = o.days;
  // A/B runs: same weather every day (o.weather, e.g. 'cloudy') and no daily event, so only the skiers' choices differ
  const calm = () => { if (o.weather && g.dev) g.dev.forceToday(o.weather); if (o.noEvents && g.dev) g.dev.clearEvent(); };
  calm();
  const offDay = g.events.on('day:start', () => { daysLeft--; calm(); });
  const opt = st.options, prevNR = opt ? opt.nightReport : undefined;
  if (o.days && opt) opt.nightReport = false;
  const going = () => (o.days ? daysLeft > 0 && st.time.phase !== 'offseason' : st.time.phase === 'day' && st.time.minutes < o.until);
  try {
    while (going()) {
      if (g.clock.hold) { // a modal froze the clock (unlock, objective...): close it like tools/autoplay.js
        for (const b of document.querySelectorAll('.modal-root .panel-close, .modal .panel-close, .unlock-modal button, .report-modal .btn-primary')) { try { b.click(); } catch (e) { /* gone */ } }
        g.clock.hold = false;
      }
      const t0 = performance.now();
      while (performance.now() - t0 < 30 && going()) {
        if (!spawned && o.spawn && st.time.phase === 'day' && st.time.minutes >= o.spawnAt) {
          spawned = true;
          for (let i = 0; i < o.spawn; i++) sk.arrive(0);
        }
        upd(0.1);
        for (const l of st.lifts) {
          const rt = g.lifts.getRuntime(l.id);
          if (rt) { const r = row(l.id); if (rt.queue.length > r.peak) r.peak = rt.queue.length; }
        }
      }
      await sleep(0);
    }
  } finally {
    sk.onBoard = orig;
    sk._finishRun = origRun;
    sk.spawn = origSpawn;
    sk._despawn = origDespawn;
    offDay();
    if (o.days && opt) opt.nightReport = prevNR;
    c.setSpeed(prevSpeed);
  }
  const out = [...rows.values()].sort((p, q) => p.id - q.id).map((r) => ({
    id: r.id, name: r.name, type: r.type, first: r.first, hour1: r.hour1, total: r.total,
    wait: r.total ? +(r.waitSum / r.total).toFixed(1) : 0, peak: r.peak, byLevel: r.byLevel.join('/'),
  }));
  if (o.log) console.table(out);
  let moodN = 0, moodS = 0;
  for (const a of sk.agents) if (a.active) { moodN++; moodS += a.mood; }
  const rides = [0, 0, 0, 0];
  for (const r of rows.values()) for (let L = 0; L < 4; L++) rides[L] += r.byLevel[L];
  return { rows: out, arrived: arrived.join('/'), moodByLevel: moodL.map((m, L) => (goneL[L] ? Math.round(m / goneL[L]) : '-')).join('/'), rides: rides.join('/'), runs: runs.join('/'), vert: vert.map(Math.round).join('/'), mood: moodN ? +(moodS / moodN).toFixed(1) : 0, active: sk.active, visitors: st.stats.today.visitors, minutes: st.time.minutes, flow: { ...sk.flow } };
}
