// Peakside — weather & snow (GDD §8). Owned by the economy agent.
// Markov weather, 3-day forecast, temperature with altitude lapse rate and warm / cold spells, storms closing lifts,
// nightly snow BY ALTITUDE (profile state.weather.snowBands, see src/sim/snow.js) and per-piste snow:
// piste depth at altitude y = natural snow(y) + p.snowExtra (machine snow + packing, laid by the resort).
// p.snowDepth = depth at the piste's LOWEST point (drives "poor" quality and auto-closing), p.snowTop = at its top.
import { WEATHER, PISTE, LIFTS, TIME, PISTE_EXTRAS } from '../config/balance.js';
import { t } from '../core/i18n.js';
import {
  startBands, bandsFromVillage, extendBands, depthAtBands, naturalDepthAt, stepNatural, stepBands, stepExtra,
  rollTemp, tempAt, snowDatum, glacierDepth, setAspectSeason, aspectVersion,
} from './snow.js';
import { stepIceBands, usualIceBands } from './lakeIce.js';

/** @typedef {'sunny'|'cloudy'|'snow'|'storm'} WeatherId */

const r1 = (v) => Math.round(v * 10) / 10;

export class WeatherSystem {
  /** @param {object} game shared runtime context */
  constructor(game) {
    this.game = game;
    /** Summary of the last night(): { groomedArea, snowmakingArea, snowfallCm, melted } (read by the economy). */
    this.lastNight = { groomedArea: 0, snowmakingArea: 0, snowfallCm: 0, melted: 0 };
    this._seasonSeen = -1;
    /** runtime counter, +1 whenever the snow (bands or a piste's layer) changed: cheap dirty check for visuals */
    this.snowVersion = 0;
  }

  init() { this._seasonSeen = this.game.state.time.season; this._aspectDay(); this.ensureBands(); this.ensureIce(); }
  rebuildFromState() {
    this._seasonSeen = this.game.state.time.season;
    this._aspectDay();
    this.ensureBands();
    this.ensureIce();
    this.refreshPistes();
    this._snowChanged();
  }
  update() { this.syncSeason(); }
  /** exposure of the current day (real-terrain maps: sunny faces worse towards spring), see snow.js setAspectSeason */
  _aspectDay(day = this.game.state.time.day || 1) { setAspectSeason(day, TIME.SEASON_WEEKS); }
  dispose() {}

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
    return tempAt(this.game.state.weather.tempBase, y);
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

  /** natural snow depth (cm) at an altitude (m above the village floor) */
  snowAt(y) { return naturalDepthAt(this.game.state.weather, y); }

  /** snow depth (cm) of a piste at an altitude: natural + the resort-made layer */
  pisteSnowAt(p, y) { return naturalDepthAt(this.game.state.weather, y) + Math.max(0, (p && p.snowExtra) || 0); }

  /** natural snow at the highest point of the terrain (summit) */
  summitDepth() { return this.snowAt(this.game.terrain ? this.game.terrain.maxHeight : 0); }

  /**
   * Average snow (cm) skied on the open pistes = mean of (bottom + top) / 2, falling back to the village depth.
   * Used for demand (the bottom alone drives "poor" quality and closing).
   */
  avgOpenDepth() {
    const s = this.game.state;
    let sum = 0, n = 0;
    for (let i = 0; i < s.pistes.length; i++) {
      const p = s.pistes[i];
      if (p.open === false) continue;
      const lo = p.snowDepth == null ? s.weather.villageDepthCm : p.snowDepth;
      const hi = p.snowTop == null ? lo : p.snowTop;
      sum += (lo + hi) / 2;
      n++;
    }
    return n > 0 ? sum / n : s.weather.villageDepthCm;
  }

