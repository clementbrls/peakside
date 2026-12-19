// Peakside: shared engine for the synthwave / chillwave score tracks (src/audio/tracks/*.js).
// Each track module is pure data (harmony, tunes, sections, form, kits, stings) and exports
// a MusicGenerator with the same public API as the playlist manager in src/audio/music.js:
//   const m = new MusicGenerator(ctx, destinationNode);
//   m.start(); m.stop(); m.setMood('morning'|'day'|'evening'|'night'); m.setWeather(w);
//   m.sting('star'|'mission'|'report') -> bool; m.info(); m.dispose();
//
// Instruments (all synthesized, Web Audio only): polysynth pad (2 detuned saws per note, per-chord filter
// envelope, Juno-style stereo chorus, light side-chain pump), pulse-wave arpeggio through a dotted-8th
// ping-pong echo, a mono "singing" lead (saw + pulse, portamento between joined notes, delayed vibrato,
// scoops into long notes, chorus + echo), an FM bell / e-piano for counter-lines, a mono 8th-note bass,
// an 80s drum machine (punchy kick, gated snare, clap, closed/open hats, shaker, rim, Simmons-style tom
// fills, soft crash, reverse swell into new sections, riser + roll for builds).

import { isLiteAudio } from '../profile.js';
const MIN = 1e-4;
const LOOKAHEAD = 1.2; // s scheduled ahead of ctx.currentTime: survives main-thread stalls (render, throttled timers)
const TICK_MS = 50;
export const BEATS = 4, STEPS = 16;

export const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rnd = (a, b) => a + Math.random() * (b - a);
const sCurve = (pk, n = 32) => Float32Array.from({ length: n }, (_, i) => pk * 0.5 * (1 - Math.cos(Math.PI * i / (n - 1))));
const NOTE_IDX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function midi(s) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(s);
  if (!m) throw new Error('bad note ' + s);
  return 12 * (+m[3] + 1) + NOTE_IDX[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}
// Melody notation: "A4:2 D5:2 F#5:6 r:2 | ..." (16 steps per bar). '~' = tie into next (legato),
// '!' = accent, "'" = soft.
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
export const rest = (n) => Array.from({ length: n }, () => []);
/** { name: ['D2', 'F#3', 'A3', ...] } -> { name: { bass, keys } } (first note = bass) */
export function chords(defs) {
  const out = {};
  for (const [k, [b, ...ks]] of Object.entries(defs)) out[k] = { name: k, bass: midi(b), keys: ks.map(midi) };
  return out;
}
const VEL = { X: 1, x: 0.78, o: 0.55, '-': 0.32 };
const lane = (s) => [...(s || '').replace(/\s/g, '')].map((c, i) => [i, VEL[c] || 0]).filter(([, v]) => v > 0);

// arpeggio orders: indices into the 8-note pool (chord tones over two octaves, ascending)
export const ARPS = {
  up: [0, 1, 2, 3, 4, 5, 6, 7],
  updown: [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1],
  cascade: [7, 5, 6, 4, 5, 3, 4, 2],
  skip: [0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7],
  bounce: [0, 4, 1, 5, 2, 6, 3, 7],
  pendulum: [3, 4, 2, 5, 1, 6, 0, 7, 1, 6, 2, 5],
  low: [0, 2, 1, 3, 0, 3, 2, 1],
};
// bass: [step, len (16ths), degree (R root, O octave, 5 fifth, b7), velocity]
export const BASS = {
  drive: [[0, 2, 'R', 1], [2, 2, 'R', 0.7], [4, 2, 'R', 0.9], [6, 2, 'R', 0.7], [8, 2, 'R', 1], [10, 2, 'R', 0.7], [12, 2, 'R', 0.9], [14, 2, 'R', 0.72]],
  octave: [[0, 2, 'R', 1], [2, 2, 'O', 0.7], [4, 2, 'R', 0.9], [6, 2, 'O', 0.7], [8, 2, 'R', 1], [10, 2, 'O', 0.7], [12, 2, 'R', 0.9], [14, 2, 'O', 0.72]],
  pulse: [[0, 2, 'R', 1], [2, 2, 'R', 0.68], [4, 2, 'R', 0.85], [6, 2, 'O', 0.7], [8, 2, 'R', 0.95], [10, 2, 'R', 0.68], [12, 2, '5', 0.8], [14, 2, 'O', 0.7]],
  gallop: [[0, 2, 'R', 1], [2, 1, 'R', 0.7], [3, 1, 'R', 0.75], [4, 2, 'R', 0.9], [6, 1, 'O', 0.65], [7, 1, 'R', 0.75],
    [8, 2, 'R', 1], [10, 1, 'R', 0.7], [11, 1, 'R', 0.75], [12, 2, 'R', 0.9], [14, 1, 'O', 0.65], [15, 1, 'R', 0.75]],
  night: [[0, 6, 'R', 0.9], [6, 2, 'R', 0.6], [8, 4, 'R', 0.8], [12, 2, '5', 0.62], [14, 2, 'O', 0.58]],
  half: [[0, 8, 'R', 0.85], [8, 8, 'R', 0.72]],
  long: 'long',
};
const DEFAULT_MOODS = {
  morning: { dbpm: -1, bright: 0.85, drums: 0.8, hats: 0.75, lead: 1, arp: 0.95, pad: 1, rev: 0.31 },
  day: { dbpm: 0, bright: 1, drums: 1, hats: 1, lead: 1, arp: 1, pad: 1, rev: 0.28 },
  evening: { dbpm: -1, bright: 0.86, drums: 0.9, hats: 0.8, lead: 1, arp: 1, pad: 1.08, rev: 0.33 },
  night: { dbpm: -3, bright: 0.66, drums: 0.6, hats: 0.45, lead: 0.9, arp: 0.85, pad: 1.12, rev: 0.4 },
};
const WEATHERS = {
  sunny: { bright: 0, drums: 1, rev: 0 },
  cloudy: { bright: -0.06, drums: 0.92, rev: 0.03 },
  snow: { bright: -0.12, drums: 0.78, rev: 0.1 },
  storm: { bright: -0.22, drums: 0.65, rev: 0.06 },
};
export function normWeather(w) {
  const s = String(w || 'sunny').toLowerCase();
  return /storm|blizzard|temp/.test(s) ? 'storm' : /snow|neige/.test(s) ? 'snow' : /cloud|nuag|fog|brouil/.test(s) ? 'cloudy' : 'sunny';
}
export const INSTRUMENTS = ['pad', 'arp', 'lead', 'bell', 'bass', 'kick', 'snare', 'hat', 'perc', 'fx'];

