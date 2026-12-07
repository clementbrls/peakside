// Developer mode: game manipulation helpers (no DOM). One DevTools per running game, exposed as `game.dev`
// (console: __peakside.dev.addSnow(30), __peakside.dev.setSpeed(16)...). Everything goes through the real game APIs
// when they exist; every runtime-only tweak (speed override, multipliers) is undone by dispose().
import { TIME, WEATHER, PISTE, LIFTS, LEVEL_MIX, INVESTORS, BUILDINGS } from '../../config/balance.js';
import { BAND_M, snowDatum, depthAtBands, naturalDepthAt } from '../../sim/snow.js';
import { exportToFile } from '../../core/save.js';
import { MAPS, getMap } from '../../config/maps.js';
import { isProcedural, isResortMap, normalizeSeed, normalizeSite, randomSeed, RESORT_IDS } from '../../world/procgen.js';
import { realAlt } from '../../world/altitude.js';
import { t } from '../../core/i18n.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

/** speeds offered by the panel: 0 = pause; 1/2/4 are the game's own; the others are a dev-only runtime override */
export const DEV_SPEEDS = [0, 1, 2, 4, 8, 16, 32];
const SUB_SIM = 0.25;   // max simulated seconds per sub-step above x4 (skiers clamp their own step to 0.5 s)
const MAX_SUB = 16;     // max sub-steps per frame (a frame is clamped to 0.1 s real)

// skier states (src/sim/skiers.js, STATE_NAMES order) grouped for the counters
const ST = { arriving: 0, ticket: 1, rental: 2, lesson: 3, choose: 4, walk: 5, queue: 6, ride: 7, ski: 8, eat: 9, leaving: 10, gone: 11, stuck: 12 };

export class DevTools {
  /** @param {object} game @param {(msg:string)=>void} [say] status line callback */
  constructor(game, say) {
    this.game = game;
    this.say = say || (() => {});
    // speed override
    this.speedMult = 0;          // > 4 while the dev override is active
    this.substeps = true;        // split frames above x4 into stable sub-steps
    this._selfSet = false;
    this._pausedOverride = false;
    // frame hooks (fps / update / render timings, snowfall hiding, sub-steps)
    this._hooked = false;
    this._origUpdate = null; this._origRender = null;
    this.frame = { ms: 0, upd: 0, rend: 0, last: 0, calls: 0, tris: 0 };
    this.hideSnowfall = false;
    // multipliers (runtime only)
    this.arrivalsMult = 1;
    this.liftThroughputAll = 1;
    this.liftThroughput = new Map();   // liftId -> multiplier
    this._baseMix = LEVEL_MIX.slice();
    this._demandWrapped = false;
    this._turbo = null;
    this._offs = [];
    this._offs.push(game.events.on('speed:changed', (e) => this._onSpeedChanged(e)));
    this._offs.push(game.events.on('lifts:changed', () => this._applyLiftMult()));
    // a new travel scale re-times every lift (_setupTiming resets the interval): re-apply the throughput multipliers
    this._offs.push(game.events.on('travel:changed', () => this._applyLiftMult()));
  }

  get s() { return this.game.state; }
  /** travel time scale (balance.js TRAVEL, via game.setTravelScale; runtime only, kept across new games until reload) */
  get liftSpeedMult() { return this.game.travelScale().lift; }
  get skiMult() { return this.game.travelScale().ski; }
  get walkMult() { return this.game.travelScale().walk; }

  // ================================================================== frame hooks
  /** wrap game.update / game.render (timings, sub-steps, snowfall hiding). Idempotent. */
  installFrameHooks() {
    const g = this.game;
    if (this._hooked) return;
    this._hooked = true;
    this._origUpdate = g.update;
    this._origRender = g.render;
    const f = this.frame;
    g.update = (dt) => {
      const now = performance.now();
      if (f.last) f.ms += (now - f.last - f.ms) * 0.06;
      f.last = now;
      let k = 1;
      if (this.speedMult > 4 && this.substeps && !g.clock.paused) k = clamp(Math.ceil((dt * g.clock.speed) / SUB_SIM), 1, MAX_SUB);
      if (k === 1) this._origUpdate(dt);
      else { const h = dt / k; for (let i = 0; i < k; i++) this._origUpdate(h); }
      f.upd += (performance.now() - now - f.upd) * 0.1;
    };
    g.render = () => {
      const sn = this.hideSnowfall ? g.scenery?.snow : null;
      const was = sn ? sn.visible : false;
      if (sn) sn.visible = false;
      const t0 = performance.now();
      this._origRender();
      f.rend += (performance.now() - t0 - f.rend) * 0.1;
      if (sn) sn.visible = was;
      const info = g.renderer?.info?.render;
      if (info) { f.calls = info.calls; f.tris = info.triangles; }
    };
  }

