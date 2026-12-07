// Peakside score: playlist manager. Plays the tracks of src/audio/tracks/ one after another: a weighted pick
// (time-of-day mood + weather), no immediate repeat, and an equal-power crossfade over the end of each
// track's first full pass (its outro into the next track's intro). Web Audio only.
//
// Same public API as every track module (audio.js does not need to know there is more than one track):
//   const m = new MusicGenerator(ctx, destinationNode);
//   m.start(); m.stop(); m.setMood('morning'|'day'|'evening'|'night'); m.setWeather(w);
//   m.sting('star'|'mission'|'report') -> bool (played by the active / incoming track, in its key);
//   m.info(); m.dispose();  m.running
//
// Each track keeps its own calibrated output level (OUT_LEVEL, -19 LUFS at its output), so the manager adds
// no gain of its own: the per-track gains below only carry the crossfades.
// Adding a track: write src/audio/tracks/<name>.js (exports MusicGenerator) and add an entry to TRACKS.

import { MusicGenerator as Remontee } from './tracks/remontee.js';
import { MusicGenerator as HeureDoree } from './tracks/heure-doree.js';

/** Rotation. weights: by mood (relative odds); weather: multipliers on top (default 1). */
export const TRACKS = [
  { id: 'remontee', title: 'Remontée', Gen: Remontee, weights: { morning: 2, day: 2, evening: 1.5, night: 1 }, weather: { storm: 0.8 } },
  { id: 'heure-doree', title: 'Heure Dorée', Gen: HeureDoree, weights: { morning: 1, day: 1.5, evening: 3, night: 2 }, weather: { snow: 1.2, storm: 1.2 } },
];

const XFADE = 7; // s, equal-power crossfade
const MAX_TRACK_SECS = 300; // safety net if a track never reports the end of its first pass
const CHECK_MS = 250;
const MOODS = ['morning', 'day', 'evening', 'night'];

function eqCurve(up, n = 64) {
  return Float32Array.from({ length: n }, (_, i) => { const x = i / (n - 1); return up ? Math.sin(x * Math.PI / 2) : Math.cos(x * Math.PI / 2); });
}
function normWeather(w) {
  const s = String(w || 'sunny').toLowerCase();
  return /storm|blizzard|temp/.test(s) ? 'storm' : /snow|neige/.test(s) ? 'snow' : /cloud|nuag|fog|brouil/.test(s) ? 'cloudy' : 'sunny';
}

export class MusicGenerator {
  constructor(ctx, destination, { tracks = TRACKS } = {}) {
    this.ctx = ctx;
    this.dest = destination || ctx.destination;
    this.tracks = tracks;
    this.running = false;
    this.mood = 'day'; this.weather = 'sunny'; this.weatherRaw = 'sunny';
    this.active = null; // { def, gen, gain, t0, endSection }
    this.dying = []; // { gen, gain, stopAt, disposeAt, stopped }
    this.history = [];
    this.timer = null;
  }