// ------------------------------------------------------------------ generated buffers / waves
function makeIR(ctx, secs, decay) {
  if (isLiteAudio()) secs *= 0.6; // cheaper convolution on phones; the tail fades over the shorter length
  const sr = ctx.sampleRate, len = Math.floor(secs * sr), pre = Math.floor(0.025 * sr);
  const buf = ctx.createBuffer(2, len, sr);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c); let lp = 0, lp2 = 0;
    for (let i = pre; i < len; i++) {
      const p = (i - pre) / (len - pre);
      const k = 0.5 * Math.pow(1 - p, 1.4) + 0.04;
      lp += ((Math.random() * 2 - 1) - lp) * k; lp2 += (lp - lp2) * Math.min(1, k * 1.6);
      const fade = Math.min(1, (i - pre) / (0.01 * sr));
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
/** Band-limited pulse wave of the given duty cycle (Juno-style). */
function pulseWave(ctx, duty, n = 40) {
  const re = new Float32Array(n + 1), im = new Float32Array(n + 1);
  for (let k = 1; k <= n; k++) {
    const roll = 1 / (1 + Math.pow(k / 24, 2)); // gentle top roll-off: bright but not fizzy
    re[k] = Math.sin(2 * Math.PI * k * duty) / (Math.PI * k) * roll;
    im[k] = (1 - Math.cos(2 * Math.PI * k * duty)) / (Math.PI * k) * roll;
  }
  return ctx.createPeriodicWave(re, im);
}

class Mono {
  constructor(ctx, dest, oscDefs, { q = 1, q2 = 0.7 } = {}) {
    this.ctx = ctx;
    this.f1 = ctx.createBiquadFilter(); this.f1.type = 'lowpass'; this.f1.Q.value = q; this.f1.frequency.value = 800;
    this.f2 = ctx.createBiquadFilter(); this.f2.type = 'lowpass'; this.f2.Q.value = q2; this.f2.frequency.value = 800;
    this.amp = ctx.createGain(); this.amp.gain.value = 0;
    this.f1.connect(this.f2); this.f2.connect(this.amp); this.amp.connect(dest);
    this.oscs = oscDefs.map(({ type, wave, mult = 1, detune = 0, gain = 1 }) => {
      const o = ctx.createOscillator(); if (wave) o.setPeriodicWave(wave); else o.type = type;
      o.frequency.value = 110 * mult; o.detune.value = detune;
      const g = ctx.createGain(); g.gain.value = gain; o.connect(g); g.connect(this.f1);
      return { o, mult };
    });
    for (const { o } of this.oscs) o.start(ctx.currentTime);
  }
  note(t, f, dur, o) {
    const a = this.amp.gain, fr = this.f1.frequency, fr2 = this.f2.frequency;
    for (const p of [a, fr, fr2]) p.cancelScheduledValues(t);
    for (const { o: osc, mult } of this.oscs) { osc.frequency.cancelScheduledValues(t); osc.frequency.setValueAtTime(f * mult, t); }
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

/** Mono lead with portamento between joined notes, scoops into long notes and delayed vibrato. */
class Lead {
  constructor(ctx, dest, waves, { q = 1.1, vibRate = 5.3 } = {}) {
    this.ctx = ctx;
    this.f = ctx.createBiquadFilter(); this.f.type = 'lowpass'; this.f.Q.value = q; this.f.frequency.value = 2000;
    this.amp = ctx.createGain(); this.amp.gain.value = 0;
    this.f.connect(this.amp); this.amp.connect(dest);
    this.lfo = ctx.createOscillator(); this.lfo.frequency.value = vibRate;
    this.vib = ctx.createGain(); this.vib.gain.value = 0; this.lfo.connect(this.vib);
    this.oscs = waves.map(({ type, wave, mult = 1, detune = 0, gain = 1 }) => {
      const o = ctx.createOscillator(); if (wave) o.setPeriodicWave(wave); else o.type = type;
      o.frequency.value = 440 * mult; o.detune.value = detune;
      const g = ctx.createGain(); g.gain.value = gain; o.connect(g); g.connect(this.f);
      this.vib.connect(o.detune);
      return { o, mult };
    });
    for (const { o } of this.oscs) o.start(ctx.currentTime);
    this.lfo.start(ctx.currentTime);
    this.lastEnd = -1; this.lastF = 440;
  }
  note(t, f, dur, o) {
    const a = this.amp.gain, fr = this.f.frequency, vb = this.vib.gain;
    const joined = t - this.lastEnd < 0.035 && Math.abs(Math.log2(f / this.lastF)) < 0.75;
    for (const p of [a, fr, vb]) p.cancelScheduledValues(t);
    for (const { o: osc, mult } of this.oscs) {
      const fq = osc.frequency; fq.cancelScheduledValues(t);
      if (joined) { fq.setValueAtTime(this.lastF * mult, t); fq.setTargetAtTime(f * mult, t, o.porta ?? 0.03); }
      else if (dur > 0.3 && o.scoop) { fq.setValueAtTime(f * mult * Math.pow(2, -o.scoop / 1200), t); fq.setTargetAtTime(f * mult, t, 0.04); }
      else fq.setValueAtTime(f * mult, t);
    }
    const pk = o.peak * o.vel, sus = o.sus ?? 0.78;
    if (joined && !o.retrig) a.setTargetAtTime(pk * sus, t, 0.03);
    else { a.setTargetAtTime(pk, t, o.attack ?? 0.008); a.setTargetAtTime(pk * sus, t + 0.04, o.decay ?? 0.3); }
    const cut = o.cut + f * (o.track ?? 1.2);
    fr.setTargetAtTime(cut * (o.env ?? 1.6), t, 0.006); fr.setTargetAtTime(cut, t + 0.02, 0.18);
    if (o.vib && dur > 0.32) { vb.setTargetAtTime(0, t, 0.02); vb.setTargetAtTime(o.vib, t + (o.vibDelay ?? 0.22), 0.18); } else vb.setTargetAtTime(0, t, 0.03);
    a.setTargetAtTime(0, t + dur, o.release ?? 0.09);
    this.lastEnd = t + dur; this.lastF = f;
  }
  silence(t) { const a = this.amp.gain; a.cancelScheduledValues(t); a.setTargetAtTime(0, t, 0.05); }
  dispose() { try { for (const { o } of this.oscs) o.stop(); this.lfo.stop(); this.amp.disconnect(); } catch (e) { /* ignore */ } }
}

// ================================================================== engine
export class SynthwaveEngine {
  constructor(ctx, destination, def) {
    this.ctx = ctx;
    this.def = def;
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
    const m = { ...DEFAULT_MOODS[this.mood], ...(this.def.moods?.[this.mood] || {}) }, w = WEATHERS[this.weather];
    return { ...m, bpm: this.def.bpm + m.dbpm, bright: Math.max(0.35, m.bright + w.bright), drums: m.drums * w.drums, rev: m.rev + w.rev };
  }

  _build() {
    if (this.built) return;
    const ctx = this.ctx, D = this.def;
    this.out = ctx.createGain(); this.out.gain.value = 0; this.out.connect(this.dest);
    this.duck = ctx.createGain(); this.duck.connect(this.out);
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -18; this.comp.knee.value = 12; this.comp.ratio.value = 2.2;
    this.comp.attack.value = 0.02; this.comp.release.value = 0.22;
    this.comp.connect(this.duck);
    this.tone = ctx.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = 13000; this.tone.Q.value = 0.5;
    this.tone.connect(this.comp);
    this.dcb = ctx.createBiquadFilter(); this.dcb.type = 'highpass'; this.dcb.frequency.value = 18; this.dcb.Q.value = 0.5;
    this.dcb.connect(this.tone);
    this.sat = ctx.createWaveShaper(); this.sat.curve = satCurve(1.3); this.sat.oversample = isLiteAudio() ? 'none' : '2x';
    this.sat.connect(this.dcb);
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 30; this.hp.Q.value = 0.6;
    this.hp.connect(this.sat);
    this.mix = ctx.createGain(); this.mix.gain.value = 0.9; this.mix.connect(this.hp);
    // section sweep (intro filter openings, outro closings): melodic buses only
    this.sweep = ctx.createBiquadFilter(); this.sweep.type = 'lowpass'; this.sweep.frequency.value = 20000; this.sweep.Q.value = 0.8;
    this.sweep.connect(this.mix);

    this.verb = ctx.createConvolver(); this.verb.buffer = makeIR(ctx, D.verbSecs ?? 3.4, D.verbDecay ?? 1.5);
    this.revIn = ctx.createGain();
    const revHP = ctx.createBiquadFilter(); revHP.type = 'highpass'; revHP.frequency.value = 280;
    const revLP = ctx.createBiquadFilter(); revLP.type = 'lowpass'; revLP.frequency.value = 7000;
    this.revOut = ctx.createGain(); this.revOut.gain.value = 0.9;
    this.revIn.connect(revHP); revHP.connect(revLP); revLP.connect(this.verb); this.verb.connect(this.revOut); this.revOut.connect(this.mix);

    const beat = 60 / this.P.bpm;
    this.delIn = ctx.createGain();
    this.dL = ctx.createDelay(2); this.dR = ctx.createDelay(2);
    this.dL.delayTime.value = beat * (D.delayBeats ?? 0.75); this.dR.delayTime.value = beat * (D.delayBeats ?? 0.75);
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 3200;
    const dhp = ctx.createBiquadFilter(); dhp.type = 'highpass'; dhp.frequency.value = 320;
    const fb = ctx.createGain(); fb.gain.value = D.delayFb ?? 0.38;
    const pL = ctx.createStereoPanner(); pL.pan.value = -0.8;
    const pR = ctx.createStereoPanner(); pR.pan.value = 0.8;
    const delOut = ctx.createGain(); delOut.gain.value = 0.5;
    this.delIn.connect(this.dL); this.dL.connect(dlp); dlp.connect(dhp); dhp.connect(pL); pL.connect(delOut);
    dhp.connect(this.dR); this.dR.connect(pR); pR.connect(delOut); this.dR.connect(fb); fb.connect(this.dL);
    delOut.connect(this.mix); delOut.connect(this.revIn);

    this.lfos = []; this.pumps = [];
    const bus = ({ lp = 18000, level = 1, pan = 0, rev = 0, del = 0, chorus = false, pump = 0, sweep = false }) => {
      const inp = ctx.createGain();
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; f.Q.value = 0.5;
      const lvl = ctx.createGain(); lvl.gain.value = level;
      const pn = ctx.createStereoPanner(); pn.pan.value = pan;
      inp.connect(f);
      let head = f;
      if (pump) { const pg = ctx.createGain(); f.connect(pg); head = pg; this.pumps.push([pg.gain, pump]); }
      if (chorus) { // Juno-style: dry centre + two modulated taps panned apart, LFOs in opposite phase
        head.connect(lvl);
        for (const [ms, rate, side] of [[7, 0.5, -0.95], [9.5, 0.41, 0.95]]) {
          const d = ctx.createDelay(0.1); d.delayTime.value = ms / 1000;
          const lfo = ctx.createOscillator(); lfo.frequency.value = rate;
          const depth = ctx.createGain(); depth.gain.value = 0.0021 * (side < 0 ? 1 : -1);
          lfo.connect(depth); depth.connect(d.delayTime); lfo.start();
          const g = ctx.createGain(); g.gain.value = 0.8;
          const sp = ctx.createStereoPanner(); sp.pan.value = side;
          head.connect(d); d.connect(g); g.connect(sp); sp.connect(lvl);
          this.lfos.push(lfo);
        }
      } else head.connect(lvl);
      lvl.connect(pn); pn.connect(sweep ? this.sweep : this.mix);
      const rs = ctx.createGain(); rs.gain.value = rev; lvl.connect(rs); rs.connect(this.revIn);
      const ds = ctx.createGain(); ds.gain.value = del; lvl.connect(ds); ds.connect(this.delIn);
      return { in: inp, filter: f, level: lvl, base: level, rev: rs, revBase: rev, lp };
    };
    const L = { pad: 1.6, arp: 2.2, lead: 1.05, bell: 1.25, bass: 0.75, drums: 0.9, snare: 1.35, hats: 4, fx: 1, sting: 1.8, ...(D.levels || {}) };
    this.bus = {
      pad: bus({ lp: 9000, level: L.pad, rev: 0.36, chorus: true, pump: 1, sweep: true }),
      arp: bus({ lp: 9000, level: L.arp, pan: -0.2, rev: 0.16, del: D.arpDelay ?? 0.42, pump: 0.45, sweep: true }),
      lead: bus({ lp: 8000, level: L.lead, rev: 0.26, del: D.leadDelay ?? 0.22, chorus: true, sweep: true }),
      bell: bus({ lp: 8000, level: L.bell, pan: 0.16, rev: 0.4, del: 0.32, sweep: true }),
      bass: bus({ lp: 2400, level: L.bass, pump: 0.25 }),
      drums: bus({ lp: 12000, level: L.drums, rev: 0.05 }),
      snare: bus({ lp: 9000, level: L.snare, rev: 0.2 }),
      hats: bus({ lp: 9000, level: L.hats, pan: 0.18, rev: 0.05 }),
      fx: bus({ lp: 10000, level: L.fx, rev: 0.4 }),
      sting: bus({ lp: 8000, level: L.sting, rev: 0.4, del: 0.25 }),
    };
    this.bassSyn = new Mono(ctx, this.bus.bass.in, D.bassOscs || [
      { type: 'sawtooth', gain: 0.55 }, { type: 'square', detune: -4, gain: 0.35 }, { type: 'sine', mult: 0.5, gain: 0.35 }], { q: 1.6, q2: 0.6 });
    this.pulse = pulseWave(ctx, 0.28);
    this.pulse50 = pulseWave(ctx, 0.5);
    const lw = (D.lead?.waves || [['sawtooth', -6, 0.7], ['pulse', 6, 0.55]]).map(([type, detune, gain, mult]) =>
      ({ type: type === 'pulse' ? undefined : type, wave: type === 'pulse' ? this.pulse : undefined, detune, gain, mult }));
    this.leadSyn = new Lead(ctx, this.bus.lead.in, lw, { q: D.lead?.q ?? 1.1, vibRate: D.lead?.vibRate ?? 5.3 });
    this.leadLo = new Lead(ctx, this.bus.lead.in, lw, { q: D.lead?.q ?? 1.1, vibRate: (D.lead?.vibRate ?? 5.3) * 0.93 });

    const nl = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, nl, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nl; i++) nd[i] = Math.random() * 2 - 1;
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
    this.out.gain.linearRampToValueAtTime(this.def.outLevel, t + 1.5);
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
    this.bassSyn.silence(t + 1.25); this.leadSyn.silence(t + 1.25); this.leadLo.silence(t + 1.25);
  }

  setMood(mood) {
    if (!DEFAULT_MOODS[mood] || mood === this.mood) return;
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
    const fn = STINGS[name];
    if (!this.running || !this.built || !fn || !this.def.stings?.[name]) return false;
    const now = this.ctx.currentTime;
    if (now - this.lastSting < 1) return true;
    this.lastSting = now;
    const t = now + 0.05;
    const len = fn.call(this, t, this.def.stings[name]);
    const d = this.duck.gain;
    d.cancelScheduledValues(t);
    d.setTargetAtTime(name === 'report' ? 0.5 : 0.45, t, 0.06);
    d.setTargetAtTime(1, t + len, 0.8);
    return true;
  }

  info() {
    const s = this.def.sections[this.secName];
    return {
      title: this.def.title, running: this.running, mood: this.mood, weather: this.weather, bpm: Math.round(this.bpm), key: this.def.key,
      section: this.secName || '-', progression: this.chordName, bar: this.barInSec, bars: s ? s.bars : 0, cycle: this.cycle,
    };
  }

  dispose() {
    this.stop();
    try {
      for (const o of this.lfos || []) o.stop();
      this.bassSyn?.dispose(); this.leadSyn?.dispose(); this.leadLo?.dispose();
      this.out?.disconnect();
    } catch (e) { /* ignore */ }
    this.built = false;
  }

  _applyContinuous(tc) {
    const t = this.ctx.currentTime, P = this.P, B = this.bus;
    const set = (param, v) => { param.cancelScheduledValues(t); param.setTargetAtTime(v, t, tc); };
    set(this.tone.frequency, 6000 + 6000 * P.bright);
    set(B.lead.filter.frequency, B.lead.lp * (0.55 + 0.45 * P.bright));
    set(B.arp.filter.frequency, B.arp.lp * (0.5 + 0.5 * P.bright));
    set(B.hats.filter.frequency, B.hats.lp * (0.7 + 0.3 * P.bright));
    set(B.drums.level.gain, B.drums.base * P.drums);
    set(B.snare.level.gain, B.snare.base * P.drums);
    set(B.hats.level.gain, B.hats.base * P.drums * P.hats);
    set(B.lead.level.gain, B.lead.base * P.lead);
    set(B.bell.level.gain, B.bell.base * P.lead);
    set(B.arp.level.gain, B.arp.base * P.arp);
    set(B.pad.level.gain, B.pad.base * P.pad);
    for (const k of ['pad', 'arp', 'lead', 'bell']) set(B[k].rev.gain, B[k].revBase * (P.rev / 0.28));
  }

  _nextSection() {
    const D = this.def; let name;
    if (this.cycle === 0) {
      name = D.form[this.formPos++];
      if (this.formPos >= D.form.length) { this.formPos = 0; this.cycle = 1; }
    } else {
      name = D.loop[this.formPos++ % D.loop.length];
      if (this.formPos % D.loop.length === 0) this.cycle++;
      if ((this.weather === 'storm' || this.mood === 'night') && D.sections[name].loud && D.calm) name = D.calm;
    }
    this.secName = name; this.barInSec = 0;
  }
  _peekNext() {
    const D = this.def;
    if (this.cycle === 0) return D.form[this.formPos] || D.loop[0];
    return D.loop[this.formPos % D.loop.length];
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

  _kit(S, bi) {
    if (!S.drums || (S.drumsFrom != null && bi < S.drumsFrom) || (S.drumsTo != null && bi >= S.drumsTo)) return null;
    const k = this.def.kits[S.drums];
    return Array.isArray(k) ? k[bi % k.length] : k;
  }

  _planBar(t0, barDur) {
    if (!this.secName || this.barInSec >= this.def.sections[this.secName].bars) this._nextSection();
    const D = this.def, S = D.sections[this.secName], bi = this.barInSec;
    const step = barDur / STEPS, beat = barDur / BEATS;
    const T = (s) => t0 + s * step;
    const P = this.P, night = this.mood === 'night';
    const entry = S.chords[bi % S.chords.length];
    const halves = Array.isArray(entry) ? [[0, entry[0], 8], [8, entry[1], 8]] : [[0, entry, 16]];
    const chordAt = (s) => D.chords[(s >= 8 && halves[1]) ? halves[1][1] : halves[0][1]];
    this.chordName = halves.map((h) => h[1]).join(' ');
    const lerp = (r, x) => (Array.isArray(r) ? r[0] + (r[1] - r[0]) * x : r ?? 0);
    const building = S.build != null && bi >= S.build;
    const bprog = building ? (bi - S.build) / (S.bars - S.build) : 0;
    const last = bi === S.bars - 1;
    const tr = S.transpose || 0; // section key change (semitones), e.g. a lifted last chorus

    if (bi === 0) { const dur = barDur * S.bars; this._at(t0, 'pump', (t) => this._sweep(t, S.lp, dur)); }

    // pad
    if (S.pad) for (const [s0, name, len] of halves) {
      const c = D.chords[name];
      this._at(T(s0), 'pad', (t) => this._pad(t, c.keys.map((m) => m + tr + (D.padShift ?? 12)), len * step - 0.03, S.pad));
    }
    const kit = this._kit(S, bi);
    if (S.pump && kit?.kick) for (let b = 0; b < BEATS; b++) this._at(t0 + b * beat, 'pump', (t) => this._pump(t, S.pump * (night ? 0.6 : 1)));

    // arpeggio
    const A = S.arp;
    if (A && !(A.from != null && bi < A.from)) {
      const inc = 16 / (A.rate || 16);
      const pat = ARPS[A.pat] || ARPS.up;
      const shift = A.shift ?? D.arpShift ?? 12;
      for (let s = 0; s < STEPS; s += inc) {
        const c = chordAt(s);
        const pool = [...c.keys.map((m) => m + tr + shift), ...c.keys.map((m) => m + tr + shift + 12)].sort((a, b) => a - b);
        const gi = Math.floor((this.barCount * STEPS + s) / inc);
        const m = pool[pat[gi % pat.length]];
        let open = lerp(A.open, (bi + s / STEPS) / S.bars);
        if (building) open = Math.max(open, 0.3 + 0.7 * (bprog + s / STEPS / (S.bars - S.build)));
        const v = (s % 4 === 0 ? 1 : s % 2 ? 0.62 : 0.8) * rnd(0.92, 1.04) * (A.lvl ?? 1);
        const len = (A.len ?? D.arpLen ?? 0.08) * (inc > 1 ? 1.7 : 1);
        this._at(T(s), 'arp', (t) => this._arp(t, m, v, Math.min(1, open) * (0.62 + 0.38 * P.bright), len));
      }
    }

    // bass
    if (S.bass && !(S.bassFrom != null && bi < S.bassFrom) && !(S.bassTo != null && bi >= S.bassTo)) {
      const pat = BASS[S.bass] === 'long' ? halves.map(([s0, , len]) => [s0, len, 'R', 0.85]) : BASS[S.bass];
      for (const [s, len, deg, v] of pat) {
        const c = chordAt(s);
        const m = c.bass + tr + (deg === 'O' ? 12 : deg === '5' ? 7 : deg === 'b7' ? 10 : 0);
        const long = len >= 6;
        const bb = D.bassBright ?? 1;
        this._at(T(s), 'bass', (t) => this.bassSyn.note(t, mtof(m), len * step * (long ? 0.95 : 0.8), {
          vel: v * (night ? 0.88 : 1), peak: 0.5, attack: long ? 0.015 : 0.003, decay: long ? 0.5 : 0.09, sus: long ? 0.72 : 0.62, release: long ? 0.1 : 0.03,
          cut: (long ? 190 : 230) * bb, cutPeak: (long ? 420 : 480 + 650 * v) * bb * (0.72 + 0.28 * P.bright), cutDecay: long ? 0.3 : 0.07,
        }));
      }
    }

    // lead + octave double
    const mel = S.lead ? S.lead[bi] : null;
    if (mel) for (const n of mel) {
      const dur = n.d * step * (n.legato ? 1.04 : 0.9);
      const m = n.m + tr + (S.leadShift || 0);
      this._at(T(n.s) + rnd(0, 0.005), 'lead', (t) => this.leadSyn.note(t, mtof(m), dur, { ...D.lead, vel: n.v }));
      if (S.double) this._at(T(n.s), 'lead', (t) => this.leadLo.note(t, mtof(m + S.double), dur, { ...D.lead, vel: n.v * (S.doubleLvl ?? 0.5), scoop: 0 }));
    }
    const cm = S.counter ? S.counter[bi] : null;
    if (cm) for (const n of cm) this._at(T(n.s), 'bell', (t) => this._bell(t, n.m + tr + (S.counterShift || 0), 0.8 * n.v, n.d * step));

    // drums
    if (kit && P.drums > 0.05) {
      const fill = S.fill && last ? S.fill : null;
      const fillFrom = fill === 'toms' ? 8 : fill ? 12 : 16;
      const hum = () => rnd(-0.002, 0.002);
      const gate = Math.min(0.3, beat * 0.5) * (D.gate ?? 1);
      for (const [s, v] of lane(kit.kick)) this._at(T(s), 'kick', (t) => this._kick(t, v * (night ? 0.8 : 1)));
      for (const [s, v] of lane(kit.snare)) if (s < fillFrom) this._at(T(s), 'snare', (t) => this._snare(t, v, gate));
      for (const [s, v] of lane(kit.clap)) if (s < fillFrom) this._at(T(s) + hum(), 'perc', (t) => this._clap(t, v));
      for (const [s, v] of lane(kit.rim)) if (s < fillFrom) this._at(T(s) + hum(), 'perc', (t) => this._rim(t, v));
      if (P.hats > 0.2) {
        for (const [s, v] of lane(kit.hat)) if (s < fillFrom) this._at(T(s) + hum(), 'hat', (t) => this._hat(t, v * rnd(0.85, 1), false));
        for (const [s, v] of lane(kit.ohat)) if (s < fillFrom) this._at(T(s) + hum(), 'hat', (t) => this._hat(t, v * rnd(0.85, 1), true));
        for (const [s, v] of lane(kit.shaker)) this._at(T(s) + hum(), 'hat', (t) => this._shaker(t, v * rnd(0.75, 1)));
      }
      if (fill === 'toms') {
        const tb = D.tomBase ?? 190;
        for (const [s, v, k] of [[8, 0.85, 0], [10, 0.75, 0], [12, 0.85, 1], [13, 0.7, 1], [14, 0.9, 2], [15, 0.8, 3]])
          this._at(T(s), 'perc', (t) => this._tom(t, tb * [1.5, 1.2, 0.95, 0.75][k], v));
      } else if (fill === 'snare') {
        for (let s = 12; s < 16; s++) this._at(T(s), 'snare', (t) => this._snare(t, 0.4 + 0.15 * (s - 12), gate * 0.5));
      }
    }
    if (S.crash && bi === 0 && P.drums > 0.05) this._at(t0, 'fx', (t) => this._crash(t, 0.9));
    if (last && !building) { const nx = D.sections[this._peekNext()]; if (nx?.crash) this._at(T(8), 'fx', (t) => this._swell(t, 8 * step)); }
    if (building) {
      if (bi === S.build) this._at(t0, 'fx', (t) => this._riser(t, barDur * (S.bars - S.build)));
      const div = bprog < 0.25 ? 4 : bprog < 0.5 ? 2 : 1;
      for (let s = 0; s < STEPS; s += div) {
        if (last && s >= 14) break; // a breath before the return
        const v = 0.22 + 0.55 * (bprog + s / STEPS / (S.bars - S.build));
        this._at(T(s), 'fx', (t) => this._roll(t, v));
      }
    }
    this.barInSec++; this.barCount++;
  }

  // ---------------------------------------------------------------- voices
  _done(src, nodes) { src.onended = () => { for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } } }; }

  _pump(t, depth) {
    for (const [g, k] of this.pumps) { g.setTargetAtTime(1 - depth * k, t, 0.008); g.setTargetAtTime(1, t + 0.04, 0.1); }
  }

  _sweep(t, lp, dur) {
    const f = this.sweep.frequency, hz = (x) => 200 * Math.pow(100, Math.max(0, Math.min(1, x)));
    f.cancelScheduledValues(t);
    if (Array.isArray(lp)) { // glide to the start value (a jump of the filter clicks), then sweep over the section
      f.setValueAtTime(Math.max(20, f.value), t); f.exponentialRampToValueAtTime(hz(lp[0]), t + 0.3); f.exponentialRampToValueAtTime(hz(lp[1]), t + Math.max(0.6, dur));
    }
    else f.setTargetAtTime(20000, t, 0.15);
  }

  /** Polysynth pad: 2 detuned saws per note, one filter envelope per chord, into the chorused pad bus. */
  _pad(t, notes, dur, vel, busName = 'pad') {
    const ctx = this.ctx, D = this.def, lvl = 0.018 * vel, end = t + Math.max(0.3, dur), stop = end + 2;
    const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = D.padQ ?? 1.2;
    const top = (D.padCut ?? 2600) * (0.5 + 0.5 * this.P.bright);
    fl.frequency.setValueAtTime(top * 0.3, t); fl.frequency.setTargetAtTime(top, t, D.padSweep ?? 0.2); fl.frequency.setTargetAtTime(top * 0.6, t + 0.7, 1.4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(lvl, t + (D.padAttack ?? 0.1));
    g.gain.setTargetAtTime(lvl * 0.8, t + 0.3, 0.8); g.gain.setTargetAtTime(0, end, D.padRelease ?? 0.3);
    let first = null;
    for (const m of notes) for (const s of [-1, 1]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m); o.detune.value = s * rnd(5, 9);
      o.connect(fl); o.start(t); o.stop(stop); first ||= o;
    }
    fl.connect(g); g.connect(this.bus[busName].in);
    this._done(first, [g, fl]);
  }

  /** Arp: pulse wave through a resonant lowpass with a snappy envelope. open 0..1. */
  _arp(t, m, v, open, len) {
    const ctx = this.ctx, f = mtof(m);
    const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = this.def.arpQ ?? 2.8;
    const top = Math.min(6500, 650 + 5200 * open * open);
    fl.frequency.setValueAtTime(top, t); fl.frequency.setTargetAtTime(Math.max(380, top * 0.35), t, 0.06);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05 * v, t + 0.002);
    g.gain.setTargetAtTime(0, t + 0.003, len);
    const o = ctx.createOscillator(); o.setPeriodicWave(this.pulse); o.frequency.value = f;
    o.connect(fl); fl.connect(g); g.connect(this.bus.arp.in);
    o.start(t); o.stop(t + len * 7 + 0.03);
    this._done(o, [g, fl]);
  }

  /** FM bell / e-piano: sine carrier, ratio-1 modulator with a decaying index, plus a short "tine". */
  _bell(t, m, v, dur, busName = 'bell') {
    const ctx = this.ctx, f = mtof(m), end = t + Math.max(0.2, dur), stop = end + 2.2;
    const car = ctx.createOscillator(); car.frequency.value = f;
    const mod = ctx.createOscillator(); mod.frequency.value = Math.min(f * (this.def.bellRatio ?? 1), ctx.sampleRate / 2 - 1);
    const mi = ctx.createGain();
    mi.gain.setValueAtTime(f * 2.0 * v, t); mi.gain.setTargetAtTime(f * 0.25, t, 0.3);
    mod.connect(mi); mi.connect(car.frequency);
    const os = [car, mod];
    if (f < 700) {
      const tine = ctx.createOscillator(); tine.frequency.value = Math.min(f * 7, ctx.sampleRate / 2 - 1);
      const ti = ctx.createGain(); ti.gain.setValueAtTime(f * 1.2 * v, t); ti.gain.setTargetAtTime(0, t, 0.03);
      tine.connect(ti); ti.connect(car.frequency); os.push(tine);
    }
    const g = ctx.createGain(), pk = 0.08 * v;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(pk, t + 0.006);
    g.gain.setTargetAtTime(pk * 0.3, t + 0.003, 0.45); g.gain.setTargetAtTime(0, end, 0.5);
    const pn = ctx.createStereoPanner(); pn.pan.value = Math.max(-0.4, Math.min(0.4, (m - 72) / 24));
    car.connect(g); g.connect(pn); pn.connect(this.bus[busName].in);
    for (const o of os) { o.start(t); o.stop(stop); }
    this._done(car, [g, mi, pn]);
  }

  _kick(t, v) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(135, t); o.frequency.exponentialRampToValueAtTime(50, t + 0.06); o.frequency.exponentialRampToValueAtTime(44, t + 0.3);
    const g = ctx.createGain();
    g.gain.setValueCurveAtTime(sCurve(0.95 * v), t, 0.007);
    g.gain.setTargetAtTime(0.62 * v, t + 0.0072, 0.08);
    g.gain.exponentialRampToValueAtTime(MIN, t + 0.36);
    o.connect(g); g.connect(this.bus.drums.in);
    o.start(t); o.stop(t + 0.38);
    this._done(o, [g]);
    this._noise(t, 0.02, this.bus.drums.in, { type: 'lowpass', f: 1800, q: 0.5, attack: 0.003, peak: 0.04 * v });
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

  /** 80s gated snare: tonal body + crack + a flat noise "room" that is cut short. */
  _snare(t, v, gate) {
    const ctx = this.ctx, B = this.bus.snare.in;
    const o = ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(215, t); o.frequency.exponentialRampToValueAtTime(168, t + 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.34 * v, t + 0.002); g.gain.setTargetAtTime(0, t + 0.004, 0.045);
    o.connect(g); g.connect(B); o.start(t); o.stop(t + 0.3);
    this._done(o, [g]);
    this._noise(t, 0.12, B, { f: 2300, q: 0.7, lp: 7500, attack: 0.001, peak: 0.3 * v });
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1300; bp.Q.value = 0.45;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200;
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0, t); tg.gain.linearRampToValueAtTime(0.16 * v, t + 0.006);
    tg.gain.linearRampToValueAtTime(0.095 * v, t + gate); tg.gain.linearRampToValueAtTime(0, t + gate + 0.03);
    s.connect(bp); bp.connect(lp); lp.connect(tg); tg.connect(B);
    s.start(t, Math.random() * 0.5); s.stop(t + gate + 0.05);
    this._done(s, [tg, bp, lp]);
  }
  _clap(t, v) {
    for (const [dt, a] of [[0, 0.6], [0.009, 0.75], [0.019, 1]]) this._noise(t + dt, dt === 0.019 ? 0.18 : 0.02, this.bus.snare.in, { f: 1500, q: 0.9, lp: 6000, attack: 0.001, peak: 0.32 * v * a });
  }
  _rim(t, v) {
    const ctx = this.ctx, o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 820;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12 * v, t + 0.001); g.gain.setTargetAtTime(0, t + 0.002, 0.012);
    o.connect(g); g.connect(this.bus.snare.in); o.start(t); o.stop(t + 0.1); this._done(o, [g]);
    this._noise(t, 0.03, this.bus.snare.in, { f: 2500, q: 2, attack: 0.001, peak: 0.08 * v });
  }
  _hat(t, v, open) {
    this._noise(t, open ? 0.24 : 0.045, this.bus.hats.in, { type: 'highpass', f: 7000, q: 0.6, lp: 9500, attack: 0.0015, peak: (open ? 0.04 : 0.055) * v });
  }
  _shaker(t, v) { this._noise(t, 0.06, this.bus.hats.in, { f: 6000, q: 1.1, lp: 9500, attack: 0.012, peak: 0.035 * v }); }
  _tom(t, f0, v) {
    const ctx = this.ctx, o = ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f0 * 0.62, t + 0.28);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.42 * v, t + 0.003); g.gain.setTargetAtTime(0, t + 0.006, 0.11);
    o.connect(g); g.connect(this.bus.snare.in); o.start(t); o.stop(t + 0.6); this._done(o, [g]);
    this._noise(t, 0.05, this.bus.snare.in, { type: 'lowpass', f: 3000, q: 0.5, attack: 0.001, peak: 0.06 * v });
  }
  _crash(t, v) {
    this._noise(t, 2.4, this.bus.fx.in, { type: 'highpass', f: 4200, q: 0.5, lp: 8000, attack: 0.002, peak: 0.05 * v });
  }
  _swell(t, len) { // reverse-cymbal swell into the next section
    const ctx = this.ctx, s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = 'bandpass'; fl.Q.value = 0.8;
    fl.frequency.setValueAtTime(1500, t); fl.frequency.exponentialRampToValueAtTime(6500, t + len);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.035, t + len * 0.97); g.gain.linearRampToValueAtTime(0, t + len + 0.02);
    s.connect(fl); fl.connect(g); g.connect(this.bus.fx.in); s.start(t); s.stop(t + len + 0.05);
    this._done(s, [g, fl]);
  }
  _roll(t, v) { this._noise(t, 0.1, this.bus.fx.in, { f: 1900, q: 0.7, lp: 5500, attack: 0.002, peak: 0.14 * v }); }
  _riser(t, len) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = 'bandpass'; fl.Q.value = 1.6;
    fl.frequency.setValueAtTime(350, t); fl.frequency.exponentialRampToValueAtTime(4200, t + len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.08, t + len * 0.98); g.gain.linearRampToValueAtTime(0, t + len + 0.03);
    s.connect(fl); fl.connect(g); g.connect(this.bus.fx.in);
    s.start(t); s.stop(t + len + 0.05);
    this._done(s, [g, fl]);
  }
}

