// Procedural chill / lo-fi music generator (Web Audio, no assets, no game imports).
// Lookahead scheduler: setInterval ~25 ms looks ~100 ms ahead and schedules on the AudioContext clock.
//
//   const m = new MusicGenerator(ctx, destinationNode);
//   m.start(); m.setMood('day'); m.stop();

const MIN = 0.0001;
const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const CHORDS = {
  maj7: [0, 4, 7, 11], maj9: [0, 4, 7, 11, 14],
  min7: [0, 3, 7, 10], min9: [0, 3, 7, 10, 14],
  dom7: [0, 4, 7, 10], dom9: [0, 4, 7, 10, 14],
};

// All diatonic to a major key (degrees in semitones from the key root).
const PROGRESSIONS = [
  { name: 'Imaj7-vi7-ii7-V7',  chords: [[0, 'maj9'], [9, 'min7'], [2, 'min9'], [7, 'dom9']] },
  { name: 'IVmaj7-iii7-vi7-ii7', chords: [[5, 'maj7'], [4, 'min7'], [9, 'min9'], [2, 'min7']] },
  { name: 'Imaj7-iii7-IVmaj7-V7', chords: [[0, 'maj7'], [4, 'min7'], [5, 'maj9'], [7, 'dom7']] },
  { name: 'ii7-V7-Imaj7-vi7',  chords: [[2, 'min9'], [7, 'dom9'], [0, 'maj9'], [9, 'min7']] },
  { name: 'vi7-IVmaj7-Imaj7-V7', chords: [[9, 'min9'], [5, 'maj7'], [0, 'maj7'], [7, 'dom7']] },
  { name: 'Imaj7-IVmaj7-ii7-V7', chords: [[0, 'maj7'], [5, 'maj9'], [2, 'min7'], [7, 'dom9']] },
];

const MOODS = {
  morning: { bpm: 74, padCut: 1500, keysCut: 3200, hat: 0.6, drums: 0.7, melody: 0.35, bright: 0.8 },
  day:     { bpm: 82, padCut: 2400, keysCut: 4800, hat: 1.0, drums: 1.0, melody: 0.5,  bright: 1.0 },
  evening: { bpm: 76, padCut: 1300, keysCut: 2800, hat: 0.8, drums: 0.85, melody: 0.4, bright: 0.65 },
  night:   { bpm: 70, padCut: 800,  keysCut: 2000, hat: 0.3, drums: 0.5, melody: 0.3, bright: 0.4 },
};

// layers: pad keys bass drums hats melody
const SECTION_TYPES = [
  { name: 'intro',   w: 1, layers: 'pad keys' },
  { name: 'groove',  w: 3, layers: 'pad keys bass drums hats' },
  { name: 'full',    w: 3, layers: 'pad keys bass drums hats melody' },
  { name: 'drumless', w: 2, layers: 'pad keys bass melody' },
  { name: 'bare',    w: 1.5, layers: 'keys bass hats' },
  { name: 'dream',   w: 1.5, layers: 'pad keys melody' },
];

const KEYS_PATTERNS = [
  [[0, 0.9], [6, 0.55], [10, 0.7]],
  [[0, 0.85], [3, 0.5], [8, 0.7], [11, 0.45]],
  [[0, 0.9], [7, 0.55], [12, 0.45]],
  [[0, 0.9], [8, 0.6]],
  [[2, 0.6], [6, 0.7], [10, 0.6], [14, 0.5]],
  [[0, 0.8]],
];
const BASS_PATTERNS = [
  [[0, 0, 1.6]], [[0, 0, 1.2], [10, 0, 0.8]], [[0, 0, 1], [6, 2, 0.5], [10, 0, 0.8]],
  [[0, 0, 0.9], [7, 1, 0.6], [10, 0, 0.8], [14, 2, 0.4]],
]; // [step, interval(0 root,1 fifth,2 octave), lengthInBeats]
const KICK_PATTERNS = [[0, 10], [0, 7, 10], [0, 9, 10], [0, 10, 13]];

function makeImpulse(ctx, seconds, decay) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let y = 0;
    for (let i = 0; i < len; i++) {
      const p = i / len;
      const a = Math.max(0.06, 0.85 * (1 - p)); // highs die faster than lows
      y += ((Math.random() * 2 - 1) - y) * a;
      d[i] = y * Math.pow(1 - p, decay) * (i < 400 ? i / 400 : 1);
    }
  }
  return buf;
}

