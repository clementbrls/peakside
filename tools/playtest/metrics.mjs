// Peakside playtest — what a headless game records, week by week (tools/playtest). Read-only: listens to the game's
// events and reads its state, never changes anything.
//
// Week row (one per week played), season row (one per season) and asset rows: see docs/ARCHITECTURE.md "Playtest"
// and tools/playtest/report.mjs. Money figures are euros, rounded.
import { LIFTS, BUILDINGS, buildingUpkeep, upgradeUpkeep } from '../../src/config/balance.js';

/** real km from the start village beyond which a lift counts as "far" (week / season rows: farRides, % of the lift rides) */
export const FAR_KM = 2;
const r1 = (x) => Math.round((x || 0) * 10) / 10;
const r2 = (x) => Math.round((x || 0) * 100) / 100;
const SERVICES = ['cafe', 'restaurant', 'summitRestaurant', 'rental', 'school'];

export class Metrics {
  constructor(game) {
    this.game = game;
    this.weeks = [];
    this.assets = new Map();        // key 'L12' / 'B7' -> asset row
    this.missionRewards = 0;        // since the last week row (mission:done; the ones completed at night are paid
                                    // after the night's ledger is closed, so stats.history misses them)
    this.eventRewards = 0;          // event:result money (grants and fines of the daily events)
    this.investorDeals = [];
    this._day = null;               // telemetry of the day that just ended (skiers.flow is reset next morning)
    this._offs = [
      game.events.on('day:end', () => this._onDayEnd()),
      game.events.on('mission:done', (m) => { this.missionRewards += m.reward || 0; }),
      game.events.on('event:result', (r) => { this.eventRewards += r.money || 0; }),
    ];
  }

  dispose() { for (const off of this._offs) if (typeof off === 'function') off(); }

  _asset(kind, rec) {
    const key = (kind === 'lift' ? 'L' : 'B') + rec.id;
    let a = this.assets.get(key);
    if (!a) {
      const t = this.game.state.time;
      a = { key, kind, type: rec.type, id: rec.id, built: { s: t.season, w: t.day }, cost: 0, seasons: {} };
      this.assets.set(key, a);
    }
    return a;
  }

  _onDayEnd() {
    const g = this.game, s = g.state, f = g.skiers.flow;
    const lifts = [];
    let totRides = 0, farRides = 0;
    // far rides: lifts whose nearest station is more than FAR_KM real km from the start village (how wide the resort lives)
    const home = g.map.startHome || g.map.home, ds = g.map.displayScale || 1;
    const km = (p) => (home && p ? (Math.hypot(p.x - home.x, p.z - home.z) * ds) / 1000 : 0);
    for (const rec of s.lifts || []) {
      const rt = g.lifts.getRuntime(rec.id);
      if (!rt) continue;
      const rides = rt.ridesToday || 0;
      totRides += rides;
      if (Math.min(km(rec.a), km(rec.b)) > FAR_KM) farRides += rides;
      lifts.push({ rec, rides, balks: rt.balks || 0, abandons: rt.abandons || 0, wait: rt.waitCount ? rt.waitSum / rt.waitCount : 0 });
    }
    const blds = [];
    for (const b of s.buildings || []) {
      if (b.type === 'home' || !BUILDINGS[b.type]) continue;
      const rt = g.buildings.getRuntime(b.id);
      blds.push({ b, revenue: rt ? rt.revenueToday || 0 : 0, visits: rt ? rt.visitsToday || 0 : 0 });
    }
    const tot = f.tSki + f.tRide + f.tQueue + f.tWalk + f.tIn + f.tOther;
    const pct = (v) => (tot > 0 ? Math.round((100 * v) / tot) : 0);
    // levels with pistes for them somewhere (graph._homeReachL: per village, served metres each level enjoys)
    const reachL = g.graph._homeReachL || [];
    const levelReach = [0, 1, 2, 3].map((L) => Math.round(Math.max(0, ...reachL.map((r) => r[L] || 0))));
    const villagesNoLevel = [0, 1, 2].map((L) => reachL.filter((r) => !(r[L] > 0)).length);
    // piste crowding (CROWD): % of the skiing time spent on a crowded section, the mean excess there, the busiest piste
    let crowdMax = 0;
    for (const p of s.pistes || []) { const c = g.skiers.pisteCrowd?.(p.id); if (c && c.dayMax > crowdMax) crowdMax = c.dayMax; }
    this._day = {
      crowd: f.tSki > 0 ? (100 * (f.tCrowd || 0)) / f.tSki : 0, crowdX: f.tCrowd > 0 ? f.tCrowdX / f.tCrowd : 0, crowdMax,
      agents: f.gone,
      runs: f.gone ? f.runs / f.gone : 0, rides: f.gone ? f.rides / f.gone : 0, seen2: f.gone ? f.seen2 / f.gone : 0,
      share: tot > 0 ? { ski: pct(f.tSki), ride: pct(f.tRide), queue: pct(f.tQueue), walk: pct(f.tWalk), inside: pct(f.tIn), other: pct(f.tOther) } : null,
      present: f.gone ? Math.round(tot / f.gone) : 0,
      balks: f.balks, abandons: f.abandons, switches: f.switches,
      left: { tired: f.tired, fedUp: f.lvFedUp, blocked: f.lvBlocked, nothing: f.lvNothing, noExit: f.lvNoExit, sad: f.lvSad, rush: f.lvRush, missed: f.missed },
      lifts, totRides, farShare: totRides > 0 ? (100 * farRides) / totRides : 0, blds, levelReach, villagesNoLevel,
    };
  }