  // ------------------------------------------------------------------ snow profile
  /** make sure state.weather.snowBands exists and covers the terrain (maps may grow). Returns the bands. */
  ensureBands() {
    const w = this.game.state.weather;
    const maxH = this.game.terrain ? this.game.terrain.maxHeight : 0;
    if (!Array.isArray(w.snowBands) || !w.snowBands.length) w.snowBands = bandsFromVillage(w.villageDepthCm, maxH); // old saves
    else extendBands(w.snowBands, maxH);
    w.villageDepthCm = depthAtBands(w.snowBands, snowDatum()); // the climate reference (start village)
    return w.snowBands;
  }

  /** make sure state.weather.iceBands exists (maps with lakes only, src/sim/lakeIce.js). Returns the bands or null. */
  ensureIce() {
    const ter = this.game.terrain, w = this.game.state.weather;
    if (!ter || !ter.lakes) return null;
    if (!Array.isArray(w.iceBands) || !w.iceBands.length) w.iceBands = usualIceBands(ter.maxHeight, this.game.state.time.day || 1);
    return w.iceBands;
  }

  /**
   * "Snow altitude" of every polyline point of a piste runtime: altitude + exposure shift (north faces hold their
   * snow, south faces lose it first). Cached per polyline array (rebuilt with the piste).
   * @returns {Float32Array}
   */
  pisteSnowY(rt) {
    const a = rt.polyline;
    if (rt._snowY && rt._snowYSrc === a && rt._snowYV === aspectVersion()) return rt._snowY;
    const n = (a.length / 3) | 0, out = new Float32Array(n), ter = this.game.terrain;
    for (let i = 0; i < n; i++) {
      const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
      out[i] = Math.max(0, y) + (ter && ter.aspectShiftAt ? ter.aspectShiftAt(x, z, 12) : 0);
    }
    rt._snowY = out; rt._snowYSrc = a; rt._snowYV = aspectVersion();
    return out;
  }

  /** lowest / highest "snow altitude" of a piste (altitude + exposure; runtime polyline, else its control points) */
  pisteRange(p) {
    const g = this.game;
    const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
    let lo = Infinity, hi = -Infinity, lx = 0, lz = 0, hx = 0, hz = 0;
    if (rt && rt.polyline && rt.polyline.length >= 3) {
      const a = rt.polyline, sy = this.pisteSnowY(rt);
      for (let i = 0; i < sy.length; i++) {
        const y = sy[i];
        if (y < lo) { lo = y; lx = a[i * 3]; lz = a[i * 3 + 2]; }
        if (y > hi) { hi = y; hx = a[i * 3]; hz = a[i * 3 + 2]; }
      }
    } else if (g.terrain && g.terrain.heightAt && p.points && p.points.length) {
      const asp = g.terrain.aspectShiftAt ? (x, z) => g.terrain.aspectShiftAt(x, z) : () => 0;
      for (const q of p.points) {
        const y = g.terrain.baseHeightAt(q.x, q.z) + asp(q.x, q.z);
        if (y < lo) { lo = y; lx = q.x; lz = q.z; }
        if (y > hi) { hi = y; hx = q.x; hz = q.z; }
      }
    }
    if (!(lo <= hi)) { lo = 0; hi = 0; }
    // glaciers (permanent snow): glacier amount at the lowest / highest point (0 on maps without glaciers)
    const ga = g.terrain && g.terrain.glacierAt ? (x, z) => g.terrain.glacierAt(x, z) : () => 0;
    return { low: lo, high: hi, gLow: ga(lx, lz), gHigh: ga(hx, hz) };
  }

  /** recompute p.snowDepth (bottom) and p.snowTop from the profile + the piste's layer (no closing logic) */
  refreshPiste(p) {
    if (!p) return;
    const w = this.game.state.weather;
    const r = this.pisteRange(p);
    const ex = Math.max(0, p.snowExtra || 0);
    p.snowDepth = r1(glacierDepth(naturalDepthAt(w, r.low) + ex, r.gLow));
    p.snowTop = r1(glacierDepth(naturalDepthAt(w, r.high) + ex, r.gHigh));
  }

  refreshPistes() {
    for (const p of this.game.state.pistes) this.refreshPiste(p);
  }