  uninstallFrameHooks() {
    if (!this._hooked) return;
    this._hooked = false;
    this.game.update = this._origUpdate;
    this.game.render = this._origRender;
    this._origUpdate = this._origRender = null;
  }

  // ================================================================== time
  /** effective speed multiplier (0 when paused) */
  effectiveSpeed() {
    const c = this.game.clock;
    return this.s.time.speed === 0 ? 0 : c.speed;
  }

  /** @param {number} mult one of DEV_SPEEDS */
  setSpeed(mult) {
    const c = this.game.clock;
    this._clearOverride();
    this._pausedOverride = false;
    if (!(mult > 0)) { c.setSpeed(0); return; }
    const idx = TIME.SPEEDS.indexOf(mult);
    if (idx >= 0) { c.setSpeed(idx); return; }
    // very fast: the saved state keeps the top index (x4) so saves stay valid; the multiplier is runtime-only
    this._selfSet = true;
    c.setSpeed(TIME.SPEEDS.length - 1);
    this._selfSet = false;
    this.speedMult = mult;
    Object.defineProperty(c, 'speed', { get: () => mult, configurable: true });
    this.installFrameHooks();
  }

  _clearOverride() {
    if (!this.speedMult) return;
    delete this.game.clock.speed; // back to the prototype getter
    this.speedMult = 0;
  }

  _onSpeedChanged(e) {
    if (this._selfSet || !this.speedMult) { if (!this.speedMult) this._pausedOverride = false; return; }
    const idx = e ? e.speed : this.s.time.speed;
    if (idx === 0) { this._pausedOverride = true; return; }                   // paused: keep the override
    if (idx === TIME.SPEEDS.length - 1 && this._pausedOverride) { this._pausedOverride = false; return; } // resumed
    this._pausedOverride = false;
    this._clearOverride();
  }

  /** jump to a clock time (minutes) during the day */
  setHour(min) {
    const g = this.game, t0 = this.s.time;
    if (t0.phase !== 'day') return false;
    min = clamp(Math.round(min), TIME.DAY_START_MIN, TIME.DAY_END_MIN - 1);
    const prev = t0.minutes;
    t0.minutes = min;
    if (prev < TIME.LAST_RIDE_MIN && min >= TIME.LAST_RIDE_MIN) g.events.emit('lifts:closing');
    return true;
  }

  /** ends the day exactly like the clock does (phase night + `day:end` -> simulation night pipeline) */
  endDay() {
    const t0 = this.s.time;
    if (t0.phase !== 'day') return false;
    t0.minutes = TIME.DAY_END_MIN;
    t0.phase = 'night';
    this.game.events.emit('day:end');
    return true;
  }

  /** end the day (if needed) and start the next one, through simulation.startNextDay() */
  nextDay() { return this.skipDays(1) > 0; }

  /**
   * Skips n days through the real night pipeline (day:end -> weather.night + economy.night + events -> startNextDay).
   * The skipped days are not simulated hour by hour (nobody skis): use turbo() for that. Stops at the season end.
   * @returns {number} days actually skipped
   */
  skipDays(n) {
    const sim = this.game.simulation, t0 = this.s.time, opt = this.s.options;
    const prev = opt ? opt.nightReport : undefined;
    if (opt) opt.nightReport = false; // no report cards while skipping
    let done = 0;
    try {
      for (let i = 0; i < n; i++) {
        if (t0.phase === 'offseason') break;
        if (t0.phase === 'day') this.endDay();
        if (t0.phase !== 'night') break;
        if (!sim.startNextDay()) break; // season end: the season report takes over
        done++;
      }
    } catch (e) { console.error('[dev] skipDays', e); } finally { if (opt && prev !== undefined) opt.nightReport = prev; }
    return done;
  }

  /** runs to the end of the season; closes the season report and starts the next season */
  nextSeason() {
    const g = this.game, sim = g.simulation;
    this.skipDays(TIME.SEASON_DAYS + 2);
    if (this.s.time.phase !== 'offseason') return false;
    try { g.ui?.report?.current?.close?.(); } catch (e) { /* the modal may already be gone */ }
    return !!sim.startNextSeason();
  }

