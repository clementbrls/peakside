// Peakside — marketing campaigns (mid-price sinks, docs/GDD.md "Intermediate expenses"). Numbers: MARKETING in
// src/config/balance.js. Panel: src/ui/marketingView.js (Station > Visiteurs); result in the night report.
//
// A campaign is bought now and works NEXT week, for `weeks` weeks: the market visitors of the week are multiplied by
// 1 + the sum of the running campaigns' boosts (economy._demandInput -> demand eventFactor). Targeted campaigns also tilt
// the level mix of the arrivals (skiers.js _rollLevel -> levelMix()).
//
// Serializable state (`state.marketing`, created lazily, older saves have none):
//   { active: [Campaign], last: {kind: absWeek of its last week}, fatigue: 0..FATIGUE_MAX, done: [Result] (last 6) }
//   Campaign = { kind, target|null, from, weeks, cost, mult, fit, extra, revenue }   (from / last week: absolute weeks)
//   Result   = { kind, target, cost, weeks, extra, revenue, season, day }
// stats.today.marketing = { factor, extra } is written by onDemand() at the start of the week (visitors brought this week).
// No browser-only import: runs in Node (tools).
import * as balance from '../config/balance.js';
import { calendarFactor, levelOffers } from './demand.js';

const { MARKETING, TIME, CALENDAR, LEVEL_MIX } = balance;
const W = () => TIME.SEASON_WEEKS;

/** absolute week number (1 = first week of season 1) */
export function absWeek(season, day) { return (season - 1) * W() + day; }
/** week of the season (1..SEASON_WEEKS) of an absolute week */
export function seasonWeek(abs) { return ((abs - 1) % W()) + 1; }
/** is this week of the season a holiday week (CALENDAR.phases[].holiday)? */
export function isHolidayWeek(day) { return CALENDAR.phases.some((p) => p.holiday && day >= p.from && day <= p.to); }

function sumRevenue(rev) { let s = 0; if (rev) for (const k in rev) if (k !== 'grant') s += rev[k] || 0; return s; }

export class Marketing {
  /**
   * @param {object} game shared runtime context (state, economy, graph, events)
   * @param {{t?: (key:string, params?:object) => string}} [opts] translator (i18n.t in the browser)
   */
  constructor(game, opts = {}) {
    this.game = game;
    this.t = opts.t || ((k) => k);
    this._mix = null;
    this._mixKey = '';
  }

  /** the serializable block, created on demand */
  get data() {
    const s = this.game.state;
    let d = s.marketing;
    if (!d || typeof d !== 'object') d = s.marketing = { active: [], last: {}, fatigue: 0, done: [] };
    if (!Array.isArray(d.active)) d.active = [];
    if (!d.last || typeof d.last !== 'object') d.last = {};
    if (!Array.isArray(d.done)) d.done = [];
    if (!(d.fatigue >= 0)) d.fatigue = 0;
    return d;
  }

  /** the current week (absolute) */
  now() { const t = this.game.state.time; return absWeek(t.season, t.day); }

  // ------------------------------------------------------------------ reference
  /** reference week: mean operating revenue R (floor REF_MIN), visitors and calendar factor of the last REF_WEEKS weeks */
  reference() {
    const hist = (this.game.state.stats && this.game.state.stats.history) || [];
    const recent = hist.slice(-MARKETING.REF_WEEKS);
    let rev = 0, vis = 0, cal = 0, op = 0;
    for (const h of recent) {
      rev += sumRevenue(h.revenue); vis += h.visitors || 0; cal += calendarFactor(h.day || 1, balance);
      op += sumRevenue(h.revenue) - ((h.revenue && h.revenue.lodging) || 0);
    }
    const n = recent.length;
    return {
      n, R: Math.max(MARKETING.REF_MIN, n ? rev / n : 0), visitors: n ? vis / n : 0, cal: n ? cal / n : 1,
      perVisitor: vis > 0 ? op / vis : 0,      // what a visitor spends (ticket + extras) in a week of revenue
    };
  }

  /** fit of a targeted campaign: offer of the targeted levels / FIT_FULL, capped at 1 (1 when untargeted) */
  fit(target) {
    const T = target && MARKETING.TARGETS[target];
    if (!T) return 1;
    const g = this.game;
    const conn = g.graph && g.graph.connectedPisteLength ? g.graph.connectedPisteLength() : null;
    if (!conn || conn.length < 4) return 1;
    const lv = levelOffers(conn, g.map, balance);
    let f = 0;
    for (let i = 0; i < 4; i++) f += (T[i] || 0) * (lv[i] || 0);
    return Math.max(0, Math.min(1, f / MARKETING.FIT_FULL));
  }

