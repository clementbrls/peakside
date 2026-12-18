// Power use: frame-rate cap, idle throttling of the main loop and the battery saver (settings panel, "Performance").
//
// Why: the loop used to draw a frame on every animation frame, i.e. at the display refresh (120 Hz on a ProMotion
// MacBook), paused or not, behind a modal or not. A laptop GPU then never rests. The FramePacer below decides, frame
// by frame, whether the main loop runs (src/main.js):
//   - playing, or the player interacting (pointer / wheel / key in the last ACTIVE_MS, camera still moving): the
//     frame-rate cap (setting: 30 / 60 / no cap; default 60);
//   - paused, camera still, no input: IDLE_FPS (snowfall keeps falling, at a lower rate);
//   - a modal froze the clock (clock.hold) and the camera does not move: HOLD_FPS (pointer moves over the modal
//     do not count);
//   - window not focused (another app in front, the game still visible): at most BLUR_FPS.
// The simulation is unaffected: game.update() always gets the real elapsed time (clamped to 0.1 s as before), and the
// low rates only apply while the clock is stopped (simDt = 0).
// Battery saver (setting: off / auto / on; default auto = on while the laptop runs on battery, when the browser tells
// it: navigator.getBattery, Chromium only): 30 fps cap, lower idle rates, pixel ratio <= SAVER_PIXEL_RATIO, no
// frosted-glass blur behind the panels (html.power-saver, src/ui/power.css).

const KEY = 'peakside.power';
export const FPS_CHOICES = [30, 60, 0]; // 0 = no cap (display refresh)
export const SAVER_CHOICES = ['off', 'auto', 'on'];
const DEFAULT = { fps: 60, saver: 'auto' };

const ACTIVE_MS = 2000;   // full rate for this long after the last input
const IDLE_FPS = 20;      // paused, nothing moving (saver: half)
const HOLD_FPS = 8;       // clock held by a modal (saver: half)
const BLUR_FPS = 30;      // window not focused
const SAVER_FPS = 30;     // frame-rate cap of the battery saver
export const SAVER_PIXEL_RATIO = 1.25;

let cache = null;
let onBattery = false;
const listeners = new Set();

function read() {
  if (cache) return cache;
  let own = {};
  try { own = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { own = {}; }
  cache = {
    fps: FPS_CHOICES.includes(own.fps) ? own.fps : DEFAULT.fps,
    saver: SAVER_CHOICES.includes(own.saver) ? own.saver : DEFAULT.saver,
  };
  return cache;
}

/** @returns {{fps:number, saver:'off'|'auto'|'on', saverOn:boolean, onBattery:boolean}} */
export function getPower() {
  const p = read();
  return { ...p, saverOn: saverOn(), onBattery };
}

/** @param {{fps?:number, saver?:string}} patch */
export function setPower(patch) {
  const p = { ...read() };
  if (FPS_CHOICES.includes(patch.fps)) p.fps = patch.fps;
  if (SAVER_CHOICES.includes(patch.saver)) p.saver = patch.saver;
  cache = p;
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) { /* private mode */ }
  changed();
}

/** battery saver in effect now */
export function saverOn() {
  const s = read().saver;
  return s === 'on' || (s === 'auto' && onBattery);
}

/** @param {(p: ReturnType<typeof getPower>) => void} fn  @returns {() => void} unsubscribe */
export function onPowerChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function changed() {
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('power-saver', saverOn());
  const p = getPower();
  for (const fn of listeners) { try { fn(p); } catch (e) { console.error('[power]', e); } }
}

/** Starts the battery watch ("auto" saver) and sets the html class. Call once at boot. */
export function initPower() {
  changed();
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
      navigator.getBattery().then((b) => {
        const upd = () => { const was = onBattery; onBattery = !b.charging; if (was !== onBattery) changed(); };
        b.addEventListener('chargingchange', upd);
        upd();
      }).catch(() => { /* not allowed */ });
    }
  } catch (e) { /* no battery API */ }
}