  /**
   * Real simulation of n days at the fastest stable step (time-sliced, the UI stays responsive).
   * Night reports are muted meanwhile. Stops at the season end, on stopTurbo(), or when a modal freezes the clock.
   */
  startTurbo(days) {
    if (this._turbo) return false;
    const g = this.game, t0 = this.s.time, opt = this.s.options;
    if (t0.phase === 'offseason') return false;
    this._clearOverride();
    const prevSpeed = t0.speed || 1;
    g.clock.setSpeed(TIME.SPEEDS.length - 1);
    const prevNR = opt ? opt.nightReport : undefined;
    if (opt) opt.nightReport = false;
    const tb = { left: Math.max(1, days | 0), total: Math.max(1, days | 0), timer: 0, prevSpeed, prevNR, offs: [] };
    this._turbo = tb;
    tb.offs.push(g.events.on('day:start', () => { tb.left--; if (tb.left <= 0) this.stopTurbo(); }));
    tb.offs.push(g.events.on('season:end', () => this.stopTurbo()));
    const step = () => {
      if (this._turbo !== tb) return;
      if (g.clock.hold) { tb.timer = setTimeout(step, 150); return; } // a modal froze the clock: wait
      const upd = this._origUpdate || g.update;
      const start = performance.now();
      while (this._turbo === tb && performance.now() - start < 24) upd(0.1);
      if (this._turbo === tb) tb.timer = setTimeout(step, 0);
    };
    tb.timer = setTimeout(step, 0);
    return true;
  }

  stopTurbo() {
    const tb = this._turbo;
    if (!tb) return;
    this._turbo = null;
    clearTimeout(tb.timer);
    for (const off of tb.offs) off();
    const opt = this.s.options;
    if (opt && tb.prevNR !== undefined) opt.nightReport = tb.prevNR;
    this.game.clock.setSpeed(tb.prevSpeed);
  }

  get turbo() { return this._turbo; }

  // ================================================================== weather & snow
  _weatherChanged() {
    const w = this.s.weather;
    this.game.events.emit('weather:changed', { today: w.today, forecast: w.forecast });
  }

  forceToday(id) {
    if (!WEATHER.STATES.includes(id)) return;
    this.s.weather.today = id;
    this._weatherChanged();
  }

  forceForecast(i, id) {
    const w = this.s.weather;
    if (!WEATHER.STATES.includes(id) || !Array.isArray(w.forecast)) return;
    w.forecast[clamp(i | 0, 0, w.forecast.length - 1)] = id;
    this._weatherChanged();
  }

  /** shifts today's village temperature and the persistent warm/cold anomaly (so the spell lasts a few days) */
  setVillageTemp(value) {
    const w = this.s.weather;
    const d = value - w.tempBase;
    w.tempBase = r1(value);
    w.tempAnom = r2((w.tempAnom || 0) + d);
    this._weatherChanged();
  }

  /** natural snow profile after any change: villageDepth, pistes (depth / auto close-open like the night), visuals */
  snowTouched(bands = true) {
    const g = this.game, w = g.weather;
    if (!w) return;
    w.ensureBands();
    w.refreshPistes();
    this._pisteRules();
    w._snowChanged(bands);
  }

  /** the night's auto-close / reopen rule on the bottom depth, applied right now */
  _pisteRules() {
    let changed = false;
    for (const p of this.s.pistes) {
      const depth = p.snowDepth == null ? 99 : p.snowDepth;
      if (depth < PISTE.CLOSE_BELOW_CM && p.open !== false) { p.open = false; p.autoClosed = true; changed = true; }
      else if (p.autoClosed && depth >= PISTE.CLOSE_BELOW_CM + 5) { p.open = true; p.autoClosed = false; changed = true; }
    }
    if (changed) this.game.events.emit('pistes:changed', { id: null });
  }

  /** fresh snowfall: +cm on every altitude band (powder day, pistes back to full quality like a real snowfall) */
  addSnow(cm) {
    const w = this.s.weather, bands = this.game.weather.ensureBands();
    for (let i = 0; i < bands.length; i++) bands[i] = r1(clamp(bands[i] + cm, 0, WEATHER.MAX_DEPTH_CM));
    if (cm > 0) {
      w.freshSnowCm = Math.max(w.freshSnowCm || 0, cm);
      if (cm >= PISTE.FRESH_SNOW_RESET_CM) for (const p of this.s.pistes) p.quality = 1;
    }
    this.snowTouched(true);
  }

  /** profile = village depth + gradient per 100 m (the climate reference altitude is the snow datum) */
  setSnowProfile(villageCm, per100m) {
    const bands = this.game.weather.ensureBands(), d = snowDatum();
    for (let b = 0; b < bands.length; b++) bands[b] = r1(clamp(villageCm + (per100m * (b * BAND_M - d)) / 100, 0, WEATHER.MAX_DEPTH_CM));
    this.snowTouched(true);
  }

