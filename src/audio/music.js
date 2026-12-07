// Peakside score: "Le Télésiège" (Web Audio, no assets, no game imports). See docs/MUSIC.md.
//
// Direction: alpine chamber-folk in 6/8 that sways like a chairlift, tuned in just intonation
// to the natural harmonics of an alphorn sounding over a drone. A hand-written main theme
// (head = "do-SOL / fa-SOL", the fa being the alphorn's 11th harmonic) comes back every cycle,
// re-orchestrated by time of day and re-coloured by the weather.
//
//   const m = new MusicGenerator(ctx, destinationNode);
//   m.start(); m.setMood('day'); m.setWeather('snow'); m.sting('star'); m.stop();
//
// Scheduling: a 40 ms timer schedules 250 ms ahead on the AudioContext clock. Each section
// (2-8 bars) is composed in one go at its boundary into a sorted event list, so orchestration
// changes (mood, weather) always land on phrase boundaries, while filters / reverb / tempo glide.
// Instruments are all synthesized: Karplus-Strong zither (pre-rendered per register, re-pitched),
// breathy flute, alphorn (filtered saws), FM glass celesta, drone, felt + snow-crunch pulse,
// distant cowbells. Master: convolution reverb (generated impulse), dotted-quarter ping-pong echo,
// tape wow (modulated delay) and soft tape saturation (WaveShaper).

const MIN = 0.0001;
const LOOKAHEAD = 0.25; // seconds scheduled ahead
const TICK_MS = 40;
const MAX_VOICES = 40;
const OUT_LEVEL = 2.0; // after the tape stage: keeps saturation gentle, lands near the old score's loudness
const HOME_HZ = 130.8128; // C3: the drone; every pitch is a just ratio above it
const LILT = [1.045, 0.975, 0.98]; // 6/8 sway: the first eighth of each beat leans a little long
const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ------------------------------------------------------------------ tuning
// Scale degrees 1..7 plus 'f' (index 7, plain perfect fourth, used in harmony), as ratios over the drone.
// 'clair' is the alphorn's own scale: harmonics 8..14 folded into one octave
// (1, 9/8, 5/4, 11/8 = the "alphorn fa", 3/2, 5/3 = softened 13th, 7/4 = natural seventh).
// 'sombre' (storm) is the same piece under clouds: minor third, plain fourth, minor sixth/seventh.
export const MODES = {
  clair: [1, 9 / 8, 5 / 4, 11 / 8, 3 / 2, 5 / 3, 7 / 4, 4 / 3],
  sombre: [1, 9 / 8, 6 / 5, 4 / 3, 3 / 2, 8 / 5, 9 / 5, 4 / 3],
};