  /** boost of campaign `c` during the absolute week `abs` (0 outside its weeks) */
  boostAt(c, abs) {
    if (!c || abs < c.from || abs >= c.from + c.weeks) return 0;
    const K = MARKETING.KINDS[c.kind];
    if (!K) return 0;
    const base = K.holidayBoost != null && isHolidayWeek(seasonWeek(abs)) ? K.holidayBoost : K.boost;
    return base * (c.mult == null ? 1 : c.mult) * (c.fit == null ? 1 : c.fit);
  }

  /** the campaigns running during week `abs` */
  running(abs = this.now()) { return this.data.active.filter((c) => this.boostAt(c, abs) > 0); }

  /** demand multiplier of the market visitors for week `abs` */
  factor(abs = this.now()) {
    const s = this.game.state.marketing;
    if (!s || !Array.isArray(s.active) || !s.active.length) return 1;
    let f = 1;
    for (const c of s.active) f += this.boostAt(c, abs);
    return f;
  }

  /** level mix of this week's arrivals (LEVEL_MIX tilted by the targeted campaigns), or null when none is running */
  levelMix(abs = this.now()) {
    const s = this.game.state.marketing;
    if (!s || !Array.isArray(s.active) || !s.active.length) return null;
    const key = abs + ':' + s.active.map((c) => c.kind + c.from).join(',');
    if (key === this._mixKey) return this._mix;
    let untargeted = 0;
    const add = [0, 0, 0, 0];
    let any = false;
    for (const c of s.active) {
      const b = this.boostAt(c, abs);
      if (!(b > 0)) continue;
      const T = c.target && MARKETING.TARGETS[c.target];
      if (T) { any = true; for (let i = 0; i < 4; i++) add[i] += b * (T[i] || 0); } else untargeted += b;
    }
    let mix = null;
    if (any) {
      const m = LEVEL_MIX.map((p, i) => p * (1 + untargeted) + add[i]);
      const tot = m.reduce((a, b) => a + b, 0);
      mix = m.map((x) => x / tot);
    }
    this._mixKey = key; this._mix = mix;
    return mix;
  }

  // ------------------------------------------------------------------ quote / launch
  /**
   * What a campaign would cost and bring if launched now (UI, balance tools).
   * @param {string} kind key of MARKETING.KINDS
   * @param {string|null} [target] 'families' | 'experts' for a targeted campaign (default: its first target)
   * @returns {null|{kind, target, cost, weeks, from, boosts:number[], fit, fatigue, mult, extra:number, revenue:number,
   *   ok:boolean, why:string|null, readyIn:number, stars:number}}  `why`: 'stars' | 'running' | 'gap' | 'money' | 'guest' | null
   */
  quote(kind, target = null) {
    const K = MARKETING.KINDS[kind];
    if (!K) return null;
    if (K.targets) { if (!K.targets.includes(target)) target = K.targets[0]; } else target = null;
    const s = this.game.state, d = this.data, now = this.now();
    const from = now + 1;
    const ref = this.reference();
    // expected attendance of the campaign weeks vs the reference weeks (the price follows it)
    let cal = 0;
    for (let i = 0; i < K.weeks; i++) cal += calendarFactor(seasonWeek(from + i), balance);
    cal /= K.weeks;
    const adj = ref.n ? cal / Math.max(0.3, ref.cal) : cal;
    const r = MARKETING.ROUND || 100;
    const cost = Math.max(K.min, Math.round(K.cost * ref.R * adj / r) * r);
    const fatigue = d.fatigue || 0;
    const mult = 1 - fatigue;
    const fit = this.fit(target);
    const probe = { kind, target, from, weeks: K.weeks, mult, fit };
    const boosts = [];
    let extra = 0;
    for (let i = 0; i < K.weeks; i++) {
      const b = this.boostAt(probe, from + i);
      boosts.push(b);
      // visitors the campaign would add that week: reference visitors x that week's calendar / the reference one
      const wcal = calendarFactor(seasonWeek(from + i), balance) / Math.max(0.3, ref.n ? ref.cal : 1);
      extra += b * ref.visitors * wcal;
    }
    let why = null, readyIn = 0;
    const running = d.active.some((c) => c.kind === kind && now < c.from + c.weeks);
    const lastEnd = d.last[kind];
    if (!s.sandbox && (s.stars || 0) < (K.stars || 0)) why = 'stars';
    else if (running) why = 'running';
    else if (lastEnd != null && now < lastEnd + K.gap) { why = 'gap'; readyIn = lastEnd + K.gap - now; }
    else if (this.game.economy && this.game.economy.canAfford && !this.game.economy.canAfford(cost)) why = 'money';
    return {
      kind, target, cost, weeks: K.weeks, from, boosts, fit, fatigue, mult,
      extra: Math.round(extra), revenue: Math.round(extra * ref.perVisitor),
      ok: !why, why, readyIn, stars: K.stars || 0,
    };
  }

