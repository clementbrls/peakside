// Peakside playtest — bot strategy API. A strategy is a small module:
//
//   export default {
//     name: 'idle', description: 'first lift + first piste, then nothing',
//     init(ctx) {},          // optional: once, before the first week
//     week(ctx) {},          // every week, before it is played: build, price, borrow... through ctx (below)
//     seasonEnd(ctx) {},     // optional: in the off-season, before the next season starts
//   };
//
// Register it in STRATEGIES below. Every action goes through the game's own API (the same calls as the UI tools:
// lifts.create / pistes.create / buildings.create / lifts.upgrade / economy.takeLoan ...), so a bot can never do
// anything a player could not: invalid placements are refused by the game's validation, unaffordable ones by the
// economy. The planner (ctx.plan, bot/planner.mjs) finds placements and validates them with the game's preview().
import { LIFTS, BUILDINGS, LOANS, LIFT_TREE_CORRIDOR } from '../../../src/config/balance.js';
import { mulberry32 } from '../../../src/core/rng.js';
import { Planner } from './planner.mjs';
import idle from '../strategies/idle.mjs';
import good from '../strategies/good.mjs';
import average from '../strategies/average.mjs';
import greedy from '../strategies/greedy.mjs';

export const STRATEGIES = { good, average, idle, greedy };

const k = (x) => `${Math.round((x || 0) / 1000)}k`;

/** what a strategy sees and does (one per game) */
export class BotContext {
  constructor(game, opts = {}) {
    this.game = game;
    this.state = game.state;
    this.rng = mulberry32(((opts.seed ?? 1) * 7919 + 17) >>> 0); // the bot's own dice (never the game's)
    this.log = opts.log || (() => {});
    this.done = [];          // actions of the current week (strings)
    this.wanting = null;     // what the bot is saving for (week row)
    this.memory = {};        // free storage for the strategy
    this.plan = new Planner(game);
    this.day = null;         // telemetry of the last day played (day:end): per lift and per building
    this._off = game.events.on('day:end', () => this._onDayEnd());
  }

  dispose() { if (typeof this._off === 'function') this._off(); }

  _onDayEnd() {
    const g = this.game, s = this.state;
    const lifts = new Map(), blds = new Map();
    for (const l of s.lifts) {
      const rt = g.lifts.getRuntime(l.id);
      if (!rt) continue;
      lifts.set(l.id, { id: l.id, type: l.type, rides: rt.ridesToday || 0, balks: rt.balks || 0, abandons: rt.abandons || 0,
        wait: rt.waitCount ? rt.waitSum / rt.waitCount : 0, peakQueue: rt.peakQueue || 0 });
    }
    for (const b of s.buildings) {
      const rt = g.buildings.getRuntime(b.id);
      if (rt) blds.set(b.id, { id: b.id, type: b.type, visits: rt.visitsToday || 0, revenue: rt.revenueToday || 0, capacity: rt.capacity || 0 });
    }
    // piste crowding of the day (CROWD): the busiest level each piste reached (1 = crowded), complaints naming it
    const pistes = new Map(), cmp = s.stats.today.complaints || {};
    for (const p of s.pistes) {
      const c = g.skiers.pisteCrowd?.(p.id);
      if (c) pistes.set(p.id, { id: p.id, width: p.width, crowd: c.dayMax, complaints: cmp['crowded:' + p.id] || 0 });
    }
    const f = g.skiers.flow;
    this.day = { lifts, blds, pistes, agents: f.gone, balks: f.balks, abandons: f.abandons, nothing: f.lvNothing, runs: f.gone ? f.runs / f.gone : 0 };
  }

  // ------------------------------------------------------------------ money
  get money() { return this.state.money; }
  get stars() { return this.state.stars || 0; }
  /** running costs of the last week (upkeep, grooming, snowmaking, loans) */
  weekCosts() {
    const h = this.state.stats.history[this.state.stats.history.length - 1];
    if (!h) return 3000;
    const e = h.expenses || {};
    return (e.liftUpkeep || 0) + (e.buildingUpkeep || 0) + (e.grooming || 0) + (e.snowmaking || 0) + (e.loan || 0) + (e.interest || 0) + (e.marketing || 0);
  }
  /** cash kept aside: `weeks` weeks of running costs, at least `min` */
  reserve(weeks = 2, min = 3000) { return Math.max(min, weeks * this.weekCosts()); }
  /** spendable cash above the reserve */
  spendable(weeks = 2) { return this.money - this.reserve(weeks); }
  /** mean operating result of the last n weeks */
  avgNet(n = 5) {
    const h = this.state.stats.history.slice(-n);
    return h.length ? h.reduce((a, r) => a + (r.net || 0), 0) / h.length : 0;
  }
  unlocked(kind, type) { return ((kind === 'lift' ? LIFTS : BUILDINGS)[type]?.stars || 0) <= this.stars; }

  // ------------------------------------------------------------------ actions (the game's own API)
  _did(what) { this.done.push(what); this.log(what); }

