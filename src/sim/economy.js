// Peakside — economy (GDD §7). Owned by the economy agent.
// Money in/out, daily demand, nightly accounting (upkeep, grooming, loans, overdraft, reputation, history).
// Daily visitor formula lives in the pure module ./demand.js.
import { closeMoodWeek } from './moodCauses.js';
import * as balance from '../config/balance.js';
import { t } from '../core/i18n.js';
import { computeDemand, fairTicketPrice as fairPrice, computeOffer, linkedSectors } from './demand.js';
import { pisteAreaEstimate } from './weather.js';
import { tempAt } from './snow.js';
import { Investors } from './investors.js';
import { Marketing } from './marketing.js';
import { allocId } from '../core/state.js';

const { LIFTS, BUILDINGS, PISTE, LOANS, REPUTATION, LODGING, PATROL, TIME, buildingUpkeep, upgradeUpkeep, liftUpkeep, liftRecLength } = balance;
/** operating revenue: what the visitors spend on the day on screen, x TIME.WEEK_MONEY for the whole week */
const WEEK_REVENUE = new Set(['ticket', 'food', 'rental', 'school', 'lodging']);

/** Revenue categories (GameState.stats.today.revenue). */
export const REVENUE_KEYS = ['ticket', 'food', 'rental', 'school', 'lodging', 'grant'];
/** Expense categories (GameState.stats.today.expenses). */
export const EXPENSE_KEYS = ['build', 'liftUpkeep', 'buildingUpkeep', 'grooming', 'snowmaking', 'marketing', 'loan', 'interest'];

const CLOSED_LIFT_UPKEEP = 0.4;      // a closed lift still costs a little (security, snow clearing)
const CLOSED_BUILDING_UPKEEP = 0.5;
const HISTORY_MAX = 120;             // days kept for the finance charts
const ZERO4 = [0, 0, 0, 0];

/** Fresh daily statistics block (same shape as createState()). */
export function emptyDayStats() {
  return {
    visitors: 0,
    revenue: { ticket: 0, food: 0, rental: 0, school: 0, lodging: 0, grant: 0 },
    expenses: { build: 0, liftUpkeep: 0, buildingUpkeep: 0, grooming: 0, snowmaking: 0, marketing: 0, loan: 0, interest: 0 },
    moodSum: 0, moodCount: 0, complaints: {}, compliments: {},
  };
}

/** "12 345 €" with narrow no-break spaces. */
export function fmtEuro(n) {
  const v = Math.round(n);
  return String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' €';
}

function sumObj(o) { let s = 0; for (const k in o) s += o[k]; return s; }

export class EconomySystem {
  /** @param {object} game shared runtime context */
  constructor(game) {
    this.game = game;
    this._demand = null;          // last computeDayDemand() result
    this._demandKey = '';
    this._fair = null;            // cached fair ticket price
    this._fairDirty = true;
    this._seasonSeen = -1;
    this._offs = [];
    this._rng05 = () => 0.5;
    this.investors = new Investors(game); // offers lodging when the resort is attractive (night)
    this.marketing = new Marketing(game, { t }); // campaigns: demand boost of the coming weeks (src/sim/marketing.js)
  }

  init() {
    const ev = this.game.events;
    this._seasonSeen = this.game.state.time.season;
    if (ev && ev.on) {
      const dirty = () => { this._fairDirty = true; };
      for (const e of ['network:rebuilt', 'pistes:changed', 'lifts:changed', 'buildings:changed', 'stars:changed']) this._offs.push(ev.on(e, dirty));
    }
  }
  rebuildFromState() { this._fairDirty = true; this._demand = null; this._seasonSeen = this.game.state.time.season; }
  update(dt) {
    // "follow the advised price": re-checked every 2 s (the fair price is cached, so this is cheap)
    this._followT = (this._followT || 0) + (dt || 0);
    if (this._followT >= 2) { this._followT = 0; this.applyAdvisedPrice(); }
  }
  dispose() { for (const off of this._offs) if (typeof off === 'function') off(); this._offs.length = 0; }

  // ------------------------------------------------------------------ money
  /**
   * Can the player pay this construction cost? (never blocks in sandbox; blocked while overdrawn)
   * @param {number} cost euros
   * @returns {boolean}
   */
  canAfford(cost) {
    const s = this.game.state;
    if (s.sandbox || !(cost > 0)) return true;
    return s.money >= 0 && s.money >= cost;
  }

  /**
   * Pays `cost` and books it in today's expenses[category]. On failure: error toast + sfx, returns false.
   * @param {number} cost euros (>= 0)
   * @param {string} [category='build'] key of stats.today.expenses
   * @returns {boolean} true if paid
   */
  spend(cost, category = 'build') {
    if (!(cost > 0)) return true;
    if (!this.canAfford(cost)) {
      const ev = this.game.events;
      const over = this.game.state.money < 0;
      const toast = { text: over ? t('econ.overdrawn') : t('econ.cantAfford', { cost: fmtEuro(cost) }), kind: 'bad' };
      if (category === 'build') {
        // offer the loan that covers the shortfall (rounded up to LOANS.STEP; the player confirms it: src/ui/toast.js),
        // only while its repayments stay a safe share of the weekly result (the bank panel still lends above it)
        const loan = this.loanFor(cost - this.game.state.money);
        if (loan && this.safeLoan(loan)) { toast.action = { label: t('econ.borrow.btn', { amount: fmtEuro(loan) }), event: 'bank:borrowAsk', amount: loan }; toast.ttl = 9000; }
        else if (loan) toast.text += ' ' + t('econ.borrow.risky', { pct: Math.round(LOANS.SAFE_SHARE * 100) });
        else toast.text += ' ' + t(this.loanRoom() < LOANS.STEP ? 'econ.borrow.ceiling' : 'econ.borrow.tooBig');
      }
      ev.emit('toast', toast);
      ev.emit('sfx', { name: 'error' });
      return false;
    }
    this._charge(cost, category);
    return true;
  }

