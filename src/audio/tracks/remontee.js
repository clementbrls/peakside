// Peakside score: "Remontee" (soft melodic deep house, evolving and gently driving). Chosen from three sketches.
// 120 BPM, C minor (major-seventh colours), straight 16ths with a hint of swing. Web Audio only.
//
// Drop-in for src/audio/music.js (same public API):
//   const m = new MusicGenerator(ctx, destinationNode);
//   m.start(); m.setMood('day'); m.stop(); m.info(); m.dispose();
// plus the hooks used by the stings plumbing of commit 488e20c:
//   m.setWeather('snow'); m.sting('star' | 'mission' | 'report')  // sting() returns true if played
//
// Instruments (all synthesized): felt-piano-style keys (soft harmonic wave, fast-darkening filter,
// double decay, felt thump), resonant saw arpeggio whose pattern rotates (6-step cell over 16ths)
// and whose filter follows a 16-bar cycle and the build, rolling off-beat bass (mono), warm pad
// pumped on the beat, soft pluck doubling the hook at the drop, soft kick, clap, off-beat hats,
// shaker, a filtered-noise riser and a soft snare roll for the build, a sub "boom" at the release.

import { isLiteAudio } from '../profile.js';
const MIN = 1e-4;
const LOOKAHEAD = 1.2; // s scheduled ahead of ctx.currentTime: survives main-thread stalls (render, throttled timers)
const TICK_MS = 50;
const OUT_LEVEL = 0.7; // matches the current score's in-game loudness (-19 LUFS at the module output)
const KEY_NAME = 'C minor';
const BEATS = 4, STEPS = 16;
const SWING = 0.04;

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rnd = (a, b) => a + Math.random() * (b - a);
const sCurve = (pk, n = 32) => Float32Array.from({ length: n }, (_, i) => pk * 0.5 * (1 - Math.cos(Math.PI * i / (n - 1))));
const NOTE_IDX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function midi(s) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(s);
  if (!m) throw new Error('bad note ' + s);
  return 12 * (+m[3] + 1) + NOTE_IDX[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}
