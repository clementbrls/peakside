// Procedural sound effects + ambience (wind, crowd). No game imports: usable standalone.
// Usage: const sfx = new Sfx(ctx, { sfx: node, amb: node }); sfx.play('click'); sfx.startAmbience();

const MIN = 0.0001;

function makeNoise(ctx, seconds, brown) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
  }
  // crossfade the tail into the head so the loop point does not click
  const f = Math.min(2048, len >> 2);
  for (let i = 0; i < f; i++) { const k = i / f; d[len - f + i] = d[len - f + i] * (1 - k) + d[i] * k; }
  return buf;
}

export class Sfx {
  constructor(ctx, outs = {}) {
    this.ctx = ctx;
    const dest = ctx.destination;
    this.sfxOut = outs.sfx || dest;
    this.ambOut = outs.amb || dest;
    this.white = makeNoise(ctx, 1.5, false);
    this.brown = makeNoise(ctx, 6, true);
    this.ambient = null;
    this.windTarget = 0.25;
    this.crowdTarget = 0;
    this.lastPlay = {};
    this.rotor = null;   // rescue helicopter loop (setRotor)
  }

  // ---------- helpers ----------
  _env(g, t, a, peak, dur) {
    g.gain.setValueAtTime(MIN, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(MIN, t + a + dur);
  }
  _end(node, stopAt, ...srcs) {
    for (const s of srcs) s.stop(stopAt);
    srcs[0].onended = () => { try { node.disconnect(); } catch (e) { /* ignore */ } };
  }
  _tone(t, { f = 440, f2 = null, type = 'sine', a = 0.004, dur = 0.2, vol = 0.2, lp = 0, out = this.sfxOut }) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + a + dur);
    const g = ctx.createGain(); this._env(g, t, a, vol, dur);
    let last = o;
    if (lp) { const l = ctx.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = lp; o.connect(l); last = l; }
    last.connect(g); g.connect(out);
    o.start(t); this._end(g, t + a + dur + 0.05, o);
  }
  _bell(t, f, vol = 0.12, dur = 1.2, out = this.sfxOut) {
    const parts = [[1, 1], [2.76, 0.4], [5.4, 0.2], [8.93, 0.08]];
    for (const [r, v] of parts) this._tone(t, { f: f * r, a: 0.003, dur: dur / (1 + r * 0.25), vol: vol * v, out });
  }
  _noise(t, { dur = 0.1, vol = 0.2, type = 'bandpass', f = 1000, f2 = null, q = 1, a = 0.002, out = this.sfxOut }) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = this.white;
    s.loopStart = 0; s.loop = true;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.Q.value = q;
    fl.frequency.setValueAtTime(f, t);
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + a + dur);
    const g = ctx.createGain(); this._env(g, t, a, vol, dur);
    s.connect(fl); fl.connect(g); g.connect(out);
    s.start(t, Math.random()); this._end(g, t + a + dur + 0.05, s);
  }

  // ---------- effects ----------
  play(name, when) {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed') return;
    const now = ctx.currentTime;
    // anti-spam: identical effect within 40 ms is ignored
    if (now - (this.lastPlay[name] || -1) < 0.04) return;
    this.lastPlay[name] = now;
    const t = Math.max(when || 0, now) + 0.005;
    const fn = this['_fx_' + name] || this['_fx_' + String(name).split('-')[0]]; // 'error-light' → error
    if (fn) fn.call(this, t);
  }

  static get names() {
    return ['click', 'snap', 'build', 'cash', 'error', 'bell', 'demolish', 'toast', 'mission', 'morning', 'dusk', 'report', 'fanfare', 'whistle', 'alarm', 'rescue', 'heli'];
  }

  /** ski patrol dispatch: two short whistle blasts */
  _fx_whistle(t) {
    for (const d of [0, 0.22]) {
      this._tone(t + d, { f: 2650, f2: 2550, type: 'square', dur: 0.14, vol: 0.05, lp: 3800 });
      this._noise(t + d, { dur: 0.14, vol: 0.03, f: 2600, q: 8 });
    }
  }
  /** ski patrol: an injured skier no patrol can reach (two-tone siren, soft) */
  _fx_alarm(t) {
    for (let i = 0; i < 2; i++) {
      this._tone(t + i * 0.5, { f: 740, f2: 760, type: 'triangle', dur: 0.24, vol: 0.09, lp: 2400 });
      this._tone(t + i * 0.5 + 0.25, { f: 554, f2: 570, type: 'triangle', dur: 0.24, vol: 0.09, lp: 2200 });
    }
  }
  /** ski patrol: a skier is safe (handover / brought back): soft rising chime */
  _fx_rescue(t) {
    this._bell(t, 784, 0.07, 0.8);
    this._bell(t + 0.11, 988, 0.07, 0.9);
    this._bell(t + 0.22, 1175, 0.08, 1.2);
  }
  /** ski patrol: rescue helicopter called / winching (rotor thumps fading in and out) */
  _fx_heli(t) {
    for (let i = 0; i < 12; i++) {
      const v = 0.16 * Math.sin(Math.PI * (i + 0.5) / 12);
      this._noise(t + i * 0.09, { dur: 0.07, vol: v, type: 'lowpass', f: 420, f2: 160, q: 0.8 });
      this._tone(t + i * 0.09, { f: 62, f2: 48, type: 'sine', dur: 0.07, vol: v * 0.8 });
    }
  }
  _fx_click(t) {
    this._tone(t, { f: 1500, f2: 1000, type: 'triangle', dur: 0.04, vol: 0.12, lp: 4000 });
    this._noise(t, { dur: 0.015, vol: 0.05, type: 'highpass', f: 5000 });
  }
  /** a tool end snapping onto a station / piste / village: soft two-note "click" */
  _fx_snap(t) {
    this._tone(t, { f: 880, f2: 900, type: 'sine', dur: 0.05, vol: 0.07, lp: 3000 });
    this._tone(t + 0.045, { f: 1320, f2: 1340, type: 'sine', dur: 0.07, vol: 0.06, lp: 3000 });
  }
  _fx_build(t) {
    this._tone(t, { f: 170, f2: 62, dur: 0.16, vol: 0.4, lp: 600 });
    this._noise(t, { dur: 0.06, vol: 0.18, f: 900, q: 1.2 });
    this._tone(t + 0.09, { f: 230, f2: 90, dur: 0.1, vol: 0.18, lp: 700 });
    this._noise(t + 0.09, { dur: 0.04, vol: 0.08, f: 1300, q: 1.2 });
  }
  _fx_cash(t) {
    this._noise(t, { dur: 0.05, vol: 0.07, type: 'highpass', f: 6000 });
    this._bell(t + 0.03, 1568, 0.1, 0.7);
    this._bell(t + 0.12, 2093, 0.11, 1.1);
    this._tone(t + 0.12, { f: 4186, type: 'sine', dur: 0.25, vol: 0.025 });
  }
  _fx_error(t) {
    this._tone(t, { f: 233, f2: 215, type: 'triangle', dur: 0.14, vol: 0.2, lp: 900 });
    this._tone(t + 0.15, { f: 185, f2: 165, type: 'triangle', dur: 0.2, vol: 0.2, lp: 800 });
  }
  _fx_bell(t) {
    this._bell(t, 784, 0.16, 1.8);
    this._bell(t + 0.42, 784, 0.12, 1.6);
  }
  _fx_demolish(t) {
    this._noise(t, { dur: 0.55, vol: 0.3, type: 'lowpass', f: 1800, f2: 160, q: 0.7, a: 0.01 });
    this._tone(t, { f: 110, f2: 38, dur: 0.4, vol: 0.4, lp: 400 });
    this._noise(t + 0.2, { dur: 0.25, vol: 0.12, type: 'lowpass', f: 900, f2: 200 });
  }
  _fx_toast(t) {
    this._tone(t, { f: 988, dur: 0.12, vol: 0.07 });
    this._tone(t + 0.08, { f: 1319, dur: 0.22, vol: 0.07 });
  }
  _fx_mission(t) {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((f, i) => {
      const last = i === notes.length - 1;
      const tt = t + i * 0.075;
      this._tone(tt, { f, type: 'triangle', dur: last ? 0.7 : 0.16, vol: 0.13 });
      this._tone(tt, { f: f * 2, dur: last ? 0.5 : 0.1, vol: 0.04 });
    });
  }
  _fx_fanfare(t) { // short cheerful brass-like fanfare + sparkle (lift inauguration, new star)
    const seq = [[523.25, 0, 0.1], [523.25, 0.13, 0.1], [523.25, 0.26, 0.1], [659.25, 0.4, 0.26], [783.99, 0.7, 0.16], [1046.5, 0.88, 0.75]];
    seq.forEach(([f, d, du]) => {
      this._tone(t + d, { f, type: 'sawtooth', dur: du, vol: 0.045, lp: 2200 });
      this._tone(t + d, { f: f * 2, type: 'triangle', dur: du, vol: 0.04 });
    });
    this._tone(t + 0.88, { f: 783.99, type: 'sawtooth', dur: 0.75, vol: 0.03, lp: 1800 });
    [[1568, 0.9], [2093, 1.0], [2637, 1.1]].forEach(([f, d]) => this._bell(t + d, f, 0.05, 1.1));
    this._noise(t + 0.88, { dur: 0.5, vol: 0.04, type: 'highpass', f: 6500 });
  }
  _fx_morning(t) { // gentle morning chime
    [[659.25, 0], [880, 0.3], [1318.5, 0.62]].forEach(([f, d]) => this._bell(t + d, f, 0.07, 2.2));
  }
  _fx_dusk(t) {
    [[784, 0], [587.33, 0.35]].forEach(([f, d]) => this._bell(t + d, f, 0.06, 2.0));
  }
  _fx_report(t) {
    [[523.25, 0], [659.25, 0.15], [783.99, 0.3], [1046.5, 0.45]].forEach(([f, d]) =>
      this._tone(t + d, { f, type: 'triangle', dur: 0.5, vol: 0.08, lp: 3000 }));
  }

  // ---------- ambience ----------
  startAmbience() {
    if (this.ambient) return;
    const ctx = this.ctx, t = ctx.currentTime;
    // Wind: brown noise -> lowpass with slow LFO on cutoff and gain
    const ws = ctx.createBufferSource(); ws.buffer = this.brown; ws.loop = true;
    const wf = ctx.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 500; wf.Q.value = 0.9;
    const wg = ctx.createGain(); wg.gain.value = 0;
    const wlfo = ctx.createOscillator(); wlfo.frequency.value = 0.08;
    const wlfoDepth = ctx.createGain(); wlfoDepth.gain.value = 220;
    wlfo.connect(wlfoDepth); wlfoDepth.connect(wf.frequency);
    const wlfo2 = ctx.createOscillator(); wlfo2.frequency.value = 0.13;
    const wlfo2Depth = ctx.createGain(); wlfo2Depth.gain.value = 0.05;
    wlfo2.connect(wlfo2Depth); wlfo2Depth.connect(wg.gain);
    ws.connect(wf); wf.connect(wg); wg.connect(this.ambOut);
    ws.start(t, Math.random() * 3); wlfo.start(t); wlfo2.start(t);

    // Crowd murmur: noise through 3 formant-like bandpasses with slow random-ish amplitude wobble
    const cs = ctx.createBufferSource(); cs.buffer = this.white; cs.loop = true;
    const cg = ctx.createGain(); cg.gain.value = 0;
    const lfos = [];
    [[420, 0.31], [900, 0.47], [1700, 0.23]].forEach(([f, rate]) => {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 1.4;
      const bg = ctx.createGain(); bg.gain.value = 0.35;
      const l = ctx.createOscillator(); l.frequency.value = rate;
      const ld = ctx.createGain(); ld.gain.value = 0.2;
      l.connect(ld); ld.connect(bg.gain); l.start(t); lfos.push(l);
      cs.connect(bp); bp.connect(bg); bg.connect(cg);
    });
    cg.connect(this.ambOut);
    cs.start(t, Math.random());
    this.ambient = { ws, wf, wg, wlfo, wlfo2, wlfoDepth, cs, cg, lfos };
    this._applyAmbience(1.5);
  }
  stopAmbience() {
    const a = this.ambient; if (!a) return;
    const t = this.ctx.currentTime;
    a.wg.gain.cancelScheduledValues(t); a.wg.gain.setTargetAtTime(0, t, 0.2);
    a.cg.gain.cancelScheduledValues(t); a.cg.gain.setTargetAtTime(0, t, 0.2);
    const stopAt = t + 1.5;
    [a.ws, a.wlfo, a.wlfo2, a.cs, ...a.lfos].forEach(n => { try { n.stop(stopAt); } catch (e) { /* ignore */ } });
    this.ambient = null;
  }
  /**
   * Rescue helicopter rotor loop on the sfx channel: noise + low thump chopped at the blade rate, plus a faint tail
   * rotor whine. Started on the first level > 0, stopped (after a fade) at 0.
   * @param {number} level 0..1 (loudness, from the distance to the camera)
   * @param {number} [near] 0..1: 1 = close (brighter, more whine), 0 = far (muffled)
   */
  setRotor(level, near = level) {
    const ctx = this.ctx, t = ctx.currentTime;
    level = Math.max(0, Math.min(1, +level || 0));
    let r = this.rotor;
    if (level <= 0.001) {
      if (r && !r.stopping) {
        r.stopping = true;
        r.g.gain.cancelScheduledValues(t); r.g.gain.setTargetAtTime(0, t, 0.35);
        const stopAt = t + 2;
        for (const n of r.srcs) { try { n.stop(stopAt); } catch (e) { /* ignore */ } }
        setTimeout(() => { if (this.rotor === r) this.rotor = null; }, 2100);
      }
      return;
    }
    if (!r || r.stopping) {
      if (r) { for (const n of r.srcs) { try { n.stop(); } catch (e) { /* ignore */ } } }
      const g = ctx.createGain(); g.gain.value = 0; g.connect(this.sfxOut);
      // blade chop: a square LFO (~11 Hz) opens a gain between 0.1 and 1
      const lfo = ctx.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 11;
      const chop = ctx.createGain(); chop.gain.value = 0.55;
      const depth = ctx.createGain(); depth.gain.value = 0.45;
      lfo.connect(depth); depth.connect(chop.gain);
      const ns = ctx.createBufferSource(); ns.buffer = this.white; ns.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; lp.Q.value = 0.7;
      ns.connect(lp); lp.connect(chop);
      const thump = ctx.createOscillator(); thump.type = 'sine'; thump.frequency.value = 52;
      const tg = ctx.createGain(); tg.gain.value = 0.9;
      thump.connect(tg); tg.connect(chop);
      chop.connect(g);
      // tail rotor whine
      const wh = ctx.createOscillator(); wh.type = 'sawtooth'; wh.frequency.value = 420;
      const whf = ctx.createBiquadFilter(); whf.type = 'bandpass'; whf.frequency.value = 900; whf.Q.value = 3;
      const whg = ctx.createGain(); whg.gain.value = 0;
      wh.connect(whf); whf.connect(whg); whg.connect(g);
      ns.start(t, Math.random()); lfo.start(t); thump.start(t); wh.start(t);
      r = this.rotor = { g, lp, whg, srcs: [ns, lfo, thump, wh], stopping: false };
    }
    near = Math.max(0, Math.min(1, +near || 0));
    r.g.gain.setTargetAtTime(level * 0.35, t, 0.25);
    r.lp.frequency.setTargetAtTime(280 + near * 900, t, 0.25);
    r.whg.gain.setTargetAtTime(near * near * 0.05, t, 0.25);
  }
  stopRotor() { this.setRotor(0); }

  /** weather: 'sunny' | 'cloudy' | 'snow' | 'storm' | 'blizzard' ... */
  setWeather(w) {
    const s = String(w || 'sunny').toLowerCase();
    this.windTarget = /storm|blizzard|tempete|tempête/.test(s) ? 1 : /snow|neige/.test(s) ? 0.5 : /cloud|nuage/.test(s) ? 0.35 : 0.22;
    this._applyAmbience(3);
  }
  setAmbienceLevel(l) {
    this.crowdTarget = Math.max(0, Math.min(1, +l || 0));
    this._applyAmbience(2);
  }
  _applyAmbience(tc) {
    const a = this.ambient; if (!a) return;
    const t = this.ctx.currentTime, w = this.windTarget;
    a.wg.gain.setTargetAtTime(0.1 + w * 0.5, t, tc);
    a.wf.frequency.setTargetAtTime(350 + w * 900, t, tc);
    a.wlfoDepth.gain.setTargetAtTime(150 + w * 500, t, tc);
    a.wlfo.frequency.setTargetAtTime(0.07 + w * 0.2, t, tc);
    a.cg.gain.setTargetAtTime(this.crowdTarget * 0.22, t, tc);
  }
}

export default Sfx;