  /**
   * Receives money. Revenue categories are booked in stats.today.revenue; category 'refund'
   * (demolition, 50 %) counts as a negative construction expense; anything else ('loan') only moves cash.
   * @param {number} amount euros (> 0)
   * @param {string} category e.g. 'ticket','food','rental','school','lodging','grant','refund','loan'
   */
  earn(amount, category) {
    if (!(amount > 0)) return;
    const s = this.game.state, today = s.stats.today;
    if (category !== 'grant') amount *= this.eventMult(category); // F4 daily events (e.g. festival: food x1.3)
    if (WEEK_REVENUE.has(category)) amount *= TIME.WEEK_MONEY;
    // multiplayer guest: the host owns the money; only this player's own actions (src/net/sync.js) move it here
    if (this._remoteOwned()) { this.game.events.emit('money:changed', { money: s.money, delta: amount, category, remote: true }); return; }
    if (category === 'refund') today.expenses.build = (today.expenses.build || 0) - amount;
    else if (category in today.revenue) today.revenue[category] += amount;
    else if (category === 'loan') today.borrowed = (today.borrowed || 0) + amount;   // financing in: not revenue (todayFlows)
    s.money += amount;
    this.game.events.emit('money:changed', { money: s.money, delta: amount, category });
  }

  /**
   * F4 daily events: multiplier of today's event for a revenue category or 'demand' (1 when none).
   * Read from the serializable state (`state.events.active.mult`, see src/sim/events.js).
   * @param {string} key
   * @returns {number}
   */
  eventMult(key) {
    const ev = this.game.state.events && this.game.state.events.active;
    const m = ev && ev.mult ? ev.mult[key] : 0;
    return m > 0 ? m : 1;
  }

  /**
   * Unavoidable fee: booked even when it overdraws.
   * @param {number} amount euros (> 0)
   * @param {string} category key of stats.today.expenses
   */
  payFee(amount, category) { this._charge(amount, category); }

  /** Unconditional charge (upkeep, loans...). Overdraft is handled at night. */
  _charge(amount, category) {
    if (!(amount > 0)) return;
    if (this._remoteOwned()) return;
    const s = this.game.state, ex = s.stats.today.expenses;
    ex[category] = (ex[category] || 0) + amount;
    s.money -= amount;
    this.game.events.emit('money:changed', { money: s.money, delta: -amount, category });
  }

  /** multiplayer guest outside one of its own actions: money is the host's (snapshots), never booked locally */
  _remoteOwned() { const n = this.game.net; return !!(n && n.isGuest && !n.local); }

  /**
   * Ticket price chosen by the player (finance panel). A method so that multiplayer can share it (src/net/sync.js).
   * @param {number} p euros (already clamped by the caller)
   */
  setTicketPrice(p) {
    if (!(p > 0)) return;
    this.game.state.prices.ticket = p;
    this.game.state.prices.followAdvised = false;   // touching the price by hand switches "follow the advised price" off
    this._fairDirty = true;
  }

  /**
   * "Follow the advised price" switch (finance panel; a shared action in multiplayer, src/net/sync.js).
   * Switching it on applies the advised price at once.
   */
  setFollowAdvised(on) {
    const pr = this.game.state.prices;
    pr.followAdvised = !!on;
    if (on) this.applyAdvisedPrice();
  }

  /** when the switch is on: the ticket price becomes the advised one (the host decides in multiplayer: guests get it with the snapshots) */
  applyAdvisedPrice() {
    const g = this.game, pr = g.state.prices;
    if (!pr.followAdvised) return;
    const n = g.net;
    if (n && n.isGuest && !n.local) return;
    const p = Math.max(balance.PRICES.TICKET_MIN, Math.min(balance.PRICES.TICKET_MAX, this.advisedTicketPrice()));
    if (p > 0 && p !== pr.ticket) { pr.ticket = p; g.events.emit('prices:changed', { ticket: p, auto: true }); }
  }

  /**
   * This week's operating result (HUD, finance panel), the same measure as the night report's `net`: operating
   * revenue (mission / star bonuses excluded) minus the running costs of the week (upkeep, grooming, snowmaking, loan
   * interest), INCLUDING the ones the night will charge (estimated by weekCharges() while the day runs), so the figure
   * never looks better during the day than the report says at night. Construction, land and loan principal are
   * investments / financing: see todayFlows().
   */
  todayNet() { return this.todayFlows().net; }