  /**
   * Called after a week was played (the night booked it in stats.history). built: what the bot did before it.
   * @returns {object} the week row
   */
  endWeek(built = [], extra = {}) {
    const g = this.game, s = g.state, h = s.stats.history[s.stats.history.length - 1] || {};
    const d = this._day || {};
    this._day = null;
    const rev = h.revenue || {}, exp = h.expenses || {};
    const conn = g.graph.connectedPisteLength();
    const debt = g.economy.totalDebt();
    const row = {
      s: h.season, w: h.day,
      money: Math.round(s.money), ticket: s.prices.ticket, advised: Math.round(g.economy.advisedTicketPrice()), fair: Math.round(g.economy.fairTicketPrice()),
      visitors: h.visitors || 0, net: Math.round(h.net || 0),
      revenue: Object.fromEntries(Object.entries(rev).map(([k, v]) => [k, Math.round(v)])),
      expenses: Object.fromEntries(Object.entries(exp).map(([k, v]) => [k, Math.round(v)])),
      missionRewards: this.missionRewards, eventRewards: Math.round(this.eventRewards),
      mood: r1(h.mood), wait: r1(h.wait), queueShare: r2(h.queueShare), rep: r1(s.reputation), stars: s.stars || 0,
      lifts: (s.lifts || []).length, pistes: (s.pistes || []).length, buildings: (s.buildings || []).filter((b) => b.type !== 'home').length,
      km: r2((conn[0] + conn[1] + conn[2] + conn[3]) / 1000), kmByDiff: conn.map((m) => r2(m / 1000)),
      agents: d.agents || 0, runs: r2(d.runs), rides: r2(d.rides), seen2: r2(d.seen2), farRides: r1(d.farShare), share: d.share || null, present: d.present || 0,
      balks: d.balks || 0, abandons: d.abandons || 0, left: d.left || null,
      levelReach: d.levelReach || null, villagesNoLevel: d.villagesNoLevel || null,
      injuries: h.injuries || 0, missedReturns: h.missedReturns || 0,
      crowd: r1(d.crowd), crowdX: r2(d.crowdX), crowdMax: r2(d.crowdMax),
      events: (s.stats.history.length && Array.isArray(h.events)) ? h.events.map((e) => e.id) : [],
      debt: Math.round(debt), loans: (s.loans || []).length,
      built, ...extra,
    };
    this.missionRewards = 0;
    this.eventRewards = 0;
    // assets: revenue attributed this week (lifts: the week's ticket sales by share of rides; services: their sales)
    const season = row.s;
    const ticket = rev.ticket || 0;
    for (const l of d.lifts || []) {
      const a = this._asset('lift', l.rec);
      a.type = l.rec.type;
      a.cost = Math.round(g.lifts.paidCost ? g.lifts.paidCost(l.rec.id) : l.rec.cost || 0);
      const se = (a.seasons[season] ||= { weeks: 0, revenue: 0, upkeep: 0, rides: 0 });
      se.weeks++;
      se.rides += l.rides;
      se.revenue += d.totRides > 0 ? (ticket * l.rides) / d.totRides : 0;
      se.upkeep += g.economy.liftUpkeepOf(l.rec);
    }
    for (const x of d.blds || []) {
      if (!SERVICES.includes(x.b.type)) continue;
      const a = this._asset('building', x.b);
      a.cost = Math.round(x.b.cost || BUILDINGS[x.b.type].cost || 0);
      a.investor = x.b.owner === 'investor';
      const se = (a.seasons[season] ||= { weeks: 0, revenue: 0, upkeep: 0, visits: 0 });
      se.weeks++;
      se.visits += x.visits;
      se.revenue += x.revenue;
      se.upkeep += a.investor ? 0 : buildingUpkeep(x.b) + upgradeUpkeep(x.b);
    }
    this.weeks.push(row);
    return row;
  }

  /** sales and visits per building type and season (all services, investor-owned ones included in sales, not in upkeep):
   *  {type: {season: {n, weeks, revenue, visits, upkeep}}}; n = buildings of the type that were open in the season */
  serviceRows() {
    const out = {};
    for (const a of this.assets.values()) {
      if (a.kind !== 'building') continue;
      for (const [k, se] of Object.entries(a.seasons)) {
        const c = ((out[a.type] ||= {})[k] ||= { n: 0, weeks: 0, revenue: 0, visits: 0, upkeep: 0 });
        c.n++; c.weeks += se.weeks; c.revenue += Math.round(se.revenue); c.visits += se.visits || 0; c.upkeep += Math.round(se.upkeep);
      }
    }
    return out;
  }