export function line(src) {
  const out = []; let prevLegato = false;
  for (const bar of src.split('|').map((b) => b.trim()).filter(Boolean)) {
    let s = 0; const notes = [];
    for (const tok of bar.split(/\s+/)) {
      const mm = /^(r|[A-G][#b]?-?\d):(\d+)(~)?([!'])?$/.exec(tok);
      if (!mm) throw new Error('bad token ' + tok);
      const d = +mm[2];
      if (mm[1] !== 'r') notes.push({ s, m: midi(mm[1]), d, legato: !!mm[3], glide: prevLegato, v: mm[4] === '!' ? 1.12 : mm[4] === "'" ? 0.72 : 1 });
      prevLegato = mm[1] !== 'r' && !!mm[3];
      s += d;
    }
    if (s !== STEPS) throw new Error(`bar of ${s} steps: ${bar}`);
    out.push(notes);
  }
  return out;
}
const VEL = { X: 1, x: 0.78, o: 0.55, '-': 0.32 };
const lane = (s) => [...s.replace(/\s/g, '')].map((c, i) => [i, VEL[c] || 0]).filter(([, v]) => v > 0);

// ------------------------------------------------------------------ harmony
const CH = {
  'Cm9': { b: 'C2', k: ['Eb3', 'G3', 'Bb3', 'D4'] },
  'Abmaj9': { b: 'Ab1', k: ['Eb3', 'G3', 'Bb3', 'C4'] },
  'Eb/G': { b: 'G1', k: ['D3', 'G3', 'Bb3', 'Eb4'] },
  'Bb6/9': { b: 'Bb1', k: ['D3', 'F3', 'G3', 'C4'] },
  'Gm7': { b: 'G1', k: ['D3', 'F3', 'Bb3', 'D4'] },
  'Fm9': { b: 'F2', k: ['Eb3', 'G3', 'Ab3', 'C4'] },
  'G7sus': { b: 'G1', k: ['D3', 'F3', 'G3', 'C4'] },
};
for (const c of Object.values(CH)) { c.bass = midi(c.b); c.keys = c.k.map(midi); }

// ------------------------------------------------------------------ the tune (original)
// Hook "Remontee": G4 - D5 - Eb5, a fifth then a half-step up (the climb), stepping back down;
// the answer reaches G5 and comes home through F - D - C - Bb.
const HOOK = line(`
  G4:2 D5:2 Eb5:4 D5:2 Bb4:6 | C5:6 Bb4:2 G4:8 | G4:2 D5:2 Eb5:4 F5:2 G5:6 | F5:6 D5:2 C5:4 Bb4:4 |
  G4:2 D5:2 Eb5:4 D5:2 Bb4:6 | C5:6 Bb4:2 G4:8 | G4:2 D5:2 Eb5:4 F5:2 G5:6 | F5:4 D5:2 Eb5:2 C5:8`);
// Call and response with the arpeggio (the groove section leaves room).
const HOOK2 = line(`
  G4:2 D5:2 Eb5:12 | r:8 C5:4 Bb4:4 | G4:2 D5:2 Eb5:4 F5:2 G5:6 | r:16 |
  G4:2 D5:2 Eb5:12 | r:8 C5:4 D5:4 | Eb5:2 F5:2 G5:4 Bb5:2 G5:6 | F5:4 D5:2 Eb5:2 C5:8`);
// Breakdown: the head in long notes over new colours, then the build.
const BREAK = line(`
  G4:4 D5:4 Eb5:8 | F5:8 D5:8 | Bb4:4 D5:4 F5:8 | Eb5:12 D5:4 |
  G4:4 D5:4 Eb5:8 | F5:4 G5:4 F5:8 | Ab5:8 G5:8 | G5:4 F5:4 D5:8`);
const OUTRO = line(`G4:2 D5:2 Eb5:4 D5:2 Bb4:6 | C5:6 Bb4:2 G4:8 | r:16 | r:16`);
const INTRO = HOOK.slice(0, 4);

const ARP_CELLS = [[0, 2, 4, 1, 3, 5], [0, 4, 2, 6, 3, 5], [1, 3, 5, 7, 4, 2], [0, 3, 6, 4, 2, 5]];
const DRUMS = {
  none: {},
  intro: {},
  A: { kick: 'X...x...x...x...', hat: '..o...o...o...o.' },
  A2: { kick: 'X...x...x...x...', clap: '....x.......x...', hat: '..x...x...x...x.', shaker: '-.-.-.-.-.-.-.-.' },
  drop: { kick: 'X...x...x...x...', clap: '....x.......x...', hat: '..x...x...x...x.', shaker: '-o-.-o-.-o-.-o-.' },
  outro: { kick: 'X...x...x...x...', hat: '..o...o...o...o.' },
};
// rolling bass: [step, len, degree, vel]  (R root, O octave, 5 fifth)
const ROLL = [[2, 1, 'R', 0.95], [3, 1, 'R', 0.6], [6, 1, 'R', 0.9], [7, 1, 'O', 0.55], [10, 1, 'R', 0.95], [11, 1, 'R', 0.6], [14, 1, '5', 0.85], [15, 1, 'O', 0.55]];

const SECTIONS = {
  intro: { bars: 4, chords: ['Cm9', 'Abmaj9', 'Eb/G', 'Bb6/9'], piano: INTRO, drums: 'intro', bass: 'none', arp: 0.15, pad: 1 },
  A: { bars: 8, chords: ['Cm9', 'Abmaj9', 'Eb/G', 'Bb6/9', 'Cm9', 'Abmaj9', 'Eb/G', 'Bb6/9'], piano: HOOK, drums: 'A', bass: 'roll', arp: 0.35, pad: 0.8 },
  A2: { bars: 8, chords: ['Cm9', 'Abmaj9', 'Eb/G', 'Bb6/9', 'Cm9', 'Abmaj9', 'Eb/G', 'Bb6/9'], piano: HOOK2, drums: 'A2', bass: 'roll', arp: 0.55, pad: 0.8 },
  break: { bars: 8, chords: ['Abmaj9', 'Bb6/9', 'Gm7', 'Cm9', 'Abmaj9', 'Bb6/9', 'Fm9', 'G7sus'], piano: BREAK, drums: 'none', bass: 'hold', arp: 0.2, pad: 1.2, build: 4 },
  drop: { bars: 8, chords: ['Cm9', 'Abmaj9', 'Eb/G', 'Bb6/9', 'Cm9', 'Abmaj9', 'Eb/G', 'Bb6/9'], piano: HOOK, pluck: true, drums: 'drop', bass: 'roll', arp: 0.7, pad: 0.9, impact: true },
  outro: { bars: 4, chords: ['Cm9', 'Abmaj9', 'Cm9', 'Cm9'], piano: OUTRO, drums: 'outro', drumBars: 2, bass: 'roll', bassBars: 2, arp: 0.4, pad: 1, fadeArp: true },
  // in-game only: a long, drumless glide over the breakdown colours (night / storm)
  glide: { bars: 8, chords: ['Abmaj9', 'Bb6/9', 'Gm7', 'Cm9', 'Abmaj9', 'Bb6/9', 'Fm9', 'Cm9'], piano: null, drums: 'none', bass: 'hold', arp: 0.25, pad: 1.2 },
};
const FORM_FIRST = ['intro', 'A', 'A2', 'break', 'drop', 'outro'];
const FORM_LOOP = ['A', 'A2', 'glide', 'A2', 'break', 'drop'];

const MOODS = {
  morning: { bpm: 118, bright: 0.8, drums: 0.7, hats: 0.6, piano: 1, arp: 0.9, pad: 1, rev: 0.32 },
  day: { bpm: 120, bright: 1, drums: 1, hats: 1, piano: 1, arp: 1, pad: 1, rev: 0.28 },
  evening: { bpm: 119, bright: 0.85, drums: 0.9, hats: 0.8, piano: 1, arp: 1, pad: 1.1, rev: 0.33 },
  night: { bpm: 116, bright: 0.62, drums: 0.5, hats: 0.3, piano: 1, arp: 0.8, pad: 1.15, rev: 0.42 },
};
const WEATHERS = {
  sunny: { bright: 0, drums: 1, rev: 0 },
  cloudy: { bright: -0.06, drums: 0.92, rev: 0.03 },
  snow: { bright: -0.12, drums: 0.75, rev: 0.1 },
  storm: { bright: -0.24, drums: 0.65, rev: 0.06 },
};
export function normWeather(w) {
  const s = String(w || 'sunny').toLowerCase();
  return /storm|blizzard|temp/.test(s) ? 'storm' : /snow|neige/.test(s) ? 'snow' : /cloud|nuag|fog|brouil/.test(s) ? 'cloudy' : 'sunny';
}
export const INSTRUMENTS = ['piano', 'pluck', 'arp', 'bass', 'pad', 'kick', 'clap', 'hat', 'fx'];
export const SKETCH = { stopAt: 0.15 + (60 / MOODS.day.bpm) * BEATS * 39 + 2.0 };

// ------------------------------------------------------------------ generated buffers
function makeIR(ctx, secs, decay) {
  if (isLiteAudio()) secs *= 0.6; // cheaper convolution on phones; the tail fades over the shorter length
  const sr = ctx.sampleRate, len = Math.floor(secs * sr), pre = Math.floor(0.02 * sr);
  const buf = ctx.createBuffer(2, len, sr);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c); let lp = 0, lp2 = 0;
    for (let i = pre; i < len; i++) {
      const p = (i - pre) / (len - pre);
      const k = 0.55 * Math.pow(1 - p, 1.5) + 0.03;
      lp += ((Math.random() * 2 - 1) - lp) * k; lp2 += (lp - lp2) * Math.min(1, k * 1.6);
      const fade = Math.min(1, (i - pre) / (0.012 * sr));
      d[i] = lp2 * Math.exp(-decay * (i - pre) / sr) * fade * (1 - p);
    }
  }
  return buf;
}
function satCurve(k) {
  const n = 2048, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * x) / k; }
  return c;
}