  /**
   * Buys a campaign (charged now as 'marketing', works from next week). Toast + sfx on success or refusal.
   * @returns {boolean}
   */
  launch(kind, target = null) {
    const g = this.game, ev = g.events;
    const q = this.quote(kind, target);
    if (!q) return false;
    if (q.why && q.why !== 'money') {
      ev.emit('toast', { text: `mkt.why.${q.why}`, params: { n: q.readyIn, stars: q.stars }, kind: 'bad' });
      ev.emit('sfx', { name: 'error' });
      return false;
    }
    if (!g.economy.spend(q.cost, 'marketing')) return false;
    const d = this.data;
    d.active.push({ kind, target: q.target, from: q.from, weeks: q.weeks, cost: q.cost, mult: Math.round(q.mult * 1000) / 1000, fit: Math.round(q.fit * 1000) / 1000, extra: 0, revenue: 0 });
    d.last[kind] = q.from + q.weeks - 1;
    d.fatigue = Math.min(MARKETING.FATIGUE_MAX, (d.fatigue || 0) + (MARKETING.KINDS[kind].fatigue || 0));
    this._mixKey = '';
    ev.emit('marketing:changed', { kind });
    ev.emit('toast', { text: 'mkt.toast.launched', params: { name: this.t(`mkt.kind.${kind}`), weeks: q.weeks }, kind: 'money' });
    ev.emit('sfx', { name: 'cash' });
    return true;
  }

  // ------------------------------------------------------------------ week cycle (economy)
  /** start of the week: remember what the campaigns bring this week (stats.today.marketing) */
  onDemand(dem) {
    const s = this.game.state, f = this.factor();
    if (!(f > 1)) { if (s.stats.today.marketing) delete s.stats.today.marketing; return; }
    const mv = dem && dem.marketVisitors > 0 ? dem.marketVisitors : 0;
    s.stats.today.marketing = { factor: Math.round(f * 1000) / 1000, extra: Math.max(0, mv - Math.round(mv / f)) };
  }

  /**
   * Night (economy.night, after the week's revenue is booked): credits each running campaign with its share of the
   * visitors it brought (and their spending), retires the finished ones, lets the audience saturation decay.
   * @param {object} today stats.today (revenue booked, visitors)
   * @returns {null|{factor:number, extra:number, visitors:number, baseline:number, running:object[], done:object[]}}
   */
  night(today) {
    const s = this.game.state;
    if (!s.marketing) return null;
    const d = this.data, now = this.now();
    const tm = today.marketing;
    const runs = this.running(now);
    let out = null;
    if (runs.length || d.active.length) {
      const extra = tm && tm.extra > 0 && today.visitors > 0 ? Math.min(tm.extra, today.visitors) : 0;
      const op = sumRevenue(today.revenue) - ((today.revenue && today.revenue.lodging) || 0);
      const perVisitor = today.visitors > 0 ? op / today.visitors : 0;
      let tot = 0;
      for (const c of runs) tot += this.boostAt(c, now);
      for (const c of runs) {
        const share = tot > 0 ? this.boostAt(c, now) / tot : 0;
        c.extra = (c.extra || 0) + extra * share;
        c.revenue = (c.revenue || 0) + extra * share * perVisitor;
      }
      out = {
        factor: tm ? tm.factor : 1, extra, visitors: today.visitors || 0, baseline: Math.max(0, (today.visitors || 0) - extra),
        running: runs.map((c) => ({ kind: c.kind, target: c.target, left: c.from + c.weeks - 1 - now })), done: [],
      };
    }
    // retire the campaigns whose last week was this one (or older: missed nights)
    const keep = [];
    for (const c of d.active) {
      if (now >= c.from + c.weeks - 1) {
        const r = { kind: c.kind, target: c.target, cost: c.cost, weeks: c.weeks, extra: Math.round(c.extra || 0), revenue: Math.round(c.revenue || 0), season: s.time.season, day: s.time.day };
        d.done.push(r);
        if (out) out.done.push(r);
      } else keep.push(c);
    }
    d.active = keep;
    if (d.done.length > 6) d.done.splice(0, d.done.length - 6);
    d.fatigue = Math.round((d.fatigue || 0) * MARKETING.FATIGUE_KEEP * 1000) / 1000;
    this._mixKey = '';
    return out;
  }
}