  /** asset rows with a payback per season of operation: cost / (revenue - upkeep), in seasons (Infinity if <= 0) */
  assetRows() {
    const out = [];
    for (const a of this.assets.values()) {
      const seasons = {};
      for (const [k, se] of Object.entries(a.seasons)) {
        const margin = se.revenue - se.upkeep;
        seasons[k] = { weeks: se.weeks, revenue: Math.round(se.revenue), upkeep: Math.round(se.upkeep), margin: Math.round(margin),
          payback: margin > 0 && a.cost > 0 ? r2((a.cost / margin) * (se.weeks / 20)) : null };
      }
      out.push({ key: a.key, kind: a.kind, type: a.type, cost: a.cost, built: a.built, investor: !!a.investor, seasons });
    }
    return out;
  }
}

/** per-season aggregates of the week rows */
export function seasonRows(weeks) {
  const by = new Map();
  for (const w of weeks) { if (!by.has(w.s)) by.set(w.s, []); by.get(w.s).push(w); }
  const out = [];
  for (const [season, rows] of by) {
    const last = rows[rows.length - 1];
    const sum = (f) => rows.reduce((a, r) => a + (f(r) || 0), 0);
    const avg = (f, rs = rows) => (rs.length ? rs.reduce((a, r) => a + (f(r) || 0), 0) / rs.length : 0);
    const withSkiers = rows.filter((r) => r.agents > 0);
    const shareRows = withSkiers.filter((r) => r.share);
    const share = shareRows.length ? Object.fromEntries(['ski', 'ride', 'queue', 'walk', 'inside', 'other'].map((k) => [k, Math.round(avg((r) => r.share[k], shareRows))])) : null;
    const left = {};
    for (const r of rows) for (const [k, v] of Object.entries(r.left || {})) left[k] = (left[k] || 0) + v;
    const agents = sum((r) => r.agents);
    const rev = (k) => sum((r) => r.revenue[k]);
    const passes = rev('ticket'), services = rev('food') + rev('rental') + rev('school'), lodging = rev('lodging');
    const missions = sum((r) => r.missionRewards), events = sum((r) => r.eventRewards);
    out.push({
      season, weeks: rows.length,
      stars: last.stars, rep: last.rep, money: last.money, debt: last.debt,
      net: Math.round(sum((r) => r.net)), avgNet: Math.round(avg((r) => r.net)),
      firstWeekNet: rows[0].net,
      visitors: sum((r) => r.visitors), avgVisitors: Math.round(avg((r) => r.visitors)), bestVisitors: Math.max(...rows.map((r) => r.visitors)),
      runs: r2(avg((r) => r.runs, withSkiers)), rides: r2(avg((r) => r.rides, withSkiers)), farRides: r1(avg((r) => r.farRides, withSkiers)), share,
      wait: r1(avg((r) => r.wait, withSkiers)), mood: r1(avg((r) => r.mood, withSkiers)),
      // piste crowding: mean % of the skiing time on a crowded section, worst week, busiest piste of the season
      crowd: r1(avg((r) => r.crowd, withSkiers)), crowdWorst: r1(Math.max(0, ...withSkiers.map((r) => r.crowd || 0))),
      crowdMax: r2(Math.max(0, ...withSkiers.map((r) => r.crowdMax || 0))),
      balks: sum((r) => r.balks), balksPerAgent: agents ? r2(sum((r) => r.balks) / agents) : 0,
      left, leftShare: agents ? Object.fromEntries(Object.entries(left).map(([k, v]) => [k, r2(v / agents)])) : {},
      // lodging = tourist tax + partnership share (investors' hotels); missions = objective rewards; events = daily events
      income: { passes: Math.round(passes), services: Math.round(services), lodging: Math.round(lodging), missions: Math.round(missions), events: Math.round(events) },
      build: Math.round(sum((r) => r.expenses.build)),
      upkeep: Math.round(sum((r) => (r.expenses.liftUpkeep || 0) + (r.expenses.buildingUpkeep || 0) + (r.expenses.grooming || 0) + (r.expenses.snowmaking || 0))),
      overdraftWeeks: rows.filter((r) => r.money < 0).length,
      idleWeeks: rows.filter((r) => !r.built || !r.built.length).length,
      lifts: last.lifts, pistes: last.pistes, buildings: last.buildings, km: last.km, kmByDiff: last.kmByDiff,
      ticket: Math.round(avg((r) => r.ticket)), advised: Math.round(avg((r) => r.advised)),
      starWeek: rows.find((r) => r.stars === last.stars && last.stars > (rows[0].stars ?? 0))?.w ?? null,
    });
  }
  return out;
}
