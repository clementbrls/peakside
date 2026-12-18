// Peakside — frame-cost probe (browser, dev server). Measures what the main loop spends per frame, per system.
//
// Usage (console of a running game, tab in front — a hidden tab gets no animation frames):
//   const p = await import('/tools/perfprobe.js');
//   await p.probe({ seconds: 5 })   // -> { fps, frames, rendered, cpuMs: {total, render, skiers, ...}, gpu: {calls, triangles} }
// Each system's per-frame method is wrapped for the duration of the probe (then restored). `fps` counts animation
// frames that reached the main loop; `rendered` counts the frames actually drawn (the loop skips the draw when nothing
// changed, see main.js "frame pacing"). cpuMs are the mean milliseconds per main-loop frame.

const SYSTEMS = [
  ['clock', 'update'], ['weather', 'update'], ['economy', 'update'], ['objectives', 'update'], ['graph', 'update'],
  ['simulation', 'update'], ['lifts', 'tick'], ['skiers', 'update'], ['patrol', 'update'], ['helicopter', 'update'],
  ['pistes', 'tick'], ['buildings', 'tick'], ['decorations', 'tick'], ['zoneOverlay', 'tick'], ['road', 'tick'],
  ['rocks', 'tick'], ['snowGuns', 'tick'], ['scenery', 'update'], ['cameraCtl', 'update'], ['trees', 'update'],
  ['tools', 'update'], ['ui', 'update'], ['audio', 'update'], ['net', 'update'],
];

/**
 * Synchronous bench (works even when the browser throttles animation frames, e.g. a background tab): runs `frames`
 * update + render steps of `dt` seconds back to back, waiting for the GPU after each one (gl.finish), so the mean
 * frame time includes the GPU work. Per-system CPU split in cpuMs.
 * @param {{frames?: number, dt?: number, render?: boolean, game?: object}} [opts]
 */
