// Wheel input helpers: tell a laptop trackpad from a mouse wheel, and turn a stream of wheel deltas into steps.
//
// Why: a trackpad sends `wheel` events too, but a two-finger scroll is a stream of small (often fractional) pixel
// deltas on both axes, and a pinch arrives as `wheel` + ctrlKey (Chrome / Edge / Firefox; Safari sends gesture*
// events). Zooming on every two-finger scroll makes the map unusable on a trackpad, so the camera pans instead
// (src/input/camera.js), and tools that step on Shift+wheel (rotate a building, piste width) must accumulate the
// deltas instead of stepping on every event (a trackpad sends ~60 events per swipe).
//
// The kind is decided on the first event of a gesture (events less than GAP_MS apart belong to the same gesture,
// momentum included) so a swipe never switches between pan and zoom halfway. The player can force the kind in the
// settings (localStorage `peakside.wheel` = 'auto' | 'mouse' | 'trackpad').

const MODE_KEY = 'peakside.wheel';
const GAP_MS = 220;
export const WHEEL_MODES = ['auto', 'mouse', 'trackpad'];

let mode = 'auto';
try { const m = localStorage.getItem(MODE_KEY); if (WHEEL_MODES.includes(m)) mode = m; } catch (e) { /* ignore */ }

export function getWheelMode() { return mode; }
export function setWheelMode(m) {
  if (!WHEEL_MODES.includes(m)) return;
  mode = m;
  try { localStorage.setItem(MODE_KEY, m); } catch (e) { /* ignore */ }
}

/** delta of a wheel event in CSS pixels (deltaMode 1 = lines, 2 = pages) */
export function wheelPixels(e) {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1; // read deltaMode first (Firefox quirk)
  return { x: e.deltaX * k, y: e.deltaY * k };
}

/** one event on its own: 'trackpad' | 'mouse' */
export function guessWheelKind(e) {
  if (e.deltaMode !== 0) return 'mouse'; // lines / pages: a wheel with notches (Firefox)
  const dx = e.deltaX, dy = e.deltaY;
  if (dx !== 0 && dy !== 0) return 'trackpad'; // diagonal: wheels have one axis
  if (dx !== 0 && !e.shiftKey) return 'trackpad'; // sideways without Shift (Shift+wheel is turned sideways by browsers)
  const d = dy || dx;
  const wd = e.wheelDeltaY || e.wheelDeltaX || e.wheelDelta; // non-standard, Chrome / Edge / Safari
  if (typeof wd === 'number' && wd !== 0) {
    if (Math.abs(d) >= 50) return 'mouse'; // a notch (100 / 120 px...), whatever wheelDelta says (free-spin wheels)
    if (Math.abs(wd) % 120 !== 0) return 'trackpad'; // Windows precision touchpads (wheels: multiples of 120)
    if (Math.abs(Math.abs(wd) - 3 * Math.abs(d)) < 0.5) return 'trackpad'; // macOS trackpads: wheelDelta = -3 x delta
    return 'mouse';
  }
  if (Number.isInteger(d) && Math.abs(d) >= 50) return 'mouse'; // a notch: 100 / 120 px, never fractional
  return 'trackpad';
}

/** stateful classifier: the kind is latched for a whole gesture (+ the forced mode of the settings) */
export class WheelClassifier {
  constructor() { this._last = -1e9; this._kind = null; }
  /** @returns {'trackpad'|'mouse'} */
  classify(e) {
    if (mode !== 'auto') return mode;
    const now = e.timeStamp || performance.now();
    const fresh = now - this._last > GAP_MS || !this._kind;
    this._last = now;
    if (fresh) this._kind = guessWheelKind(e);
    else if (this._kind === 'mouse' && e.deltaMode === 0 && e.deltaX !== 0 && e.deltaY !== 0) this._kind = 'trackpad';
    return this._kind;
  }
}

/**
 * Turns wheel deltas into whole steps: a mouse notch = 1 step, a trackpad needs STEP_PX of travel per step.
 * Usage (e.g. Shift+wheel = rotate): `const n = steps.push(e); if (n) rotate(n);` (n > 0 = wheel down / right).
 */
export class WheelSteps {
  constructor(stepPx = 60) { this.stepPx = stepPx; this._acc = 0; this._last = 0; this._cls = new WheelClassifier(); }
  push(e) {
    const p = wheelPixels(e);
    const d = Math.abs(p.y) >= Math.abs(p.x) ? p.y : p.x;
    if (!d) return 0;
    if (this._cls.classify(e) === 'mouse') { this._acc = 0; return d > 0 ? 1 : -1; }
    const now = e.timeStamp || performance.now();
    if (now - this._last > 400 || Math.sign(d) !== Math.sign(this._acc)) this._acc = 0;
    this._last = now;
    this._acc += d;
    const n = Math.trunc(this._acc / this.stepPx);
    this._acc -= n * this.stepPx;
    return n;
  }
}