class Mono {
  constructor(ctx, dest, oscDefs, { q = 1, q2 = 0.7 } = {}) {
    this.ctx = ctx;
    this.f1 = ctx.createBiquadFilter(); this.f1.type = 'lowpass'; this.f1.Q.value = q; this.f1.frequency.value = 800;
    this.f2 = ctx.createBiquadFilter(); this.f2.type = 'lowpass'; this.f2.Q.value = q2; this.f2.frequency.value = 800;
    this.amp = ctx.createGain(); this.amp.gain.value = 0;
    this.f1.connect(this.f2); this.f2.connect(this.amp); this.amp.connect(dest);
    this.oscs = oscDefs.map(({ type, mult = 1, detune = 0, gain = 1 }) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = 110 * mult; o.detune.value = detune;
      const g = ctx.createGain(); g.gain.value = gain; o.connect(g); g.connect(this.f1);
      return { o, mult };
    });
    for (const { o } of this.oscs) o.start(ctx.currentTime);
  }
  note(t, f, dur, o) {
    const a = this.amp.gain, fr = this.f1.frequency, fr2 = this.f2.frequency;
    for (const p of [a, fr, fr2]) p.cancelScheduledValues(t);
    for (const { o: osc, mult } of this.oscs) {
      osc.frequency.cancelScheduledValues(t);
      if (o.glide) osc.frequency.setTargetAtTime(f * mult, t, o.glideTime ?? 0.04);
      else osc.frequency.setValueAtTime(f * mult, t);
    }
    const pk = o.peak * o.vel;
    a.setTargetAtTime(pk, t, o.attack ?? 0.004);
    a.setTargetAtTime(pk * (o.sus ?? 0.7), t + (o.attack ?? 0.004) * 3, o.decay ?? 0.1);
    fr.setTargetAtTime(o.cutPeak, t, 0.003); fr.setTargetAtTime(o.cut, t + 0.01, o.cutDecay ?? 0.06);
    fr2.setTargetAtTime(o.cutPeak * 1.4, t, 0.003); fr2.setTargetAtTime(o.cut * 1.4, t + 0.01, o.cutDecay ?? 0.06);
    a.setTargetAtTime(0, t + dur, o.release ?? 0.025);
  }
  silence(t) { const a = this.amp.gain; a.cancelScheduledValues(t); a.setTargetAtTime(0, t, 0.05); }
  dispose() { try { for (const { o } of this.oscs) o.stop(); this.amp.disconnect(); } catch (e) { /* ignore */ } }
}