  /** build a planner proposal ({kind:'lift'|'piste'|'building', ...}); returns the new id or null */
  build(p, why = '') {
    if (!p) return null;
    const g = this.game;
    let id = null;
    if (p.kind === 'lift') {
      // like the lift tool: the land under the line (maps with zones) is bought with the lift, refunded if it fails
      const z = g.zones, make = () => g.lifts.create(p.type, p.a, p.b);
      id = z && z.enabled ? z.withLand(z.landForSegment(p.a, p.b, LIFT_TREE_CORRIDOR), (p.cost || 0) - (p.landCost || 0), make) : make();
    }
    else if (p.kind === 'piste') id = g.pistes.create(p.points, p.width);
    else if (p.kind === 'building') id = g.buildings.create(p.type, p.x, p.z, p.rot);
    if (id != null) {
      this._did(`${p.kind === 'piste' ? 'piste d' + p.difficulty : p.type} ${k(p.cost)}${why ? ' (' + why + ')' : ''}`);
      try { g.objectives.check(); } catch (e) { /* next frame will */ }
      this.plan.invalidate();
    }
    return id;
  }

  upgradeLift(id, type, why = '') {
    const ok = this.game.lifts.upgrade(id, type);
    if (ok) { this._did(`upgrade L${id} -> ${type}${why ? ' (' + why + ')' : ''}`); this.plan.invalidate(); }
    return ok;
  }

  setPiste(id, patch, why = '') {
    const ok = this.game.pistes.update(id, patch);
    if (ok) this._did(`piste ${id} ${Object.keys(patch).join('+')}${why ? ' (' + why + ')' : ''}`);
    return ok;
  }

  setPrice(p) {
    const e = this.game.economy, cur = this.state.prices.ticket;
    p = Math.round(p);
    if (p > 0 && p !== cur) e.setTicketPrice(p);
  }

  followAdvised(on = true) { if (!!this.state.prices.followAdvised !== on) this.game.economy.setFollowAdvised(on); }

  borrow(amount, why = '') {
    const e = this.game.economy;
    amount = Math.ceil(amount / LOANS.STEP) * LOANS.STEP;
    if (!(amount > 0) || !e.canBorrow(amount)) return false;
    const ok = !!e.takeLoan(amount);
    if (ok) this._did(`loan ${k(amount)}${why ? ' (' + why + ')' : ''}`);
    return ok;
  }

  repayAll(keep = 0) {
    const e = this.game.economy;
    let n = 0;
    for (const l of (this.state.loans || []).slice()) {
      const c = e.repayCost(l.id);
      if (c > 0 && this.money - c >= keep && e.repayLoan(l.id)) { this._did(`repay ${k(c)}`); n++; }
    }
    return n;
  }

  /** answer the event card ('accept' / 'decline' / a piste id...) */
  chooseEvent(choiceId) {
    const ev = this.game.simulation.dailyEvents;
    const cur = ev.current();
    if (!cur || cur.choice) return false;
    const ok = ev.choose(choiceId);
    if (ok) this._did(`event ${cur.id}: ${choiceId}`);
    return ok;
  }

  /** {id, choices:[{id, cost?}]} of the event waiting for an answer, or null */
  pendingEvent() {
    const ev = this.game.simulation.dailyEvents;
    const cur = ev.current();
    if (!cur || cur.choice) return null;
    let d = null;
    try { d = ev.describe(cur); } catch (e) { return null; }
    if (!d || !d.choices || !d.choices.length) return null;
    return { id: cur.id, ev: cur, choices: d.choices, describe: d };
  }

  /** the investor offer of the moment: {type, ...} or null */
  investorOffer() { return this.game.economy.investors?.offer || null; }

  acceptInvestor(deal = 'free') {
    const inv = this.game.economy.investors, offer = inv && inv.offer;
    if (!offer) return false;
    const sp = inv._findSpot(offer.type);
    if (!sp) { this.game.economy.declineInvestorOffer(); this._did(`investor ${offer.type}: no spot, declined`); return false; }
    const id = this.game.economy.acceptInvestorOffer(deal, sp.x, sp.z, sp.rot);
    if (id != null) { this._did(`investor ${offer.type} (${deal})`); this.plan.invalidate(); return true; }
    return false;
  }

  declineInvestor() { if (this.game.economy.declineInvestorOffer()) this._did('investor declined'); }

  launchCampaign(kind, target = null) {
    const ok = this.game.economy.launchCampaign(kind, target);
    if (ok) this._did(`campaign ${kind}${target ? ' ' + target : ''}`);
    return ok;
  }
}

/** @returns {{week():string[], seasonEnd():void, wanting:string|null, ctx:BotContext}} */
export function createBot(name, game, opts = {}) {
  const strat = STRATEGIES[name];
  if (!strat) throw new Error(`unknown strategy "${name}" (${Object.keys(STRATEGIES).join(', ')})`);
  const ctx = new BotContext(game, opts);
  let inited = false;
  return {
    ctx,
    get wanting() { return ctx.wanting; },
    week() {
      ctx.done = [];
      ctx.wanting = null;
      if (!inited) { inited = true; strat.init?.(ctx); }
      strat.week(ctx);
      return ctx.done;
    },
    seasonEnd() { ctx.done = []; strat.seasonEnd?.(ctx); },
    dispose() { ctx.dispose(); },
  };
}
