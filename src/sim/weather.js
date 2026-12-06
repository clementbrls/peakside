// Peakside — weather & snow (GDD §8). Owned by the economy agent.
// Markov weather, 3-day forecast, temperature with altitude lapse rate, storms closing lifts,
// nightly snowfall / melt / grooming / snowmaking per piste.
import { WEATHER, PISTE, LIFTS, TIME } from '../config/balance.js';
import { t } from '../core/i18n.js';

/** @typedef {'sunny'|'cloudy'|'snow'|'storm'} WeatherId */

export class WeatherSystem {
  /** @param {object} game shared runtime context */
  constructor(game) {
    this.game = game;
    /** Summary of the last night(): { groomedArea, snowmakingArea, snowfallCm, melted } (read by the economy). */
    this.lastNight = { groomedArea: 0, snowmakingArea: 0, snowfallCm: 0, melted: 0 };
    this._seasonSeen = -1;
    this._altCache = new Map();
  }

  init() { this._seasonSeen = this.game.state.time.season; }
  rebuildFromState() { this._seasonSeen = this.game.state.time.season; this._altCache.clear(); }
  update() { this.syncSeason(); }
  dispose() { this._altCache.clear(); }

  // ------------------------------------------------------------------ queries
  /** @returns {WeatherId} today's weather */
  get today() { return this.game.state.weather.today; }
  /** @returns {WeatherId[]} next days' weather (3 entries) */
  get forecast() { return this.game.state.weather.forecast; }

  /**
   * Air temperature (°C) at a terrain height.
   * @param {number} [y=0] altitude above the village floor, meters
   * @returns {number}
   */
  temperature(y = 0) {
    return this.game.state.weather.tempBase + (WEATHER.LAPSE_PER_100M * y) / 100;
  }

  /** @returns {boolean} true during a storm */
  isStorm() { return this.game.state.weather.today === 'storm'; }

  /** @returns {boolean} true the morning after a snowfall (+15 % visitors) */
  isPowderDay() {
    const w = this.game.state.weather;
    return (w.freshSnowCm || 0) >= PISTE.FRESH_SNOW_RESET_CM && w.today !== 'storm';
  }

  /**
   * Is this lift type closed by wind right now? (chairs close in storms, gondolas stay open)
   * @param {string} liftType key of LIFTS
   * @returns {boolean}
   */
  windClosed(liftType) {
    const def = LIFTS[liftType];
    return !!(def && def.windClosed && this.game.state.weather.today === 'storm');
  }

  /** Average snow depth (cm) over the open pistes, falling back to the village depth. Used for demand. */
  avgOpenDepth() {
    const s = this.game.state;
    let sum = 0, n = 0;
    for (let i = 0; i < s.pistes.length; i++) {
      const p = s.pistes[i];
      if (p.open === false) continue;
      sum += p.snowDepth == null ? s.weather.villageDepthCm : p.snowDepth;
      n++;
    }
    return n > 0 ? sum / n : s.weather.villageDepthCm;
  }

  // ------------------------------------------------------------------ season handling
  /** Resets snow & weather when a new season has started (idempotent, cheap). */
  syncSeason() {
    const s = this.game.state;
    if (this._seasonSeen === s.time.season) return;
    if (this._seasonSeen !== -1) this._newSeason();
    this._seasonSeen = s.time.season;
  }

  _newSeason() {
    const s = this.game.state, w = s.weather;
    w.villageDepthCm = WEATHER.START_DEPTH_CM;
    w.freshSnowCm = 0;
    w.today = this._nextWeather('cloudy');
    w.forecast = [];
    let prev = w.today;
    for (let i = 0; i < WEATHER.FORECAST_DAYS; i++) { prev = this._nextWeather(prev); w.forecast.push(prev); }
    w.tempBase = this._rollTemp(1);
    for (let i = 0; i < s.pistes.length; i++) {
      const p = s.pistes[i];
      p.snowDepth = WEATHER.START_DEPTH_CM;
      p.quality = 1;
      if (p.autoClosed) { p.open = true; p.autoClosed = false; }
    }
    this.game.events?.emit('pistes:changed', { id: null });
  }

