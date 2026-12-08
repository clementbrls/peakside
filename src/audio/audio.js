// AudioSystem: owns the AudioContext, mixer (master/music/sfx/ambience), limiter,
// and wires game events to the procedural music + sfx modules.
import { MusicGenerator } from './music.js';
import { Sfx } from './sfx.js';

const STORAGE_KEY = 'peakside.volume';
const DEFAULTS = { master: 0.8, music: 0.5, sfx: 0.7, ambience: 0.4, muted: false };
const CHANNELS = ['master', 'music', 'sfx', 'ambience'];
const ROTOR_RANGE = 1500;   // m from the camera: the rescue helicopter is loud below this, faint beyond

function moodForHour(h) {
  if (h >= 6 && h < 10) return 'morning';
  if (h >= 10 && h < 17) return 'day';
  if (h >= 17 && h < 20) return 'evening';
  return 'night';
}

export class AudioSystem {
  constructor(game) {
    this.game = game;
    this.ctx = null;
    this.music = null;
    this.sfx = null;
    this.vol = { ...DEFAULTS };
    this.unsubs = [];
    this._load();
    this._ambTimer = 0;
    this._lastWeather = null;
    this._onVisibility = () => this._visibility();
    this._gestureHandler = () => this.unlock();
    this._wantMusic = true;
    this._mutedSfx = {}; // sfx name -> timestamp (ms) until which it is replaced by a music sting
    this._lastReport = null;
    this._rotorLevel = 0;
  }

