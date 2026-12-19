// Peakside — daily events (F4): small stories, decisions and mini-goals that break the day-to-day routine.
// Owned by the F4 agent. Numbers: EVENTS in src/config/balance.js. UI: src/ui/eventCard.js.
//
// Flow (driven by src/sim/simulation.js):
//   night of day N : resolve(today's event) -> weather.night() -> rollNext() (event of day N+1, announced now)
//                    -> economy.night() (the report carries `events` = results and `eventNext` = tomorrow's event)
//   start of a day : onDayStart() turns `next` into `active` and applies its start effects
//   during the day : update(dt) spawns the extra visitors, checks the mini-goals, declines unanswered choices
//
// Serializable state: `state.events = { seed, next: Ev|null, active: Ev|null, recent: [{id, abs}] }`
//   Ev = { id, season, day, p: {params}, choice: null|'accept'|'decline', mult: {demand?, food?}, extra: {...}|null,
//          closedPiste, closedLift, reached, applied }
// Hooks read from the state (so save/load needs nothing else): economy multiplies revenue by `active.mult[category]`
// and the demand by `active.mult.demand`. Results of the day go to `state.stats.today.events` (array) and are emitted
// as `event:result`. No browser-only import: the translator is injected (`opts.t`), the module runs in Node.
//
// Debug (browser console): __peakside.dailyEvents.force('slalom')  (alias __peakside.events_), .list(), .state()
import { numStr, withCurrency } from '../core/numfmt.js';
import { EVENTS, TIME, LIFTS } from '../config/balance.js';
import { mulberry32 } from '../core/rng.js';

const T = EVENTS.TYPES;
const ARRIVAL_FROM = TIME.ARRIVAL_START_MIN;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const THIN = ' ';