  /**
   * This week's money, split the standard way: `net` operating result (see todayNet; `netBooked` = without tonight's
   * charges, `pending` = tonight's running costs still to come, `pendingRev` = tonight's lodging income, both 0 once the
   * night has run), `invest` construction and
   * land (net of demolition refunds; > 0 = spent), `financing` loan principal repaid (> 0 = paid), `grants` mission /
   * star bonuses, `borrowed` loans taken, `cash` = the change of the cash balance so far from them all.
   */
  todayFlows() {
    const s = this.game.state, t0 = s.stats.today, rev = t0.revenue, exp = t0.expenses;
    const grants = rev.grant || 0, invest = exp.build || 0, financing = exp.loan || 0, borrowed = t0.borrowed || 0;
    const netBooked = (sumObj(rev) - grants) - (sumObj(exp) - invest - financing);
    let pending = 0, pendingRev = 0;
    if (s.time.phase === 'day') { pending = this.weekCharges().running; pendingRev = this.tonightLodging(); }
    return { net: netBooked + pendingRev - pending, netBooked, pending, pendingRev, invest, financing, grants, borrowed, cash: netBooked + grants - invest - financing + borrowed };
  }

  /** lodging income the night will book (tourist tax + partnership share of today's guests), as night() + earn() do */
  tonightLodging() {
    const s = this.game.state, d = this._demand;
    if (!d || this._demandKey !== s.time.season + ':' + s.time.day) return 0;
    const guests = d.lodgingGuests || 0;
    if (!(guests > 0)) return 0;
    const tax = Math.round(guests * LODGING.TOURIST_TAX * (1 + LODGING.TAX_PER_STAR * (s.stars || 0)));
    const share = Math.round(this.investors ? this.investors.partnerIncome(guests) : 0);
    return (tax + share) * this.eventMult('lodging') * TIME.WEEK_MONEY;
  }

  /**
   * What the night will charge for this week (economy.night() books it at the end of the day, in this week's
   * ledger): lifts (by length, liftUpkeepOf), buildings, grooming (+ safety nets), snowmaking, loan interest (+ the
   * overdraft interest at today's cash) and the loan principal (financing, not a running cost). Grooming / snowmaking
   * depend on tonight's snow and cold: estimated from the current depths and today's temperature; `snowMax` counts
   * every snowmaking piste instead (finance panel: "max").
   * @returns {{lifts:number, buildings:number, grooming:number, snowmaking:number, interest:number, principal:number, running:number}}
   */
  weekCharges(snowMax = false) {
    // read several times a second by the HUD / finance panel: recomputed at most once a second (cheap anyway)
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const c = this._wc && this._wc[snowMax ? 1 : 0];
    if (c && now - c.at < 1000 && c.n === this.game.state.lifts.length + this.game.state.pistes.length * 1000) return c.v;
    const v = this._weekCharges(snowMax);
    (this._wc || (this._wc = []))[snowMax ? 1 : 0] = { at: now, n: this.game.state.lifts.length + this.game.state.pistes.length * 1000, v };
    return v;
  }

  _weekCharges(snowMax) {
    const g = this.game, s = g.state;
    let lifts = 0, buildings = 0, grooming = 0, snowmaking = 0, interest = 0, principal = 0;
    for (const l of s.lifts) if (LIFTS[l.type]) lifts += this.liftUpkeepOf(l);
    for (const b of s.buildings) {
      if (!BUILDINGS[b.type] || b.owner === 'investor') continue;
      buildings += (buildingUpkeep(b) + upgradeUpkeep(b)) * (b.open === false ? CLOSED_BUILDING_UPKEEP : 1);
    }
    const tBase = s.weather && s.weather.tempBase;
    for (const p of s.pistes) {
      const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
      if (p.safetyNets) grooming += (rt ? rt.length : 0) * PATROL.NETS_UPKEEP_PER_M;
      if (p.snowFences) grooming += (rt ? rt.length : 0) * balance.PISTE_EXTRAS.FENCE_UPKEEP_PER_M;
      const area = rt && rt.area > 0 ? rt.area : pisteAreaEstimate(p, rt);
      // weather.night(): grooming whenever enabled on a skiable piste, snowmaking when cold and below target
      if (p.groom !== false && !(p.snowDepth < PISTE.CLOSE_BELOW_CM)) grooming += area * PISTE.GROOM_COST_PER_M2;
      if (p.snowmaking) {
        let runs = snowMax;
        if (!runs) {
          const low = g.weather && g.weather.pisteRange ? g.weather.pisteRange(p).low : 0;
          runs = !(p.snowDepth >= PISTE.SNOWMAKING_TARGET_CM) && (tBase == null || tempAt(tBase, low) - balance.WEATHER.NIGHT_COOLING <= PISTE.SNOWMAKING_MAX_TEMP);
        }
        if (runs) snowmaking += area * PISTE.SNOWMAKING_RUN_COST_PER_M2;
      }
    }
    const rate = LOANS.FLAT_INTEREST;
    for (const ln of s.loans) { const pay = Math.min(ln.dailyPayment, ln.remaining), int = pay * rate / (1 + rate); interest += int; principal += pay - int; }
    if (s.money < 0) interest += Math.ceil(-s.money * LOANS.OVERDRAFT_DAILY_RATE);
    return { lifts, buildings, grooming, snowmaking, interest, principal, running: lifts + buildings + grooming + snowmaking + interest };
  }

  /** weekly upkeep of one lift as the night charges it: length (balance.liftUpkeep), closed share, fleet factor */
  liftUpkeepOf(l) {
    const s = this.game.state;
    return liftUpkeep(l.type, liftRecLength(this.game, l)) * (l.open === false ? CLOSED_LIFT_UPKEEP : 1) * balance.liftFleetFactor(s.lifts.length);
  }