// Token: degree (1-7, 'f' natural fourth, 'r' rest), octave marks (' up, , down), /duration in eighths.
// Bars are separated by '|' (6 eighths each, 6/8).
export function parseTok(tok) {
  const m = /^([1-7rf])([',]*)(?:\/(\d+))?$/.exec(tok);
  if (!m) throw new Error('music: bad token ' + tok);
  const deg = m[1] === 'r' ? -1 : m[1] === 'f' ? 7 : +m[1] - 1;
  let oct = 0;
  for (const c of m[2]) oct += c === "'" ? 1 : -1;
  return { deg, oct, dur: m[3] ? +m[3] : 1 };
}
export function parseLine(src) {
  const notes = [];
  const bars = [];
  let at = 0;
  for (const bar of src.split('|')) {
    let len = 0;
    for (const tok of bar.trim().split(/\s+/)) {
      if (!tok) continue;
      const n = parseTok(tok);
      n.at = at;
      notes.push(n);
      at += n.dur; len += n.dur;
    }
    bars.push(len);
  }
  return { notes, len: at, bars };
}

// ------------------------------------------------------------------ the composed material
// All themes are original, written for Peakside. Degrees over C: 1=C 2=D 3=E 4=F#(11/8) 5=G 6=A 7=Bb(7/4) f=F.
export const THEMES = {
  // "Le Télésiège" - main theme. Head: the short-long "hiccup" do-SOL / fa-SOL (yodel-like lean on the alphorn fa).
  //  C G F# G | A G E D | C G F# G | Bb A G E | D E G A | C' A G | E F# G E D | C
  A: "1/1 5/2 4/1 5/2 | 6/1 5/1 3/1 2/3 | 1/1 5/2 4/1 5/2 | 7/1 6/1 5/1 3/3 | 2/2 3/1 5/2 6/1 | 1'/3 6/2 5/1 | 3/2 4/1 5/1 3/1 2/1 | 1/6",
  // "La Vallée" - secondary theme, hymn-like, sung over a drone moved to another valley (another tonic).
  //  E G A | G E | D E G E | D | E G A | C' Bb A | G F# E D | C
  B: "3/3 5/2 6/1 | 5/3 3/3 | 2/2 3/1 5/2 3/1 | 2/6 | 3/3 5/2 6/1 | 1'/3 7/2 6/1 | 5/2 4/1 3/2 2/1 | 1/6",
  // "L'Appel" - the alphorn call: the head of A in augmentation, low and slow.
  CALL: '1/2 5/4 | 4/1 5/5 | r/6',
  // The mountain answers the call (two octaves up, far away).
  ECHO: '4/1 5/5',
  // "Le Contrechant" - counter-line under A (horn / flute / zither), one chord tone per half bar.
  COUNTER: "3/6 | 3/3 1/3 | 5,/3 3/3 | 7,/6 | 6,/3 2/3 | f/6 | 3/3 2/3 | 1/6",
  // Horn line rising under the build-up.
  BUILD: '5,/6 | 6,/6 | 6,/6 | 7,/6',
  // "Le Retour" - coda: head augmented, cadence home.
  CODA: '1/3 5/3 | 4/1 5/5 | 3/3 2/3 | 1/6',
  // Stings.
  STAR: "1/1 5/2 4/1 5/2 | 1'/6",
  MISSION: "3/1 5/1 6/1 1'/4",
  REPORT: '3/2 4/1 5/1 3/1 2/1 | 1/6',
};
const L = {};
for (const k in THEMES) L[k] = parseLine(THEMES[k]);

// Harmonic colours over the drone (4 tones, low to high, at the C4 octave). Lattice-clean just chords.
export const COLORS = {
  I: ['1', '5', "2'", "3'"], // open add9: the signature "air" chord
  I7: ['1', '5', '7', "3'"], // the alphorn chord (harmonics 4:5:6:7)
  vi: ['1', '3', '6', "3'"],
  IV: ['1', 'f', '6', "1'"],
  sus: ['2', '5', '6', "3'"],
};
const COLOR_TOKS = {};
for (const k in COLORS) COLOR_TOKS[k] = COLORS[k].map(parseTok);
const HARM = {
  A: ['I', 'vi', 'I', 'I7', 'sus', 'IV', 'I7', 'I'],
  Aalt: ['I', 'IV', 'sus', 'I7', 'vi', 'IV', 'sus', 'I'],
  B: ['I', 'vi', 'sus', 'I7', 'I', 'IV', 'I7', 'I'],
};

// Zither ostinato ("le balancier"): index into the colour per eighth, -1 = rest.
const OSTINATI = {
  roll: [0, 1, 2, 3, 2, 1],
  sway: [0, 2, 1, 3, 1, 2],
  sparse: [0, -1, 2, -1, 3, -1],
  night: [0, -1, -1, 2, -1, -1],
};
const ACC = [1, 0.62, 0.78, 0.9, 0.62, 0.74];
const THUMP = [1, 0, 0, 0.55, 0, 0];
const CRUNCH = [0, 0.35, 0.8, 0, 0.4, 0.9];

// Same piece, different light. bpm = dotted quarters per minute (one sway of the chair).
const MOODS = {
  morning: { level: 0.9, bpm: 54, bright: 0.74, space: 0.36, lead: 'flute', second: 'cithare', echo: 'flute', ost: 0.75, pulse: 0.45, pad: 0.55, glass: 0.5, clarine: 0.7, frag: 0 },
  day: { level: 1, bpm: 60, bright: 1, space: 0.28, lead: 'cithare', second: 'flute', echo: 'flute', ost: 1, pulse: 1, pad: 0.35, glass: 0.3, clarine: 0.45, frag: 0 },
  evening: { level: 0.84, bpm: 52, bright: 0.6, space: 0.4, lead: 'cor', second: 'cithare', echo: 'verre', ost: 0.8, pulse: 0.45, pad: 0.75, glass: 0.45, clarine: 0.15, frag: 0.1 },
  night: { level: 0.62, bpm: 44, bright: 0.42, space: 0.52, lead: 'verre', second: 'cor', echo: 'verre', ost: 0.4, pulse: 0, pad: 1, glass: 0.8, clarine: 0, frag: 0.45 },
};
const WEATHERS = {
  sunny: { level: 1, bright: 0.1, space: 0, mode: 'clair', sparkle: 0, pulse: 1, clarine: 1, low: 0 },
  cloudy: { level: 0.96, bright: -0.08, space: 0.04, mode: 'clair', sparkle: 0, pulse: 0.85, clarine: 0.5, low: 0 },
  snow: { level: 0.9, bright: -0.16, space: 0.12, mode: 'clair', sparkle: 1, pulse: 0.6, clarine: 0, low: 0 },
  storm: { level: 0.82, bright: -0.3, space: 0.08, mode: 'sombre', sparkle: 0, pulse: 0.5, clarine: 0, low: 1 },
};
export function normWeather(w) {
  const s = String(w || 'sunny').toLowerCase();
  return /storm|blizzard|temp/.test(s) ? 'storm' : /snow|neige/.test(s) ? 'snow' : /cloud|nuag|fog|brouil/.test(s) ? 'cloudy' : 'sunny';
}

// Register of each instrument: multiplier of the tonic (C3) for degree 1.
const INSTR_MULT = { cithare: 4, flute: 4, cor: 2, verre: 4, harpe: 2 };
// Mixer buses: lowpass (scaled by brightness), pan, reverb send, echo send.
const BUS_DEF = {
  cithare: { lp: 5200, pan: -0.18, rev: 0.32, echo: 0.2 },
  harpe: { lp: 2600, pan: 0.14, rev: 0.28, echo: 0, level: 0.8 },
  flute: { lp: 4200, pan: 0.24, rev: 0.45, echo: 0.18 },
  cor: { lp: 2400, pan: -0.06, rev: 0.55, echo: 0.26 },
  verre: { lp: 5000, pan: 0.1, rev: 0.6, echo: 0.3 },
  nappe: { lp: 1700, pan: 0, rev: 0.6, echo: 0 },
  bourdon: { lp: 900, pan: 0, rev: 0.22, echo: 0 },
  pulse: { lp: 5000, pan: 0, rev: 0.08, echo: 0 },
  ciel: { lp: 5500, pan: 0, rev: 0.9, echo: 0.35 }, // snowflakes + cowbells (per-voice pan)
  sting: { lp: 6000, pan: 0, rev: 0.45, echo: 0.12, undocked: true },
};
const PLUCK_REFS = [43, 48, 53, 58, 63, 68, 73, 78, 83, 88]; // MIDI notes of the pre-rendered strings
const CYCLE_KEYS = [1, 1, 9 / 8, 8 / 9]; // home of each cycle (just steps around C)
const VALLEYS = [4 / 3, 3 / 4, 5 / 6, 8 / 9]; // where theme B moves the drone (F, G below, A below, Bb below)
const VARIATIONS = ['counter', 'dialogue', 'unison', 'ornament', 'reharm'];

// ------------------------------------------------------------------ generated buffers
// Mountain-air reverb: pre-delay, a few "valley wall" reflections, a ~3 s tail whose highs die first
// (the dotted-quarter echo carries the long-distance part of the space).
function makeImpulse(ctx, seconds) {
  const sr = ctx.sampleRate, len = Math.floor(sr * seconds), pre = Math.floor(sr * 0.022);
  const buf = ctx.createBuffer(2, len, sr);
  const taps = [[0.031, 0.5], [0.047, 0.38], [0.071, 0.3], [0.113, 0.22], [0.167, 0.15], [0.241, 0.1]];
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const p = (i - pre) / (len - pre);
      lp += ((Math.random() * 2 - 1) - lp) * (0.62 * (1 - p) + 0.05);
      const fade = Math.min(1, (i - pre) / (sr * 0.012));
      d[i] = lp * Math.exp(-p * 6.2) * fade;
    }
    for (const [tt, a] of taps) {
      const i = Math.floor(tt * (c ? 1.09 : 1) * sr);
      if (i + 2 < len) { const s = Math.random() < 0.5 ? -a : a; d[i] += s * 0.5; d[i + 1] += s; d[i + 2] += s * 0.5; }
    }
    let e = 0;
    for (let i = 0; i < len; i++) e += d[i] * d[i];
    const k = 1 / Math.sqrt(e || 1);
    for (let i = 0; i < len; i++) d[i] *= k;
  }
  return buf;
}

function makeNoise(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const f = Math.min(2048, len >> 2); // loop seam crossfade
  for (let i = 0; i < f; i++) { const k = i / f; d[len - f + i] = d[len - f + i] * (1 - k) + d[i] * k; }
  return buf;
}

// Karplus-Strong string, hammered near the bridge (comb on the excitation), DC-blocked, faded tail.
function renderPluck(ctx, f0) {
  const sr = ctx.sampleRate;
  const N = Math.max(4, Math.round(sr / f0 - 0.5));
  const seconds = clamp(3.4 - f0 / 600, 1.5, 3.2);
  const len = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(1, len, sr);
  const y = buf.getChannelData(0);
  const exc = new Float32Array(N);
  let lp = 0, mean = 0;
  for (let i = 0; i < N; i++) { lp += ((Math.random() * 2 - 1) - lp) * 0.55; exc[i] = lp; }
  const P = Math.max(1, Math.round(N / 7));
  for (let i = N - 1; i >= P; i--) exc[i] -= 0.85 * exc[i - P];
  for (let i = 0; i < N; i++) mean += exc[i];
  mean /= N;
  for (let i = 0; i < N; i++) exc[i] -= mean;
  const t60 = clamp(3.2 - f0 / 450, 1.1, 3.0);
  const rho = Math.pow(0.001, 1 / (f0 * t60));
  for (let n = 0; n < len; n++) {
    const a = n >= N ? y[n - N] : 0, b = n > N ? y[n - N - 1] : 0;
    y[n] = (n < N ? exc[n] : 0) + rho * 0.5 * (a + b);
  }
  let x1 = 0, y1 = 0, peak = 0;
  for (let n = 0; n < len; n++) { const v = y[n] - x1 + 0.995 * y1; x1 = y[n]; y1 = v; y[n] = v; const av = v < 0 ? -v : v; if (av > peak) peak = av; }
  const k = 0.9 / (peak || 1), fadeFrom = Math.floor(len * 0.8);
  for (let n = 0; n < len; n++) {
    let g = k;
    if (n < 16) g *= n / 16;
    if (n > fadeFrom) g *= 0.5 + 0.5 * Math.cos(Math.PI * (n - fadeFrom) / (len - fadeFrom));
    y[n] *= g;
  }
  return { buf, f: sr / (N + 0.5), life: seconds };
}