  /** a piste's resort-made layer changed outside the night (events): refresh it and the visuals */
  addPisteExtra(p, cm) {
    if (!p || !(cm > 0)) return;
    p.snowExtra = r1(Math.min(PISTE.MAX_EXTRA_CM, (p.snowExtra || 0) + cm));
    this.refreshPiste(p);
    this._snowChanged(false);
  }

  /** event `snow:changed` {version, bands}: bands = the natural profile changed (terrain / trees recolor) */
  _snowChanged(bands = true) {
    this.snowVersion++;
    this.game.events?.emit('snow:changed', { version: this.snowVersion, bands });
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
    this._aspectDay(1);
    w.snowBands = startBands(this.game.terrain ? this.game.terrain.maxHeight : 0);
    w.villageDepthCm = depthAtBands(w.snowBands, snowDatum()); // the climate reference (start village)
    delete w.iceBands;
    this.ensureIce();
    w.freshSnowCm = 0;
    w.today = this._nextWeather('cloudy');
    w.forecast = [];
    let prev = w.today;
    for (let i = 0; i < WEATHER.FORECAST_DAYS; i++) { prev = this._nextWeather(prev); w.forecast.push(prev); }
    const rt = rollTemp(1, TIME.SEASON_WEEKS, w.today, 0, () => this._rand());
    w.tempBase = rt.temp; w.tempAnom = rt.anom;
    for (let i = 0; i < s.pistes.length; i++) {
      const p = s.pistes[i];
      p.snowExtra = 0;
      p.quality = 1;
      if (p.autoClosed) { p.open = true; p.autoClosed = false; }
      this.refreshPiste(p);
    }
    this.game.events?.emit('pistes:changed', { id: null });
    this._snowChanged();
  }