  meltAll() {
    const bands = this.game.weather.ensureBands();
    bands.fill(0);
    this.s.weather.freshSnowCm = 0;
    for (const p of this.s.pistes) p.snowExtra = 0;
    this.snowTouched(true);
  }

  /** lowest altitude (m above the village floor) with at least `cm` of natural snow; null = none, 0 = all snowy */
  snowline(cm) {
    const w = this.s.weather, top = this.game.terrain ? this.game.terrain.maxHeight : 0;
    if (naturalDepthAt(w, 0) >= cm) return 0;
    for (let y = 0; y <= top + BAND_M; y += 2) if (naturalDepthAt(w, y) >= cm) return y;
    return null;
  }

  naturalDepth(y) { return naturalDepthAt(this.s.weather, y); }

  // ================================================================== pistes
  /** patch: {extra, quality, open, groom, snowmaking, depth} (depth = wanted depth at the piste bottom, via snowExtra) */
  pisteSet(p, patch) {
    const g = this.game;
    if (!p) return;
    if (patch.depth !== undefined) {
      const low = g.weather.pisteRange(p).low;
      patch.extra = Math.max(0, patch.depth - naturalDepthAt(this.s.weather, low));
    }
    if (patch.extra !== undefined) p.snowExtra = r1(clamp(patch.extra, 0, 400));
    if (patch.quality !== undefined) p.quality = r2(clamp(patch.quality, 0, 1));
    if (patch.snowmaking !== undefined) p.snowmaking = !!patch.snowmaking;
    const pu = {};
    if (patch.open !== undefined) { pu.open = !!patch.open; p.autoClosed = false; }
    if (patch.groom !== undefined) pu.groom = !!patch.groom;
    if (Object.keys(pu).length) g.pistes.update(p.id, pu);
    g.weather.refreshPiste(p);
    g.weather._snowChanged(false);
    g.events.emit('pistes:changed', { id: p.id });
  }

  pisteAll(patch) {
    const list = this.s.pistes.slice();
    for (const p of list) this.pisteSet(p, Object.assign({}, patch));
  }

  // ================================================================== money & progression
  addMoney(n) {
    const s = this.s, g = this.game;
    if (!n) return;
    if (n > 0) g.economy.earn(n, 'dev'); // not a revenue key: moves cash only (HUD / charts untouched)
    else {
      // economy.spend() books an expense (it would pollute the day's net); the dev removal only moves cash
      s.money += n;
      g.events.emit('money:changed', { money: s.money, delta: n, category: 'dev' });
    }
  }

  setMoney(v) { this.addMoney(Math.round(v) - this.s.money); }

  setStars(n) {
    const s = this.s;
    s.stars = clamp(n | 0, 0, 5);
    this.game.events.emit('stars:changed', { stars: s.stars });
    if (this.game.economy) this.game.economy._fairDirty = true;
  }

  setReputation(v) {
    const s = this.s;
    s.reputation = r2(clamp(v, 0, 100));
    if (this.game.objectives) this.game.objectives._dirty = true;
    if (this.game.economy) this.game.economy._fairDirty = true;
  }

  /** sandbox flag: every lift / building unlocked and no construction cost (it is saved with the game) */
  setSandbox(on) {
    this.s.sandbox = !!on;
    this.game.events.emit('stars:changed', { stars: this.s.stars }); // refreshes the lock badges (no modal: stars unchanged)
  }

  /** completes the current tutorial objective exactly like ObjectivesSystem.check() does (reward included) */
  completeObjective() {
    const g = this.game, o = g.objectives;
    const cur = o?.currentMission?.();
    if (!cur) return null;
    const m = cur.mission, id = m.id, s = this.s;
    s.missions[id] = true;
    const reward = m.reward | 0;
    if (reward > 0) g.economy.earn(reward, 'grant');
    o._done.push(id);
    const name = t(`mission.${id}`, m.labelParams);
    g.events.emit('mission:done', { id, reward });
    g.events.emit('toast', { text: reward > 0 ? t('mission.done', { name, reward: `${reward} €` }) : t('mission.doneNoReward', { name }), kind: 'good' });
    g.events.emit('sfx', { name: 'cash' });
    o._dirty = true;
    return id;
  }

  /** replays the star celebration card (unlock list of the current star level) */
  replayUnlock() {
    const u = this.game.ui?.fx?.unlock;
    const stars = Math.max(1, this.s.stars | 0);
    if (!u) return false;
    u.queue.push({ from: stars - 1, to: stars });
    if (!u.modal) u._next();
    return true;
  }

