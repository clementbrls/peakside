// Peakside playtest — plays a save in the REAL game, in a headless Chrome page (the other side of the fidelity check,
// tools/playtest/fidelity.mjs). Same protocol as the headless game (tools/playtest/headless.mjs): the save is loaded,
// the seeds are fixed right after the game is created (game.rng = createRng(seed), Math.random = mulberry32(seed ^
// 0x9e3779b9)), the night card is off, nothing is ever built, and each week is played with the dev turbo
// (DevTools.startTurbo, like tools/quality-check.js). Rows come from Metrics.endWeek (metrics.mjs, imported in the page
// through Vite), so they have exactly the shape of the Node side.
//
//   const { rows, msPerWeek, errors } = await playInBrowser({ saveFile: 'tools/fixtures/saves/petitbois-played.json', seed: 1, weeks: 8 });
//   pass opts.session (startSession from cdp.mjs) to reuse one Vite + Chrome for several games.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sleep, startSession } from './cdp.mjs';

/** runs in the page (stringified): menu -> new game on the save's map -> load the state -> play cfg.weeks weeks */
async function pageSide(cfg) {
  const sleepP = (ms) => new Promise((r) => setTimeout(r, ms));
  const st = (window.__fid = { stage: 'menu', week: 0, rows: null, err: null, ms: [] });
  try {
    const until = async (fn, what, ms = 60000) => {
      const t0 = Date.now();
      for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + what); await sleepP(100); }
    };
    const btn = (sel, re) => [...document.querySelectorAll(sel)].find((b) => re.test(b.textContent));
    (await until(() => btn('.menu-btn', /Nouvelle partie|New game/), 'menu')).click();
    (await until(() => document.querySelector(`.map-card[data-map="${cfg.state.mapId}"]`), 'map card')).click();
    await sleepP(300);
    (await until(() => btn('.menu-card button', /Ouvrir la station|Open the resort/), 'open button')).click();
    st.stage = 'new game';
    let g = await until(() => window.__peakside, 'game start', 180000);
    // the real "load" path of the pause menu: the page destroys this game and starts the saved state
    await sleepP(500);
    st.stage = 'load';
    g.events.emit('game:load', cfg.state);
    g = await until(() => (window.__peakside && window.__peakside !== g ? window.__peakside : null), 'loaded game', 180000);
    await sleepP(500);
    const { createRng, mulberry32 } = await import('/src/core/rng.js');
    const { DevTools } = await import('/src/ui/dev/tools.js');
    const { Metrics } = await import('/tools/playtest/metrics.mjs');
    const s = g.state;
    g.rng = createRng(cfg.seed);
    Math.random = mulberry32((cfg.seed ^ 0x9e3779b9) >>> 0);
    s.options = { ...(s.options || {}), nightReport: false };
    if (!g.dev) g.dev = new DevTools(g);
    const metrics = new Metrics(g);
    const closeModals = () => {
      for (const b of document.querySelectorAll('.modal-root .panel-close, .modal .panel-close, .unlock-modal button, .report-modal .btn-primary')) { try { b.click(); } catch (e) { /* gone */ } }
    };
    const rows = [];
    st.stage = 'play';
    for (let w = 0; w < cfg.weeks; w++) {
      if (s.time.phase === 'offseason') break;
      const n0 = s.stats.history.length;
      if (!g.dev.startTurbo(1)) break;
      const t0 = performance.now();
      let held = 0;
      while (g.dev.turbo) {
        await sleepP(50);
        if (g.clock.hold) { if (++held > 8) { closeModals(); held = 0; } } else held = 0;
        if (performance.now() - t0 > 300000) { g.dev.stopTurbo(); break; }
      }
      st.ms.push(Math.round(performance.now() - t0));
      if (s.stats.history.length === n0) break;
      rows.push(metrics.endWeek([]));
      st.week = rows.length;
    }
    metrics.dispose();
    st.rows = rows;
    st.stage = 'done';
  } catch (e) { st.err = String((e && e.stack) || e).slice(0, 800); }
}

/**
 * @param {{saveFile: string, seed?: number, weeks?: number, session?: object, verbose?: boolean}} o
 * @returns {Promise<{rows: object[], msPerWeek: number, ms: number[], errors: string[]}>}
 */
export async function playInBrowser(o) {
  const file = path.resolve(ROOT, o.saveFile);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const state = raw.state || raw;
  const own = !o.session;
  const session = o.session || await startSession({ verbose: o.verbose });
  const { chrome, base } = session;
  try {
    chrome.errors.length = 0;
    await chrome.navigate(base + '/');
    await chrome.ev('localStorage.clear(); 0').catch(() => {});
    await chrome.navigate(base + '/');
    await sleep(1000);
    const cfg = { state, seed: (o.seed ?? 1) >>> 0, weeks: o.weeks ?? 8 };
    await chrome.ev(`window.__fidStart = (${pageSide.toString()})(${JSON.stringify(cfg)}); 0`);
    let last = '', lastMove = Date.now();
    for (;;) {
      await sleep(1000);
      const p = JSON.parse(await chrome.ev('JSON.stringify({ stage: window.__fid.stage, week: window.__fid.week, err: window.__fid.err })'));
      if (p.err) throw new Error('page: ' + p.err);
      if (p.stage === 'done') break;
      const key = p.stage + ':' + p.week;
      if (key !== last) { last = key; lastMove = Date.now(); }
      if (Date.now() - lastMove > 400000) throw new Error(`page stalled at ${key}`);
    }
    const out = JSON.parse(await chrome.ev('JSON.stringify({ rows: window.__fid.rows, ms: window.__fid.ms })'));
    const msPerWeek = out.ms.length ? out.ms.reduce((a, b) => a + b, 0) / out.ms.length : 0;
    return { rows: out.rows, ms: out.ms, msPerWeek, errors: chrome.errors.slice(0, 10) };
  } finally {
    if (own) await session.close();
  }
}