  // ------------------------------------------------------------------ the night
  /**
   * Advances to the next day: weather chain, snowfall / rain / melt of the day that just ended at every altitude band,
   * then per piste: resort layer (packing, machine snow), grooming, quality, auto-close on the BOTTOM depth.
   * Returns (and stores in `lastNight`) the surfaces that were groomed / snowmade so the economy can bill them.
   * @returns {{groomedArea:number, snowmakingArea:number, snowfallCm:number, melted:number}}
   */
  night() {
    const game = this.game, s = game.state, w = s.weather;
    const L = this.lastNight;
    L.groomedArea = 0; L.snowmakingArea = 0; L.snowfallCm = 0; L.melted = 0;
    const bands = this.ensureBands();

    // 1. the day that just ended: snowfall (rolled at the village, more up high), its temperature and weather
    let snow = 0;
    const ended = w.today;
    if (ended === 'snow' || ended === 'storm') {
      const r = WEATHER.SNOWFALL_CM[ended];
      snow = Math.round(r[0] + this._rand() * (r[1] - r[0]));
    }
    w.freshSnowCm = snow;
    L.snowfallCm = snow;
    const day = { snowCm: snow, dayTempC: w.tempBase, weather: ended };

    // 2. natural snow at every altitude band (piste bottoms sampled before, for their own layer)
    const pistes = s.pistes;
    const pre = new Array(pistes.length);
    for (let i = 0; i < pistes.length; i++) {
      const r = this.pisteRange(pistes[i]);
      pre[i] = { r, lowBefore: depthAtBands(bands, r.low) };
    }
    L.melted = stepNatural(bands[0], 0, day).melt;
    stepBands(bands, day);
    const ice = this.ensureIce();
    if (ice) stepIceBands(ice, w.tempBase);
    w.villageDepthCm = depthAtBands(bands, snowDatum());

    // 3. next day: Markov step + forecast roll + temperature (persistent anomaly: warm / cold spells)
    w.today = w.forecast.length ? w.forecast[0] : this._nextWeather(ended);
    const nf = w.forecast.slice(1);
    nf.push(this._nextWeather(nf.length ? nf[nf.length - 1] : w.today));
    w.forecast = nf;
    const nextDay = Math.min(TIME.SEASON_WEEKS, (s.time.day || 1) + 1);
    const rt = rollTemp(nextDay, TIME.SEASON_WEEKS, w.today, w.tempAnom || 0, () => this._rand());
    w.tempBase = rt.temp; w.tempAnom = rt.anom;
    this._aspectDay(nextDay);

    // 4. pistes
    let changed = false;
    for (let i = 0; i < pistes.length; i++) {
      const p = pistes[i];
      const { r, lowBefore } = pre[i];
      const area = this._pisteArea(p);
      let q = p.quality == null ? 1 : p.quality;
      const lowStep = stepNatural(lowBefore, r.low, day);
      // resort layer: machine snow melts once the natural snow under it is gone; packed (groomed) snow melts slower
      let extra = stepExtra(p.snowExtra || 0, lowBefore, lowStep);
      if (p.groom !== false) extra += PISTE.PACKED_MELT_SAVE * Math.min(lowStep.melt, lowBefore + lowStep.fall);
      // snow fences (PISTE_EXTRAS): keep part of the melt, catch part of the snowfall
      if (p.snowFences) extra += PISTE_EXTRAS.FENCE_SAVE * Math.min(lowStep.melt, lowBefore + lowStep.fall) + PISTE_EXTRAS.FENCE_CATCH * lowStep.fall;
      const natLow = depthAtBands(bands, r.low);
      // snowmaking: runs at night when it is cold enough at the piste bottom and the bottom is below target
      const nightT = tempAt(w.tempBase, r.low) - WEATHER.NIGHT_COOLING;
      if (p.snowmaking && nightT <= PISTE.SNOWMAKING_MAX_TEMP && natLow + extra < PISTE.SNOWMAKING_TARGET_CM) {
        extra += Math.min(PISTE.SNOWMAKING_CM_PER_NIGHT, PISTE.SNOWMAKING_TARGET_CM - (natLow + extra));
        L.snowmakingArea += area;
        q = Math.min(1, q + 0.15);
      }
      extra = Math.max(0, Math.min(PISTE.MAX_EXTRA_CM, extra));
      const depth = glacierDepth(natLow + extra, r.gLow); // a piste ending on a glacier always has snow

      // grooming (billed whenever enabled on a skiable piste) / quality
      const groomed = p.groom !== false && depth >= PISTE.CLOSE_BELOW_CM;
      if (groomed) L.groomedArea += area;
      if (snow >= PISTE.FRESH_SNOW_RESET_CM && lowStep.fall >= PISTE.FRESH_SNOW_RESET_CM * WEATHER.FRESH_PACK_RATIO) q = 1;
      else if (groomed) q = Math.min(1, q + 0.5);
      else q = Math.max(0.1, q - PISTE.QUALITY_LOSS_UNGROOMED_NIGHT);
      if (depth < PISTE.POOR_BELOW_CM && q > 0.5) q = 0.5;

      p.snowExtra = r1(extra);
      p.snowDepth = r1(depth);
      p.snowTop = r1(glacierDepth(depthAtBands(bands, r.high) + extra, r.gHigh));
      p.quality = Math.round(q * 1000) / 1000;

      // automatic closing / reopening on the bottom depth
      if (depth < PISTE.CLOSE_BELOW_CM && p.open !== false) {
        p.open = false; p.autoClosed = true; changed = true;
        game.events?.emit('problem:new', { kind: 'snowClosed', key: `snowClosed:${p.id}`, id: p.id });   // src/sim/fastForward.js
      }
      else if (p.autoClosed && depth >= PISTE.CLOSE_BELOW_CM + 5) { p.open = true; p.autoClosed = false; changed = true; }
    }
    if (changed) game.events?.emit('pistes:changed', { id: null });
    this._snowChanged();

    // 5. announcements
    if (this.isPowderDay()) game.events?.emit('toast', { text: t('weather.powderDay', { cm: snow }), kind: 'good', tier: 'news', important: true });
    else if (w.today === 'storm') game.events?.emit('toast', { text: t('weather.stormToday'), kind: 'bad', tier: 'news', important: true });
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