  // ================================================================== visitors
  /** spawns n visitors now (counted like arrivals; real agents while slots are free) */
  spawnVisitors(n) {
    const sk = this.game.skiers;
    if (this.s.time.phase !== 'day') return 0;
    n = clamp(n | 0, 0, 2000);
    const before = sk.active;
    for (let i = 0; i < n; i++) sk.arrive(0);
    return sk.active - before;
  }

  /** multiplier of the daily demand (applied when the day's demand is computed: at 08:00 / next day) */
  setArrivalsMult(m) {
    this.arrivalsMult = clamp(m, 0, 10);
    if (this._demandWrapped) return;
    const eco = this.game.economy, orig = eco.computeDayDemand.bind(eco);
    this._demandWrapped = true;
    eco.computeDayDemand = () => {
      const d = orig();
      const k = this.arrivalsMult;
      if (d && k !== 1) {
        d.visitors = Math.round(d.visitors * k);
        d.lodgingGuests = Math.round((d.lodgingGuests || 0) * k);
        d.homeVisitors = Math.max(0, d.visitors - d.lodgingGuests);
      }
      return d;
    };
  }

  /** scales the arrivals still scheduled for the rest of today (>1 adds visitors, <1 cancels some) */
  scaleRemainingArrivals(f) {
    const sim = this.game.simulation, now = this.s.time.minutes;
    if (this.s.time.phase !== 'day' || !sim || !sim._times) return 0;
    const times = Array.from(sim._times.subarray(sim._ptr)), lodge = Array.from(sim._lodge.subarray(sim._ptr));
    const rng = this.game.rng;
    let items = times.map((tm, i) => [tm, lodge[i]]);
    if (f > 1) {
      const add = Math.round(items.length * (f - 1)) || (items.length === 0 ? Math.round(f * 20) : 0);
      const t1 = TIME.ARRIVAL_END_MIN - 20;
      for (let i = 0; i < add; i++) items.push([now + 1 + rng() * Math.max(5, t1 - now), 0]);
    } else if (f < 1) {
      items = items.filter(() => rng() < f);
    }
    items.sort((a, b) => a[0] - b[0]);
    sim._times = Float32Array.from(items, (x) => x[0]);
    sim._lodge = Int32Array.from(items, (x) => x[1]);
    sim._ptr = 0;
    return items.length;
  }

  /** shares of the four levels (normalised in place: the game reads LEVEL_MIX live) */
  setLevelMix(shares) {
    let sum = 0;
    for (let i = 0; i < 4; i++) sum += Math.max(0, shares[i] || 0);
    if (!(sum > 0)) return;
    for (let i = 0; i < 4; i++) LEVEL_MIX[i] = Math.max(0, shares[i] || 0) / sum;
  }

  resetLevelMix() { for (let i = 0; i < 4; i++) LEVEL_MIX[i] = this._baseMix[i]; }
  levelMix() { return LEVEL_MIX.slice(0, 4); }

  clearSkiers() { this.game.skiers.clearAll(); }

  /** ski patrol: injure a random skier currently skiing (prefers one on screen) -> its id, or 0 */
  injureSkier() {
    const sk = this.game.skiers;
    const list = sk.agents.filter((a) => a.active && a.state === 8 /* ST_SKI */);
    if (!list.length) return 0;
    const a = list[(Math.random() * list.length) | 0];
    return sk.injure(a) ? a.id : 0;
  }

  /** ski patrol: injury rate multiplier (1 = normal) */
  setInjuryMul(m) { this.game.skiers.injuryMul = Math.max(0, +m || 0); }
  injuryMul() { return this.game.skiers.injuryMul; }

  /** counts by state of the active agents */
  skierCounts() {
    const sk = this.game.skiers;
    const c = { total: sk.active, virtual: sk.virtualLeave.length, queue: 0, ride: 0, ski: 0, walk: 0, building: 0, other: 0, stuck: 0, byLevel: [0, 0, 0, 0] };
    for (const a of sk.agents) {
      if (!a.active) continue;
      switch (a.state) {
        case ST.queue: c.queue++; break;
        case ST.ride: c.ride++; break;
        case ST.ski: c.ski++; break;
        case ST.walk: c.walk++; break;
        case ST.rental: case ST.lesson: case ST.eat: c.building++; break;
        case ST.stuck: c.stuck++; break;
        default: c.other++;
      }
      if (a.level >= 0 && a.level < 4) c.byLevel[a.level]++;
    }
    return c;
  }

