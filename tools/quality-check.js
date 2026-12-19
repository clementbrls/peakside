// Peakside — "same game at every graphics quality" check (browser, dev server, tab in front).
// Runs the REAL simulation for a few weeks from the current state, without building anything, with a fixed seed, and
// returns the gameplay outcomes (visitors, rides per skier, waits, balks, mood, revenue, stars). Run it on the same
// save at Low / Medium / High: the rows must be the same (the simulated skiers do not depend on the quality preset,
// only the number DRAWN does — src/sim/skiers.js "sample").
//
// Usage (console of a running game on `npm run dev`):
//   const qc = await import('/tools/quality-check.js');
//   await qc.run({ weeks: 6, seed: 7 })      // -> { quality, pool, weeks: [...], avg: {...} }
//   qc.start({ weeks: 6 }); ... window.__qc   // same, not awaited (result in window.__qc when done)
import { DevTools } from '/src/ui/dev/tools.js';
import { createRng, mulberry32 } from '/src/core/rng.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function closeModals() {
  for (const b of document.querySelectorAll('.modal-root .panel-close, .modal .panel-close, .unlock-modal button, .report-modal .btn-primary')) {
    try { b.click(); } catch (e) { /* gone */ }
  }
}

export async function run(opts = {}) {
  const g = window.__peakside;
  if (!g) throw new Error('start a game first');
  const o = { weeks: 6, seed: 7, demand: 0, ...opts };
  if (!g.dev) g.dev = new DevTools(g);
  const s = g.state, sk = g.skiers;
  // same dice for every run: the gameplay RNG and Math.random (events, weather noise)
  const realRandom = Math.random;
  if (o.seed) { g.rng = createRng(o.seed); Math.random = mulberry32(o.seed ^ 0x9e3779b9); }
  if (o.demand > 0) g.dev.setArrivalsMult(o.demand);   // dev knob: more (or fewer) visitors than the demand model gives
  const rows = [];
  let peakActive = 0, peakPresent = 0, peakDrawn = 0, cur = null;
  const iv = setInterval(() => {
    peakActive = Math.max(peakActive, sk.active);
    peakPresent = Math.max(peakPresent, sk.presentCount());
    peakDrawn = Math.max(peakDrawn, (sk.meshStand?.count || 0) + (sk.meshSit?.count || 0));
  }, 50);
  const off = g.events.on('day:end', () => {
    const f = sk.flow;
    let balks = 0, abandons = 0, rides = 0, waitSum = 0, waitN = 0, peakQ = 0;
    for (const rec of s.lifts || []) {
      const rt = g.lifts.getRuntime(rec.id);
      if (!rt) continue;
      balks += rt.balks || 0; abandons += rt.abandons || 0; rides += rt.ridesToday || 0;
      waitSum += rt.waitSum || 0; waitN += rt.waitCount || 0; peakQ = Math.max(peakQ, rt.peakQueue || 0);
    }
    cur = { laps: f.gone ? +(f.rides / f.gone).toFixed(2) : 0, balks, abandons, liftRides: Math.round(rides), meanWait: waitN ? +(waitSum / waitN).toFixed(1) : 0, peakQueue: Math.round(peakQ) };
  });
  try {
    for (let w = 0; w < o.weeks; w++) {
      const nHist = s.stats.history.length;
      if (!g.dev.startTurbo(1)) break;
      const t0 = performance.now();
      let held = 0;
      while (g.dev.turbo) {
        await sleep(100);
        if (g.clock.hold) { if (++held > 8) { closeModals(); held = 0; } } else held = 0;
        if (performance.now() - t0 > 240000) { g.dev.stopTurbo(); break; }
      }
      if (s.stats.history.length === nHist) break;
      const h = s.stats.history[s.stats.history.length - 1];
      let rev = 0;
      for (const k in h.revenue) rev += h.revenue[k];
      rows.push({ season: h.season, week: h.day, visitors: h.visitors, ...(cur || {}), mood: h.mood, histWait: h.wait, queueShare: h.queueShare,
        revenue: Math.round(rev), ticket: Math.round(h.revenue.ticket), food: Math.round(h.revenue.food), injuries: h.injuries, rep: +s.reputation.toFixed(1), stars: s.stars, money: Math.round(s.money),
        peakActive, peakPresent, peakDrawn });
      peakActive = peakPresent = peakDrawn = 0; cur = null;
      if (s.time.phase === 'offseason') break;
    }
  } finally {
    clearInterval(iv); off();
    Math.random = realRandom;
  }
  const avg = {};
  for (const k of ['visitors', 'laps', 'balks', 'abandons', 'liftRides', 'meanWait', 'peakQueue', 'mood', 'histWait', 'queueShare', 'revenue', 'ticket', 'food', 'injuries', 'peakActive', 'peakPresent', 'peakDrawn']) {
    let sum = 0;
    for (const r of rows) sum += r[k] || 0;
    avg[k] = rows.length ? +(sum / rows.length).toFixed(2) : 0;
  }
  const last = rows[rows.length - 1] || {};
  const out = { quality: g.quality.id, pool: sk.agents.length, weeks: rows, avg, end: { rep: last.rep, stars: last.stars, money: last.money } };
  if (o.perf) out.perf = await perfAtNoon(g);
  return out;
}