  // ---------------------------------------------------------------- public API
  start() {
    if (this.running) return;
    this.running = true;
    if (this.active) { this.active.gen.start(); this.active.t0 = this.ctx.currentTime; this.active.endSection = null; }
    else this._launch(this._pick(), false);
    this.timer = setInterval(() => this._watch(), CHECK_MS);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer); this.timer = null;
    const t = this.ctx.currentTime;
    this.active?.gen.stop();
    for (const d of this.dying) { try { d.gen.stop(); } catch (e) { /* ignore */ } d.stopped = true; d.disposeAt = Math.min(d.disposeAt, t + 1.5); }
  }

  setMood(mood) {
    if (!MOODS.includes(mood)) return;
    this.mood = mood;
    this._each((g) => g.setMood(mood));
  }

  setWeather(w) {
    this.weatherRaw = w; this.weather = normWeather(w);
    this._each((g) => g.setWeather?.(w));
  }

  sting(name) {
    if (!this.running || !this.active) return false;
    try { return !!this.active.gen.sting?.(name); } catch (e) { return false; }
  }

  info() {
    const a = this.active;
    const base = a ? a.gen.info() : { running: false, mood: this.mood, weather: this.weather, section: '-', bar: 0, bars: 0, cycle: 0 };
    return { ...base, running: this.running, title: a?.def.title || '-', track: a?.def.id || '-', crossfade: this.dying.some((d) => !d.stopped) };
  }

  dispose() {
    this.running = false;
    clearInterval(this.timer); this.timer = null;
    for (const d of [...this.dying, ...(this.active ? [this.active] : [])]) this._kill(d);
    this.dying = []; this.active = null;
  }

  // ---------------------------------------------------------------- internals
  _each(fn) {
    for (const g of [this.active?.gen, ...this.dying.map((d) => d.gen)]) if (g) { try { fn(g); } catch (e) { /* never break the game */ } }
  }

  _weight(def) {
    return Math.max(0, (def.weights?.[this.mood] ?? 1) * (def.weather?.[this.weather] ?? 1));
  }

  /** Weighted pick; never the current track, and not the last two when there is a choice. */
  _pick() {
    const cur = this.active?.def.id;
    let pool = this.tracks.filter((t) => t.id !== cur);
    if (!pool.length) pool = this.tracks.slice();
    const recent = this.history.slice(-2);
    const fresh = pool.filter((t) => !recent.includes(t.id));
    if (fresh.length) pool = fresh;
    const w = pool.map((t) => this._weight(t));
    const sum = w.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) return pool[Math.floor(Math.random() * pool.length)];
    let r = Math.random() * sum;
    for (let i = 0; i < pool.length; i++) { r -= w[i]; if (r <= 0) return pool[i]; }
    return pool[pool.length - 1];
  }

  _launch(def, crossfade) {
    const ctx = this.ctx, t = ctx.currentTime;
    const gain = ctx.createGain(); gain.connect(this.dest);
    if (crossfade) { gain.gain.setValueAtTime(0, t); gain.gain.setValueCurveAtTime(eqCurve(true), t + 0.02, XFADE); }
    else gain.gain.value = 1;
    const gen = new def.Gen(ctx, gain);
    gen.setMood(this.mood); gen.setWeather?.(this.weatherRaw);
    gen.start();
    this.active = { def, gen, gain, t0: t, endSection: null };
    this.history.push(def.id); if (this.history.length > 8) this.history.shift();
  }

  _next() {
    const old = this.active, t = this.ctx.currentTime;
    if (!old) return;
    const g = old.gain.gain, v0 = g.value; // < 1 only if the previous crossfade is still running
    try {
      if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t); else g.cancelScheduledValues(t);
      g.setValueAtTime(v0, t);
      g.setValueCurveAtTime(eqCurve(false).map((x) => x * v0), t + 0.02, XFADE);
    } catch (e) { g.setTargetAtTime(0, t, XFADE / 4); }
    this.dying.push({ gen: old.gen, gain: old.gain, stopAt: t + XFADE + 0.1, disposeAt: t + XFADE + 1.6, stopped: false });
    const next = this._pick(); // before clearing `active`: the pick excludes the current track
    this.active = null;
    this._launch(next, true);
  }

  _kill(d) {
    try { d.gen.dispose(); } catch (e) { /* ignore */ }
    try { d.gain.disconnect(); } catch (e) { /* ignore */ }
  }

  _watch() {
    if (!this.running) return;
    const t = this.ctx.currentTime;
    for (const d of this.dying) {
      if (!d.stopped && t >= d.stopAt) { try { d.gen.stop(); } catch (e) { /* ignore */ } d.stopped = true; }
    }
    const gone = this.dying.filter((d) => t >= d.disposeAt);
    if (gone.length) { gone.forEach((d) => this._kill(d)); this.dying = this.dying.filter((d) => t < d.disposeAt); }

    const a = this.active;
    if (!a) return;
    let inf;
    try { inf = a.gen.info(); } catch (e) { return; }
    // End of the first full pass: the track reports cycle 1 as soon as its last form section (the outro) starts.
    // Start the crossfade so that it ends with the outro; if the loop has already begun, go now.
    let due = t - a.t0 > MAX_TRACK_SECS;
    if (inf.cycle >= 1) {
      if (a.endSection == null) a.endSection = inf.section;
      if (inf.section !== a.endSection) due = true;
      else {
        const left = (Math.max(0, (inf.bars || 0) - (inf.bar || 0)) + 0.5) * (60 / (inf.bpm || 120)) * 4; // bars still to come + about half of the current one
        if (left <= XFADE + 0.5) due = true;
      }
    }
    if (due && this.tracks.length > 1) this._next();
    else if (due) a.t0 = t; // a single track simply keeps looping
  }
}

export default MusicGenerator;