function tapeCurve(n = 1024, drive = 1.6) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(drive * x) / drive; }
  return c;
}

// ================================================================== generator
export class MusicGenerator {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.dest = destination || ctx.destination;
    this.running = false;
    this.timer = null;
    this.built = false;
    this.mood = 'day';
    this.weather = 'sunny';
    this.P = this._params();
    this.bpm = this.P.bpm;
    this.homeHz = HOME_HZ;
    this.cycleN = 0;
    this.cyc = null;
    this.sec = null;
    this.pos = 0;
    this.evi = 0;
    this.nextTime = 0;
    this.voices = 0;
    this.lastSting = -9;
    this.lastVar = '';
    this.drone = null;
  }

  // ---------------------------------------------------------------- params
  _params() {
    const m = MOODS[this.mood], w = WEATHERS[this.weather];
    const storm = w.mode === 'sombre';
    let lead = m.lead, second = m.second;
    if (storm && lead !== 'verre') { lead = 'cor'; second = 'cithare'; }
    return {
      mood: this.mood, weather: this.weather, mode: w.mode, lead, second, echo: m.echo,
      level: m.level * w.level,
      bpm: m.bpm * (storm ? 0.94 : 1),
      bright: clamp(m.bright + w.bright, 0.15, 1.1),
      space: clamp(m.space + w.space, 0.1, 0.7),
      ost: m.ost, pulse: m.pulse * w.pulse, pad: clamp(m.pad + (storm ? 0.3 : 0), 0, 1),
      glass: m.glass, clarine: m.clarine * w.clarine, sparkle: w.sparkle * (0.5 + 0.5 * m.glass),
      frag: m.frag, low: w.low,
    };
  }

  _mult(inst) {
    const m = INSTR_MULT[inst] || 4;
    return this.P.low && inst !== 'cor' && inst !== 'harpe' ? m / 2 : m;
  }

  // ---------------------------------------------------------------- graph
  _build() {
    if (this.built) return;
    const ctx = this.ctx;
    const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const filt = (type, f, q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return n; };

    // master: mix -> highpass (low-end control) -> tone lowpass -> tape wow -> tape saturation -> out
    this.out = g(0); this.out.connect(this.dest);
    this.shaper = ctx.createWaveShaper(); this.shaper.curve = tapeCurve(); this.shaper.oversample = '2x';
    this.wow = ctx.createDelay(0.1); this.wow.delayTime.value = 0.012;
    this.tone = filt('lowpass', 9000, 0.5);
    this.hp = filt('highpass', 38, 0.7);
    this.mix = g(1); // overall level per mood/weather
    this.mix.connect(this.hp); this.hp.connect(this.tone); this.tone.connect(this.wow);
    this.wow.connect(this.shaper); this.shaper.connect(this.out);
    this.lfos = [];
    for (const [rate, depth] of [[0.31, 0.0011], [5.1, 0.00006]]) { // wow + flutter (~4 cents)
      const o = ctx.createOscillator(); o.frequency.value = rate;
      const d = g(depth); o.connect(d); d.connect(this.wow.delayTime); o.start();
      this.lfos.push(o);
    }
    this.duck = g(1); this.duck.connect(this.mix); // instrument buses; stings duck it

    // reverb
    this.verb = ctx.createConvolver(); this.verb.normalize = false; this.verb.buffer = makeImpulse(ctx, 2.6); // ~3 s tail: convolution cost grows with length
    this.revIn = g(1);
    const revHp = filt('highpass', 200, 0.6);
    this.revOut = g(0.3);
    this.revIn.connect(revHp); revHp.connect(this.verb); this.verb.connect(this.revOut); this.revOut.connect(this.mix);

    // echo: one dotted quarter (one sway), ping-pong, darkening repeats - the valley answering
    this.echoIn = g(1);
    const ehp = filt('highpass', 350), elp = filt('lowpass', 3000);
    this.dL = ctx.createDelay(2); this.dR = ctx.createDelay(2);
    this.dL.delayTime.value = 1; this.dR.delayTime.value = 1;
    const fbA = g(0.36), fbB = g(0.36), loopLp = filt('lowpass', 2600);
    const echoOut = g(0.5), echoRev = g(0.25);
    this.echoIn.connect(ehp); ehp.connect(elp); elp.connect(this.dL);
    const pl = this._panner(-0.55), pr = this._panner(0.55);
    this.dL.connect(pl); pl.connect(echoOut);
    this.dL.connect(fbA); fbA.connect(loopLp); loopLp.connect(this.dR);
    this.dR.connect(pr); pr.connect(echoOut);
    this.dR.connect(fbB); fbB.connect(this.dL);
    echoOut.connect(this.mix); echoOut.connect(echoRev); echoRev.connect(this.revIn);

    // instrument buses
    this.bus = {};
    for (const name in BUS_DEF) {
      const d = BUS_DEF[name];
      const inp = g(1), f = filt('lowpass', d.lp, 0.5), p = this._panner(d.pan), out = g(d.level ?? 1);
      inp.connect(f); f.connect(p); p.connect(out);
      out.connect(d.undocked ? this.hp : this.duck); // stings: not ducked, not scaled by the mood level
      const rs = g(d.rev); out.connect(rs); rs.connect(this.revIn);
      if (d.echo) { const es = g(d.echo); out.connect(es); es.connect(this.echoIn); }
      this.bus[name] = { in: inp, filter: f, lp: d.lp, name };
    }

    this.noise = makeNoise(ctx, 2);
    this.plucks = PLUCK_REFS.map((m) => renderPluck(ctx, mtof(m)));
    this.built = true;
  }

  _panner(v) {
    const ctx = this.ctx;
    if (typeof ctx.createStereoPanner === 'function') { const p = ctx.createStereoPanner(); p.pan.value = v; return p; }
    return ctx.createGain();
  }

  // ---------------------------------------------------------------- public API
  start() {
    if (this.running) return;
    this._build();
    const ctx = this.ctx, t = ctx.currentTime;
    this.running = true;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(OUT_LEVEL, t + 2.5);
    this.P = this._params();
    this.bpm = this.P.bpm;
    this._applyContinuous(0.05);
    this._droneStart(t);
    this.cyc = null; this.sec = null; this.pos = 0; this.evi = 0;
    this.nextTime = t + 0.15;
    this.timer = setInterval(() => this._tick(), TICK_MS);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer); this.timer = null;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(0, t + 1.2);
    this._droneStop(t + 1.3);
  }

  /** 'morning' | 'day' | 'evening' | 'night'. Colours glide now; orchestration follows at the next phrase. */
  setMood(mood) {
    if (!MOODS[mood] || mood === this.mood) return;
    this.mood = mood;
    this.P = this._params();
    this._applyContinuous(4);
  }

  /** weather id from the sim ('sunny' | 'cloudy' | 'snow' | 'storm'; tolerant of other names). */
  setWeather(id) {
    const w = normWeather(id);
    if (w === this.weather) return;
    this.weather = w;
    this.P = this._params();
    this._applyContinuous(5);
  }

  /**
   * Short musical cue in the current key, over a ducked score: 'star' | 'mission' | 'report'.
   * @returns {boolean} true if it was played (music running), so callers can skip their sfx jingle.
   */
  sting(name) {
    if (!this.running || !this.built || !STINGS[name]) return false;
    const now = this.ctx.currentTime;
    if (now - this.lastSting < 1) return true; // several missions at once: one cue
    this.lastSting = now;
    const t = now + 0.04;
    const len = STINGS[name].call(this, t, this.sec || { tonic: this.homeHz, mode: MODES[this.P.mode] });
    const d = this.duck.gain;
    d.cancelScheduledValues(t);
    d.setTargetAtTime(name === 'report' ? 0.35 : 0.28, t, 0.07);
    d.setTargetAtTime(1, t + len, 0.9);
    return true;
  }

  info() {
    const s = this.sec, c = this.cyc;
    const bar = s ? Math.min(s.bars, Math.floor(this.pos / 6) + 1) : 0;
    return {
      running: this.running, mood: this.mood, weather: this.weather, bpm: Math.round(this.bpm),
      key: keyName(s ? s.tonic : this.homeHz) + (this.P.mode === 'sombre' ? ' (sombre)' : ' (cor des Alpes)'),
      section: s ? s.type : '-',
      progression: s && s.colors[bar - 1] ? s.colors[bar - 1] : '-',
      bar, bars: s ? s.bars : 0,
      cycle: this.cycleN, variation: c ? c.varA : '-', voices: this.voices,
    };
  }

  dispose() {
    this.stop();
    try {
      for (const o of this.lfos || []) o.stop();
      this.out?.disconnect();
    } catch (e) { /* ignore */ }
    this.built = false;
  }

  // ---------------------------------------------------------------- continuous colour
  _applyContinuous(tc) {
    if (!this.built) return;
    const t = this.ctx.currentTime, P = this.P, b = P.bright;
    for (const k in this.bus) { const B = this.bus[k]; B.filter.frequency.setTargetAtTime(B.lp * (0.45 + 0.55 * b), t, tc); }
    this.tone.frequency.setTargetAtTime(3000 + 5000 * b, t, tc);
    this.revOut.gain.setTargetAtTime(P.space, t, tc);
    this.mix.gain.setTargetAtTime(P.level, t, tc); // night is softer, not just darker
    const beat = 60 / P.bpm; // dotted quarter
    this.dL.delayTime.setTargetAtTime(beat, t, Math.max(tc, 1.5));
    this.dR.delayTime.setTargetAtTime(beat, t, Math.max(tc, 1.5));
    if (this.drone) this.drone.sub.gain.setTargetAtTime(P.low ? 0.3 : 0.08, t, tc);
  }

  // ---------------------------------------------------------------- drone
  _droneStart(t) {
    if (this.drone) return;
    const ctx = this.ctx, f = this.homeHz;
    const lvl = ctx.createGain(); lvl.gain.value = 0;
    const breath = ctx.createGain(); breath.gain.value = 1;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    const lfoG = ctx.createGain(); lfoG.gain.value = 0.18;
    lfo.connect(lfoG); lfoG.connect(breath.gain);
    const parts = [[1, 'triangle', 0.5], [1.5, 'sine', 0.18], [2, 'sine', 0.14], [0.5, 'sine', this.P.low ? 0.3 : 0.08]];
    const oscs = [], gains = [];
    for (const [r, type, v] of parts) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f * r;
      const pg = ctx.createGain(); pg.gain.value = v;
      o.connect(pg); pg.connect(lvl); o.start(t);
      oscs.push(o); gains.push(pg);
    }
    lfo.start(t);
    lvl.connect(breath); breath.connect(this.bus.bourdon.in);
    this.drone = { lvl, breath, lfo, lfoG, oscs, gains, ratios: parts.map((p) => p[0]), sub: gains[3], f };
  }

  _droneStop(at) {
    const d = this.drone;
    if (!d) return;
    this.drone = null;
    d.lvl.gain.cancelScheduledValues(this.ctx.currentTime);
    d.lvl.gain.setTargetAtTime(0, this.ctx.currentTime, 0.25);
    for (const o of d.oscs) o.stop(at + 0.2);
    d.lfo.stop(at + 0.2);
    d.oscs[0].onended = () => {
      try { d.lvl.disconnect(); d.breath.disconnect(); d.lfoG.disconnect(); for (const n of d.gains) n.disconnect(); } catch (e) { /* ignore */ }
    };
  }

  _droneTo(t, f, level) {
    const d = this.drone;
    if (!d) return;
    const target = 0.11 * level, g = d.lvl.gain;
    g.cancelScheduledValues(t);
    if (Math.abs(f - d.f) > 0.01) { // dip, retune under cover, swell back
      g.setTargetAtTime(target * 0.15, t, 0.35);
      for (let i = 0; i < d.oscs.length; i++) {
        const p = d.oscs[i].frequency;
        p.cancelScheduledValues(t);
        p.setTargetAtTime(f * d.ratios[i], t + 0.9, 0.25);
      }
      g.setTargetAtTime(target, t + 1.5, 1.4);
      d.f = f;
    } else {
      g.setTargetAtTime(target, t, level < 0.5 ? 2.5 : 1.5);
    }
  }

  // ---------------------------------------------------------------- scheduler
  _tick() {
    if (!this.running) return;
    const now = this.ctx.currentTime;
    if (this.nextTime < now - 0.3) this.nextTime = now + 0.06; // timer was throttled: skip ahead silently
    let guard = 0;
    while (this.nextTime < now + LOOKAHEAD && guard++ < 24) {
      if (!this.sec || this.pos >= this.sec.steps) this._advance();
      const e = this._eighth();
      this._step(this.nextTime, e);
      this.nextTime += e * LILT[this.pos % 3];
      this.pos++;
      this.bpm += (this.P.bpm - this.bpm) * 0.03;
    }
  }

  _eighth() {
    let k = 1;
    const s = this.sec;
    if (s.rit) { const from = s.steps - 12; if (this.pos > from) k += (0.3 * (this.pos - from)) / 12; }
    return (60 / this.bpm / 3) * k;
  }

  _step(t, e) {
    const ev = this.sec.ev, pos = this.pos;
    while (this.evi < ev.length && ev[this.evi].s <= pos) this._play(ev[this.evi++], t, e);
  }

  _advance() {
    if (!this.cyc || this.cyc.i >= this.cyc.plan.length) this._planCycle();
    const type = this.cyc.plan[this.cyc.i++];
    this.sec = this._compose(type);
    this.pos = 0; this.evi = 0;
  }

  _play(x, t, e) {
    const now = this.ctx.currentTime;
    const tt = Math.max(now + 0.005, x.h ? t + rnd(-0.005, 0.009) : t);
    const B = this.bus, d = x.d * e;
    switch (x.i) {
      case 'nappe': this._nappe(tt, x.fs, d, x.v, B.nappe); break;
      case 'thump': this._thump(tt, x.v, B.pulse); break;
      case 'crunch': this._crunch(tt, x.v, B.pulse); break;
      case 'clarine': this._clarine(tt, x.f, x.v, B.ciel); break;
      case 'flake': this._verre(tt, x.f, d, x.v, B.ciel, x.p, rnd(-0.8, 0.8)); break;
      case 'drone': this._droneTo(tt, x.f, x.v); break;
      case 'space': this.revOut.gain.setTargetAtTime(this.P.space + x.v, tt, 2.5); break;
      default: this._voice(x.i, tt, x.f, d, x.v, B[x.i], x.p);
    }
  }

  _voice(inst, t, f, d, v, bus, prio) {
    switch (inst) {
      case 'cithare': return this._cithare(t, f, d, v, bus, false, prio);
      case 'harpe': return this._cithare(t, f, d, v, bus, true, prio);
      case 'flute': return this._flute(t, f, d, v, bus, prio);
      case 'cor': return this._cor(t, f, d, v, bus, prio);
      case 'verre': return this._verre(t, f, d, v, bus, prio);
      default: return undefined;
    }
  }

  // ---------------------------------------------------------------- form
  _planCycle() {
    const first = this.cycleN === 0;
    this.cycleN++;
    const plan = ['call'];
    if (first || Math.random() < 0.6) plan.push('lift');
    plan.push('A', 'A2', 'B');
    if (Math.random() < 0.5) plan.push('B2');
    plan.push('break', 'build', 'A3', 'coda', 'rest');
    let varA;
    do { varA = first ? 'counter' : pick(VARIATIONS); } while (varA === this.lastVar && !first);
    this.lastVar = varA;
    this.homeHz = HOME_HZ * (first ? 1 : pick(CYCLE_KEYS));
    this.cyc = { plan, i: 0, valley: pick(VALLEYS), breakShift: pick([1, 1, 4 / 5, 8 / 9]), varA };
  }

  // Compose one whole section into a sorted event list. Reads the mood/weather snapshot once.
  _compose(type) {
    const P = this.P, cyc = this.cyc, night = P.mood === 'night';
    const sec = { type, bars: 8, steps: 48, ev: [], rit: false, tonic: this.homeHz, mode: MODES[P.mode], colors: [] };
    const lead = P.lead, second = P.second;
    const mL = this._mult(lead), mS = this._mult(second);
    const ostMain = night ? 'night' : 'roll';
    const ostVel = 0.55;
    const add = (s, i, f, d, v, p = 1, h = true) => sec.ev.push({ s, i, f, d, v, p, h });
    const hz = (deg, oct, mult) => sec.tonic * mult * Math.pow(2, oct) * sec.mode[deg];
    const counterMult = (inst) => (inst === 'cor' ? 2 : Math.max(2, this._mult(inst) / 2)); // never down in the drone

    switch (type) {
      case 'call': { // the alphorn calls across the valley, the mountain answers
        sec.bars = 4;
        add(0, 'drone', sec.tonic, 0, 1, 0, false);
        add(0, 'space', 0, 0, 0.1, 0, false);
        this._line(sec, L.CALL, 0, 'cor', 1, 0.9, { prio: 0 });
        this._line(sec, L.ECHO, 15, P.echo, 4, 0.3, { prio: 1 });
        this._colors(sec, ['I', 'I', 'I', 'I'], { pad: 0.45 + 0.5 * P.pad });
        this._sky(sec);
        break;
      }
      case 'lift': { // the chair leaves the station: ostinato, then the pulse
        sec.bars = 4;
        add(0, 'space', 0, 0, 0, 0, false);
        this._colors(sec, ['I', 'I', 'IV', 'I'], { pad: P.pad * 0.6, ost: (b) => (night ? 'night' : b < 2 ? 'sparse' : 'roll'), dens: P.ost, vel: ostVel });
        this._pulse(sec, 12, 2, P.pulse * 0.8, 'ramp');
        this._sky(sec);
        break;
      }
      case 'A': { // the theme, plain, as written
        add(0, 'space', 0, 0, 0, 0, false);
        this._line(sec, L.A, 0, lead, mL, 1, { prio: 0, skip: this._frag(P.frag) });
        this._colors(sec, HARM.A, { pad: P.pad * 0.7, ost: ostMain, dens: P.ost, vel: ostVel });
        this._pulse(sec, 0, 8, P.pulse, 'full');
        this._sky(sec);
        break;
      }
      case 'A2': { // the theme again, varied
        const v = cyc.varA;
        let harm = HARM.A, ost = ostMain;
        if (v === 'counter') {
          this._line(sec, L.A, 0, lead, mL, 1, { prio: 0 });
          this._line(sec, L.COUNTER, 0, second, counterMult(second), 0.6, { prio: 1 });
        } else if (v === 'dialogue') { // call and response, bar pairs
          this._line(sec, L.A, 0, lead, mL, 1, { prio: 0, bars: [0, 1, 4, 5, 6, 7] });
          this._line(sec, L.A, 0, second, mS, 0.8, { prio: 0, bars: [2, 3, 6, 7] });
        } else if (v === 'unison') { // second voice doubles an octave below from the middle
          this._line(sec, L.A, 0, lead, mL, 1, { prio: 0 });
          this._line(sec, L.A, 0, second, Math.max(2, mL / 2), 0.5, { prio: 1, bars: [4, 5, 6, 7] });
        } else if (v === 'ornament') { // yodel flips and neighbour turns on held notes
          this._line(sec, L.A, 0, lead, mL, 1, { prio: 0, orn: 0.65 });
        } else { // reharm
          harm = HARM.Aalt; ost = night ? 'night' : 'sway';
          this._line(sec, L.A, 0, lead, mL, 1, { prio: 0 });
        }
        this._colors(sec, harm, { pad: P.pad * 0.7, ost, dens: P.ost, vel: ostVel });
        this._pulse(sec, 0, 8, P.pulse, 'full');
        this._sky(sec);
        break;
      }
      case 'B': { // the drone moves to another valley; the hymn
        sec.tonic = this.homeHz * cyc.valley;
        add(0, 'drone', sec.tonic, 0, 1, 0, false);
        this._line(sec, L.B, 0, second, mS, 0.9, { prio: 0, skip: this._frag(P.frag) });
        this._colors(sec, HARM.B, { pad: P.pad, ost: night ? 'night' : 'sway', dens: P.ost * 0.7, vel: ostVel * 0.85 });
        this._pulse(sec, 0, 8, P.pulse * 0.7, 'light');
        this._sky(sec);
        break;
      }
      case 'B2': { // the hymn on the lead, the main head remembered high above
        sec.tonic = this.homeHz * cyc.valley;
        add(0, 'drone', sec.tonic, 0, 1, 0, false);
        this._line(sec, L.B, 0, lead, mL, 0.95, { prio: 0 });
        this._frag1(sec, L.A, 0, 3, 'verre', 4, 0.32, 1);
        this._frag1(sec, L.A, 0, 7, 'verre', 4, 0.28, 1);
        this._colors(sec, HARM.B, { pad: P.pad * 0.8, ost: ostMain, dens: P.ost, vel: ostVel });
        this._pulse(sec, 0, 8, P.pulse * 0.85, 'full');
        this._sky(sec);
        break;
      }
      case 'break': { // breakdown: no pulse, fragments of the head tossed around, wide space
        sec.bars = 6;
        sec.tonic = this.homeHz * cyc.breakShift;
        add(0, 'drone', sec.tonic, 0, 0.8, 0, false);
        add(0, 'space', 0, 0, 0.14, 0, false);
        // (no IV here: its plain F would rub a quarter-tone against the alphorn F# of the head fragment)
        this._colors(sec, ['sus', 'sus', 'vi', 'vi', 'I7', 'I7'], { pad: 0.5 + P.pad * 0.5, ost: night ? null : (b) => (b % 2 === 0 ? 'sparse' : null), dens: 0.6, vel: ostVel * 0.7 });
        this._frag1(sec, L.A, 0, 0, 'verre', this._mult('verre'), 0.45);
        this._frag1(sec, L.A, 0, 2, second === 'cor' ? 'cithare' : second, 4, 0.5, 0, 1);
        this._frag1(sec, L.B, 0, 4, 'cor', 2, 0.55);
        this._sky(sec);
        break;
      }
      case 'build': { // home again, the horn climbs, the pulse comes back
        sec.bars = 4;
        add(0, 'drone', sec.tonic, 0, 1, 0, false);
        add(0, 'space', 0, 0, 0, 0, false);
        this._colors(sec, ['I', 'vi', 'IV', 'I7'], { pad: P.pad * 0.6, ost: (b) => (night ? 'night' : b === 0 ? 'sparse' : 'roll'), dens: P.ost, vel: ostVel });
        this._line(sec, L.BUILD, 0, 'cor', 2, 0.5, { prio: 1 });
        this._pulse(sec, 0, 4, P.pulse, 'ramp');
        this._sky(sec);
        break;
      }
      case 'A3': { // the full statement
        this._line(sec, L.A, 0, lead, mL, 1.05, { prio: 0, skip: this._frag(P.frag * 0.5) });
        if (!night) this._line(sec, L.A, 0, second, Math.max(2, mL / 2), 0.45, { prio: 1, bars: [4, 5, 6, 7] });
        const cInst = lead === 'cor' ? 'cithare' : 'cor';
        this._line(sec, L.COUNTER, 0, cInst, counterMult(cInst), 0.55, { prio: 1 });
        if (lead !== 'verre') for (const b of [0, 2, 4]) { const n = L.A.notes.find((x) => x.at === b * 6); add(b * 6, 'verre', hz(n.deg, n.oct + 1, mL), 3, 0.3, 2); }
        this._colors(sec, HARM.A, { pad: P.pad * 0.7, ost: ostMain, dens: P.ost, vel: ostVel });
        this._pulse(sec, 0, 8, P.pulse, 'full');
        this._sky(sec);
        break;
      }
      case 'coda': { // the head, slowed down, going home; a last bell
        sec.bars = 4;
        sec.rit = true;
        add(0, 'drone', sec.tonic, 0, 0.8, 0, false);
        this._line(sec, L.CODA, 0, lead, mL, 0.85, { prio: 0 });
        this._colors(sec, ['I', 'I', 'I7', 'I'], { pad: 0.3 + P.pad * 0.6, ost: (b) => (b < 2 && !night ? 'sparse' : null), dens: 0.6, vel: ostVel * 0.8 });
        this._pulse(sec, 0, 1, P.pulse * 0.6, 'light');
        add(18, 'verre', hz(0, 1, 4), 6, 0.35, 1);
        break;
      }
      default: { // 'rest': breathing - the drone sinks (night: silence), the wind has the stage
        sec.type = 'rest';
        sec.bars = night ? 4 : pick([2, 3, 3]);
        add(0, 'drone', sec.tonic, 0, night ? 0 : 0.3, 0, false);
        add(0, 'space', 0, 0, 0.1, 0, false);
        this._sky(sec);
      }
    }
    sec.steps = sec.bars * 6;
    sec.ev.sort((a, b) => a.s - b.s);
    return sec;
  }

  // night fragmentation: whole bar pairs of a statement fall silent
  _frag(p) {
    if (!(p > 0)) return null;
    const s = new Set();
    if (Math.random() < p) { s.add(2); s.add(3); }
    if (Math.random() < p) { s.add(4); s.add(5); }
    return s.size ? s : null;
  }

  // Lay a parsed line into the section: o = { prio, skip:Set, bars:[...], oct, shift (diatonic), orn }
  _line(sec, line, s0, inst, mult, vel, o = {}) {
    const mode = sec.mode, T = sec.tonic, ev = sec.ev;
    const prio = o.prio ?? 1;
    for (const n of line.notes) {
      if (n.deg < 0) continue;
      const bar = Math.floor(n.at / 6);
      if (o.skip && o.skip.has(bar)) continue;
      if (o.bars && !o.bars.includes(bar)) continue;
      let deg = n.deg, oct = n.oct + (o.oct || 0);
      if (o.shift) { if (deg === 7) deg = 3; deg += o.shift; oct += Math.floor(deg / 7); deg = ((deg % 7) + 7) % 7; }
      const f = T * mult * Math.pow(2, oct) * mode[deg];
      const s = s0 + n.at;
      const v = vel * (n.at % 3 === 0 ? 1 : 0.86) * rnd(0.93, 1.04);
      if (o.orn && n.dur >= 3 && Math.random() < o.orn) {
        const head = n.dur > 3 ? 2 : 1;
        if (n.dur === 3 && f < 900 && inst !== 'cor') { // yodel flip: note, its octave, back
          ev.push({ s, i: inst, f, d: 1, v, p: prio, h: true });
          ev.push({ s: s + 1, i: inst, f: f * 2, d: 1, v: v * 0.62, p: prio, h: true });
          ev.push({ s: s + 2, i: inst, f, d: 1, v: v * 0.85, p: prio, h: true });
        } else { // neighbour turn: note, the scale step above, back (the rest of the length)
          const nd = deg === 7 ? 4 : deg + 1;
          const nf = T * mult * Math.pow(2, oct + (nd > 6 ? 1 : 0)) * mode[nd % 7];
          ev.push({ s, i: inst, f, d: head, v, p: prio, h: true });
          ev.push({ s: s + head, i: inst, f: nf, d: 1, v: v * 0.75, p: prio, h: true });
          ev.push({ s: s + head + 1, i: inst, f, d: n.dur - head - 1, v: v * 0.85, p: prio, h: true });
        }
      } else {
        ev.push({ s, i: inst, f, d: n.dur, v, p: prio, h: true });
      }
    }
  }

  // One bar of a line, moved to another bar of the section (fragments, memories).
  _frag1(sec, line, fromBar, toBar, inst, mult, vel, oct = 0, shift = 0) {
    this._line(sec, line, (toBar - fromBar) * 6, inst, mult, vel, { prio: 1, bars: [fromBar], oct, shift });
  }

  // Harmony per bar -> pad (merged over repeated colours) + zither ostinato.
  _colors(sec, names, o) {
    let runStart = 0;
    for (let b = 0; b < names.length; b++) {
      const name = names[b];
      const fs = COLOR_TOKS[name].map((n) => sec.tonic * 2 * Math.pow(2, n.oct) * sec.mode[n.deg]);
      sec.colors[b] = name;
      if (b === names.length - 1 || names[b + 1] !== name) {
        if (o.pad > 0.05) sec.ev.push({ s: runStart * 6, i: 'nappe', fs, f: 0, d: (b - runStart + 1) * 6, v: o.pad, p: 1, h: false });
        runStart = b + 1;
      }
      const pat = typeof o.ost === 'function' ? o.ost(b) : o.ost;
      if (!pat || !(o.dens > 0)) continue;
      const arr = OSTINATI[pat];
      for (let k = 0; k < 6; k++) {
        const idx = arr[k];
        if (idx < 0) continue;
        if (k % 3 !== 0 && Math.random() > o.dens) continue;
        sec.ev.push({ s: b * 6 + k, i: 'harpe', f: fs[idx], d: 2.5, v: o.vel * ACC[k] * rnd(0.85, 1.05), p: 2, h: true });
      }
    }
  }

  // Felt thump on the beats, snow crunch on the off-eighths. kind: 'full' | 'light' | 'ramp'
  _pulse(sec, s0, bars, level, kind) {
    if (level <= 0.02) return;
    for (let b = 0; b < bars; b++) {
      const lv = kind === 'ramp' ? level * (0.35 + (0.65 * b) / Math.max(1, bars - 1)) : level;
      for (let k = 0; k < 6; k++) {
        const s = s0 + b * 6 + k;
        const th = THUMP[k];
        if (th > 0 && !(kind === 'light' && k !== 0) && !(kind === 'ramp' && b === 0 && k !== 0)) sec.ev.push({ s, i: 'thump', f: 0, d: 1, v: th * lv, p: 2, h: false });
        const cr = CRUNCH[k];
        if (cr > 0 && (kind !== 'light' || k === 2 || k === 5) && Math.random() < 0.9) sec.ev.push({ s, i: 'crunch', f: 0, d: 1, v: cr * lv * rnd(0.7, 1), p: 2, h: true });
      }
    }
  }

  // Weather decorations: snowflake glints (snow) and far-away cowbells (fair weather, daytime).
  _sky(sec) {
    const P = this.P, steps = sec.bars * 6;
    if (P.sparkle > 0) {
      for (let b = 0; b < sec.bars; b++) {
        if (Math.random() >= 0.55 * P.sparkle) continue;
        let f = sec.tonic * 4 * Math.pow(2, pick([1, 1, 2])) * sec.mode[pick([0, 2, 4, 5])];
        while (f > 2400) f /= 2; // keep glints out of the harsh top octave
        sec.ev.push({ s: b * 6 + Math.floor(Math.random() * 6), i: 'flake', f, d: 2, v: rnd(0.16, 0.3), p: 2, h: true });
      }
    }
    if (P.clarine > 0) {
      for (let b = 0; b < sec.bars; b += 4) {
        if (Math.random() >= 0.6 * P.clarine) continue;
        let f = sec.tonic * 4 * sec.mode[pick([0, 2, 4])];
        if (f > 1200) f /= 2;
        sec.ev.push({ s: Math.min(steps - 1, b * 6 + Math.floor(Math.random() * 24)), i: 'clarine', f, d: 1, v: rnd(0.5, 1), p: 2, h: false });
      }
    }
  }

  // ---------------------------------------------------------------- voices
  // prio 0 = melody / stings (always), 1 = normal, 2 = decoration (dropped first when busy)
  _take(prio, n = 1) {
    const cap = prio === 0 ? MAX_VOICES + 12 : prio === 1 ? MAX_VOICES : MAX_VOICES - 10;
    if (this.voices + n > cap) return false;
    this.voices += n;
    return true;
  }

  _done(n, nodes) {
    return () => {
      this.voices -= n;
      for (const x of nodes) { try { x.disconnect(); } catch (e) { /* ignore */ } }
    };
  }

  _cithare(t, f, dur, vel, bus, single, prio = 1) {
    if (!this._take(prio)) return;
    const ctx = this.ctx, ref = this._pluckFor(f), rate = f / ref.f;
    const life = ref.life / rate;
    const hold = clamp(dur * 1.6 + 0.5, 0.9, life - 0.3);
    const end = t + Math.max(0.35, hold) + 0.25;
    const pk = 0.22 * vel * (single ? 1 : 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(pk, t + 0.003);
    g.gain.setValueAtTime(pk, end - 0.25);
    g.gain.linearRampToValueAtTime(0, end);
    const s1 = ctx.createBufferSource(); s1.buffer = ref.buf; s1.playbackRate.value = rate * (single ? 1 : 1.0017);
    s1.connect(g); s1.start(t); s1.stop(end + 0.02);
    if (!single) { // double course, like a hammered dulcimer: two strings a few cents apart
      const s2 = ctx.createBufferSource(); s2.buffer = ref.buf; s2.playbackRate.value = rate * 0.9983;
      s2.connect(g); s2.start(t + 0.004); s2.stop(end + 0.02);
    }
    g.connect(bus.in);
    s1.onended = this._done(1, [g]);
  }

  _pluckFor(f) {
    const m = 69 + 12 * Math.log2(f / 440);
    const i = clamp(Math.round((m - PLUCK_REFS[0]) / 5), 0, PLUCK_REFS.length - 1);
    return this.plucks[i];
  }

  _flute(t, f, dur, vel, bus, prio = 1) {
    if (!this._take(prio)) return;
    const ctx = this.ctx, a = 0.07;
    const sus = Math.max(a + 0.05, dur - 0.04), end = t + sus + 0.22, pk = 0.12 * vel;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(pk, t + a);
    g.gain.linearRampToValueAtTime(pk * 0.88, t + sus);
    g.gain.linearRampToValueAtTime(0, end);
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f * 0.992, t); o.frequency.setTargetAtTime(f, t, 0.03);
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f;
    const g2 = ctx.createGain(); g2.gain.value = 0.22;
    const lfo = ctx.createOscillator(); lfo.frequency.value = rnd(4.5, 5.1);
    const vg = ctx.createGain();
    vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(f * 0.005, t + Math.min(0.8, sus));
    lfo.connect(vg); vg.connect(o.frequency); vg.connect(o2.frequency);
    o.connect(g); o2.connect(g2); g2.connect(g); g.connect(bus.in);
    // breath: band-passed noise with a little chiff at the onset
    const n = ctx.createBufferSource(); n.buffer = this.noise; n.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = Math.min(6000, f * 2); bp.Q.value = 1.2;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0, t);
    ng.gain.linearRampToValueAtTime(pk * 0.45, t + 0.02);
    ng.gain.linearRampToValueAtTime(pk * 0.12, t + 0.14);
    ng.gain.setValueAtTime(pk * 0.12, t + sus);
    ng.gain.linearRampToValueAtTime(0, end);
    n.connect(bp); bp.connect(ng); ng.connect(bus.in);
    const stop = end + 0.02;
    o.start(t); o2.start(t); lfo.start(t); n.start(t, Math.random() * 1.5);
    o.stop(stop); o2.stop(stop); lfo.stop(stop); n.stop(stop);
    o.onended = this._done(1, [g, g2, vg, bp, ng]);
  }

  _cor(t, f, dur, vel, bus, prio = 1) {
    if (!this._take(prio)) return;
    const ctx = this.ctx;
    const a = clamp(0.08 + dur * 0.05, 0.1, 0.35), body = Math.max(a + 0.05, dur), end = t + body + 0.4, pk = 0.11 * vel;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(pk, t + a);
    g.gain.linearRampToValueAtTime(pk * 0.82, t + body);
    g.gain.linearRampToValueAtTime(0, end);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.8;
    const top = clamp(f * 4.5 * (0.6 + 0.4 * this.P.bright), 700, 3000);
    lp.frequency.setValueAtTime(Math.max(300, f * 1.3), t);
    lp.frequency.linearRampToValueAtTime(top, t + a);
    lp.frequency.setTargetAtTime(Math.max(500, top * 0.6), t + a, 0.5);
    const mix = ctx.createGain(); mix.gain.value = 0.5;
    const tri = ctx.createGain(); tri.gain.value = 1.2; tri.connect(mix);
    let first = null;
    for (const [type, det] of [['sawtooth', 5], ['sawtooth', -5], ['triangle', 0]]) {
      const o = ctx.createOscillator(); o.type = type; o.detune.value = det;
      o.frequency.setValueAtTime(f * 0.97, t); o.frequency.setTargetAtTime(f, t, 0.04); // lip scoop
      o.connect(type === 'triangle' ? tri : mix);
      o.start(t); o.stop(end + 0.02);
      first = first || o;
    }
    mix.connect(lp); lp.connect(g); g.connect(bus.in);
    first.onended = this._done(1, [g, lp, mix, tri]);
  }

  _verre(t, f, dur, vel, bus, prio = 1, pan) {
    if (!this._take(prio)) return;
    const ctx = this.ctx;
    const decay = clamp(2.6 - f / 900, 0.8, 2.4) + Math.min(1, dur * 0.25), end = t + decay, pk = 0.085 * vel;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(pk, t + 0.004);
    g.gain.exponentialRampToValueAtTime(MIN, end);
    const car = ctx.createOscillator(); car.frequency.value = f;
    const mod = ctx.createOscillator(); mod.frequency.value = f * (f < 700 ? 4 : 2);
    const mg = ctx.createGain();
    mg.gain.setValueAtTime(f * 1.1 * Math.min(1, vel + 0.3) * clamp(900 / f, 0.3, 1), t); // softer FM up high: no glassy fizz
    mg.gain.exponentialRampToValueAtTime(f * 0.03, t + 0.5);
    mod.connect(mg); mg.connect(car.frequency); car.connect(g);
    let p = null;
    if (pan !== undefined) { p = this._panner(pan); g.connect(p); p.connect(bus.in); } else g.connect(bus.in);
    car.start(t); mod.start(t); car.stop(end + 0.02); mod.stop(end + 0.02);
    car.onended = this._done(1, p ? [g, mg, p] : [g, mg]);
  }

  _nappe(t, fs, dur, vel, bus) {
    if (!this._take(1, 2)) return;
    const ctx = this.ctx, a = Math.min(1.6, dur * 0.4), end = t + dur + 1.8;
    const pk = (0.03 * vel) / Math.sqrt(fs.length / 4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(pk, t + a);
    g.gain.setValueAtTime(pk, t + dur);
    g.gain.linearRampToValueAtTime(0, end);
    let first = null;
    for (const f of fs) {
      const o1 = ctx.createOscillator(); o1.type = 'triangle'; o1.frequency.value = f;
      const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 1.002;
      o1.connect(g); o2.connect(g);
      o1.start(t); o2.start(t); o1.stop(end + 0.02); o2.stop(end + 0.02);
      first = first || o1;
    }
    g.connect(bus.in);
    first.onended = this._done(2, [g]);
  }

  _thump(t, v, bus) {
    if (!this._take(2)) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(105, t); o.frequency.exponentialRampToValueAtTime(50, t + 0.09);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.26 * v, t + 0.006);
    g.gain.exponentialRampToValueAtTime(MIN, t + 0.34);
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; // felt "knock" that laptop speakers can reproduce
    o2.frequency.setValueAtTime(200, t); o2.frequency.exponentialRampToValueAtTime(120, t + 0.05);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0, t);
    g2.gain.linearRampToValueAtTime(0.05 * v, t + 0.004);
    g2.gain.exponentialRampToValueAtTime(MIN, t + 0.08);
    o.connect(g); o2.connect(g2); g.connect(bus.in); g2.connect(bus.in);
    o.start(t); o2.start(t); o.stop(t + 0.36); o2.stop(t + 0.1);
    o.onended = this._done(1, [g, g2]);
  }

  _crunch(t, v, bus) { // a boot in fresh snow: two grains of band-passed noise
    if (!this._take(2)) return;
    const ctx = this.ctx, pk = 0.045 * v;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = rnd(2300, 3400); bp.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(pk, t + 0.003);
    g.gain.exponentialRampToValueAtTime(pk * 0.25, t + 0.018);
    g.gain.linearRampToValueAtTime(pk * 0.8, t + 0.026);
    g.gain.exponentialRampToValueAtTime(MIN, t + 0.1);
    s.connect(bp); bp.connect(g); g.connect(bus.in);
    s.start(t, Math.random() * 1.8); s.stop(t + 0.12);
    s.onended = this._done(1, [bp, g]);
  }

  _clarine(t, f, v, bus) { // distant cowbell: inharmonic partials, far away in the reverb
    if (!this._take(2)) return;
    const ctx = this.ctx, pk = 0.028 * v;
    const p = this._panner(rnd(-0.75, 0.75));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(pk, t + 0.003);
    g.gain.exponentialRampToValueAtTime(MIN, t + 1.2);
    const nodes = [g, p];
    let first = null;
    for (const [r, lv, dec] of [[1, 1, 1.2], [2.76, 0.45, 0.5], [5.4, 0.18, 0.25]]) {
      const o = ctx.createOscillator(); o.frequency.value = f * r;
      const og = ctx.createGain();
      og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(lv, t + 0.002); og.gain.exponentialRampToValueAtTime(MIN, t + dec);
      o.connect(og); og.connect(g); o.start(t); o.stop(t + 1.22);
      nodes.push(og);
      first = first || o;
    }
    g.connect(p); p.connect(bus.in);
    first.onended = this._done(1, nodes);
  }
}