export function bench(opts = {}) {
  const g = opts.game || window.__peakside;
  const n = opts.frames ?? 60;
  const dt = opts.dt ?? 1 / 60;
  const acc = {};
  const restore = [];
  for (const [s, m] of SYSTEMS) {
    const obj = g[s];
    if (!obj || typeof obj[m] !== 'function') continue;
    const orig = obj[m];
    acc[s] = 0;
    obj[m] = function (...a) { const t0 = performance.now(); try { return orig.apply(this, a); } finally { acc[s] += performance.now() - t0; } };
    restore.push(() => { delete obj[m]; if (obj[m] !== orig) obj[m] = orig; });
  }
  const gl = g.renderer.getContext();
  const px = new Uint8Array(4);
  // reading one pixel back waits for the GPU to finish the frame (gl.finish() does not block in every browser)
  const sync = () => { g.renderer.setRenderTarget(null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
  const info = g.renderer.info;
  let upd = 0, ren = 0, calls = 0, tris = 0;
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    g.update(dt);
    const t1 = performance.now();
    if (opts.render !== false) {
      g.render();
      calls += info.render.calls; tris += info.render.triangles;
      sync();
    }
    upd += t1 - t0;
    ren += performance.now() - t1;
  }
  for (const f of restore) f();
  const cpuMs = {};
  for (const [k, v] of Object.entries(acc)) if (v / n >= 0.01) cpuMs[k] = +(v / n).toFixed(2);
  return {
    updateMs: +(upd / n).toFixed(2), renderMs: +(ren / n).toFixed(2), frameMs: +((upd + ren) / n).toFixed(2),
    calls: Math.round(calls / n), triangles: Math.round(tris / n), cpuMs,
    pixelRatio: g.renderer.getPixelRatio(), canvas: `${g.renderer.domElement.width}x${g.renderer.domElement.height}`,
    shadowAuto: g.renderer.shadowMap.autoUpdate,
  };
}

/**
 * @param {{seconds?: number, game?: object}} [opts]
 */
export async function probe(opts = {}) {
  const g = opts.game || window.__peakside;
  if (!g) throw new Error('no game');
  const secs = opts.seconds ?? 5;
  const acc = {};
  const restore = [];
  const wrap = (obj, key, name) => {
    if (!obj || typeof obj[key] !== 'function') return;
    const own = Object.prototype.hasOwnProperty.call(obj, key);
    const orig = obj[key];
    acc[name] = 0;
    obj[key] = function (...a) {
      const t0 = performance.now();
      try { return orig.apply(this, a); } finally { acc[name] += performance.now() - t0; }
    };
    restore.push(() => { if (own) obj[key] = orig; else delete obj[key]; });
  };
  for (const [s, m] of SYSTEMS) wrap(g[s], m, s);
  wrap(g, 'update', 'update(total)');
  wrap(g, 'render', 'render');
  const info = g.renderer.info;
  const autoReset = info.autoReset;
  info.autoReset = false;
  info.reset();
  let frames = 0;
  let rafs = 0;
  const origUpdate = g.update;
  g.update = function (...a) { frames++; return origUpdate.apply(this, a); };
  let rendered = 0;
  const origRender = g.render;
  g.render = function (...a) { rendered++; return origRender.apply(this, a); };
  let go = true;
  const tick = () => { if (!go) return; rafs++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const t0 = performance.now();
  await new Promise((r) => setTimeout(r, secs * 1000));
  go = false;
  const el = (performance.now() - t0) / 1000;
  g.update = origUpdate;
  g.render = origRender;
  const calls = info.render.calls, tris = info.render.triangles;
  info.autoReset = autoReset;
  for (const f of restore.reverse()) f();
  const cpuMs = {};
  const n = Math.max(1, frames);
  for (const [k, v] of Object.entries(acc)) if (v / n >= 0.01) cpuMs[k] = +(v / n).toFixed(2);
  return {
    seconds: +el.toFixed(1),
    rafPerSec: +(rafs / el).toFixed(1),
    loopFps: +(frames / el).toFixed(1),
    renderFps: +(rendered / el).toFixed(1),
    cpuMs,
    gpu: { callsPerFrame: Math.round(calls / Math.max(1, rendered)), trianglesPerFrame: Math.round(tris / Math.max(1, rendered)) },
    pixelRatio: g.renderer.getPixelRatio(),
    canvas: `${g.renderer.domElement.width}x${g.renderer.domElement.height}`,
    quality: g.quality?.id,
    speed: g.state.time.speed,
    skiers: g.skiers?.agents?.length ?? g.skiers?.count,
  };
}

/**
 * Bench setup from the main menu: optional devicePixelRatio override (e.g. 2 = a Retina laptop on a 1x screen), a new
 * game on `map`, then (if given) a saved GameState loaded in its place (JSON string or object, e.g. from
 * localStorage). Resolves with the running game.
 * @param {{dpr?: number, map?: string, state?: string|object}} [opts]
 */
export async function setup(opts = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (opts.dpr) Object.defineProperty(window, 'devicePixelRatio', { get: () => opts.dpr, configurable: true });
  for (let i = 0; i < 40 && !document.querySelector('.menu-btn'); i++) await sleep(250);
  [...document.querySelectorAll('.menu-btn')].find((b) => /Nouvelle partie|New game/.test(b.textContent))?.click();
  await sleep(500);
  document.querySelector(`.map-card[data-map=${opts.map || 'petitbois'}]`)?.click();
  await sleep(400);
  [...document.querySelectorAll('.menu-card button')].find((b) => /Ouvrir la station|Open the resort/.test(b.textContent))?.click();
  for (let i = 0; i < 160 && !window.__peakside; i++) await sleep(250);
  let g = window.__peakside;
  if (g && opts.state) {
    const st = typeof opts.state === 'string' ? JSON.parse(opts.state) : opts.state;
    g.events.emit('game:load', st);
    for (let i = 0; i < 160 && (window.__peakside === g || !window.__peakside); i++) await sleep(250);
    g = window.__peakside;
  }
  return g;
}