/** frame cost at the peak of the next day (12:00, speed x1): tools/perfprobe.js probe (real frames) + bench (GPU waited) */
export async function perfAtNoon(g = window.__peakside) {
  if (!g.dev) g.dev = new DevTools(g);
  const t = g.state.time;
  if (g.dev.startTurbo(2)) {
    let seenMorning = false;
    for (let i = 0; i < 12000 && g.dev.turbo; i++) {
      if (g.clock.hold) closeModals();
      if (t.phase === 'day' && t.minutes < 700) seenMorning = true;
      if (seenMorning && t.phase === 'day' && t.minutes >= 720) break;
      await sleep(5);
    }
    g.dev.stopTurbo();
  }
  g.clock.setSpeed(1);
  await sleep(1500);
  const pp = await import('/tools/perfprobe.js');
  const sk = g.skiers;
  const probe = await pp.probe({ seconds: 5 });
  const bench = pp.bench({ frames: 120 });
  return { minutes: Math.round(t.minutes), active: sk.active, present: sk.presentCount(), drawn: (sk.meshStand?.count || 0) + (sk.meshSit?.count || 0),
    fps: probe.loopFps, renderFps: probe.renderFps, cpu: probe.cpuMs, gpu: probe.gpu, benchFrameMs: bench.frameMs, benchUpdateMs: bench.updateMs, benchRenderMs: bench.renderMs, benchSkiers: bench.cpuMs.skiers, benchLifts: bench.cpuMs.lifts, canvas: probe.canvas };
}

export function start(opts) {
  window.__qc = null; window.__qcErr = null;
  run(opts).then((r) => { window.__qc = r; }, (e) => { window.__qcErr = String(e && e.stack || e); });
}

/**
 * From the main menu (fresh page): new game on `map`, optional saved state (URL of a save JSON or a GameState), then
 * start(opts). Not awaited by the caller: poll window.__qc / window.__qcErr (window.__qcStage says where it is).
 * `before(balance)` runs before the game is created (e.g. to try another SKIER.SIM_AGENTS).
 */
export function boot(o = {}) {
  window.__qc = null; window.__qcErr = null; window.__qcStage = 'menu';
  (async () => {
    if (o.simAgents) (await import('/src/config/balance.js')).SKIER.SIM_AGENTS = o.simAgents;
    const waitFor = async (f, secs) => { for (let i = 0; i < secs * 4; i++) { const v = f(); if (v) return v; await sleep(250); } throw new Error('timeout at ' + window.__qcStage); };
    const btn = (sel, re) => [...document.querySelectorAll(sel)].find((b) => re.test(b.textContent));
    (await waitFor(() => btn('.menu-btn', /Nouvelle partie|New game/), 60)).click();
    (await waitFor(() => document.querySelector(`.map-card[data-map=${o.map || 'petitbois'}]`), 20)).click();
    await sleep(300);
    (await waitFor(() => btn('.menu-card button', /Ouvrir la station|Open the resort/), 20)).click();
    window.__qcStage = 'new game';
    let g = await waitFor(() => window.__peakside, 180);
    if (o.state) {
      window.__qcStage = 'load';
      let st = typeof o.state !== 'string' ? o.state : o.state.startsWith('ls:') ? JSON.parse(localStorage.getItem(o.state.slice(3))) : await (await fetch(o.state)).json();
      if (st.state) st = st.state;
      if (o.week) st.time.day = o.week;   // replay from an earlier week of the season (same resort)
      await sleep(500);
      g.events.emit('game:load', st);
      g = await waitFor(() => (window.__peakside && window.__peakside !== g ? window.__peakside : null), 180);
    }
    await sleep(500);
    window.__qcStage = 'run';
    if (o.weeks === 0) { window.__qc = { ready: true }; return; }
    window.__qc = await run(o);
    window.__qcStage = 'done';
  })().catch((e) => { window.__qcErr = String(e && e.stack || e); });
}