export class MusicGenerator {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.dest = destination || ctx.destination;
    this.running = false;
    this.timer = null;
    this.built = false;
    this.mood = 'day';
    this.params = { ...MOODS.day };
    this.bpm = this.params.bpm;
    this.keyRoot = pick([0, 2, 5, 7, 9, 10, 3]);
    this.sectionCount = 0;
    this.lastProg = -1;
    this.lastType = '';
    this.step = 0;
    this.bar = 0;
    this.barInSection = 0;
    this.chordIdx = 0;
    this.section = null;
    this.plan = {};
    this.nextTime = 0;
    this.melodyIdx = 8;
    this.lastMelodyBar = -9;
  }

  // ------------------------------------------------------------ graph
  _build() {
    if (this.built) return;
    const ctx = this.ctx;
    this.out = ctx.createGain(); this.out.gain.value = 0; this.out.connect(this.dest);

    // reverb (generated impulse)
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = makeImpulse(ctx, 2.8, 2.6);
    this.revIn = ctx.createGain(); this.revIn.gain.value = 1;
    const revOut = ctx.createGain(); revOut.gain.value = 0.55;
    this.revIn.connect(this.reverb); this.reverb.connect(revOut); revOut.connect(this.out);

    // echo for the melody (dotted eighth)
    this.delay = ctx.createDelay(2); this.delay.delayTime.value = 0.55;
    const fb = ctx.createGain(); fb.gain.value = 0.36;
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2200;
    this.delay.connect(dlp); dlp.connect(fb); fb.connect(this.delay);
    const delOut = ctx.createGain(); delOut.gain.value = 0.5;
    dlp.connect(delOut); delOut.connect(this.out); delOut.connect(this.revIn);
    this.delayIn = ctx.createGain(); this.delayIn.connect(this.delay);

    const bus = (type, freq, vol, send, q = 0.5) => {
      const inp = ctx.createGain();
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = vol;
      inp.connect(f); f.connect(g); g.connect(this.out);
      const s = ctx.createGain(); s.gain.value = send; g.connect(s); s.connect(this.revIn);
      return { in: inp, filter: f, gain: g };
    };
    this.padBus = bus('lowpass', 1800, 0.55, 0.5);
    this.keysBus = bus('lowpass', 4000, 0.9, 0.32);
    this.bassBus = bus('lowpass', 420, 0.95, 0);
    this.drumBus = bus('lowpass', 6000, 0.8, 0.12);
    this.melBus = bus('lowpass', 3600, 0.55, 0.5);
    this.melBus.gain.connect(this.delayIn);

    // shared noise for drums
    const nl = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, nl, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nl; i++) nd[i] = Math.random() * 2 - 1;

    // vinyl crackle bed
    const cl = ctx.sampleRate * 6;
    const cb = ctx.createBuffer(1, cl, ctx.sampleRate);
    const cd = cb.getChannelData(0);
    for (let i = 0; i < cl; i++) {
      cd[i] = (Math.random() * 2 - 1) * 0.012;
      if (Math.random() < 14 / ctx.sampleRate) { // pops
        const a = rnd(0.2, 0.9) * (Math.random() < 0.5 ? 1 : -1);
        for (let k = 0; k < 40 && i + k < cl; k++) cd[i + k] += a * Math.exp(-k / rnd(2, 9));
      }
    }
    // loop seam: crossfade tail into head
    const f = 2048;
    for (let i = 0; i < f; i++) { const k = i / f; cd[cl - f + i] = cd[cl - f + i] * (1 - k) + cd[i] * k; }
    this.crackle = ctx.createBufferSource(); this.crackle.buffer = cb; this.crackle.loop = true;
    const chp = ctx.createBiquadFilter(); chp.type = 'highpass'; chp.frequency.value = 900;
    const clp = ctx.createBiquadFilter(); clp.type = 'lowpass'; clp.frequency.value = 7000;
    this.crackleGain = ctx.createGain(); this.crackleGain.gain.value = 0.14;
    this.crackle.connect(chp); chp.connect(clp); clp.connect(this.crackleGain); this.crackleGain.connect(this.out);
    this.crackle.start();
    this.built = true;
  }

  // ------------------------------------------------------------ public API
  start() {
    if (this.running) return;
    this._build();
    const ctx = this.ctx, t = ctx.currentTime;
    this.running = true;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(0.85, t + 2.5);
    this.step = 0; this.bar = 0; this.barInSection = 0; this.sectionCount = 0; this.lastType = '';
    this._newSection(true);
    this.nextTime = t + 0.15;
    this._applyMood(0.05);
    this.timer = setInterval(() => this._tick(), 25);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer); this.timer = null;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setValueAtTime(this.out.gain.value, t);
    this.out.gain.linearRampToValueAtTime(0, t + 1.2);
  }

  setMood(mood) {
    if (!MOODS[mood]) return;
    this.mood = mood;
    this.params = { ...MOODS[mood] };
    if (this.built) this._applyMood(3);
  }

  info() {
    return {
      running: this.running, mood: this.mood, bpm: Math.round(this.bpm),
      key: NOTE_NAMES[this.keyRoot] + ' major',
      section: this.section ? this.section.type.name : '-',
      progression: this.section ? this.section.prog.name : '-',
      bar: this.barInSection + 1, bars: this.section ? this.section.bars : 0,
    };
  }

  dispose() {
    this.stop();
    try { this.crackle?.stop(); this.out?.disconnect(); } catch (e) { /* ignore */ }
    this.built = false;
  }

  // ------------------------------------------------------------ structure
  _applyMood(tc) {
    const t = this.ctx.currentTime, p = this.params;
    this.padBus.filter.frequency.setTargetAtTime(p.padCut, t, tc);
    this.keysBus.filter.frequency.setTargetAtTime(p.keysCut, t, tc);
    this.drumBus.filter.frequency.setTargetAtTime(2500 + 4000 * p.bright, t, tc);
    this.melBus.filter.frequency.setTargetAtTime(1800 + 2500 * p.bright, t, tc);
    this.crackleGain.gain.setTargetAtTime(this.mood === 'night' ? 0.2 : 0.13, t, tc);
  }

  _newSection(first) {
    const prev = this.section;
    // rare key change (up a fourth/fifth/whole tone/down a minor third), never at the very first section
    if (!first && this.sectionCount % 3 === 2 && Math.random() < 0.4) {
      this.keyRoot = (this.keyRoot + pick([5, 7, 2, 9])) % 12;
      this.melodyIdx = 8;
    }
    let pi; do { pi = Math.floor(Math.random() * PROGRESSIONS.length); } while (pi === this.lastProg && PROGRESSIONS.length > 1);
    this.lastProg = pi;
    // weighted section type, never same twice
    let type;
    if (first) type = SECTION_TYPES[0];
    else {
      const pool = SECTION_TYPES.filter((s) => s.name !== this.lastType);
      let sum = pool.reduce((a, s) => a + s.w, 0), r = Math.random() * sum;
      type = pool.find((s) => (r -= s.w) < 0) || pool[0];
    }
    this.lastType = type.name;
    const bars = first ? 8 : pick([8, 8, 12, 16, 16]);
    this.section = {
      type, prog: PROGRESSIONS[pi], bars,
      layers: new Set(type.layers.split(' ')),
      slow: type.name === 'dream' || (type.name === 'intro') || Math.random() < 0.2, // chord every 2 bars
      keysPats: [pick(KEYS_PATTERNS), pick(KEYS_PATTERNS)],
      bassPat: pick(BASS_PATTERNS),
      kickPat: pick(KICK_PATTERNS),
      rim: Math.random() < 0.4,
      keysOct: Math.random() < 0.25 ? 12 : 0,
    };
    this.barInSection = 0; this.chordIdx = 0;
    this.sectionCount++;
    void prev;
  }

  _chordRootMidi(offset) { // key root placed in 41..52 range
    let k = this.keyRoot; if (k > 6) k -= 12;
    return 48 + k + offset;
  }

  // ------------------------------------------------------------ scheduler
  _tick() {
    if (!this.running) return;
    const ctx = this.ctx;
    if (this.nextTime < ctx.currentTime - 0.25) this.nextTime = ctx.currentTime + 0.05; // fell behind (tab throttled)
    let guard = 0;
    while (this.nextTime < ctx.currentTime + 0.1 && guard++ < 8) {
      const stepDur = 60 / this.bpm / 4;
      this._scheduleStep(this.step, this.nextTime, stepDur);
      this.nextTime += stepDur;
      this.bpm += (this.params.bpm - this.bpm) * 0.004;
      this.step = (this.step + 1) % 16;
    }
  }

  _scheduleStep(step, t0, stepDur) {
    const beat = stepDur * 4, barDur = beat * 4;
    if (step === 0) this._onBar(t0, barDur);
    const sec = this.section, L = sec.layers, p = this.params;
    // lo-fi swing on off-beat 16ths + human jitter
    const t = Math.max(this.ctx.currentTime, t0 + (step % 2 ? stepDur * 0.16 : 0) + rnd(-0.004, 0.004));

    if (L.has('drums') && Math.random() < p.drums + 0.05) this._drums(step, t, stepDur, sec);
    if (L.has('hats')) this._hats(step, t, sec, p);
    const plan = this.plan;
    if (L.has('keys') && plan.keys) {
      for (const [s, v] of plan.keys) if (s === step) this._keys(t, plan.keysNotes, v, beat);
    }
    if (L.has('bass') && plan.bass) {
      for (const [s, iv, len] of plan.bass) if (s === step) this._bass(t, plan.bassNote, iv, len * beat);
    }
    if (plan.melody) for (const n of plan.melody) if (n.step === step) this._melody(t, n.midi, n.len * beat);
  }

  _onBar(t, barDur) {
    const sec = this.section;
    if (this.barInSection >= sec.bars) this._newSection(false);
    const s = this.section;
    const chordBars = s.slow ? 2 : 1;
    const newChord = this.barInSection % chordBars === 0;
    if (newChord && this.barInSection > 0) this.chordIdx = (this.chordIdx + 1) % 4;
    const [off, type] = s.prog.chords[this.chordIdx];
    const root = this._chordRootMidi(off);
    const ivs = CHORDS[type];
    const keyNotes = ivs.slice(1).map((i) => root + 12 + i + (this.mood === 'night' ? 0 : s.keysOct));
    // trim keys voicing to 3-4 notes (keep 3rd, 7th, plus 5th or 9th)
    const keysNotes = keyNotes.length > 3 ? [keyNotes[0], keyNotes[2], keyNotes[3] ?? keyNotes[1]] : keyNotes;
    let bassNote = root - 12; while (bassNote > 43) bassNote -= 12; while (bassNote < 31) bassNote += 12;
    this.plan.keys = s.keysPats[this.bar % 2 === 0 ? 0 : (Math.random() < 0.6 ? 1 : 0)];
    this.plan.keysNotes = keysNotes;
    this.plan.bass = s.bassPat;
    this.plan.bassNote = bassNote;

    if (s.layers.has('pad') && newChord) {
      const padNotes = [root + 12, ...ivs.slice(1, 4).map((i) => root + 12 + i)].concat(Math.random() < 0.5 ? [root + 24] : []);
      this._pad(t, padNotes, barDur * chordBars);
    }

    // sparse melody phrase
    this.plan.melody = null;
    if (s.layers.has('melody') && this.bar - this.lastMelodyBar >= 2 && Math.random() < this.params.melody
        && this.barInSection < s.bars - 1) {
      this.plan.melody = this._makePhrase();
      this.lastMelodyBar = this.bar;
    }
    this.bar++; this.barInSection++;
  }

  _makePhrase() {
    const pent = [0, 2, 4, 7, 9];
    const base = 60 + (this.keyRoot > 6 ? this.keyRoot - 12 : this.keyRoot); // ladder start
    const ladder = []; for (let o = 0; o < 3; o++) for (const d of pent) ladder.push(base + o * 12 + d);
    const n = pick([2, 3, 3, 4, 5]);
    const slots = [0, 2, 3, 4, 6, 8, 10, 12].sort(() => Math.random() - 0.5).slice(0, n).sort((a, b) => a - b);
    let idx = Math.max(4, Math.min(ladder.length - 3, this.melodyIdx));
    return slots.map((step, i) => {
      idx = Math.max(3, Math.min(ladder.length - 2, idx + pick([-2, -1, -1, 0, 1, 1, 2])));
      const next = slots[i + 1] ?? 16;
      this.melodyIdx = idx;
      return { step, midi: ladder[idx], len: Math.min(2.2, Math.max(0.5, (next - step) / 4 * 1.4)) };
    });
  }

  // ------------------------------------------------------------ voices
  _pad(t, notes, dur) {
    const ctx = this.ctx, a = 1.0, end = t + dur + 0.9;
    for (const m of notes) {
      const f = mtof(m);
      const g = ctx.createGain();
      g.gain.setValueAtTime(MIN, t);
      g.gain.linearRampToValueAtTime(0.05 / Math.sqrt(notes.length / 4), t + a);
      g.gain.setValueAtTime(0.05 / Math.sqrt(notes.length / 4), t + dur - 0.1);
      g.gain.linearRampToValueAtTime(MIN, end);
      const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = f; o1.detune.value = rnd(4, 9);
      const o2 = ctx.createOscillator(); o2.type = 'sawtooth'; o2.frequency.value = f; o2.detune.value = -rnd(4, 9);
      const o3 = ctx.createOscillator(); o3.type = 'triangle'; o3.frequency.value = f / 2;
      const g3 = ctx.createGain(); g3.gain.value = 0.9;
      o1.connect(g); o2.connect(g); o3.connect(g3); g3.connect(g);
      g.connect(this.padBus.in);
      [o1, o2, o3].forEach((o) => { o.start(t); o.stop(end + 0.05); });
      o1.onended = () => { try { g.disconnect(); } catch (e) { /* ignore */ } };
    }
  }

  _keys(t, notes, vel, beat) {
    const ctx = this.ctx;
    const v = vel * rnd(0.75, 1) * (0.5 + 0.5 * this.params.bright);
    notes.forEach((m, i) => {
      const ts = t + i * rnd(0.008, 0.02);
      const f = mtof(m), dur = Math.min(2.2, beat * 1.6);
      const g = ctx.createGain();
      g.gain.setValueAtTime(MIN, ts);
      g.gain.linearRampToValueAtTime(0.085 * v, ts + 0.006);
      g.gain.exponentialRampToValueAtTime(MIN, ts + dur + 0.2);
      const car = ctx.createOscillator(); car.frequency.value = f;
      const mod = ctx.createOscillator(); mod.frequency.value = f; // ratio 1 -> classic EP "bark"
      const mg = ctx.createGain();
      mg.gain.setValueAtTime(f * 1.4 * v, ts);
      mg.gain.exponentialRampToValueAtTime(f * 0.12, ts + 0.35);
      mod.connect(mg); mg.connect(car.frequency);
      const tine = ctx.createOscillator(); tine.frequency.value = f * 7.02;
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.18 * v, ts);
      tg.gain.exponentialRampToValueAtTime(MIN, ts + 0.12);
      tine.connect(tg); tg.connect(g);
      car.connect(g); g.connect(this.keysBus.in);
      const stop = ts + dur + 0.3;
      car.start(ts); mod.start(ts); tine.start(ts);
      car.stop(stop); mod.stop(stop); tine.stop(ts + 0.2);
      car.onended = () => { try { g.disconnect(); mg.disconnect(); tg.disconnect(); } catch (e) { /* ignore */ } };
    });
  }

  _bass(t, base, kind, len) {
    const ctx = this.ctx;
    const m = base + (kind === 1 ? 7 : kind === 2 ? 12 : 0);
    const f = mtof(m), dur = Math.max(0.2, len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(MIN, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.02);
    g.gain.setTargetAtTime(0.0, t + dur * 0.6, dur * 0.2);
    g.gain.linearRampToValueAtTime(0, t + dur + 0.25);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f * 2;
    const g2 = ctx.createGain(); g2.gain.value = 0.18;
    o.connect(g); o2.connect(g2); g2.connect(g); g.connect(this.bassBus.in);
    o.start(t); o2.start(t); o.stop(t + dur + 0.3); o2.stop(t + dur + 0.3);
    o.onended = () => { try { g.disconnect(); g2.disconnect(); } catch (e) { /* ignore */ } };
  }

  _melody(t, m, dur) {
    const ctx = this.ctx, f = mtof(m);
    const g = ctx.createGain();
    g.gain.setValueAtTime(MIN, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.015);
    g.gain.exponentialRampToValueAtTime(MIN, t + dur + 0.6);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f;
    const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 2;
    const g2 = ctx.createGain(); g2.gain.value = 0.2;
    // very gentle vibrato that fades in
    const lfo = ctx.createOscillator(); lfo.frequency.value = 5;
    const ld = ctx.createGain(); ld.gain.setValueAtTime(0, t); ld.gain.linearRampToValueAtTime(f * 0.004, t + dur);
    lfo.connect(ld); ld.connect(o.frequency);
    o.connect(g); o2.connect(g2); g2.connect(g); g.connect(this.melBus.in);
    const stop = t + dur + 0.7;
    o.start(t); o2.start(t); lfo.start(t); o.stop(stop); o2.stop(stop); lfo.stop(stop);
    o.onended = () => { try { g.disconnect(); g2.disconnect(); ld.disconnect(); } catch (e) { /* ignore */ } };
  }

  _noiseHit(t, { type, f, q = 1, vol, dur, f2 }) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.setValueAtTime(f, t); fl.Q.value = q;
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(MIN, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.002);
    g.gain.exponentialRampToValueAtTime(MIN, t + dur);
    s.connect(fl); fl.connect(g); g.connect(this.drumBus.in);
    s.start(t, Math.random() * 0.8); s.stop(t + dur + 0.02);
    s.onended = () => { try { g.disconnect(); } catch (e) { /* ignore */ } };
  }

  _kick(t, vel) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(125, t);
    o.frequency.exponentialRampToValueAtTime(44, t + 0.1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(MIN, t);
    g.gain.linearRampToValueAtTime(0.7 * vel, t + 0.004);
    g.gain.exponentialRampToValueAtTime(MIN, t + 0.38);
    o.connect(g); g.connect(this.drumBus.in);
    o.start(t); o.stop(t + 0.42);
    o.onended = () => { try { g.disconnect(); } catch (e) { /* ignore */ } };
  }

  _snare(t, vel, rim) {
    if (rim) {
      const ctx = this.ctx;
      const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 820;
      const g = ctx.createGain();
      g.gain.setValueAtTime(MIN, t); g.gain.linearRampToValueAtTime(0.16 * vel, t + 0.002);
      g.gain.exponentialRampToValueAtTime(MIN, t + 0.06);
      o.connect(g); g.connect(this.drumBus.in); o.start(t); o.stop(t + 0.08);
      o.onended = () => { try { g.disconnect(); } catch (e) { /* ignore */ } };
      this._noiseHit(t, { type: 'bandpass', f: 2600, q: 1.5, vol: 0.12 * vel, dur: 0.07 });
    } else {
      this._noiseHit(t, { type: 'bandpass', f: 1900, q: 0.7, vol: 0.28 * vel, dur: 0.2 });
      const ctx = this.ctx;
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(210, t); o.frequency.exponentialRampToValueAtTime(150, t + 0.08);
      const g = ctx.createGain();
      g.gain.setValueAtTime(MIN, t); g.gain.linearRampToValueAtTime(0.2 * vel, t + 0.003);
      g.gain.exponentialRampToValueAtTime(MIN, t + 0.12);
      o.connect(g); g.connect(this.drumBus.in); o.start(t); o.stop(t + 0.15);
      o.onended = () => { try { g.disconnect(); } catch (e) { /* ignore */ } };
    }
  }

  _drums(step, t, stepDur, sec) {
    const night = this.mood === 'night';
    if (sec.kickPat.includes(step)) this._kick(t, step === 0 ? 1 : rnd(0.55, 0.85));
    if ((step === 4 || step === 12) && !(night && Math.random() < 0.5)) this._snare(t, rnd(0.8, 1), sec.rim);
    else if (step === 15 && Math.random() < 0.18) this._snare(t, 0.3, true); // ghost
  }

  _hats(step, t, sec, p) {
    if (Math.random() > p.hat) return;
    if (step % 2 === 0) {
      const accent = step % 4 === 0 ? 1 : 0.65;
      if (step === 14 && Math.random() < 0.2) this._noiseHit(t, { type: 'highpass', f: 7500, vol: 0.05, dur: 0.22 }); // open
      else this._noiseHit(t, { type: 'highpass', f: 8000, vol: 0.055 * accent * rnd(0.7, 1), dur: 0.035 });
    } else if (Math.random() < 0.14) {
      this._noiseHit(t, { type: 'highpass', f: 9000, vol: 0.03, dur: 0.025 });
    }
  }
}

export default MusicGenerator;