  // ------------------------------------------------------------------ demand
  /** Gathers the plain-number inputs of demand.js from the live game (all sources optional). */
  _demandInput() {
    const g = this.game, s = g.state;
    let connected = ZERO4;
    if (g.graph && typeof g.graph.connectedPisteLength === 'function') {
      const c = g.graph.connectedPisteLength();
      if (c && c.length >= 4) connected = c;
    } else {
      connected = [0, 0, 0, 0];
      for (let i = 0; i < s.pistes.length; i++) {
        const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(s.pistes[i].id) : null;
        if (rt && s.pistes[i].open !== false) connected[Math.max(0, Math.min(3, rt.difficulty | 0))] += rt.length || 0;
      }
    }
    let services = null;
    if (g.buildings && typeof g.buildings.servicesSummary === 'function') services = g.buildings.servicesSummary();
    if (!services) services = this._servicesFromState();

    const w = g.weather;
    const linked = g.map.sectorBonus && g.graph?.sectorStats ? linkedSectors(g.graph.sectorStats(), g.map.displayScale, balance) : 0;
    return {
      connected,
      linkedSectors: linked,
      reputation: s.reputation,
      stars: s.stars,
      services,
      price: s.prices.ticket,
      weather: s.weather.today,
      powderDay: w && w.isPowderDay ? w.isPowderDay() : false,
      avgSnowDepth: w && w.avgOpenDepth ? w.avgOpenDepth() : s.weather.villageDepthCm,
      day: s.time.day,
      lodgingBeds: this._lodgingBeds(),
      eventFactor: this.eventMult('demand') * this.marketing.factor(), // F4 daily events (cold snap, thaw...) x marketing campaigns
    };
  }

  _servicesFromState() {
    const out = { food: 0, cafe: 0, rental: 0, school: 0 };
    for (const b of this.game.state.buildings) {
      if (b.open === false) continue;
      if (b.type === 'restaurant' || b.type === 'summitRestaurant') out.food++;
      else if (b.type === 'cafe') out.cafe++;
      else if (b.type === 'rental') out.rental++;
      else if (b.type === 'school') out.school++;
    }
    return out;
  }

  _lodgingBeds() {
    const g = this.game;
    let beds = 0;
    for (const b of g.state.buildings) {
      const def = BUILDINGS[b.type];
      if (!def || !def.beds || b.open === false) continue;
      if (g.graph && typeof g.graph.isConnected === 'function' && g.graph.isConnected('building', b.id) === false) continue;
      beds += def.beds;
    }
    return beds;
  }

  /**
   * Computes today's visitors (called by the simulation at day start) and remembers the result
   * (occupancy is reused at night for the lodging revenue).
   * `visitors` is the TOTAL; `lodgingGuests` of them wake up in the lodging buildings,
   * `homeVisitors` (= visitors - lodgingGuests) arrive at the ticket office.
   * @returns {{visitors:number, homeVisitors:number, marketVisitors:number, lodgingGuests:number, attract:number,
   *   offer:number, pref:number, priceFactor:number, occupancy:number}}
   */
  computeDayDemand() {
    const g = this.game, s = g.state;
    if (g.weather && g.weather.syncSeason) g.weather.syncSeason();
    if (this._seasonSeen !== s.time.season) {             // new season: fresh season ledger
      this._seasonSeen = s.time.season;
      s.stats.seasonNet = 0;
    }
    const rng = typeof g.rng === 'function' ? g.rng : (g.rng && g.rng.next ? () => g.rng.next() : Math.random);
    const d = computeDemand(this._demandInput(), balance, g.map, rng);
    d.homeVisitors = Math.max(0, d.visitors - d.lodgingGuests);
    this.marketing.onDemand(d);   // visitors the campaigns bring this week (night report)
    this._demand = d;
    this._demandKey = s.time.season + ':' + s.time.day;
    this._fair = d.pref; this._fairDirty = false;
    return d;
  }

  /**
   * "Fair" ticket price advice shown in the finance panel.
   * @returns {number} euros (integer)
   */
  fairTicketPrice() {
    if (this._fairDirty || this._fair == null) {
      const inp = this._demandInput();
      const offer = computeOffer(inp.connected, this.game.map, balance);
      const len = (inp.connected || []).reduce((a, b) => a + (b || 0), 0);
      this._fair = fairPrice(offer, inp.stars, balance, len);
      this._fairDirty = false;
    }
    return Math.round(this._fair);
  }

  /**
   * Advised ticket price: the highest price that still draws the most skiers. Demand follows (fair / price) ^
   * PRICE_ELASTICITY up to PRICE_FACTOR_MAX; the elasticity is > 1, so down to this point a cheaper ticket brings in
   * more money (more skiers, more extras), and below it the crowd stops growing: the ticket only gets cheaper.
   * (~70 % of the fair price; skiers still find it a good deal: the fair price stays their mood reference.)
   * @returns {number} euros (integer)
   */
  advisedTicketPrice() {
    const D = balance.DEMAND;
    return Math.max(1, Math.round(this.fairTicketPrice() * Math.pow(D.PRICE_FACTOR_MAX, -1 / D.PRICE_ELASTICITY)));
  }