  // ================================================================== lifts
  setLiftOpen(id, open) { this.game.lifts.update(id, { open: !!open }); }

  /** a breakdown on that lift: the real "breakdown" daily event (repair choice card), aimed at this lift */
  breakdown(id) {
    const g = this.game, d = g.dailyEvents, rec = this.s.lifts.find((l) => l.id === id);
    if (!rec) return false;
    if (this.s.time.phase === 'day' && d && d.force('breakdown', 'now')) {
      const ev = d.data.active;
      if (ev && ev.id === 'breakdown') {
        if (ev.closedLift && ev.closedLift !== id) d.setLiftOpen(ev.closedLift, true);
        ev.p.lift = id; ev.p.name = rec.name; ev.closedLift = 0;
        d.setLiftOpen(id, false);
        ev.closedLift = id;
        return true;
      }
    }
    this.setLiftOpen(id, false); // night / no event possible: plain closure
    return true;
  }

  /** boarding-rate multiplier of one lift (runtime only: reset when the lift is rebuilt) */
  setLiftThroughput(id, k) {
    if (Math.abs(k - 1) < 1e-3) this.liftThroughput.delete(id); else this.liftThroughput.set(id, k);
    this._applyLiftMult();
  }

  setLiftThroughputAll(k) { this.liftThroughputAll = clamp(k, 0.1, 10); this._applyLiftMult(); }

  _applyLiftMult() {
    const lifts = this.game.lifts;
    if (!lifts || !lifts.rt) return;
    const all = this.liftThroughputAll;
    for (const rt of lifts.rt.values()) {
      const k = (this.liftThroughput.get(rt.id) || 1) * all;
      const base = rt.spacing / rt.speed; // the interval _setupTiming() derives (rt.speed includes TRAVEL.LIFT_SPEED_SCALE)
      if (!(base > 0)) continue;
      const interval = base / k;
      if (Math.abs(rt.interval - interval) < 1e-6) continue;
      rt.interval = interval;
      rt.throughput = rt.def.seats / interval;
      rt.lastK = Math.floor(rt.clockT / rt.interval);
    }
  }

  /** cable speed of every lift (TRAVEL.LIFT_SPEED_SCALE): riders keep their place, graph costs follow */
  setLiftSpeedScale(k) { this.game.setTravelScale({ lift: clamp(k, 0.25, 8) }); }

  /** skiing speed of every level (TRAVEL.SKI_SPEED_SCALE) */
  setSkiSpeedScale(k) { this.game.setTravelScale({ ski: clamp(k, 0.25, 8) }); }

  /** walking speed (TRAVEL.WALK_SPEED_SCALE) */
  setWalkSpeedScale(k) { this.game.setTravelScale({ walk: clamp(k, 0.25, 8) }); }

  /** the three travel scales at once (e.g. 2 = the recommended "x2" test) */
  setTravelAll(k) { k = clamp(k, 0.25, 8); this.game.setTravelScale({ lift: k, ski: k, walk: k }); }

  /** live rows of liftReport() plus the figures only the runtime knows (queue now, utilisation) */
  liftRows() {
    let rows = [];
    try { rows = this.game.liftReport({ quiet: true }) || []; } catch (e) { rows = []; }
    const lifts = this.game.lifts;
    return rows.map((r) => {
      const rt = lifts.getRuntime(r.id);
      const out = Object.assign({}, r);
      if (rt) {
        out.queue = rt.queue.length;
        out.rho = r.rho !== undefined ? r.rho : r2(rt.ridesToday / Math.max(1, rt.throughput * Math.max(1, rt.clockT)));
        out.open = rt.rec.open !== false;
      }
      return out;
    });
  }

  // ================================================================== events & investors
  eventIds() { return this.game.dailyEvents ? this.game.dailyEvents.list() : []; }

  forceEvent(id, when) { return !!this.game.dailyEvents?.force(id, when); }

  clearEvent() {
    const d = this.game.dailyEvents;
    if (!d) return;
    const data = d.data;
    if (data.active) d._drop(data.active);
    data.active = null;
    data.next = null;
    this.game.events.emit('event:result');
  }

  eligibleEvents() {
    const d = this.game.dailyEvents, tm = this.s.time;
    try { return d ? d.eligibleIds(tm.season, tm.day + (tm.phase === 'day' ? 0 : 1)) : []; } catch (e) { return []; }
  }