/** "12 345 €" (narrow no-break spaces), no DOM / i18n dependency */
export function euro(n) {
  const v = Math.round(n);
  return withCurrency(numStr(Math.abs(v)), v < 0 ? '−' : '');
}
function roundMoney(x) { const r = EVENTS.ROUND || 50; return Math.max(r, Math.round(x / r) * r); }
function sumRevenue(rev) { let s = 0; if (rev) for (const k in rev) if (k !== 'grant') s += rev[k] || 0; return s; }
function hash3(a, b, c) {
  let h = (a ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (b + 0x7f4a7c15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (c + 0x165667b1), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}
const absDay = (season, day) => (season - 1) * TIME.SEASON_WEEKS + day;
const minDayOk = (c, min) => c.season > 1 || c.day >= (min || 0);
const lowerFirst = (str) => (str ? str.charAt(0).toLowerCase() + str.slice(1) : str);
const fmtTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;

// ====================================================================== event definitions
// def: { weight, eligible(c), create(c, rng, sys) -> params|null, announce?(ev, sys, rng), start?(ev, sys),
//        choices?(ev, sys) -> [{id, key, params, primary}], choose?(ev, id, sys) -> bool, deadline?,
//        goal?(ev, sys) -> {key, params, ok, frac}, tick?(ev, sys), status?(ev, sys) -> {key, params},
//        textParams(ev, sys), resolve(ev, sys) -> {ok: true|false|null, key, params, money?, rep?} }
export const EVENT_DEFS = {
  // ------------------------------------------------------------------ +n beginners, keep them happy
  beginnerClub: {
    eligible: (c) => c.conn[0] >= T.beginnerClub.minGreen && c.expected > 0,
    create(c) {
      const E = T.beginnerClub;
      return { n: clamp(Math.round(c.expected * E.extraShare), E.extraMin, E.extraMax), goal: E.moodGoal, reward: roundMoney(c.R * E.reward), rep: E.rep };
    },
    start(ev, sys) { sys.addExtra(ev, ev.p.n, 0, true); },
    textParams: (ev) => ({ n: ev.p.n, goal: ev.p.goal, reward: euro(ev.p.reward), rep: ev.p.rep }),
    goal(ev, sys) {
      const m = sys.trackedMood();
      if (m == null) return { key: 'event.goal.waiting', params: {}, ok: false, frac: 0 };
      return { key: 'event.goal.clubMood', params: { cur: Math.round(m), target: ev.p.goal }, ok: m >= ev.p.goal, frac: m / ev.p.goal };
    },
    resolve(ev, sys) {
      const m = sys.trackedMood();
      if (m == null) return { ok: null, key: 'event.beginnerClub.none', params: {} };
      if (m >= ev.p.goal) {
        sys.reward(ev.p.reward); sys.addRep(ev.p.rep);
        return { ok: true, key: 'event.beginnerClub.win', params: { mood: Math.round(m), money: euro(ev.p.reward), rep: ev.p.rep }, money: ev.p.reward, rep: ev.p.rep };
      }
      return { ok: false, key: 'event.beginnerClub.lose', params: { mood: Math.round(m), goal: ev.p.goal } };
    },
  },

  // ------------------------------------------------------------------ journalist: average mood goal
  journalist: {
    eligible: (c) => c.lastMood > 0 && minDayOk(c, T.journalist.minDay),
    create(c) {
      const E = T.journalist;
      const goal = clamp(5 * Math.round((c.lastMood + E.goalAbove) / 5), E.goalMin, E.goalMax);
      return { goal, repWin: E.repWin, repLose: E.repLose };
    },
    textParams: (ev) => ({ goal: ev.p.goal, repWin: ev.p.repWin }),
    goal(ev, sys) {
      const m = sys.liveMood();
      if (m == null) return { key: 'event.goal.waiting', params: {}, ok: false, frac: 0 };
      return { key: 'event.goal.mood', params: { cur: Math.round(m), target: ev.p.goal }, ok: m >= ev.p.goal, frac: m / ev.p.goal };
    },
    resolve(ev, sys) {
      const m = sys.dayMood();
      if (m == null) return { ok: null, key: 'event.journalist.none', params: {} };
      if (m >= ev.p.goal) {
        sys.addRep(ev.p.repWin);
        return { ok: true, key: 'event.journalist.win', params: { mood: Math.round(m), rep: ev.p.repWin }, rep: ev.p.repWin };
      }
      sys.addRep(ev.p.repLose);
      return { ok: false, key: 'event.journalist.lose', params: { mood: Math.round(m), goal: ev.p.goal, rep: ev.p.repLose }, rep: ev.p.repLose };
    },
  },

  // ------------------------------------------------------------------ slalom race on a red/black piste
  slalom: {
    eligible(c) {
      const E = T.slalom;
      if (c.stars < E.stars || c.expected <= 0) return false;
      const conn = c.pistes.filter((p) => p.connected);
      return conn.length >= 2 && conn.some((p) => p.diff >= E.minDiff);
    },
    create(c) {
      const E = T.slalom;
      const cands = c.pistes.filter((p) => p.connected && p.diff >= E.minDiff).sort((a, b) => b.len - a.len).slice(0, 2)
        .map((p) => ({ id: p.id, name: p.name }));
      if (!cands.length) return null;
      return { cands, n: clamp(Math.round(c.expected * E.extraShare), E.extraMin, E.extraMax), reward: roundMoney(c.R * E.reward), rep: E.rep };
    },
    textParams: (ev) => ({ n: ev.p.n, reward: euro(ev.p.reward), rep: ev.p.rep }),
    choices(ev) {
      if (ev.choice) return null;
      const out = ev.p.cands.map((p, i) => ({ id: 'p' + p.id, key: 'event.slalom.btn', params: { name: p.name }, primary: i === 0 }));
      out.push({ id: 'decline', key: 'event.btn.decline', params: {} });
      return out;
    },
    choose(ev, id, sys) {
      if (id === 'decline') { ev.choice = 'decline'; return true; }
      const pid = +String(id).slice(1);
      const c = ev.p.cands.find((x) => x.id === pid);
      if (!c || !sys.pisteRec(pid)) return false;
      ev.choice = 'accept'; ev.p.piste = pid; ev.p.pisteName = c.name;
      if (sys.isActive(ev)) this._run(ev, sys);
      return true;
    },
    start(ev, sys) { if (ev.choice === 'accept') this._run(ev, sys); },
    _run(ev, sys) {
      if (ev.applied) return;
      ev.applied = true;
      const p = sys.pisteRec(ev.p.piste);
      if (!p) { ev.choice = 'decline'; return; }
      if (p.open !== false) { sys.setPisteOpen(p.id, false); ev.closedPiste = p.id; }
      sys.addExtra(ev, ev.p.n, -1, false);
    },
    status(ev) {
      if (ev.choice === 'accept') return { key: 'event.slalom.status', params: { name: ev.p.pisteName } };
      if (ev.choice === 'decline') return { key: 'event.status.declined', params: {} };
      return null;
    },
    resolve(ev, sys) {
      if (ev.choice !== 'accept') return { ok: null, key: 'event.slalom.declined', params: {} };
      const p = sys.pisteRec(ev.p.piste);
      const held = !!p && p.open === false && ev.closedPiste === p.id;
      if (ev.closedPiste && p && p.open === false) sys.setPisteOpen(p.id, true);
      ev.closedPiste = 0;
      if (!held) return { ok: false, key: 'event.slalom.lose', params: { name: ev.p.pisteName } };
      sys.reward(ev.p.reward); sys.addRep(ev.p.rep);
      return { ok: true, key: 'event.slalom.win', params: { name: ev.p.pisteName, money: euro(ev.p.reward), rep: ev.p.rep }, money: ev.p.reward, rep: ev.p.rep };
    },
  },

  // ------------------------------------------------------------------ festival at the village
  festival: {
    eligible: (c) => (c.services.food + c.services.cafe) > 0 && c.expected > 0,
    create(c) {
      const E = T.festival;
      return {
        cost: roundMoney(c.R * E.cost),
        nA: Math.max(4, Math.round(c.expected * E.accept.share)), foodA: E.accept.food,
        nD: Math.max(1, Math.round(c.expected * E.decline.share)), foodD: E.decline.food,
      };
    },
    textParams: (ev) => ({ cost: euro(ev.p.cost), nA: ev.p.nA, nD: ev.p.nD, foodA: Math.round((ev.p.foodA - 1) * 100) }),
    choices(ev) {
      if (ev.choice) return null;
      return [
        { id: 'accept', key: 'event.festival.btnYes', params: { cost: euro(ev.p.cost) }, primary: true },
        { id: 'decline', key: 'event.festival.btnNo', params: {} },
      ];
    },
    choose(ev, id, sys) {
      if (id === 'accept') { if (!sys.pay(ev.p.cost, 'buildingUpkeep')) return false; ev.choice = 'accept'; }
      else ev.choice = 'decline';
      if (sys.isActive(ev)) this._run(ev, sys);
      return true;
    },
    start(ev, sys) { if (ev.choice) this._run(ev, sys); },
    _run(ev, sys) {
      if (ev.applied) return;
      ev.applied = true;
      const big = ev.choice === 'accept';
      ev.mult.food = big ? ev.p.foodA : ev.p.foodD;
      sys.addExtra(ev, big ? ev.p.nA : ev.p.nD, -1, false);
    },
    status(ev) {
      if (ev.choice === 'accept') return { key: 'event.festival.statusYes', params: { nA: ev.p.nA, foodA: Math.round((ev.p.foodA - 1) * 100) } };
      if (ev.choice === 'decline') return { key: 'event.festival.statusNo', params: { nD: ev.p.nD } };
      return null;
    },
    resolve(ev) {
      if (ev.choice === 'accept') return { ok: true, key: 'event.festival.resYes', params: { n: ev.extra ? ev.extra.spawned : ev.p.nA } };
      return { ok: null, key: 'event.festival.resNo', params: { n: ev.extra ? ev.extra.spawned : 0 } };
    },
  },

  // ------------------------------------------------------------------ cold snap
  coldSnap: {
    eligible: (c) => c.weather !== 'storm' && c.day <= T.coldSnap.maxDay,
    create(c) {
      const E = T.coldSnap;
      const hot = (c.services.food + c.services.cafe) > 0;
      return { temp: E.temp, drop: Math.round((1 - E.demand) * 100), food: hot ? E.food : 1, demand: E.demand };
    },
    announce(ev, sys, rng) {
      const w = sys.game.state.weather;
      w.tempBase = Math.round(Math.min(w.tempBase, ev.p.temp + rng() * 2) * 10) / 10;
      ev.p.temp = Math.round(w.tempBase);
      ev.mult.demand = ev.p.demand;
      if (ev.p.food > 1) ev.mult.food = ev.p.food;
    },
    textParams: (ev, sys) => ({ temp: ev.p.temp, drop: ev.p.drop, food: Math.round((ev.p.food - 1) * 100),
      drinks: ev.p.food > 1 ? sys.t('event.coldSnap.drinks', { food: Math.round((ev.p.food - 1) * 100) }) : sys.t('event.coldSnap.drinksNone') }),
    resolve(ev, sys) { return { ok: null, key: ev.p.food > 1 ? 'event.coldSnap.res' : 'event.coldSnap.resNoCafe', params: { food: euro(sys.today().revenue.food || 0) } }; },
  },

  // ------------------------------------------------------------------ thaw: warm day, melt tonight
  thaw: {
    deadline: T.thaw.decideBy,
    eligible: (c) => minDayOk(c, T.thaw.minDay) && c.day <= T.thaw.maxDay && (c.weather === 'sunny' || c.weather === 'cloudy') &&
      c.pistes.length > 0 && c.avgDepth < T.thaw.maxDepth,
    create(c) { const E = T.thaw; return { cost: roundMoney(c.R * E.cost), cm: E.protectCm, temp: E.temp, demand: E.demand }; },
    announce(ev, sys, rng) {
      const w = sys.game.state.weather;
      w.tempBase = Math.round(Math.max(w.tempBase, ev.p.temp + rng() * 1.5) * 10) / 10;
      ev.p.temp = Math.round(w.tempBase);
      ev.mult.demand = ev.p.demand;
    },
    textParams: (ev) => ({ cost: euro(ev.p.cost), cm: ev.p.cm, temp: ev.p.temp, melt: Math.round(ev.p.temp * 2) }),
    choices(ev) {
      if (ev.choice) return null;
      return [
        { id: 'accept', key: 'event.thaw.btnYes', params: { cost: euro(ev.p.cost) }, primary: true },
        { id: 'decline', key: 'event.thaw.btnNo', params: {} },
      ];
    },
    choose(ev, id, sys) {
      if (id === 'accept') { if (!sys.pay(ev.p.cost, 'grooming')) return false; ev.choice = 'accept'; }
      else ev.choice = 'decline';
      return true;
    },
    status(ev) {
      if (ev.choice === 'accept') return { key: 'event.thaw.statusYes', params: { cm: ev.p.cm } };
      if (ev.choice === 'decline') return { key: 'event.thaw.statusNo', params: {} };
      return null;
    },
    resolve(ev, sys) {
      if (ev.choice === 'accept') {
        // protective grooming = a packed layer on the piste (it melts after the natural snow under it, see sim/snow.js)
        const wx = sys.game.weather;
        for (const p of sys.game.state.pistes) {
          if (!(p.open !== false || p.autoClosed)) continue;
          if (wx && wx.addPisteExtra) wx.addPisteExtra(p, ev.p.cm);
          else { p.snowExtra = (p.snowExtra || 0) + ev.p.cm; p.snowDepth = (p.snowDepth == null ? sys.game.state.weather.villageDepthCm : p.snowDepth) + ev.p.cm; }
        }
        return { ok: true, key: 'event.thaw.resYes', params: { cm: ev.p.cm } };
      }
      return { ok: false, key: 'event.thaw.resNo', params: {} };
    },
  },

  // ------------------------------------------------------------------ lift breakdown
  breakdown: {
    deadline: T.breakdown.decideBy,
    eligible: (c) => minDayOk(c, T.breakdown.minDay) && c.lifts.length >= T.breakdown.minLifts,
    create(c, rng) {
      const E = T.breakdown;
      let pool = c.lifts.filter((l) => l.type !== 'carpet');
      if (!pool.length) pool = c.lifts;
      if (!pool.length) return null;
      const l = pool[Math.floor(rng() * pool.length) % pool.length];
      const up = (LIFTS[l.type] && LIFTS[l.type].upkeep) || 200;
      const cost = roundMoney(clamp(up * E.repairUpkeepDays, E.repairMin, Math.max(E.repairMin, c.R * E.repairMax)));
      return { lift: l.id, name: l.name, cost };
    },
    textParams: (ev) => ({ name: ev.p.name, cost: euro(ev.p.cost) }),
    choices(ev) {
      if (ev.choice) return null;
      return [
        { id: 'accept', key: 'event.breakdown.btnYes', params: { cost: euro(ev.p.cost) }, primary: true },
        { id: 'decline', key: 'event.breakdown.btnNo', params: {} },
      ];
    },
    choose(ev, id, sys) {
      if (id !== 'accept') { ev.choice = 'decline'; return true; }
      if (!sys.pay(ev.p.cost, 'liftUpkeep')) return false;
      ev.choice = 'accept';
      if (ev.closedLift) { sys.setLiftOpen(ev.closedLift, true); ev.closedLift = 0; }
      return true;
    },
    start(ev, sys) {
      if (ev.choice === 'accept') return;
      const l = sys.liftRec(ev.p.lift);
      if (l && l.open !== false) { sys.setLiftOpen(l.id, false); ev.closedLift = l.id; }
    },
    tick(ev, sys) {
      // the player reopened the broken lift by hand: that is a repair (paid), or it closes again
      if (!ev.closedLift) return;
      const l = sys.liftRec(ev.closedLift);
      if (!l) { ev.closedLift = 0; return; }
      if (l.open === false) return;
      if (sys.pay(ev.p.cost, 'liftUpkeep')) {
        ev.choice = 'accept'; ev.closedLift = 0;
        sys.toast('event.breakdown.toastRepaired', { name: ev.p.name }, 'good', { tier: 'news', important: true });
      } else sys.setLiftOpen(l.id, false);
    },
    status(ev) {
      if (ev.choice === 'accept') return { key: 'event.breakdown.statusOk', params: { name: ev.p.name } };
      if (ev.closedLift || ev.choice === 'decline') return { key: 'event.breakdown.statusClosed', params: { name: ev.p.name } };
      return null;
    },
    resolve(ev, sys) {
      if (ev.closedLift) {
        const l = sys.liftRec(ev.closedLift);
        if (l && l.open === false) sys.setLiftOpen(l.id, true);
        ev.closedLift = 0;
        return { ok: false, key: 'event.breakdown.resClosed', params: { name: ev.p.name } };
      }
      if (ev.choice === 'accept') return { ok: true, key: 'event.breakdown.resOk', params: { name: ev.p.name } };
      return { ok: null, key: 'event.breakdown.resNone', params: { name: ev.p.name } };
    },
  },

  // ------------------------------------------------------------------ celebrity wants a piste colour / lift type
  celebrity: {
    eligible: (c) => c.stars >= T.celebrity.stars,
    create(c, rng) {
      const E = T.celebrity;
      const missing = [], present = [];
      for (let d = 1; d <= 3; d++) {
        const has = c.pistes.some((p) => p.connected && p.diff === d);
        (has ? present : missing).push({ kind: 'piste', d });
      }
      for (const type in LIFTS) {
        const def = LIFTS[type];
        if (type === 'carpet' || def.stars > c.stars) continue;
        const has = c.lifts.some((l) => l.type === type && l.connected);
        if (has) present.push({ kind: 'lift', type });
        else if (def.cost + def.costPerM * 250 <= E.maxCostShare * Math.max(0, c.money)) missing.push({ kind: 'lift', type });
      }
      let list = missing.length && (rng() < E.missingChance || !present.length) ? missing : present;
      if (!list.length) return null;
      const req = list[Math.floor(rng() * list.length) % list.length];
      const easy = list === present;
      return { ...req, easy, who: Math.floor(rng() * 4), reward: roundMoney(c.R * (easy ? E.rewardEasy : E.reward)), rep: easy ? E.repEasy : E.rep };
    },
    textParams(ev, sys) { return { who: sys.t(`event.celebrity.who.${ev.p.who}`), what: this._what(ev, sys), reward: euro(ev.p.reward), rep: ev.p.rep }; },
    _what(ev, sys) {
      return ev.p.kind === 'piste' ? sys.t('event.celebrity.whatPiste', { color: sys.t(`event.color.${ev.p.d}`) })
        : sys.t('event.celebrity.whatLift', { type: lowerFirst(sys.t(`ui.item.${ev.p.type}`)) });
    },
    _check(ev, sys) {
      const g = sys.game, s = g.state;
      if (ev.p.kind === 'piste') {
        for (const p of s.pistes) {
          if (p.open === false) continue;
          const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
          if (rt && (rt.difficulty | 0) === ev.p.d && sys.connected('piste', p.id)) return true;
        }
        return false;
      }
      return s.lifts.some((l) => l.type === ev.p.type && l.open !== false && sys.connected('lift', l.id));
    },
    tick(ev, sys) {
      if (ev.reached || sys.game.state.time.minutes < TIME.LIFTS_OPEN_MIN) return;
      if (!this._check(ev, sys)) return;
      ev.reached = true;
      sys.reward(ev.p.reward); sys.addRep(ev.p.rep);
      sys.toast('event.celebrity.toastWin', { who: sys.t(`event.celebrity.who.${ev.p.who}`), money: euro(ev.p.reward) }, 'good', { tier: 'news', important: true });
      sys.game.events.emit('sfx', { name: 'cash' });
    },
    goal(ev, sys) {
      return { key: 'event.goal.check', params: { what: this._what(ev, sys), state: sys.t(ev.reached ? 'event.goal.yes' : 'event.goal.no') }, ok: !!ev.reached, frac: ev.reached ? 1 : 0 };
    },
    resolve(ev, sys) {
      const who = sys.t(`event.celebrity.who.${ev.p.who}`);
      if (ev.reached) return { ok: true, key: 'event.celebrity.win', params: { who, money: euro(ev.p.reward), rep: ev.p.rep }, money: ev.p.reward, rep: ev.p.rep };
      return { ok: false, key: 'event.celebrity.lose', params: { who } };
    },
  },

  // ------------------------------------------------------------------ full moon torchlight descent
  torchlight: {
    deadline: T.torchlight.decideBy,
    eligible: (c) => minDayOk(c, T.torchlight.minDay) && (c.conn[0] + c.conn[1]) >= T.torchlight.minLen && (c.services.food + c.services.cafe) > 0,
    create(c) { const E = T.torchlight; return { cost: roundMoney(c.R * E.cost), food: E.food, rep: E.rep }; },
    textParams: (ev) => ({ cost: euro(ev.p.cost), food: Math.round((ev.p.food - 1) * 100), rep: ev.p.rep }),
    choices(ev) {
      if (ev.choice) return null;
      return [
        { id: 'accept', key: 'event.torchlight.btnYes', params: { cost: euro(ev.p.cost) }, primary: true },
        { id: 'decline', key: 'event.torchlight.btnNo', params: {} },
      ];
    },
    choose(ev, id, sys) {
      if (id === 'accept') { if (!sys.pay(ev.p.cost, 'buildingUpkeep')) return false; ev.choice = 'accept'; ev.mult.food = ev.p.food; }
      else ev.choice = 'decline';
      return true;
    },
    status(ev) {
      if (ev.choice === 'accept') return { key: 'event.torchlight.statusYes', params: {} };
      if (ev.choice === 'decline') return { key: 'event.status.declined', params: {} };
      return null;
    },
    resolve(ev, sys) {
      if (ev.choice !== 'accept') return { ok: null, key: 'event.torchlight.resNo', params: {} };
      sys.addRep(ev.p.rep);
      return { ok: true, key: 'event.torchlight.resYes', params: { rep: ev.p.rep }, rep: ev.p.rep };
    },
  },

  // ------------------------------------------------------------------ safety inspection
  inspection: {
    eligible: (c) => minDayOk(c, T.inspection.minDay) && c.pistes.length >= T.inspection.minPistes,
    create(c) {
      const E = T.inspection;
      return { depth: E.minDepth, repWin: E.repWin, repLose: E.repLose, fine: Math.max(E.fineMin, roundMoney(c.R * E.fine)) };
    },
    textParams: (ev) => ({ depth: ev.p.depth, repWin: ev.p.repWin, fine: euro(ev.p.fine) }),
    _count(ev, sys) {
      const s = sys.game.state;
      let good = 0, total = 0;
      for (const p of s.pistes) {
        if (p.open === false) continue;
        total++;
        const depth = p.snowDepth == null ? s.weather.villageDepthCm : p.snowDepth;
        if (p.groom !== false && depth >= ev.p.depth) good++;
      }
      return { good, total };
    },
    goal(ev, sys) {
      const { good, total } = this._count(ev, sys);
      return { key: 'event.goal.inspection', params: { cur: good, target: total }, ok: total > 0 && good === total, frac: total ? good / total : 0 };
    },
    resolve(ev, sys) {
      const { good, total } = this._count(ev, sys);
      if (total > 0 && good === total) {
        sys.addRep(ev.p.repWin);
        return { ok: true, key: 'event.inspection.win', params: { rep: ev.p.repWin }, rep: ev.p.repWin };
      }
      sys.addRep(ev.p.repLose);
      let fine = 0;
      if (sys.canAfford(ev.p.fine)) { sys.pay(ev.p.fine, 'buildingUpkeep'); fine = ev.p.fine; }
      return { ok: false, key: 'event.inspection.lose', params: { bad: total - good, fine: euro(fine), rep: ev.p.repLose }, money: -fine, rep: ev.p.repLose };
    },
  },
};

export const EVENT_IDS = Object.keys(EVENT_DEFS);

// ====================================================================== system
export class DailyEvents {
  /**
   * @param {object} game shared runtime context
   * @param {{t?: (key:string, params?:object) => string}} [opts] translator (i18n.t in the browser)
   */
  constructor(game, opts = {}) {
    this.game = game;
    this.t = opts.t || ((k) => k);
    this._tracked = new Map(); // agent id -> last seen mood (club members)
    this._acc = 0;
    this._lastResults = [];
  }

  // ------------------------------------------------------------------ state
  /** the serializable block, created on demand (old saves have none) */
  get data() {
    const s = this.game.state;
    let d = s.events;
    if (!d || typeof d !== 'object') d = s.events = { seed: 0, next: null, active: null, recent: [] };
    if (!Array.isArray(d.recent)) d.recent = [];
    if (!d.seed) d.seed = (Math.floor(Math.random() * 0xffffffff) ^ ((this.game.map && this.game.map.seed) || 7)) >>> 0 || 1;
    if (d.next === undefined) d.next = null;
    if (d.active === undefined) d.active = null;
    return d;
  }

  rebuild() { this._tracked.clear(); this._acc = 0; }

  _rng(season, day, salt = 0) { return mulberry32(hash3(this.data.seed, season * 64 + salt, day)); }

  // ------------------------------------------------------------------ helpers used by the definitions
  today() { return this.game.state.stats.today; }
  isActive(ev) { return !!ev && this.data.active === ev && this.game.state.time.phase === 'day'; }
  toast(key, params, kind = 'info', extra = {}) { this.game.events.emit('toast', { text: key, params, kind, ...extra }); }
  canAfford(x) { const e = this.game.economy; return !e || !e.canAfford ? true : e.canAfford(x); }
  pay(x, cat) { const e = this.game.economy; return !e || !e.spend ? true : e.spend(x, cat); }
  reward(x) { const e = this.game.economy; if (e && e.earn && x > 0) e.earn(x, 'grant'); }
  addRep(d) { const s = this.game.state; s.reputation = Math.round(clamp((s.reputation || 0) + d, 0, 100) * 100) / 100; }
  pisteRec(id) { return this.game.state.pistes.find((p) => p.id === id) || null; }
  liftRec(id) { return this.game.state.lifts.find((l) => l.id === id) || null; }
  setPisteOpen(id, open) {
    const g = this.game;
    if (g.pistes && g.pistes.update) g.pistes.update(id, { open });
    else { const p = this.pisteRec(id); if (p) p.open = open; }
  }
  setLiftOpen(id, open) {
    const g = this.game;
    if (g.lifts && g.lifts.update) g.lifts.update(id, { open });
    else { const l = this.liftRec(id); if (l) l.open = open; }
  }
  connected(kind, id) {
    const gr = this.game.graph;
    return gr && gr.isConnected ? gr.isConnected(kind, id) !== false : true;
  }

  /** extra visitors brought by the event, spread from now (>= 08:00) to EXTRA_TO_MIN; level -1 = usual mix */
  addExtra(ev, n, level, track) {
    if (!(n > 0)) return;
    const m = this.game.state.time.minutes;
    const from = Math.max(ARRIVAL_FROM, m);
    const to = Math.max(from + 60, EVENTS.EXTRA_TO_MIN);
    ev.extra = { total: n | 0, spawned: 0, level, track: !!track, from, to };
  }

  /** average mood of the tracked club members (last seen), or null */
  trackedMood() {
    const sk = this.game.skiers;
    let sum = 0, n = 0;
    for (const [id, last] of this._tracked) {
      const a = sk && sk.byId ? sk.byId.get(id) : null;
      const m = a && a.active ? a.mood : last;
      if (a && a.active) this._tracked.set(id, a.mood);
      sum += m; n++;
    }
    if (n) return sum / n;
    // fallback (after a load, or only "virtual" members): the day's average
    const ev = this.data.active;
    return ev && ev.extra && ev.extra.spawned > 0 ? this.liveMood() : null;
  }

  /** average mood of the day so far: departed skiers + those still on the slopes */
  liveMood() {
    const today = this.today(), sk = this.game.skiers;
    let sum = today.moodSum || 0, n = today.moodCount || 0;
    if (sk && sk.agents) for (const a of sk.agents) if (a.active) { const w = a.w || 1; sum += a.mood * w; n += w; }   // weighted like the day's mood (skiers.js sample weight)
    return n > 0 ? sum / n : null;
  }

  /** final average mood of the day (after skiers.endDay()) */
  dayMood() { const t0 = this.today(); return t0.moodCount > 0 ? t0.moodSum / t0.moodCount : null; }

  // ------------------------------------------------------------------ context
  _ctx(season, day) {
    const g = this.game, s = g.state;
    const hist = (s.stats && s.stats.history) || [];
    const recent = hist.slice(-EVENTS.REF_DAYS);
    let rev = 0, vis = 0, mood = 0, nm = 0;
    for (const h of recent) {
      rev += sumRevenue(h.revenue); vis += h.visitors || 0;
      if (h.mood > 0) { mood += h.mood; nm++; }
    }
    const n = recent.length;
    let conn = [0, 0, 0, 0];
    if (g.graph && g.graph.connectedPisteLength) { const c = g.graph.connectedPisteLength(); if (c && c.length >= 4) conn = c; }
    let services = { food: 0, cafe: 0, rental: 0, school: 0 };
    if (g.buildings && g.buildings.servicesSummary) services = Object.assign(services, g.buildings.servicesSummary() || {});
    const pistes = [];
    let depthSum = 0;
    for (const p of s.pistes) {
      if (p.open === false) continue;
      const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(p.id) : null;
      pistes.push({ id: p.id, name: p.name || '', diff: rt ? rt.difficulty | 0 : 0, len: rt ? rt.length || 0 : 0, connected: this.connected('piste', p.id) });
      depthSum += p.snowDepth == null ? s.weather.villageDepthCm : p.snowDepth;
    }
    const lifts = [];
    for (const l of s.lifts) if (l.open !== false) lifts.push({ id: l.id, name: l.name || '', type: l.type, connected: this.connected('lift', l.id) });
    return {
      season, day, weather: s.weather.today,
      R: Math.max(EVENTS.REF_MIN, n ? rev / n : 0), expected: n ? vis / n : 0, lastMood: nm ? mood / nm : 0,
      conn, services, pistes, lifts, avgDepth: pistes.length ? depthSum / pistes.length : s.weather.villageDepthCm,
      stars: s.stars || 0, money: s.money,
    };
  }

  /** events that could happen on (season, day) with the current resort */
  eligibleIds(season, day) {
    const c = this._ctx(season, day);
    const d = this.data, abs = absDay(season, day);
    return EVENT_IDS.filter((id) => {
      if (d.recent.some((r) => r.id === id && abs - r.abs < EVENTS.NO_REPEAT_DAYS && abs - r.abs >= 0)) return false;
      try { return !!EVENT_DEFS[id].eligible(c); } catch (e) { return false; }
    });
  }

  // ------------------------------------------------------------------ lifecycle
  /** night: roll the event of tomorrow (call after weather.night(), before economy.night()) */
  rollNext() {
    const s = this.game.state, d = this.data;
    d.next = null;
    const season = s.time.season, day = s.time.day + 1;
    if (day > TIME.SEASON_WEEKS) return null;
    if (season === 1 && day <= EVENTS.GRACE_DAYS) return null;
    const rng = this._rng(season, day);
    if (rng() >= EVENTS.CHANCE) return null;
    const ids = this.eligibleIds(season, day);
    if (!ids.length) return null;
    let tot = 0;
    for (const id of ids) tot += T[id].weight || 1;
    let r = rng() * tot, pick = ids[ids.length - 1];
    for (const id of ids) { r -= T[id].weight || 1; if (r <= 0) { pick = id; break; } }
    return this._make(pick, season, day, rng);
  }

  _make(id, season, day, rng, now = false) {
    const def = EVENT_DEFS[id];
    if (!def) return null;
    const c = this._ctx(season, day);
    let p = null;
    try { p = def.create(c, rng, this); } catch (e) { console.error('[events] create failed', id, e); p = null; }
    if (!p) return null;
    const d = this.data;
    const ev = { id, season, day, p, choice: null, mult: {}, extra: null, closedPiste: 0, closedLift: 0, reached: false, applied: false };
    if (def.announce) def.announce(ev, this, rng);
    if (!now) d.next = ev;
    d.recent.push({ id, abs: absDay(season, day) });
    if (d.recent.length > 12) d.recent.splice(0, d.recent.length - 12);
    this.game.events.emit('event:announce', { id, season, day, now });
    this.toast(now ? 'event.toast.start' : 'event.toast.announce', { title: this.t(`event.${id}.title`) }, 'info', { tier: 'log' });
    return ev;
  }

  /** a day starts (after clock.beginDay(), before the demand is computed) */
  onDayStart() {
    const s = this.game.state, d = this.data, t0 = s.time;
    if (d.active && (d.active.season !== t0.season || d.active.day !== t0.day)) this._drop(d.active);
    if (d.next && (d.next.season < t0.season || (d.next.season === t0.season && d.next.day < t0.day))) d.next = null;
    if (!d.active && d.next && d.next.season === t0.season && d.next.day === t0.day) {
      const ev = d.next;
      d.next = null;
      d.active = ev;
      this._tracked.clear();
      const def = EVENT_DEFS[ev.id];
      try { def && def.start && def.start(ev, this); } catch (e) { console.error('[events] start failed', ev.id, e); }
      this.game.events.emit('event:start', { id: ev.id });
    }
  }

  /** remove a stale active event without rewards (reopen what it closed) */
  _drop(ev) {
    if (ev.closedPiste) { const p = this.pisteRec(ev.closedPiste); if (p && p.open === false) this.setPisteOpen(p.id, true); }
    if (ev.closedLift) { const l = this.liftRec(ev.closedLift); if (l && l.open === false) this.setLiftOpen(l.id, true); }
    if (this.data.active === ev) this.data.active = null;
  }

  /** per frame (real dt). Extra arrivals, deadlines, mini-goal checks, club mood sampling. */
  update(dt) {
    const g = this.game, s = g.state, d = s.events;
    if (!d || !d.active || s.time.phase !== 'day') return;
    const ev = d.active, def = EVENT_DEFS[ev.id];
    if (!def) { d.active = null; return; }
    const m = s.time.minutes;
    // extra visitors: linear spread over [from, to]
    const x = ev.extra;
    if (x && x.spawned < x.total && m >= x.from) {
      const target = Math.min(x.total, Math.floor(x.total * clamp((m - x.from) / Math.max(1, x.to - x.from), 0, 1)) + 1);
      let guard = 0;
      while (x.spawned < target && guard++ < 50) {
        x.spawned++;
        const a = g.simulation && g.simulation.arriveExtra ? g.simulation.arriveExtra(x.level) : null;
        if (a && x.track) this._tracked.set(a.id, a.mood);
      }
    }
    this._acc += dt;
    if (this._acc < 0.5) return;
    this._acc = 0;
    // choices not answered in time are declined (small cost of ignoring an event)
    if (def.choices && !ev.choice) {
      const dl = ev.dl || def.deadline || EVENTS.DECIDE_BY_MIN;
      if (m >= dl && def.choices(ev, this)) {
        this.choose('decline', true);
        this.toast('event.toast.autoDecline', { title: this.t(`event.${ev.id}.title`) }, 'info', { tier: 'news', important: true });
      }
    }
    if (def.tick) { try { def.tick(ev, this); } catch (e) { console.error('[events] tick failed', ev.id, e); } }
    if (this._tracked.size) this.trackedMood();
  }

  /** day end: last look at the club members before everybody is sent home */
  beforeEndDay() { if (this._tracked.size) this.trackedMood(); }

  /**
   * Night: resolves today's event (call after skiers.endDay(), before weather.night()). Applies rewards / reputation,
   * reopens what the event closed, stores the result in stats.today.events and emits `event:result`.
   * @returns {object[]} results
   */
  resolve() {
    const s = this.game.state, d = this.data;
    const out = [];
    const ev = d.active;
    if (ev) {
      const def = EVENT_DEFS[ev.id];
      let r = null;
      try { r = def ? def.resolve(ev, this) : null; } catch (e) { console.error('[events] resolve failed', ev.id, e); }
      this._drop(ev);
      d.active = null;
      if (r) {
        const res = {
          id: ev.id, ok: r.ok, titleKey: `event.${ev.id}.title`, textKey: r.key, params: r.params || {},
          title: this.t(`event.${ev.id}.title`), text: this.t(r.key, r.params || {}),
          money: r.money || 0, rep: r.rep || 0, season: ev.season, day: ev.day,
        };
        out.push(res);
        const today = s.stats.today;
        if (!Array.isArray(today.events)) today.events = [];
        today.events.push(res);
        this.game.events.emit('event:result', res);
        this.toast(r.key, r.params || {}, r.ok === true ? 'good' : r.ok === false ? 'bad' : 'info',
          this.game.state.options?.nightReport !== false ? { tier: 'log' } : { tier: 'news', important: true });
      }
    }
    this._tracked.clear();
    this._lastResults = out;
    return out;
  }

  /** For the night report (economy.night): today's results + tomorrow's announcement. */
  reportInfo() {
    const today = this.game.state.stats.today;
    const results = Array.isArray(today.events) ? today.events.slice() : [];
    const n = this.data.next;
    return { results, next: n ? this.describe(n) : null };
  }

  // ------------------------------------------------------------------ player API (event card)
  /** the event shown by the card: today's (active) or tomorrow's (announced) */
  current() { const d = this.data; return d.active || d.next || null; }

  /** id of the choice, e.g. 'accept' | 'decline' | 'p12' (slalom piste). Returns true when applied. */
  choose(choiceId, auto = false) {
    const ev = this.current();
    if (!ev) return false;
    const def = EVENT_DEFS[ev.id];
    if (!def || !def.choose || ev.choice) return false;
    const list = def.choices ? def.choices(ev, this) : null;
    if (!list || !list.some((c) => c.id === choiceId)) return false;
    let ok = false;
    try { ok = !!def.choose(ev, choiceId, this); } catch (e) { console.error('[events] choose failed', ev.id, e); }
    if (ok) {
      this.game.events.emit('event:choice', { id: ev.id, choice: ev.choice, auto });
      if (!auto) this.game.events.emit('sfx', { name: ev.choice === 'accept' ? 'cash' : 'click' });
    }
    return ok;
  }

  /**
   * Display model of an event for the UI / report (all strings translated).
   * @returns {{id, when:'today'|'tomorrow', title, text, hint, choices:{id,label,primary}[], goal:{text,ok,frac}|null,
   *   status:string|null, deadline:string|null}}
   */
  describe(ev = this.current()) {
    if (!ev) return null;
    const def = EVENT_DEFS[ev.id];
    if (!def) return null;
    const t = this.t, d = this.data;
    const active = d.active === ev;
    const tp = def.textParams ? def.textParams(ev, this) : {};
    const hintKey = `event.${ev.id}.hint`;
    const hint = t(hintKey);
    const list = def.choices ? def.choices(ev, this) : null;
    const choices = list ? list.map((c) => ({ id: c.id, label: t(c.key, c.params), primary: !!c.primary })) : [];
    let goal = null;
    if (active && def.goal && this.game.state.time.phase === 'day') {
      const gq = def.goal(ev, this);
      if (gq) goal = { text: t(gq.key, gq.params), ok: !!gq.ok, frac: clamp(gq.frac || 0, 0, 1) };
    }
    const st = def.status ? def.status(ev, this) : null;
    return {
      id: ev.id, when: active ? 'today' : 'tomorrow', season: ev.season, day: ev.day,
      title: t(`event.${ev.id}.title`), text: t(`event.${ev.id}.text`, tp), hint: hint === hintKey ? '' : hint,
      choices, goal, status: st ? t(st.key, st.params) : null,
      deadline: choices.length ? t('event.decideBy', { time: fmtTime(ev.dl || def.deadline || EVENTS.DECIDE_BY_MIN) }) : null,
    };
  }

  // ------------------------------------------------------------------ debug
  /** ids of all events */
  list() { return EVENT_IDS.slice(); }
  /** the raw serializable block */
  state() { return this.data; }

  /**
   * Debug: start an event now (day) or announce it for tomorrow (night / when === 'tomorrow'), ignoring the dice
   * and most conditions (an event that cannot be built, e.g. slalom without a red piste, returns false).
   * @param {string} id one of list()
   * @param {'now'|'tomorrow'} [when]
   */
  force(id, when) {
    const s = this.game.state, d = this.data;
    if (!EVENT_DEFS[id]) { console.warn('[events] unknown event', id, '— try', EVENT_IDS.join(', ')); return false; }
    const now = (when || (s.time.phase === 'day' ? 'now' : 'tomorrow')) === 'now' && s.time.phase === 'day';
    const season = s.time.season, day = s.time.day + (now ? 0 : 1);
    const rng = this._rng(season, day, 1 + ((Math.random() * 1000) | 0));
    if (now && d.active) this._drop(d.active);
    d.recent = d.recent.filter((r) => r.id !== id);
    const ev = this._make(id, season, day, rng, now);
    if (!ev) { console.warn('[events] cannot create', id, 'with this resort'); return false; }
    if (now) {
      const def = EVENT_DEFS[id];
      ev.dl = Math.max(def.deadline || EVENTS.DECIDE_BY_MIN, Math.min(TIME.LAST_RIDE_MIN, s.time.minutes + 90));
      this._activateNow(ev);
    }
    return true;
  }

  _activateNow(ev) {
    const d = this.data;
    d.active = ev;
    this._tracked.clear();
    const def = EVENT_DEFS[ev.id];
    try { def.start && def.start(ev, this); } catch (e) { console.error('[events] start failed', ev.id, e); }
    this.game.events.emit('event:start', { id: ev.id });
  }
}