/** max pixel ratio for a quality preset, the battery saver included */
export function pixelRatioCap(presetRatio) {
  return saverOn() ? Math.min(presetRatio, SAVER_PIXEL_RATIO) : presetRatio;
}

/**
 * Decides which animation frames the main loop runs. `shouldRun(now, game)` is called on every animation frame; it
 * returns false for the frames to skip. Deadline based (not "elapsed >= interval"), so a 60 fps cap gives 60 fps on
 * 60, 120 and 144 Hz displays alike.
 */
export class FramePacer {
  /** @param {{win?: object, doc?: object, now?: () => number}} [env] (tests) */
  constructor(env = {}) {
    this.win = env.win || (typeof window !== 'undefined' ? window : null);
    this.doc = env.doc || (typeof document !== 'undefined' ? document : null);
    this._now = env.now || (() => performance.now());
    this.lastInput = -1e9;
    this.next = 0;
    this._cam = new Float64Array(7);
    this.fps = 60; // target of the last frame (debug: __peakside pacer)
    this.mode = 'play';
    const mark = () => { this.lastInput = this._now(); };
    this._mark = mark;
    if (this.win?.addEventListener) {
      for (const ev of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart']) this.win.addEventListener(ev, mark, { passive: true, capture: true });
    }
  }

  dispose() {
    if (!this.win?.removeEventListener) return;
    for (const ev of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart']) this.win.removeEventListener(ev, this._mark, { capture: true });
  }

  /** a running animation / input outside the DOM events (e.g. a scripted camera move) keeps the full rate */
  poke() { this.lastInput = this._now(); }

  /** true when the camera moved since the last call (position or orientation) */
  _camMoved(game) {
    const c = game?.camera;
    if (!c) return false;
    const p = c.position, q = c.quaternion, o = this._cam;
    const moved = Math.abs(p.x - o[0]) > 1e-3 || Math.abs(p.y - o[1]) > 1e-3 || Math.abs(p.z - o[2]) > 1e-3
      || Math.abs(q.x - o[3]) > 1e-6 || Math.abs(q.y - o[4]) > 1e-6 || Math.abs(q.z - o[5]) > 1e-6 || Math.abs(q.w - o[6]) > 1e-6;
    o[0] = p.x; o[1] = p.y; o[2] = p.z; o[3] = q.x; o[4] = q.y; o[5] = q.z; o[6] = q.w;
    return moved;
  }

  /** target frame rate for now (0 = every animation frame) */
  target(now, game) {
    const saver = saverOn();
    let cap = read().fps;
    if (saver) cap = cap ? Math.min(cap, SAVER_FPS) : SAVER_FPS;
    const clock = game?.clock;
    const paused = !!clock?.paused;
    // behind a modal (clock.hold) the pointer only moves over the DOM: only a camera move counts there
    const active = this._camMovedLast || (!clock?.hold && now - this.lastInput < ACTIVE_MS);
    let fps = cap, mode = 'play';
    if (paused && !active) {
      mode = clock.hold ? 'hold' : 'idle';
      fps = (clock.hold ? HOLD_FPS : IDLE_FPS) / (saver ? 2 : 1);
    } else if (active && paused) mode = 'active';
    if (this.doc?.hasFocus && !this.doc.hasFocus()) {
      fps = fps ? Math.min(fps, BLUR_FPS) : BLUR_FPS;
      if (mode === 'play') mode = 'blur';
    }
    this.fps = fps; this.mode = mode;
    return fps;
  }

  /**
   * @param {number} now rAF timestamp (ms)
   * @param {object} game
   * @returns {boolean} run this frame
   */
  shouldRun(now, game) {
    const fps = this.target(now, game);
    if (fps > 0) {
      const iv = 1000 / fps;
      if (now < this.next - 2) return false; // 2 ms: rAF timestamp jitter
      // next deadline on the fps grid; resync after a long gap (tab back, slow frame)
      this.next = now - this.next > iv ? now + iv : this.next + iv;
    } else this.next = now;
    this._camMovedLast = this._camMoved(game);
    return true;
  }
}