// ================================================================== generator
export class MusicGenerator {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.dest = destination || ctx.destination;
    this.running = false; this.built = false; this.timer = null;
    this.mood = 'day'; this.weather = 'sunny';
    this.P = this._params();
    this.bpm = this.P.bpm;
    this.q = [];
    this.formPos = 0; this.cycle = 0; this.secName = null; this.barInSec = 0; this.barCount = 0;
    this.chordName = '-'; this.lastSting = -9;
    this.debugMute = new Set();
  }

  _params() {
    const m = MOODS[this.mood], w = WEATHERS[this.weather];
    return { ...m, bright: Math.max(0.35, m.bright + w.bright), drums: m.drums * w.drums, rev: m.rev + w.rev };
  }

  _build() {
    if (this.built) return;
    const ctx = this.ctx;
    this.out = ctx.createGain(); this.out.gain.value = 0; this.out.connect(this.dest);
    this.duck = ctx.createGain(); this.duck.connect(this.out);
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -20; this.comp.knee.value = 12; this.comp.ratio.value = 2.4;
    this.comp.attack.value = 0.015; this.comp.release.value = 0.25;
    this.comp.connect(this.duck);
    this.tone = ctx.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = 12000; this.tone.Q.value = 0.5;
    this.tone.connect(this.comp);
    this.dcb = ctx.createBiquadFilter(); this.dcb.type = 'highpass'; this.dcb.frequency.value = 18; this.dcb.Q.value = 0.5;
    this.dcb.connect(this.tone);
    this.sat = ctx.createWaveShaper(); this.sat.curve = satCurve(1.4); this.sat.oversample = isLiteAudio() ? 'none' : '2x';
    this.sat.connect(this.dcb);
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 28; this.hp.Q.value = 0.6;
    this.hp.connect(this.sat);
    this.mix = ctx.createGain(); this.mix.gain.value = 0.9; this.mix.connect(this.hp);

    this.verb = ctx.createConvolver(); this.verb.buffer = makeIR(ctx, 3.2, 1.9);
    this.revIn = ctx.createGain();
    const revHP = ctx.createBiquadFilter(); revHP.type = 'highpass'; revHP.frequency.value = 250;
    this.revOut = ctx.createGain(); this.revOut.gain.value = 0.9;
    this.revIn.connect(revHP); revHP.connect(this.verb); this.verb.connect(this.revOut); this.revOut.connect(this.mix);

    const beat = 60 / this.P.bpm;
    this.delIn = ctx.createGain();
    this.dL = ctx.createDelay(2); this.dR = ctx.createDelay(2);
    this.dL.delayTime.value = beat * 0.75; this.dR.delayTime.value = beat * 0.75;
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2500;
    const dhp = ctx.createBiquadFilter(); dhp.type = 'highpass'; dhp.frequency.value = 350;
    const fb = ctx.createGain(); fb.gain.value = 0.4;
    const pL = ctx.createStereoPanner(); pL.pan.value = -0.75;
    const pR = ctx.createStereoPanner(); pR.pan.value = 0.75;
    const delOut = ctx.createGain(); delOut.gain.value = 0.5;
    this.delIn.connect(this.dL); this.dL.connect(dlp); dlp.connect(dhp); dhp.connect(pL); pL.connect(delOut);
    dhp.connect(this.dR); this.dR.connect(pR); pR.connect(delOut); this.dR.connect(fb); fb.connect(this.dL);
    delOut.connect(this.mix); delOut.connect(this.revIn);

    this.lfos = [];
    const bus = (name, { lp = 18000, level = 1, pan = 0, rev = 0, del = 0, chorus = false, pump = false }) => {
      const inp = ctx.createGain();
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; f.Q.value = 0.5;
      const lvl = ctx.createGain(); lvl.gain.value = level;
      const pn = ctx.createStereoPanner(); pn.pan.value = pan;
      inp.connect(f);
      let head = f;
      if (pump) { const pg = ctx.createGain(); f.connect(pg); head = pg; (this.pumps ||= []).push(pg.gain); }
      if (chorus) {
        head.connect(lvl);
        for (const [ms, rate, side] of [[10, 0.33, -0.9], [15, 0.27, 0.9]]) {
          const d = ctx.createDelay(0.1); d.delayTime.value = ms / 1000;
          const lfo = ctx.createOscillator(); lfo.frequency.value = rate;
          const depth = ctx.createGain(); depth.gain.value = 0.0025;
          lfo.connect(depth); depth.connect(d.delayTime); lfo.start();
          const g = ctx.createGain(); g.gain.value = 0.6;
          const sp = ctx.createStereoPanner(); sp.pan.value = side;
          head.connect(d); d.connect(g); g.connect(sp); sp.connect(lvl);
          this.lfos.push(lfo);
        }
      } else head.connect(lvl);
      lvl.connect(pn); pn.connect(this.mix);
      const rs = ctx.createGain(); rs.gain.value = rev; lvl.connect(rs); rs.connect(this.revIn);
      const ds = ctx.createGain(); ds.gain.value = del; lvl.connect(ds); ds.connect(this.delIn);
      return { in: inp, filter: f, level: lvl, base: level, rev: rs, revBase: rev, lp };
    };
    this.bus = {
      piano: bus('piano', { lp: 6000, level: 0.55, rev: 0.42, del: 0.12 }),
      pluck: bus('pluck', { lp: 4000, level: 0.5, pan: 0.08, rev: 0.35, del: 0.35, chorus: true }),
      arp: bus('arp', { lp: 9000, level: 2.6, pan: -0.08, rev: 0.25, del: 0.45, pump: true }),
      bass: bus('bass', { lp: 1500, level: 0.5, rev: 0 }),
      pad: bus('pad', { lp: 1800, level: 0.8, rev: 0.45, chorus: true, pump: true }),
      drums: bus('drums', { lp: 9000, level: 1, rev: 0.06 }),
      hats: bus('hats', { lp: 8000, level: 4, pan: 0.15, rev: 0.08 }),
      fx: bus('fx', { lp: 7000, level: 0.8, rev: 0.5 }),
      sting: bus('sting', { lp: 6000, level: 1.6, rev: 0.45, del: 0.25 }),
    };
    this.bassSyn = new Mono(ctx, this.bus.bass.in, [
      { type: 'sine', gain: 0.8 }, { type: 'sawtooth', detune: 3, gain: 0.35 }], { q: 1.4, q2: 0.6 });

    const nl = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, nl, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nl; i++) nd[i] = Math.random() * 2 - 1;
    // "felt" harmonic spectrum: soft, few upper partials
    const H = [0, 1, 0.45, 0.22, 0.13, 0.08, 0.045, 0.03, 0.018, 0.01];
    this.feltWave = ctx.createPeriodicWave(new Float32Array(H.length), new Float32Array(H));
    this.built = true;
  }

  // ---------------------------------------------------------------- public API
  start() {
    if (this.running) return;
    this._build();
    const ctx = this.ctx, t = ctx.currentTime;
    this.running = true;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(OUT_LEVEL, t + 1.5);
    this.P = this._params(); this.bpm = this.P.bpm;
    this._applyContinuous(0.05);
    this.formPos = 0; this.cycle = 0; this.secName = null; this.barInSec = 0; this.q = []; this.barCount = 0;
    this.nextBar = t + 0.15;
    this.timer = setInterval(() => this._tick(), TICK_MS);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer); this.timer = null;
    const t = this.ctx.currentTime;
    this.q = [];
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(0, t + 1.2);
    this.bassSyn.silence(t + 1.25);
  }

  setMood(mood) {
    if (!MOODS[mood] || mood === this.mood) return;
    this.mood = mood; this.P = this._params();
    if (this.built) this._applyContinuous(4);
  }

  setWeather(id) {
    const w = normWeather(id);
    if (w === this.weather) return;
    this.weather = w; this.P = this._params();
    if (this.built) this._applyContinuous(5);
  }

  sting(name) {
    if (!this.running || !this.built || !STINGS[name]) return false;
    const now = this.ctx.currentTime;
    if (now - this.lastSting < 1) return true;
    this.lastSting = now;
    const t = now + 0.05;
    const len = STINGS[name].call(this, t);
    const d = this.duck.gain;
    d.cancelScheduledValues(t);
    d.setTargetAtTime(name === 'report' ? 0.5 : 0.45, t, 0.06);
    d.setTargetAtTime(1, t + len, 0.8);
    return true;
  }

  info() {
    const s = SECTIONS[this.secName];
    return {
      running: this.running, mood: this.mood, weather: this.weather, bpm: Math.round(this.bpm), key: KEY_NAME,
      section: this.secName || '-', progression: this.chordName, bar: this.barInSec, bars: s ? s.bars : 0, cycle: this.cycle,
    };
  }

  dispose() {
    this.stop();
    try {
      for (const o of this.lfos || []) o.stop();
      this.bassSyn?.dispose();
      this.out?.disconnect();
    } catch (e) { /* ignore */ }
    this.built = false;
  }

  _applyContinuous(tc) {
    const t = this.ctx.currentTime, P = this.P, B = this.bus;
    const set = (param, v) => { param.cancelScheduledValues(t); param.setTargetAtTime(v, t, tc); };
    set(this.tone.frequency, 4500 + 7500 * P.bright);
    set(B.piano.filter.frequency, B.piano.lp * (0.55 + 0.45 * P.bright));
    set(B.pad.filter.frequency, B.pad.lp * (0.6 + 0.4 * P.bright));
    set(B.drums.level.gain, B.drums.base * P.drums);
    set(B.hats.level.gain, B.hats.base * P.drums * P.hats);
    set(B.piano.level.gain, B.piano.base * P.piano);
    set(B.arp.level.gain, B.arp.base * P.arp);
    set(B.pad.level.gain, B.pad.base * P.pad);
    for (const k of ['piano', 'arp', 'pad', 'pluck']) set(B[k].rev.gain, B[k].revBase * (P.rev / 0.28));
  }

  _nextSection() {
    let name;
    if (this.cycle === 0) {
      name = FORM_FIRST[this.formPos++];
      if (this.formPos >= FORM_FIRST.length) { this.formPos = 0; this.cycle = 1; }
    } else {
      name = FORM_LOOP[this.formPos++ % FORM_LOOP.length];
      if (this.formPos % FORM_LOOP.length === 0) this.cycle++;
      if ((this.weather === 'storm' || this.mood === 'night') && (name === 'drop' || name === 'break')) name = 'glide';
    }
    this.secName = name; this.barInSec = 0;
  }
  _peekNext() {
    if (this.cycle === 0) return FORM_FIRST[this.formPos] || FORM_LOOP[0];
    return FORM_LOOP[this.formPos % FORM_LOOP.length];
  }

  _tick() {
    if (!this.running) return;
    const now = this.ctx.currentTime, horizon = now + LOOKAHEAD;
    if (this.nextBar < now - 0.3) this.nextBar = now + 0.05; // long stall: restart the bar grid, no burst
    let guard = 0;
    while (this.nextBar < horizon && guard++ < 4) {
      this.bpm += (this.P.bpm - this.bpm) * 0.35;
      const barDur = 60 / this.bpm * BEATS;
      this._planBar(this.nextBar, barDur);
      this.nextBar += barDur;
    }
    this.q.sort((a, b) => a.t - b.t);
    let i = 0;
    for (; i < this.q.length && this.q[i].t < horizon; i++) {
      const e = this.q[i];
      if (e.t >= now - 0.25) { try { e.fn(Math.max(e.t, now)); } catch (err) { this.errors = (this.errors || 0) + 1; this.lastError = err; /* never break the game */ } }
    }
    if (i) this.q.splice(0, i);
  }

  _at(t, inst, fn) { if (!this.debugMute.has(inst)) this.q.push({ t, fn }); }

  _planBar(t0, barDur) {
    if (!this.secName || this.barInSec >= SECTIONS[this.secName].bars) this._nextSection();
    const S = SECTIONS[this.secName], bi = this.barInSec;
    const step = barDur / STEPS, beat = barDur / BEATS;
    const T = (s) => t0 + s * step + (s % 2 ? SWING * step : 0);
    const P = this.P, night = this.mood === 'night';
    const chord = CH[S.chords[bi]];
    this.chordName = S.chords[bi];
    const building = S.build != null && bi >= S.build;
    const bprog = building ? (bi - S.build) / (S.bars - S.build) : 0;

    // pad: one swell per chord; pumped on every beat when the kick plays
    this._at(t0, 'pad', (t) => this._pad(t, chord.keys.map((m) => m + 12), barDur - 0.04, S.pad));
    const kit = (S.drumBars != null && bi >= S.drumBars) ? DRUMS.none : DRUMS[S.drums] || DRUMS.none;
    const pumpDepth = kit.kick ? (night ? 0.25 : 0.42) : 0;
    if (pumpDepth) for (let b = 0; b < BEATS; b++) this._at(t0 + b * beat, 'pump', (t) => this._pump(t, pumpDepth));

    // arpeggio: a 6-step cell over 16ths (rotates against the bar), filter on a 16-bar cycle + the build
    const pool = [...chord.keys.map((m) => m + 12), ...chord.keys.map((m) => m + 24)];
    const cell = ARP_CELLS[Math.floor(this.barCount / 8) % ARP_CELLS.length];
    const cyc = 0.5 + 0.5 * Math.sin(2 * Math.PI * this.barCount / 16 - Math.PI / 2);
    for (let s = 0; s < STEPS; s++) {
      const gs = this.barCount * STEPS + s;
      const m = pool[cell[gs % cell.length]];
      let open = S.arp + 0.22 * cyc;
      if (building) open = 0.2 + 0.8 * (bprog + s / STEPS / (S.bars - S.build));
      if (S.fadeArp) open *= 1 - 0.6 * (bi + s / STEPS) / S.bars;
      const v = (s % 4 === 0 ? 0.9 : s % 2 ? 0.55 : 0.7) * rnd(0.92, 1.04);
      this._at(T(s), 'arp', (t) => this._arp(t, m, v, Math.min(1, open) * (0.6 + 0.4 * P.bright)));
    }

    // bass
    if (S.bass === 'roll' && !(S.bassBars != null && bi >= S.bassBars)) {
      for (const [s, len, deg, v] of ROLL) {
        const m = chord.bass + (deg === 'O' ? 12 : deg === '5' ? 7 : 0);
        this._at(T(s), 'bass', (t) => this.bassSyn.note(t, mtof(m), len * step * 0.8, {
          vel: v * (night ? 0.8 : 1), peak: 0.6, attack: 0.003, decay: 0.07, sus: 0.6, release: 0.02, cut: 260, cutPeak: 700 + 500 * v, cutDecay: 0.05,
        }));
      }
    } else if (S.bass === 'hold') {
      this._at(T(0), 'bass', (t) => this.bassSyn.note(t, mtof(chord.bass), barDur * 0.94, {
        vel: 0.7, peak: 0.6, attack: 0.08, decay: 0.8, sus: 0.8, release: 0.15, cut: 220, cutPeak: 320, cutDecay: 0.3,
      }));
    }

    // felt piano: melody + a soft left-hand chord on the downbeat
    const mel = S.piano ? S.piano[bi] : null;
    if (mel) for (const n of mel) {
      const dur = n.d * step;
      this._at(T(n.s) + rnd(0, 0.006), 'piano', (t) => this._piano(t, n.m, 0.85 * n.v, dur + step * 2));
      if (S.pluck) this._at(T(n.s), 'pluck', (t) => this._pluck(t, n.m + 12, 0.8 * n.v, dur));
    }
    if (S.piano) chord.keys.forEach((m, k) => this._at(T(0) + 0.012 * k, 'piano', (t) => this._piano(t, m, 0.3, barDur * 0.95)));

    // drums
    if (P.drums > 0.05) {
      const hum = () => rnd(-0.003, 0.003);
      if (kit.kick) for (const [s, v] of lane(kit.kick)) this._at(T(s), 'kick', (t) => this._kick(t, v * (night ? 0.7 : 1)));
      if (kit.clap && !night) for (const [s, v] of lane(kit.clap)) this._at(T(s) + hum(), 'clap', (t) => this._clap(t, v));
      if (kit.hat && P.hats > 0.2) for (const [s, v] of lane(kit.hat)) this._at(T(s) + hum(), 'hat', (t) => this._hat(t, v * rnd(0.85, 1)));
      if (kit.shaker && P.hats > 0.2) for (const [s, v] of lane(kit.shaker)) this._at(T(s) + hum(), 'hat', (t) => this._shaker(t, v * rnd(0.75, 1)));
    }
    // build: riser over the build bars, soft snare roll (quarters -> 8ths -> 16ths), then the release
    if (building) {
      if (bi === S.build) this._at(t0, 'fx', (t) => this._riser(t, barDur * (S.bars - S.build)));
      const div = bprog < 0.25 ? 4 : bprog < 0.5 ? 2 : 1;
      for (let s = 0; s < STEPS; s += div) {
        const v = 0.25 + 0.6 * (bprog + s / STEPS / (S.bars - S.build));
        if (bi === S.bars - 1 && s >= 12) break; // a breath before the drop
        this._at(T(s), 'fx', (t) => this._roll(t, v));
      }
    }
    if (S.impact && bi === 0) this._at(t0, 'fx', (t) => this._impact(t));
    this.barInSec++; this.barCount++;
  }

  // ---------------------------------------------------------------- voices
  _done(src, nodes) { src.onended = () => { for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } } }; }

  _pump(t, depth) {
    for (const g of this.pumps) { g.setTargetAtTime(1 - depth, t, 0.01); g.setTargetAtTime(1, t + 0.05, 0.11); }
  }

  /** Felt piano: soft harmonic wave x2 (unison detune), a fast-darkening filter, double decay, felt thump. */
  _piano(t, m, v, dur) {
    const ctx = this.ctx, f = mtof(m), end = t + Math.max(0.15, dur), stop = end + 1.6;
    const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 0.4;
    const top = Math.min(7000, f * (4 + 5 * v));
    fl.frequency.setValueAtTime(top, t); fl.frequency.setTargetAtTime(Math.max(500, f * 1.8), t + 0.005, 0.35);
    const g = ctx.createGain(), pk = 0.16 * v * (m < 55 ? 0.85 : 1);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(pk, t + 0.007);
    g.gain.setTargetAtTime(pk * 0.45, t + 0.007, 0.18);
    g.gain.setTargetAtTime(0, t + 0.3, 2.6 * Math.pow(261 / f, 0.4));
    g.gain.setTargetAtTime(0, end, 0.28);
    const os = [-1.6, 1.6].map((c) => {
      const o = ctx.createOscillator(); o.setPeriodicWave(this.feltWave); o.frequency.value = f; o.detune.value = c;
      o.connect(fl); o.start(t); o.stop(stop); return o;
    });
    const pn = ctx.createStereoPanner(); pn.pan.value = Math.max(-0.5, Math.min(0.5, (m - 62) / 30));
    fl.connect(g); g.connect(pn); pn.connect(this.bus.piano.in);
    this._done(os[0], [g, fl, pn]);
    // felt thump
    this._noise(t, 0.035, this.bus.piano.in, { type: 'lowpass', f: 420 + f * 0.3, q: 0.7, attack: 0.002, peak: 0.05 * v });
  }

  /** Soft pluck doubling the hook at the drop (saw + square, quick filter). */
  _pluck(t, m, v, dur) {
    const ctx = this.ctx, f = mtof(m), end = t + Math.max(0.1, dur * 0.8), stop = end + 0.8;
    const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 1.5;
    fl.frequency.setValueAtTime(3200, t); fl.frequency.setTargetAtTime(900, t + 0.005, 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.07 * v, t + 0.004);
    g.gain.setTargetAtTime(0.025 * v, t + 0.004, 0.2); g.gain.setTargetAtTime(0, end, 0.1);
    const os = [['sawtooth', -5], ['square', 5]].map(([type, det]) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = det; o.connect(fl); o.start(t); o.stop(stop); return o; });
    fl.connect(g); g.connect(this.bus.pluck.in);
    this._done(os[0], [g, fl]);
  }

  /** Arp: one saw through a resonant lowpass with a short envelope. open 0..1. */
  _arp(t, m, v, open) {
    const ctx = this.ctx, f = mtof(m);
    const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 4.5;
    const top = 500 + 3800 * open * open;
    fl.frequency.setValueAtTime(top, t); fl.frequency.setTargetAtTime(Math.max(300, top * 0.4), t, 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05 * v, t + 0.003);
    g.gain.setTargetAtTime(0, t + 0.004, 0.07);
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
    o.connect(fl); fl.connect(g); g.connect(this.bus.arp.in);
    o.start(t); o.stop(t + 0.6);
    this._done(o, [g, fl]);
  }

  _pad(t, notes, dur, vel) {
    const ctx = this.ctx, lvl = 0.026 * vel, end = t + dur, stop = end + 2.4;
    for (const m of notes) {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(lvl, t + 0.5); g.gain.setTargetAtTime(0, end, 0.35);
      const os = [-1, 1].map((s) => { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m); o.detune.value = s * rnd(6, 10); o.connect(g); o.start(t); o.stop(stop); return o; });
      g.connect(this.bus.pad.in);
      this._done(os[0], [g]);
    }
  }

  _kick(t, v) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(100, t); o.frequency.exponentialRampToValueAtTime(46, t + 0.07);
    const g = ctx.createGain();
    g.gain.setValueCurveAtTime(sCurve(0.95 * v), t, 0.006); // raised-cosine onset: punch without a corner
    g.gain.setTargetAtTime(0.6 * v, t + 0.0062, 0.07);
    g.gain.exponentialRampToValueAtTime(MIN, t + 0.32);
    o.connect(g); g.connect(this.bus.drums.in);
    o.start(t); o.stop(t + 0.34);
    this._done(o, [g]);
    this._noise(t, 0.016, this.bus.drums.in, { type: 'lowpass', f: 1600, q: 0.5, attack: 0.003, peak: 0.035 * v });
  }

  _noise(t, dur, dest, { type = 'bandpass', f = 2000, f2, q = 0.7, lp, attack = 0.003, peak }) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.Q.value = q;
    fl.frequency.setValueAtTime(f, t); if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
    let last = fl;
    if (lp) { const l = ctx.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = lp; fl.connect(l); last = l; }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(MIN, t + dur);
    s.connect(fl); last.connect(g); g.connect(dest);
    s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.01);
    this._done(s, [g, fl, last]);
  }

  _clap(t, v) {
    for (const [dt, a] of [[0, 0.6], [0.009, 0.75], [0.019, 1]]) this._noise(t + dt, dt === 0.019 ? 0.2 : 0.02, this.bus.drums.in, { f: 1500, q: 0.9, lp: 6000, attack: 0.001, peak: 0.5 * v * a });
  }
  _hat(t, v) { this._noise(t, 0.09, this.bus.hats.in, { type: 'highpass', f: 5600, q: 0.6, lp: 8500, attack: 0.002, peak: 0.07 * v }); }
  _shaker(t, v) { this._noise(t, 0.06, this.bus.hats.in, { f: 5600, q: 1.1, lp: 9000, attack: 0.01, peak: 0.05 * v }); }
  _roll(t, v) { this._noise(t, 0.12, this.bus.fx.in, { f: 1700, q: 0.7, lp: 5000, attack: 0.002, peak: 0.16 * v }); }

  _riser(t, len) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = 'bandpass'; fl.Q.value = 1.6;
    fl.frequency.setValueAtTime(350, t); fl.frequency.exponentialRampToValueAtTime(3800, t + len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.09, t + len * 0.98); g.gain.linearRampToValueAtTime(0, t + len + 0.03);
    s.connect(fl); fl.connect(g); g.connect(this.bus.fx.in);
    s.start(t); s.stop(t + len + 0.05);
    this._done(s, [g, fl]);
  }

  _impact(t) {
    const ctx = this.ctx, o = ctx.createOscillator();
    o.frequency.setValueAtTime(62, t); o.frequency.exponentialRampToValueAtTime(38, t + 1.2);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(MIN, t + 1.5);
    o.connect(g); g.connect(this.bus.drums.in); o.start(t); o.stop(t + 1.55);
    this._done(o, [g]);
    this._noise(t, 1.4, this.bus.fx.in, { f: 900, f2: 300, q: 0.6, lp: 4000, attack: 0.005, peak: 0.08 });
  }
}