// ------------------------------------------------------------------ stings (called with this = generator)
// Each returns its length in seconds (the score stays ducked meanwhile).
function stingLine(gen, sec, line, t, e, inst, mult, vel, bus) {
  for (const n of line.notes) {
    if (n.deg < 0) continue;
    const f = sec.tonic * mult * Math.pow(2, n.oct) * sec.mode[n.deg];
    gen._voice(inst, t + n.at * e, f, n.dur * e, vel * (n.at % 3 === 0 ? 1 : 0.88), bus, 0);
  }
}
const STINGS = {
  // star unlocked: the main head, quick and bright, landing on the octave with a glass arpeggio above
  star(t, sec) {
    const e = 0.13, B = this.bus.sting, hz = (d, o, m) => sec.tonic * m * Math.pow(2, o) * sec.mode[d];
    stingLine(this, sec, L.STAR, t, e, 'cithare', 4, 1, B);
    this._cor(t, hz(0, 0, 2), 12 * e, 0.5, B, 0);
    this._cor(t + 6 * e, hz(4, 0, 2), 6 * e, 0.42, B, 0);
    this._nappe(t + 6 * e, COLOR_TOKS.I.map((n) => hz(n.deg, n.oct, 2)), 8 * e, 0.9, B);
    [[0, 1], [2, 1], [4, 1], [0, 2]].forEach(([d, o], i) => this._verre(t + 6 * e + 0.07 * i, hz(d, o, 4), 2, 0.42 - i * 0.05, B, 0));
    return 12 * e + 0.6;
  },
  // mission done: a rising answer from the theme, resolved on the octave
  mission(t, sec) {
    const e = 0.14, B = this.bus.sting, hz = (d, o, m) => sec.tonic * m * Math.pow(2, o) * sec.mode[d];
    stingLine(this, sec, L.MISSION, t, e, 'cithare', 4, 0.9, B);
    this._verre(t + 3 * e, hz(0, 1, 4), 3, 0.32, B, 0);
    this._cor(t, hz(0, 0, 2), 6 * e, 0.38, B, 0);
    return 7 * e + 0.4;
  },
  // night report: the alphorn chord settles onto the tonic under the theme's last two bars
  report(t, sec) {
    const e = 0.3, B = this.bus.sting, hz = (d, o, m) => sec.tonic * m * Math.pow(2, o) * sec.mode[d];
    this._nappe(t, COLOR_TOKS.I7.map((n) => hz(n.deg, n.oct, 2)), 5 * e, 0.8, B);
    this._nappe(t + 5 * e, COLOR_TOKS.I.map((n) => hz(n.deg, n.oct, 2)), 6 * e, 0.8, B);
    stingLine(this, sec, L.REPORT, t, e, 'cithare', 4, 0.62, B);
    this._cor(t, hz(0, 0, 1), 11 * e, 0.4, B, 0);
    this._verre(t + 6 * e, hz(0, 1, 4), 6, 0.3, B, 0);
    return 12 * e;
  },
};

function keyName(f) {
  const m = Math.round(69 + 12 * Math.log2(f / 440));
  return NOTE_NAMES[((m % 12) + 12) % 12];
}

export default MusicGenerator;