  // ------------------------------------------------------------------ night
  /**
   * Nightly accounting. Call after weather.night(). Books lodging revenue, upkeep, grooming,
   * snowmaking, loan payments, overdraft interest; updates reputation, history and season ledger;
   * runs the objectives; emits 'night:report' and returns it. Today's stats are reset afterwards.
   *
   * `net` = operating result of the day: revenue (grants excluded) minus all expenses except
   * construction and loan principal repayments.
   * @returns {object} report {season, day, visitors, revenue, expenses, net, cash, mood, complaintsTop3,
   *   complimentsTop3, forecast, missionsDone[], money, reputation, stars}
   */
  night() {
    const g = this.game, s = g.state, ev = g.events;
    const today = s.stats.today;
    const rev = today.revenue, exp = today.expenses;

    // --- lodging income: the tourist tax of every guest, + the resort's share of its partnership lodging
    let d = this._demand;
    if (!d || this._demandKey !== s.time.season + ':' + s.time.day) d = computeDemand(this._demandInput(), balance, g.map, this._rng05);
    const tax = (d.lodgingGuests || 0) * LODGING.TOURIST_TAX * (1 + LODGING.TAX_PER_STAR * (s.stars || 0));
    if (tax > 0) this.earn(Math.round(tax), 'lodging');
    const share = this.investors ? this.investors.partnerIncome(d.lodgingGuests || 0) : 0;
    if (share > 0) this.earn(Math.round(share), 'lodging');

    // --- upkeep
    let lifts = 0;
    for (const l of s.lifts) { if (LIFTS[l.type]) lifts += this.liftUpkeepOf(l); }
    this._charge(Math.round(lifts), 'liftUpkeep');   // by length; big networks: economies of scale (liftUpkeepOf)
    let blds = 0, schoolBonus = 0;
    for (const b of s.buildings) {
      const def = BUILDINGS[b.type];
      if (!def) continue;
      if (b.owner === 'investor') continue; // investor-owned: no upkeep for the player
      blds += (buildingUpkeep(b) + upgradeUpkeep(b)) * (b.open === false ? CLOSED_BUILDING_UPKEEP : 1);
      if (b.open !== false && def.reputationBonus > schoolBonus) schoolBonus = def.reputationBonus;
    }
    this._charge(Math.round(blds), 'buildingUpkeep');
    // ski patrol safety nets: maintenance booked with grooming (piste maintenance)
    let nets = 0;
    for (const p of s.pistes) {
      if (!p.safetyNets && !p.snowFences) continue;
      const rt = g.pistes?.getRuntime?.(p.id);
      if (p.safetyNets) nets += (rt ? rt.length : 0) * PATROL.NETS_UPKEEP_PER_M;
      if (p.snowFences) nets += (rt ? rt.length : 0) * balance.PISTE_EXTRAS.FENCE_UPKEEP_PER_M;   // snow fences: same ledger
    }
    if (nets > 0) this._charge(Math.round(nets), 'grooming');

    // --- grooming & snowmaking (surfaces computed by weather.night(); fallback: estimate from state)
    const wn = g.weather && g.weather.lastNight;
    let groomArea, snowArea;
    if (wn) { groomArea = wn.groomedArea; snowArea = wn.snowmakingArea; }
    else {
      groomArea = 0; snowArea = 0;
      for (const p of s.pistes) {
        if (p.open === false) continue;
        const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
        const area = rt && rt.area > 0 ? rt.area : pisteAreaEstimate(p, rt);
        if (p.groom !== false) groomArea += area;
      }
    }
    this._charge(Math.round(groomArea * PISTE.GROOM_COST_PER_M2), 'grooming');
    this._charge(Math.round(snowArea * PISTE.SNOWMAKING_RUN_COST_PER_M2), 'snowmaking');

    // --- loans: flat interest, constant daily payment
    const rate = LOANS.FLAT_INTEREST;
    for (let i = s.loans.length - 1; i >= 0; i--) {
      const ln = s.loans[i];
      const pay = Math.min(ln.dailyPayment, ln.remaining);
      const interest = pay * rate / (1 + rate);
      this._charge(Math.round(pay - interest), 'loan');
      this._charge(Math.round(interest), 'interest');
      ln.remaining -= pay;
      ln.daysLeft -= 1;
      if (ln.remaining <= 0.5 || ln.daysLeft <= 0) {
        s.loans.splice(i, 1);
        s.missions.flag_loanRepaid = true;
        ev.emit('toast', { text: t('econ.loanDone'), kind: 'good', tier: 'news' });
      }
    }

    // --- overdraft
    if (s.money < 0) {
      const od = Math.ceil(-s.money * LOANS.OVERDRAFT_DAILY_RATE);
      this._charge(od, 'interest');
      ev.emit('toast', { text: t('econ.overdraft', { amount: fmtEuro(od) }), kind: 'bad', tier: 'news', important: true, ms: 9000 });
      ev.emit('problem:new', { kind: 'overdraft', key: 'overdraft' });   // "advance to the goal" stops (src/sim/fastForward.js)
    }

    // --- reputation: R += (avg mood at departure (+school bonus) - R) * LERP
    const avgMood = today.moodCount > 0 ? today.moodSum / today.moodCount : null;
    if (avgMood != null) {
      const target = Math.min(100, avgMood + schoolBonus);
      s.reputation = Math.max(0, Math.min(100, s.reputation + (target - s.reputation) * REPUTATION.LERP));
      s.reputation = Math.round(s.reputation * 100) / 100;
    }

    // --- investors: may make an offer tonight (needs the fresh reputation)
    let investments = [];
    if (this.investors && typeof this.investors.evaluate === 'function') investments = this.investors.evaluate() || [];

    // --- totals, history
    const revenueTotal = sumObj(rev);
    const expenseTotal = sumObj(exp);
    const net = (revenueTotal - rev.grant) - (expenseTotal - (exp.build || 0) - (exp.loan || 0));
    let marketing = null;   // campaigns: visitors brought this week, campaigns that ended (src/sim/marketing.js)
    try { marketing = this.marketing.night(today); } catch (e) { console.error('[economy] marketing night', e); }
    const report = {
      season: s.time.season, day: s.time.day,
      visitors: today.visitors,
      revenue: Object.assign({}, rev), expenses: Object.assign({}, exp),
      net, cash: revenueTotal - expenseTotal,
      mood: avgMood == null ? 0 : Math.round(avgMood * 10) / 10,
      complaintsTop3: this._top3(today.complaints, 'complaint'),
      complimentsTop3: this._top3(today.compliments, 'compliment'),
      forecast: s.weather.forecast.slice(),
      missionsDone: [],
      investments,
      events: [], eventNext: null, // F4: filled below (results of today's event, tomorrow's announced event)
      marketing,
      money: s.money, reputation: s.reputation, stars: s.stars,
      // lift model KPIs (LIFT_MODEL §3.7): average wait per boarding (s-sim, display with fmtWait), share of the
      // skiers' day spent in lines (0..1), skiers turned away, missed returns, rides; the previous day's wait
      wait: 0, queueShare: 0, balks: 0, missedReturns: 0, rides: 0, prevWait: null,
    };
    {
      const ls = today.lift || {};
      report.rides = ls.rides || 0;
      report.wait = report.rides ? Math.round((ls.waitSum || 0) / report.rides * 10) / 10 : 0;
      report.queueShare = ls.presenceSum ? Math.round((ls.waitSum || 0) / ls.presenceSum * 1000) / 1000 : 0;
      report.balks = ls.balks || 0;
      report.missedReturns = ls.missedReturns || 0;
      const prev = s.stats.history[s.stats.history.length - 1];
      if (prev && prev.wait != null) report.prevWait = prev.wait;
    }
    {
      // ski patrol KPIs (stats.today.patrol, see core/state.js dayPatrolStats): resp = average s-sim to pick-up
      const ps = today.patrol || {};
      report.patrol = {
        injuries: ps.injuries || 0, rescued: ps.rescued || 0, limped: ps.limped || 0, healed: ps.healed || 0,
        resp: ps.rescued ? Math.round((ps.respSum || 0) / ps.rescued * 10) / 10 : 0,
        heli: ps.heli || 0,
      };
      s.stats.patrolHealed = (s.stats.patrolHealed || 0) + report.patrol.healed; // all time ('healed20' mission)
    }
    try {
      const evInfo = g.dailyEvents && g.dailyEvents.reportInfo ? g.dailyEvents.reportInfo() : null;
      if (evInfo) { report.events = evInfo.results; report.eventNext = evInfo.next; }
    } catch (e) { console.error('[economy] event report', e); }
    s.stats.history.push({
      season: report.season, day: report.day, visitors: report.visitors,
      revenue: report.revenue, expenses: report.expenses, net, mood: report.mood,
      wait: report.wait, queueShare: report.queueShare, missedReturns: report.missedReturns,
      injuries: report.patrol.injuries, limped: report.patrol.limped, healed: report.patrol.healed,
      heli: report.patrol.heli,
      ...(marketing && marketing.extra > 0 ? { mkExtra: Math.round(marketing.extra) } : {}),
    });
    if (s.stats.history.length > HISTORY_MAX) s.stats.history.splice(0, s.stats.history.length - HISTORY_MAX);
    s.stats.seasonNet = (s.stats.seasonNet || 0) + net;
    if (today.visitors > (s.stats.bestDayVisitors || 0)) s.stats.bestDayVisitors = today.visitors;

    // --- objectives (missions completed tonight go into the report)
    const obj = g.objectives;
    if (obj && typeof obj.check === 'function') {
      obj.check();
      // rewards paid by the check land in today's ledger after report/history were built: add them to the report
      // (the history entry shares report.revenue). 'grant' is not part of net, so net is unchanged.
      const late = (today.revenue.grant || 0) - (report.revenue.grant || 0);
      if (late > 0) { report.revenue.grant = (report.revenue.grant || 0) + late; report.cash += late; }
      if (typeof obj.drainDone === 'function') report.missionsDone = obj.drainDone();
      report.stars = s.stars;
    }
    report.money = s.money;

    // --- reset the day ledger and announce
    closeMoodWeek(s);   // the mood by cause of the week stays readable the next morning (src/sim/moodCauses.js)
    s.stats.today = emptyDayStats();
    this._fairDirty = true;
    this.applyAdvisedPrice();   // "follow the advised price": recomputed every night
    if (s.money < 0) ev.emit('sfx', { name: 'error' });
    else if (net > 0) ev.emit('sfx', { name: 'cash' });
    ev.emit('night:report', report);
    return report;
  }