  /**
   * An investor builds a lodging now: same code path as the nightly evaluation (spot search, buildings.create with
   * {investor:true}, announcement) without the dice / grace / gap rules. type = 'chalet'|'hotel'|'palace'|null (any eligible)
   */
  investor(type) {
    const g = this.game, inv = g.economy?.investors;
    if (!inv) return null;
    const types = type ? [type] : inv.eligibleTypes();
    if (!types.length) return { error: 'noType' };
    const rng = this.game.rng;
    const counts = inv._lodgingCounts();
    for (const ty of types) {
      if (!INVESTORS.TYPES[ty] || !BUILDINGS[ty]) continue;
      const spot = inv._findSpot(ty, rng);
      if (!spot) continue;
      const id = g.buildings.create(ty, spot.x, spot.z, spot.rot, { investor: true });
      if (id == null) continue;
      (this.s.investors || (this.s.investors = { lastDay: -999 })).lastDay = (this.s.time.season - 1) * TIME.SEASON_DAYS + this.s.time.day;
      return inv._announce(id, ty, counts, g.economy._demand);
    }
    return { error: 'noSpot' };
  }

  investorStatus() {
    const inv = this.game.economy?.investors;
    if (!inv) return null;
    try { return { status: inv.status(), eligible: inv.eligibleTypes() }; } catch (e) { return null; }
  }

  // ================================================================== map
  mapList() { return MAPS.map((m) => ({ id: m.id, nameKey: m.nameKey, procedural: isProcedural(m) })); }
  isProceduralNow() { return isProcedural(getMap(this.s.mapId)); }
  randomSeed() { return randomSeed(); }
  normalizeSeed(v) { return normalizeSeed(v); }
  resortList() { return RESORT_IDS.slice(); }

  /** fresh game on a map (main.js handles 'game:new': same path as the menu's start). Keeps the sandbox flag.
   *  seed: "Vallée inconnue"; site: "Stations des Alpes" (default: the current game's resort) */
  newGame(mapId, seed, site) {
    const opts = { sandbox: !!this.s.sandbox };
    const m = getMap(mapId);
    if (isProcedural(m)) opts.seed = normalizeSeed(seed ?? randomSeed());
    if (isResortMap(m)) opts.site = normalizeSite(site ?? this.s.mapSite);
    this.game.events.emit('game:new', { mapId, opts });
  }

  /** camera over the whole map */
  overview() {
    const g = this.game, c = g.cameraCtl, sz = g.map.size;
    c.focus(sz / 2, sz / 2, sz * 1.25);
  }

  gotoVillage() {
    const g = this.game, h = this.s.buildings.find((b) => b.type === 'home') || g.map.home;
    if (h) g.cameraCtl.focus(h.x, h.z, 330);
  }

  /** land-ownership grid + tint (maps with zones) */
  zonesAvailable() { return !!this.game.zoneOverlay; }
  setZonesGrid(on) { this.game.zoneOverlay?.setGridVisible(!!on); }

  /** owns every tile (zones state), through the zone system's own resync */
  ownAllZones() {
    const g = this.game, z = this.s.zones, Z = g.map.zones;
    if (!z || !Z) return false;
    const n = Z.grid * Z.grid;
    z.owned = Array.from({ length: n }, (_, i) => i);
    g.zones.rebuildFromState();
    g.events.emit('zones:changed', { tile: -1, price: 0 });
    return true;
  }

  // ================================================================== quality
  /** applies pixel ratio + shadows now; the preset is also saved for the next game (agents / trees / AA need a restart) */
  setQuality(id, presets) {
    const g = this.game, q = presets[id];
    if (!q) return;
    const r = g.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    r.setSize(window.innerWidth, window.innerHeight);
    const sh = q.shadows > 0;
    if (r.shadowMap.enabled !== sh) {
      r.shadowMap.enabled = sh;
      g.scene.traverse((o) => { const m = o.material; if (m) (Array.isArray(m) ? m : [m]).forEach((mm) => { mm.needsUpdate = true; }); });
    }
    g.quality = Object.assign({}, g.quality, { id }, q);
  }