// Stings in C minor, cut from the hook. Return length (s).
const STINGS = {
  star(t) { // the climb G-D-Eb, then on up to G5 over Abmaj9 (the bright side of the key)
    const s = 60 / this.P.bpm / 4;
    [['G4', 0], ['D5', 2], ['Eb5', 4], ['G5', 6]].forEach(([n, at], i) => this._piano(t + at * s, midi(n), 0.9, i === 3 ? 1.8 : 2 * s + 0.3));
    CH.Abmaj9.keys.forEach((m) => this._piano(t + 6 * s, m, 0.4, 1.8));
    this._pad(t, CH.Abmaj9.keys.map((m) => m + 12), 2, 1);
    return 2.4;
  },
  mission(t) {
    const s = 60 / this.P.bpm / 4;
    this._piano(t, midi('D5'), 0.85, 2 * s); this._piano(t + 2 * s, midi('Eb5'), 0.95, 1.2);
    this._pluck(t + 2 * s, midi('Eb6'), 0.6, 0.5);
    return 1.5;
  },
  report(t) { // Abmaj9 -> Bb6/9 -> Cm9, the head in long notes on top
    const b = 60 / this.P.bpm;
    ['Abmaj9', 'Bb6/9', 'Cm9'].forEach((c, i) => CH[c].keys.forEach((m, k) => this._piano(t + i * b * 2 + k * 0.015, m, 0.45, i === 2 ? 3 : b * 2)));
    [['G4', 0], ['D5', 1], ['Eb5', 2]].forEach(([n, i]) => this._piano(t + i * b * 2, midi(n), 0.75, i === 2 ? 3 : b * 2));
    this._pad(t, CH.Cm9.keys.map((m) => m + 12), b * 6, 0.8);
    return 6.5;
  },
};

export default MusicGenerator;