// Stings, built from each track's data (bells + pad on the sting bus, in the track's key). Return length (s).
const STINGS = {
  star(t, d) { // the hook's opening climb, a chord blooms under the last note
    const s = 60 / this.P.bpm / 4;
    d.notes.forEach(([n, at], i) => this._bell(t + at * s, midi(n), 0.95, i === d.notes.length - 1 ? 1.6 : 2 * s, 'sting'));
    const last = d.notes[d.notes.length - 1][1];
    this._pad(t + last * s, this.def.chords[d.chord].keys.map((m) => m + 12), 1.8, 1.4, 'sting');
    return 2.4;
  },
  mission(t, d) {
    const s = 60 / this.P.bpm / 4;
    d.notes.forEach(([n, at], i) => this._bell(t + at * s, midi(n), 0.9, i === d.notes.length - 1 ? 1.0 : 2 * s, 'sting'));
    return 1.5;
  },
  report(t, d) { // three chords, the head in long notes on top
    const b = 60 / this.P.bpm;
    d.chords.forEach((c, i) => this._pad(t + i * b * 2, this.def.chords[c].keys.map((m) => m + 12), i === 2 ? 3 : b * 2, 1.3, 'sting'));
    d.notes.forEach((n, i) => this._bell(t + i * b * 2, midi(n), 0.8, i === 2 ? 3 : b * 2, 'sting'));
    return 6.5;
  },
};

/** Build the MusicGenerator class for a track definition. */
export function makeTrack(def) {
  return class MusicGenerator extends SynthwaveEngine { constructor(ctx, destination) { super(ctx, destination, def); } };
}