  _top3(map, kind) {
    const arr = [];
    for (const k in map) if (map[k] > 0) arr.push({ key: k, count: map[k] });
    arr.sort((a, b) => b.count - a.count);
    arr.length = Math.min(3, arr.length);
    for (const e of arr) e.text = this._describe(kind, e.key);
    return arr;
  }

  /** Human text of a complaint/compliment key such as 'queue:12' or 'hungry'. */
  _describe(kind, key) {
    const i = key.indexOf(':');
    const base = i < 0 ? key : key.slice(0, i);
    const id = i < 0 ? null : +key.slice(i + 1);
    const s = this.game.state;
    let name = '';
    if (id != null) {
      const o = s.lifts.find((l) => l.id === id) || s.pistes.find((p) => p.id === id) || s.buildings.find((b) => b.id === id);
      name = o ? (o.name || o.type || '') : '';
    }
    const k = `econ.${kind}.${base}`;
    const txt = t(k, { name });
    return txt === k ? key : txt;
  }

  // ------------------------------------------------------------------ bank
  /** Maximum outstanding principal for the current stars. */
  maxDebt() { return LOANS.MAX_DEBT_BASE + LOANS.MAX_DEBT_PER_STAR * (this.game.state.stars || 0); }

  /** Outstanding principal of all loans (without the unpaid flat interest). */
  totalDebt() {
    let d = 0;
    for (const l of this.game.state.loans) d += l.remaining / (1 + LOANS.FLAT_INTEREST);
    return d;
  }