  // ================================================================== snapshot / export
  /** compact balance snapshot for tuning (see the panel button "Copier l'état") */
  snapshot() {
    const g = this.game, s = this.s, tm = s.time, today = s.stats.today, w = s.weather;
    const sum = (o) => { let x = 0; for (const k in o) x += o[k]; return Math.round(x); };
    const rd = (o) => { const out = {}; for (const k in o) if (o[k]) out[k] = Math.round(o[k]); return out; };
    const mood = today.moodCount > 0 ? r1(today.moodSum / today.moodCount) : null;
    const hist = (s.stats.history || []).slice(-10).map((h) => ({
      s: h.season, d: h.day, visitors: h.visitors, net: Math.round(h.net || 0), mood: h.mood, wait: h.wait, queueShare: h.queueShare,
      revenue: sum(h.revenue || {}), expenses: sum(h.expenses || {}),
    }));
    const pistes = s.pistes.map((p) => {
      const rt = g.pistes?.getRuntime?.(p.id);
      return {
        id: p.id, name: p.name, diff: rt ? rt.difficulty : null, len: rt ? Math.round(rt.length) : null, w: p.width, open: p.open !== false,
        depth: p.snowDepth, top: p.snowTop, extra: p.snowExtra || 0, q: p.quality, groom: p.groom !== false, snowmaking: !!p.snowmaking,
      };
    });
    const bcount = {};
    for (const b of s.buildings) bcount[b.type] = (bcount[b.type] || 0) + 1;
    let flow = null;
    try {
      flow = g.flowReport({ quiet: true });
    } catch (e) { flow = null; }
    const d = g.economy?._demand;
    let ev = null;
    try { const c = g.dailyEvents?.current?.(); ev = c ? { id: c.id, day: c.day, active: g.dailyEvents.data.active === c } : null; } catch (e) { ev = null; }
    const out = {
      v: 1, map: s.mapId, seed: s.mapSeed ?? null, site: s.mapSite ?? null, sandbox: !!s.sandbox,
      time: { season: tm.season, day: tm.day, minutes: Math.round(tm.minutes), phase: tm.phase, dow: g.clock.dayOfWeek(), period: g.clock.period() },
      money: Math.round(s.money), stars: s.stars, reputation: r1(s.reputation), prices: s.prices,
      visitors: { today: today.visitors, present: g.skiers.presentCount(), best: s.stats.bestDayVisitors, agents: g.skiers.active },
      mood,
      today: { revenue: rd(today.revenue), expenses: rd(today.expenses), net: Math.round(g.economy.todayNet()) },
      history: hist,
      demand: d ? { visitors: d.visitors, lodgingGuests: d.lodgingGuests, attract: r2(d.attract || 0), offer: r2(d.offer || 0), pref: r2(d.pref || 0), priceFactor: r2(d.priceFactor || 0), occupancy: r2(d.occupancy || 0) } : null,
      weather: {
        today: w.today, forecast: w.forecast, tempBase: w.tempBase, fresh: w.freshSnowCm, village: w.villageDepthCm, summit: r1(g.weather.summitDepth()),
        bands: (w.snowBands || []).map((v) => Math.round(v)), bandM: BAND_M, datum: snowDatum(),
        snowline8: this.snowline(8), snowline15: this.snowline(PISTE.CLOSE_BELOW_CM), villageAltitude: realAlt(0),
      },
      pistes,
      lifts: this.liftRows().map((r) => ({
        id: r.id, name: r.name, type: r.type, role: r.role, importance: r.importance, rides: r.rides, avgWait: r.avgWait, maxHourWait: r.maxHourWait,
        peakQueue: r.peakQueue, balks: r.balks, switches: r.switches, abandons: r.abandons, missedReturns: r.missedReturns, util: r.rho, open: r.open,
      })),
      flow, event: ev, buildings: bcount, loans: s.loans.map((l) => ({ remaining: Math.round(l.remaining), daysLeft: l.daysLeft })),
      terrain: { maxHeight: Math.round(g.terrain.maxHeight), size: g.map.size },
      dev: { speed: this.effectiveSpeed(), arrivalsMult: this.arrivalsMult, travel: this.game.travelScale(), liftThroughput: this.liftThroughputAll, mix: LEVEL_MIX.map(r2) },
    };
    return out;
  }

  snapshotText() { return JSON.stringify(this.snapshot()); }

  async copySnapshot() {
    const text = this.snapshotText();
    try {
      await navigator.clipboard.writeText(text);
      return text.length;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.append(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
      return ok ? text.length : 0;
    }
  }

  downloadSave() { exportToFile(this.game); }

  // ================================================================== teardown
  dispose() {
    this.stopTurbo();
    this._clearOverride();
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.uninstallFrameHooks();
    // undo every runtime tweak of shared module constants
    this.resetLevelMix();
    if (this._demandWrapped) { delete this.game.economy.computeDayDemand; this._demandWrapped = false; }
    this.hideSnowfall = false;
    const lifts = this.game.lifts;
    if (lifts?.rt && (this.liftThroughputAll !== 1 || this.liftThroughput.size)) {
      this.liftThroughput.clear(); this.liftThroughputAll = 1;
      this._applyLiftMult();
    }
    if (this.game.dev === this) this.game.dev = null;
  }
}