  // ------------------------------------------------------------------ the night
  /**
   * Advances to the next day: weather chain, snowfall of the day that just ended, melt, grooming,
   * snowmaking, per-piste depth/quality. Returns (and stores in `lastNight`) the surfaces that were
   * groomed / snowmade so the economy can bill them.
   * @returns {{groomedArea:number, snowmakingArea:number, snowfallCm:number, melted:number}}
   */
  night() {
    const game = this.game, s = game.state, w = s.weather;
    const L = this.lastNight;
    L.groomedArea = 0; L.snowmakingArea = 0; L.snowfallCm = 0; L.melted = 0;

    // 1. snow that fell during the day that just ended
    let snow = 0;
    const ended = w.today;
    if (ended === 'snow' || ended === 'storm') {
      const r = WEATHER.SNOWFALL_CM[ended];
      snow = Math.round(r[0] + this._rand() * (r[1] - r[0]));
    }
    w.freshSnowCm = snow;
    L.snowfallCm = snow;
    const meltTemp = w.tempBase; // warm day -> melt (village altitude, lapse applied per piste)

    // 2. next day: Markov step + forecast roll + temperature
    w.today = w.forecast.length ? w.forecast[0] : this._nextWeather(ended);
    const nf = w.forecast.slice(1);
    nf.push(this._nextWeather(nf.length ? nf[nf.length - 1] : w.today));
    w.forecast = nf;
    const nextDay = Math.min(TIME.SEASON_DAYS, (s.time.day || 1) + 1);
    w.tempBase = this._rollTemp(nextDay);

    // 3. village depth (reference, y = 0)
    w.villageDepthCm = Math.max(0, (w.villageDepthCm || 0) + snow - this._melt(meltTemp));

    // 4. pistes
    const pistes = s.pistes;
    let changed = false;
    for (let i = 0; i < pistes.length; i++) {
      const p = pistes[i];
      const y = this._pisteAltitude(p);
      const area = this._pisteArea(p);
      let depth = p.snowDepth == null ? WEATHER.START_DEPTH_CM : p.snowDepth;
      let q = p.quality == null ? 1 : p.quality;

      depth += snow * (1 + Math.max(0, y) / 100 * 0.06);          // a bit more snow up high
      // melt from the day that just ended, at the piste altitude
      const dayTempAtY = meltTemp + (WEATHER.LAPSE_PER_100M * y) / 100;
      const melt = dayTempAtY > 0 ? WEATHER.MELT_CM_PER_DEGREE * dayTempAtY : 0;
      depth -= melt; L.melted += melt;

      // snowmaking: runs only when it is cold enough tonight and the target depth is not reached
      if (p.snowmaking && this.temperature(y) <= PISTE.SNOWMAKING_MAX_TEMP && depth < PISTE.SNOWMAKING_TARGET_CM) {
        depth = Math.min(PISTE.SNOWMAKING_TARGET_CM, depth + PISTE.SNOWMAKING_CM_PER_NIGHT);
        L.snowmakingArea += area;
        q = Math.min(1, q + 0.15);
      }
      depth = Math.max(0, Math.min(250, depth));              // snowpack settles: cap

      // grooming (billed whenever enabled on a skiable piste) / quality
      const groomed = p.groom !== false && depth >= PISTE.CLOSE_BELOW_CM;
      if (groomed) L.groomedArea += area;
      if (snow >= PISTE.FRESH_SNOW_RESET_CM) q = 1;
      else if (groomed) q = Math.min(1, q + 0.5);
      else q = Math.max(0.1, q - PISTE.QUALITY_LOSS_UNGROOMED_NIGHT);
      if (depth < PISTE.POOR_BELOW_CM && q > 0.5) q = 0.5;

      p.snowDepth = Math.round(depth * 10) / 10;
      p.quality = Math.round(q * 1000) / 1000;

      // automatic closing / reopening on snow depth
      if (depth < PISTE.CLOSE_BELOW_CM && p.open !== false) { p.open = false; p.autoClosed = true; changed = true; }
      else if (p.autoClosed && depth >= PISTE.CLOSE_BELOW_CM + 5) { p.open = true; p.autoClosed = false; changed = true; }
    }
    if (changed) game.events?.emit('pistes:changed', { id: null });

    // 5. announcements
    if (this.isPowderDay()) game.events?.emit('toast', { text: t('weather.powderDay', { cm: snow }), kind: 'good' });
    else if (w.today === 'storm') game.events?.emit('toast', { text: t('weather.stormToday'), kind: 'bad' });
    game.events?.emit('weather:changed', { today: w.today, forecast: w.forecast });
    return L;
  }

  // ------------------------------------------------------------------ internals
  _rand() {
    const r = this.game.rng;
    if (typeof r === 'function') return r();
    if (r && typeof r.next === 'function') return r.next();
    if (r && typeof r.random === 'function') return r.random();
    return Math.random();
  }

  _nextWeather(prev) {
    let i = WEATHER.STATES.indexOf(prev);
    if (i < 0) i = 1;
    const row = WEATHER.TRANSITIONS[i];
    const r = this._rand();
    let acc = 0;
    for (let k = 0; k < row.length; k++) { acc += row[k]; if (r < acc) return WEATHER.STATES[k]; }
    return WEATHER.STATES[row.length - 1];
  }

  _rollTemp(day) {
    const t01 = Math.max(0, Math.min(1, (day - 1) / (TIME.SEASON_DAYS - 1)));
    return Math.round((WEATHER.tempBase(t01) + (this._rand() * 2 - 1) * WEATHER.TEMP_NOISE) * 10) / 10;
  }

  _melt(tempAtVillage) { return tempAtVillage > 0 ? WEATHER.MELT_CM_PER_DEGREE * tempAtVillage : 0; }

  /** Mean altitude (m above the village floor) of a piste: runtime polyline, else terrain at its ends. */
  _pisteAltitude(p) {
    const g = this.game;
    const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
    if (rt && rt.polyline && rt.polyline.length >= 3) {
      const a = rt.polyline;
      let sum = 0, n = 0;
      for (let i = 1; i < a.length; i += 3 * 5) { sum += a[i]; n++; }   // every 5th sample, y component
      if (n) return sum / n;
    }
    const pts = p.points;
    if (g.terrain && g.terrain.heightAt && pts && pts.length) {
      const f = pts[0], l = pts[pts.length - 1];
      return (g.terrain.heightAt(f.x, f.z) + g.terrain.heightAt(l.x, l.z)) / 2;
    }
    return 0;
  }

  /** Surface (m²) of a piste: runtime area, else length x width estimate. */
  _pisteArea(p) {
    const g = this.game;
    const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
    if (rt && rt.area > 0) return rt.area;
    return pisteAreaEstimate(p, rt);
  }
}

/**
 * Area estimate (m²) of a piste state entry: runtime.length x width, or polyline length x width.
 * Exported for the economy (same fallback everywhere).
 * @param {{points?:{x:number,z:number}[], width?:number}} p
 * @param {{length?:number}|null} [rt]
 * @returns {number}
 */
export function pisteAreaEstimate(p, rt) {
  const width = p.width || PISTE.WIDTH_DEFAULT;
  if (rt && rt.length > 0) return rt.length * width;
  const pts = p.points;
  let len = 0;
  if (pts) for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return len * width;
}