  /** The loan that covers `need` euros (rounded up to LOANS.STEP) if the debt ceiling still allows it, or 0. */
  loanFor(need) {
    if (!(need > 0)) return 0;
    const a = Math.ceil(need / LOANS.STEP - 1e-9) * LOANS.STEP;
    return this.canBorrow(a) ? a : 0;
  }

  /** Largest loan the ceiling still allows (a multiple of LOANS.STEP, 0 when full). */
  loanRoom() { return Math.max(0, Math.floor((this.maxDebt() - this.totalDebt() + 0.5) / LOANS.STEP) * LOANS.STEP); }

  /** Can a loan of `amount` be taken now? (any positive multiple of LOANS.STEP within the ceiling) */
  canBorrow(amount) {
    if (!(amount > 0) || Math.abs(amount / LOANS.STEP - Math.round(amount / LOANS.STEP)) > 1e-6) return false;
    return this.totalDebt() + amount <= this.maxDebt() + 0.5;
  }

  // ------------------------------------------------------------------ pace: loan burden, time to save, goal
  /** the last LOANS.REF_WEEKS weeks of the history (night reports) */
  _refWeeks() { const h = this.game.state.stats.history || []; return h.slice(-LOANS.REF_WEEKS); }

  /** mean weekly operating result (the night report's `net`, the HUD's measure) over the last LOANS.REF_WEEKS weeks,
   *  null before the first week */
  refWeeklyResult() {
    const w = this._refWeeks();
    return w.length ? w.reduce((a, h) => a + (h.net || 0), 0) / w.length : null;
  }

  /** mean weekly change of the cash from running the resort (operating result minus the loan principal repaid; mission
   *  bonuses and constructions left out) over the last LOANS.REF_WEEKS weeks, null before the first week */
  weeklyCashFlow() {
    const w = this._refWeeks();
    return w.length ? w.reduce((a, h) => a + (h.net || 0) - ((h.expenses && h.expenses.loan) || 0), 0) / w.length : null;
  }

  /** weekly repayment (principal + interest) of the current loans, plus a new loan of `extra` */
  loanPayments(extra = 0) {
    let p = 0;
    for (const l of this.game.state.loans) p += Math.min(l.dailyPayment, l.remaining);
    if (extra > 0) p += extra * (1 + LOANS.FLAT_INTEREST) / LOANS.DURATION_DAYS;
    return p;
  }

  /**
   * Loan burden: weekly repayments (current loans + a new loan of `extra`) / mean weekly operating result over the last
   * LOANS.REF_WEEKS weeks. 0.25 = a quarter of the result goes to the bank. 0 with nothing to repay, Infinity when the
   * recent result is <= 0, null before the first week (no reference yet).
   * @param {number} [extra] principal of a loan being considered
   * @returns {number|null}
   */
  loanBurden(extra = 0) {
    const pay = this.loanPayments(extra);
    if (!(pay > 0)) return 0;
    const ref = this.refWeeklyResult();
    if (ref == null) return null;
    return ref > 0 ? pay / ref : Infinity;
  }

  /** colour band of a burden: 'ok' (<= 25 %), 'warn' (<= LOANS.SAFE_SHARE), 'bad', or null (no reference week) */
  burdenLevel(b) { return b == null ? null : b <= 0.25 ? 'ok' : b <= LOANS.SAFE_SHARE ? 'warn' : 'bad'; }

  /** may a loan of `amount` be OFFERED to the player (toast, build preview)? within the ceiling and the burden after it
   *  stays <= LOANS.SAFE_SHARE (or is unknown: first week). The bank panel lends above it, with a warning. */
  safeLoan(amount) {
    if (!this.canBorrow(amount)) return false;
    const b = this.loanBurden(amount);
    return b == null || b <= LOANS.SAFE_SHARE;
  }

  /** weeks of saving at the recent pace before `cost` is affordable: 0 = now, Infinity = the cash does not grow,
   *  null = no week played yet */
  weeksToAfford(cost) {
    const s = this.game.state;
    if (this.canAfford(cost)) return 0;
    const flow = this.weeklyCashFlow();
    if (flow == null) return null;
    if (!(flow > 0)) return Infinity;
    return Math.max(1, Math.ceil((cost - s.money) / flow - 1e-9));
  }