  init() {
    const ev = this.game?.events;
    const on = (name, fn) => { const off = ev?.on?.(name, fn); if (typeof off === 'function') this.unsubs.push(off); };
    on('sfx', (e) => this.play(e?.name));
    on('time:hour', (e) => this._setHour(e?.hour));
    on('day:start', () => { this.play('morning'); this._refreshMood(); });
    on('day:end', () => this.play('dusk'));
    // Musical cues: when the score is audible they replace the generic C-major sfx jingles,
    // so the cue is in the music's key and tuning (fallback: the sfx jingle).
    on('night:report', (r) => {
      this.music?.setMood('night');
      const key = r && r.day != null ? `${r.season}:${r.day}` : null;
      if (key && key === this._lastReport) return; // emitted twice (economy + simulation)
      this._lastReport = key;
      if (!this._sting('report')) this.play('report');
    });
    on('mission:done', () => { if (!this._sting('mission')) this.play('mission'); });
    on('stars:changed', () => this._sting('star', 'fanfare')); // the unlock modal's fanfare follows right after
    on('weather:changed', (e) => this.music?.setWeather?.(e?.today));
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._onVisibility);
      for (const t of ['pointerdown', 'keydown', 'touchstart']) {
        document.addEventListener(t, this._gestureHandler, { passive: true });
      }
    }
  }

  /** Create / resume the AudioContext. Must be called from a user gesture; safe to call repeatedly. */
  unlock() {
    try {
      if (!this.ctx) {
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AC) return;
        this._create(new AC({ latencyHint: 'playback' }));
      }
      if (this.ctx.state === 'suspended' && !(typeof document !== 'undefined' && document.hidden)) {
        const p = this.ctx.resume(); p?.catch?.(() => {});
      }
      if (this.ctx.state === 'running' || this.ctx.state === 'suspended') this._removeGestureListeners();
    } catch (e) { /* audio must never break the game */ }
  }

  _removeGestureListeners() {
    if (typeof document === 'undefined') return;
    for (const t of ['pointerdown', 'keydown', 'touchstart']) document.removeEventListener(t, this._gestureHandler);
  }

  _create(ctx) {
    this.ctx = ctx;
    const mk = () => ctx.createGain();
    this.masterGain = mk();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -10; this.limiter.knee.value = 8;
    this.limiter.ratio.value = 14; this.limiter.attack.value = 0.003; this.limiter.release.value = 0.25;
    this.masterGain.connect(this.limiter); this.limiter.connect(ctx.destination);
    this.musicGain = mk(); this.sfxGain = mk(); this.ambGain = mk();
    this.musicGain.connect(this.masterGain); this.sfxGain.connect(this.masterGain); this.ambGain.connect(this.masterGain);
    this._applyVolumes(true);
    this.music = new MusicGenerator(ctx, this.musicGain);
    this.sfx = new Sfx(ctx, { sfx: this.sfxGain, amb: this.ambGain });
    this._refreshMood();
    this.music.setWeather?.(this.game?.state?.weather?.today);
    this.sfx.setWeather(this.game?.state?.weather?.today);
    this.sfx.startAmbience();
    if (this._wantMusic) this.music.start();
  }

  _hour() {
    const h = this.game?.clock?.hour ?? this.game?.state?.time?.minutes / 60;
    return typeof h === 'number' && isFinite(h) ? h : null;
  }
  _setHour(h) {
    if (typeof h !== 'number') return;
    this.music?.setMood(moodForHour(h));
  }
  _refreshMood() {
    const h = this._hour();
    this.music?.setMood(h == null ? 'day' : moodForHour(h));
  }

  play(name) {
    if (!name || !this.sfx || this.vol.muted || this.ctx?.state !== 'running') return;
    if ((this._mutedSfx[name] || 0) > Date.now()) return;
    try { this.sfx.play(name); } catch (e) { /* ignore */ }
  }

  /** Is the score actually heard? (stings only make sense then) */
  _musicAudible() {
    return !!(this.music?.running && this.ctx?.state === 'running' && !this.vol.muted && this.vol.music > 0.03 && this.vol.master > 0.01);
  }

  /** Play a music sting; optionally silence the sfx jingle it replaces for a moment. @returns {boolean} played */
  _sting(name, replacesSfx) {
    if (!this._musicAudible()) return false;
    let ok = false;
    try { ok = !!this.music.sting?.(name); } catch (e) { /* ignore */ }
    if (ok && replacesSfx) this._mutedSfx[replacesSfx] = Date.now() + 2500;
    return ok;
  }

  update(dt, simDt) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this._rotor(simDt);
    this._ambTimer -= dt;
    if (this._ambTimer > 0) return;
    this._ambTimer = 0.5;
    try {
      const w = this.game?.state?.weather?.today;
      if (w !== this._lastWeather) { this._lastWeather = w; this.sfx?.setWeather(w); this.music?.setWeather?.(w); }
      this.sfx?.setAmbienceLevel(this._ambienceLevel());
    } catch (e) { /* ignore */ }
  }

  /** rescue helicopter loop: audible anywhere while it is out, louder near the camera; silent when paused */
  _rotor(simDt) {
    if (!this.sfx?.setRotor) return;
    const p = simDt > 0 ? this.game?.helicopter?.position?.() : null;
    const cam = this.game?.camera?.position;
    let level = 0, near = 0;
    if (p && cam) {
      const d = Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z);
      near = Math.max(0, 1 - d / ROTOR_RANGE);
      level = 0.12 + 0.88 * near * near;
    }
    if (Math.abs(level - this._rotorLevel) < 0.01 && (level > 0) === (this._rotorLevel > 0)) return;
    this._rotorLevel = level;
    try { this.sfx.setRotor(level, near); } catch (e) { /* ignore */ }
  }

  _ambienceLevel() {
    const g = this.game;
    const fn = g?.skiers?.countNear;
    if (typeof fn === 'function') {
      const tgt = g.cameraCtl?.target ?? g.cameraCtl?.focus ?? g.camera?.position;
      const x = tgt?.x ?? 0, z = tgt?.z ?? 0;
      const n = fn.call(g.skiers, x, z, 60);
      if (typeof n === 'number') return Math.min(1, n / 25);
    }
    const v = g?.state?.stats?.today?.visitors;
    return typeof v === 'number' ? Math.min(1, v / 300) : 0;
  }

  _visibility() {
    if (!this.ctx) return;
    try {
      if (document.hidden) this.ctx.suspend?.();
      else if (this.ctx.state === 'suspended') this.ctx.resume?.();
    } catch (e) { /* ignore */ }
  }

  // ---- volumes ----
  setVolume(channel, v) {
    if (!CHANNELS.includes(channel)) return;
    this.vol[channel] = Math.max(0, Math.min(1, +v || 0));
    this._applyVolumes();
    this._save();
  }
  getVolume(channel) { return this.vol[channel] ?? 0; }
  setMuted(b) { this.vol.muted = !!b; this._applyVolumes(); this._save(); }
  isMuted() { return !!this.vol.muted; }

  _applyVolumes(immediate) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, tc = immediate ? 0.001 : 0.05, v = this.vol;
    const set = (node, val) => { node.gain.cancelScheduledValues(t); node.gain.setTargetAtTime(val, t, tc); };
    set(this.masterGain, v.muted ? 0 : v.master);
    set(this.musicGain, v.music);
    set(this.sfxGain, v.sfx);
    set(this.ambGain, v.ambience);
  }

  _load() {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (raw) {
        const o = JSON.parse(raw);
        for (const k of CHANNELS) if (typeof o[k] === 'number') this.vol[k] = Math.max(0, Math.min(1, o[k]));
        this.vol.muted = !!o.muted;
      }
    } catch (e) { /* ignore */ }
  }
  _save() {
    try { globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(this.vol)); } catch (e) { /* ignore */ }
  }

  dispose() {
    for (const off of this.unsubs) { try { off(); } catch (e) { /* ignore */ } }
    this.unsubs = [];
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibility);
      this._removeGestureListeners();
    }
    try { this.music?.dispose(); this.sfx?.stopAmbience(); this.sfx?.stopRotor(); this.ctx?.close?.(); } catch (e) { /* ignore */ }
    this.ctx = null; this.music = null; this.sfx = null;
  }
}

export default AudioSystem;