  /**
   * How a purchase the player cannot pay could be funded (build preview, toolbar card, goal chip).
   * @param {number} cost euros
   * @returns {null|{cost:number, gap:number, weeks:number|null, loan:number, loanWeekly:number, burden:number|null, safe:boolean}}
   *   null when affordable now; `loan` 0 when the ceiling cannot cover the gap; `safe` = the loan may be offered
   */
  funding(cost) {
    if (this.canAfford(cost)) return null;
    const gap = Math.max(0, cost - this.game.state.money);
    const loan = this.loanFor(gap);
    return {
      cost, gap, weeks: this.weeksToAfford(cost), loan,
      loanWeekly: loan ? loan * (1 + LOANS.FLAT_INTEREST) / LOANS.DURATION_DAYS : 0,
      burden: loan ? this.loanBurden(loan) : null, safe: !!loan && this.safeLoan(loan),
    };
  }

  /**
   * Pins a savings goal (one at a time, saved; personal in multiplayer: never in the snapshots).
   * @param {{tool:string, type?:string|null, name?:string, cost:number}} g tool to reopen, item type, display name, price
   */
  setGoal(g) {
    if (!g || !(g.cost > 0) || !g.tool) return null;
    const s = this.game.state;
    s.goal = { tool: g.tool, type: g.type || null, name: g.name || '', cost: Math.round(g.cost), base: this.goalCount(g.tool, g.type), notified: false };
    this.game.events.emit('goal:changed', { goal: s.goal });
    return s.goal;
  }

  /** unpins the savings goal */
  clearGoal() {
    const s = this.game.state;
    if (!s.goal) return;
    s.goal = null;
    this.game.events.emit('goal:changed', { goal: null });
  }

  /** how many things of the goal's kind the resort has (the goal is done when one more exists) */
  goalCount(tool, type) {
    const s = this.game.state;
    if (tool === 'piste') return s.pistes.length;
    const list = tool === 'lift' ? s.lifts : tool === 'decoration' ? s.decorations : s.buildings;
    let n = 0;
    for (const o of list) if (!type || o.type === type) n++;
    return n;
  }

  /**
   * Buys a marketing campaign (works from next week; host call in multiplayer, src/net/sync.js).
   * @param {string} kind key of MARKETING.KINDS @param {string|null} [target] 'families' | 'experts' (targeted kinds)
   * @returns {boolean}
   */
  launchCampaign(kind, target = null) { return this.marketing.launch(kind, target); }

  /** accepts the investors' pending offer: places it (host call in multiplayer). @returns {number|null} building id */
  acceptInvestorOffer(deal, x, z, rot) { return this.investors ? this.investors.accept(deal, x, z, rot) : null; }

  /** declines the investors' pending offer (host call in multiplayer) */
  declineInvestorOffer() { return this.investors ? this.investors.decline() : false; }

  /**
   * Takes a loan: cash in now, `principal x 1.10` repaid in equal weekly payments over LOANS.DURATION_DAYS (30) weeks.
   * @param {number} amount principal: any positive multiple of LOANS.STEP (LOANS.AMOUNTS are the panel's presets)
   * @returns {object|null} the loan, or null when above the debt ceiling (or not a multiple of LOANS.STEP)
   */
  takeLoan(amount) {
    const g = this.game, s = g.state;
    if (!this.canBorrow(amount)) {
      g.events.emit('toast', { text: amount > 0 && this.totalDebt() + amount <= this.maxDebt() + 0.5 ? t('econ.loanStep', { step: fmtEuro(LOANS.STEP) }) : t('econ.loanRefused', { max: fmtEuro(this.maxDebt()) }), kind: 'bad' });
      g.events.emit('sfx', { name: 'error' });
      return null;
    }
    const total = Math.round(amount * (1 + LOANS.FLAT_INTEREST));
    const loan = { id: allocId(s), principal: amount, remaining: total, dailyPayment: total / LOANS.DURATION_DAYS, daysLeft: LOANS.DURATION_DAYS };
    s.loans.push(loan);
    this.earn(amount, 'loan');
    g.events.emit('toast', { text: t('econ.loanTaken', { amount: fmtEuro(amount) }), kind: 'money' });
    g.events.emit('sfx', { name: 'cash' });
    return loan;
  }

  /** Early repayment price of a loan: remaining principal (the unaccrued flat interest is forgiven). */
  repayCost(id) {
    const l = this.game.state.loans.find((x) => x.id === id);
    return l ? Math.round(l.remaining / (1 + LOANS.FLAT_INTEREST)) : 0;
  }

  /**
   * Repays a loan early.
   * @param {number} id loan id
   * @returns {boolean} true when repaid
   */
  repayLoan(id) {
    const g = this.game, s = g.state;
    const i = s.loans.findIndex((x) => x.id === id);
    if (i < 0) return false;
    const cost = this.repayCost(id);
    if (!this.spend(cost, 'loan')) return false;
    s.loans.splice(i, 1);
    s.missions.flag_loanRepaid = true;
    g.events.emit('toast', { text: t('econ.loanRepaid', { amount: fmtEuro(cost) }), kind: 'good' });
    g.events.emit('sfx', { name: 'cash' });
    if (g.objectives && g.objectives.check) g.objectives.check();
    return true;
  }
}
