// Peakside playtest — the shared "resort manager" of the building bots (good / average / greedy). One weekly routine,
// tuned by a profile of knobs (PROFILE below); each strategy file is a profile plus, if needed, its own steps.
//
// A week: housekeeping (event card, investor offer, ticket price, loans, snowmaking), then up to `actions` purchases
// taken from the steps in `order`, by priority:
//   missions  - the build missions of the objective card (they pay rewards): first lift, pistes, café, rental...
//   returns   - a lift whose top leads nowhere gets a piste down (a "trap" otherwise)
//   coverage  - every skier level has pistes it enjoys: from at least one base, and (perBase) from every base that
//               has lifts (graph._homeReachL); green for beginners, blue for intermediates, red for experts
//   capacity  - a lift that turns skiers away (balks + abandons) or keeps long lines is upgraded, else doubled
//   crowding  - a piste crowded at peak (skiers.pisteCrowd, CROWD) is widened (its panel's slider), else gets a
//               parallel piste of its colour from the lift above it
//   services  - café, rental, restaurant, school, patrol, summit restaurant, by visitors per service (servicesPer)
//   sector    - big maps, from ★3: once the lifts around the village are many, a long link (gondola once unlocked, else
//               a long chair) to new ground, then chairs and pistes around its top, a restaurant up there
//   growth    - towards the next star: km of pistes (a piste from a lift top first, then a new lift + its piste),
//               bigger lifts once unlocked
// A step that cannot pay for what it wants sets `wanting` (saving); lower steps may then only spend a small share of
// that sum (they do not eat the savings). With `loans`, a high-priority purchase is borrowed when the loan burden
// stays low (economy.loanBurden).
import { LIFTS, BUILDINGS, FIT, PISTE, LIFT_ORDER, MARKETING } from '../../../src/config/balance.js';
import { getMap } from '../../../src/config/maps.js';
import { SLOPE_FOR } from '../bot/planner.mjs';

export const PROFILE = {
  actions: 6,            // purchases per week at most
  actEvery: 1,           // plays every n weeks (1 = every week)
  reserveWeeks: 2,       // weeks of running costs kept in cash
  order: ['missions', 'returns', 'coverage', 'capacity', 'crowding', 'services', 'sector', 'growth'],
  perBase: true,         // coverage from every base with lifts (not only somewhere)
  levels: [0, 1, 2, 3],  // levels the coverage step serves
  upgrades: true,        // capacity: upgrade / double saturated lifts
  saturation: 0.12,      // (balks + abandons) / rides that counts as saturated
  longWait: 14,          // mean wait (s-sim) that counts as saturated
  widenAt: 1.3,          // crowding step: a piste whose busiest level of the day reached this is widened (1 = crowded)
  servicesPer: { cafe: 220, rental: 380, restaurant: 260, school: 450, summitRestaurant: 700 },
  servicesMax: { cafe: 4, rental: 3, restaurant: 4, school: 2, summitRestaurant: 2 },
  patrol: true,          // patrol posts (★2) / centre (★3)
  price: 'advised',      // 'advised' (follow the finance panel's advice) | 'keep' (never touch) | number = x fair price
  loans: true,           // borrow for high-priority purchases
  loanBurden: 0.25,      // max burden after the loan (economy.loanBurden)
  repay: true,           // repay early when rich
  snowmaking: true,
  events: 'accept',      // 'accept' (when affordable) | 'decline' | 'random'
  investors: 'smart',    // 'smart' (partner when rich, else free) | 'free' | 'partner' | 'ignore'
  marketing: false,      // campaigns when visitors are what the next star lacks
  mistakes: 0,           // chance per action of a careless one (random colour, building in a random place)
  pistesPerTop: 4,       // growth: pistes from one lift top before a new lift
  chairFirst: true,      // growth: a chair (once unlocked) rather than a t-bar
  sectors: 4,            // big maps: new sectors opened by a link lift at most (0 = never)
  sectorAfter: 12,       // ... once the resort has this many lifts
  sectorLifts: 5,        // lifts built around a link top before the next sector
};

const k = (x) => `${Math.round((x || 0) / 1000)}k`;
/** colour wanted for a level: the one it enjoys most among green / blue / red */
const DIFF_FOR_LEVEL = [0, 1, 1, 2];
const enjoys = (L, d) => FIT[L][Math.max(0, Math.min(3, d))] > 0;
const throughput = (type) => LIFTS[type].seats / LIFTS[type].interval;

export function makeBrain(profile = {}) {
  const P = { ...PROFILE, ...profile };
  return {
    profile: P,
    init(ctx) {
      if (P.price === 'keep') ctx.followAdvised(false);
      else if (P.price === 'advised') ctx.followAdvised(true);
    },
    week(ctx) { weekly(ctx, P); },
  };
}

// ------------------------------------------------------------------ the week
function weekly(ctx, P0) {
  const s = ctx.state;
  // a big map (market >= bigMap.market) takes more actions per week from a slow profile: same habits, bigger job
  const market = getMap(s.mapId)?.market || 0;
  const P = P0.bigMap && market >= P0.bigMap.market ? { ...P0, actions: Math.max(P0.actions, P0.bigMap.actions), actEvery: Math.min(P0.actEvery, P0.bigMap.actEvery) } : P0;
  ctx.memory.week = (ctx.memory.week || 0) + 1;
  housekeeping(ctx, P);
  if ((ctx.memory.week - 1) % P.actEvery !== 0) return;
  const budget = { saving: 0 };   // what the bot saves for (lower steps keep under a share of it)
  let actions = 0;
  for (let pass = 0; pass < P.actions * 2 && actions < P.actions; pass++) {
    let acted = false;
    for (const step of P.order) {
      const fn = typeof step === 'function' ? step : STEPS[step];
      if (!fn) continue;
      const r = fn(ctx, P, budget);
      if (r === 'built') { acted = true; actions++; break; }
    }
    if (!acted) break;
  }
  void s;
}

/** can the bot pay `cost` now (keeping its reserve, and its savings for a higher priority)? borrows when allowed */
function afford(ctx, P, budget, cost, prio, what) {
  const room = ctx.spendable(P.reserveWeeks);
  // a lower-priority purchase may not eat the savings for a bigger one (a quarter of the sum at most)
  if (budget.saving && prio < budget.prio && cost > Math.max(0, room - budget.saving) && cost > budget.saving * 0.25) return false;
  if (cost <= room) return true;
  if (P.loans && prio >= 2 && ctx.state.time.day < 19) {
    const e = ctx.game.economy, gap = cost - room;
    const amt = e.loanFor(gap);
    if (amt && amt <= Math.max(60000, cost) && amt > 0) {
      const b = e.loanBurden(amt);
      if ((b == null || b <= P.loanBurden) && ctx.borrow(amt, what)) return true;
    }
  }
  if (!budget.saving || prio > budget.prio) { budget.saving = cost; budget.prio = prio; ctx.wanting = `${what} ${k(cost)}`; }
  return false;
}

function buildIf(ctx, P, budget, prop, prio, why) {
  if (!prop) return false;
  if (!afford(ctx, P, budget, prop.cost, prio, why)) return false;
  return ctx.build(prop, why) != null;
}

/** a careless player sometimes builds something of little use */
function mistake(ctx, P) {
  if (!(P.mistakes > 0) || ctx.rng() >= P.mistakes) return false;
  const lifts = ctx.plan.lifts();
  if (lifts.length && ctx.rng() < 0.6) {
    const L = lifts[Math.floor(ctx.rng() * lifts.length)];
    const p = ctx.plan.pisteFrom(L, Math.floor(ctx.rng() * 4), { budget: 60 });
    if (p && p.cost < ctx.spendable(1)) return ctx.build(p, 'careless piste') != null;
  }
  const types = ['cafe', 'rental', 'restaurant'];
  const type = types[Math.floor(ctx.rng() * types.length)];
  const p = ctx.plan.building(type, {});
  if (p && p.cost < ctx.spendable(1)) return ctx.build(p, 'careless') != null;
  return false;
}

// ------------------------------------------------------------------ housekeeping (free or nearly)
function housekeeping(ctx, P) {
  const g = ctx.game, s = ctx.state, e = g.economy;
  // ticket price
  if (typeof P.price === 'number') ctx.setPrice(e.fairTicketPrice() * P.price);
  else if (P.price === 'advised') ctx.followAdvised(true);
  // event card
  const ev = ctx.pendingEvent();
  if (ev) {
    const ids = ev.choices.map((c) => c.id);
    let pick = null;
    if (P.events === 'accept' && ids.includes('accept')) pick = ctx.spendable(P.reserveWeeks) > 15000 ? 'accept' : null;
    else if (P.events === 'random') pick = ids[Math.floor(ctx.rng() * ids.length)];
    if (!pick && P.events === 'accept') pick = ids.find((x) => x !== 'decline' && x !== 'accept') || null; // a piste choice...
    if (pick) ctx.chooseEvent(pick);
  }
  // investor offer
  const offer = ctx.investorOffer();
  if (offer && P.investors !== 'ignore') {
    const inv = e.investors;
    let deal = 'free';
    if (P.investors === 'partner' || (P.investors === 'smart' && inv.partnerCost(offer.type) <= ctx.spendable(P.reserveWeeks) - 40000)) deal = 'partner';
    if (deal === 'partner' && inv.partnerCost(offer.type) > ctx.spendable(1)) deal = 'free';
    ctx.acceptInvestor(deal);
  }
  // loans: repay early when the cash is comfortable
  if (P.repay && (s.loans || []).length && !ctx.wanting) {
    const owed = (s.loans || []).reduce((a, l) => a + e.repayCost(l.id), 0);
    if (ctx.money > owed + ctx.reserve(P.reserveWeeks) + 80000) ctx.repayAll(ctx.reserve(P.reserveWeeks) + 60000);
  }
  // snow: a piste closed (or about to) for lack of snow gets snowmaking
  if (P.snowmaking) {
    for (const p of s.pistes) {
      if (p.snowmaking) continue;
      const rt = g.pistes.getRuntime(p.id);
      if (!rt) continue;
      const lowY = g.weather.pisteSnowY ? g.weather.pisteSnowY(rt) : null;
      const depth = lowY != null ? g.weather.pisteSnowAt(p, lowY) : 100;
      if (!(p.autoClosed || depth < PISTE.POOR_BELOW_CM + 5)) continue;
      const cost = Math.round((rt.length || 0) * PISTE.SNOWMAKING_COST_PER_M);
      if (cost < ctx.spendable(P.reserveWeeks) * 0.5) ctx.setPiste(p.id, { snowmaking: true }, p.autoClosed ? 'closed: no snow' : 'thin snow');
    }
  }
  // campaigns: visitors are what the next star lacks and the lifts are not full
  if (P.marketing) {
    const next = g.map.stars?.[ctx.stars];
    const sat = saturatedLifts(ctx, P).length;
    if (next && (s.stats.bestDayVisitors || 0) < next.visitors && !sat && ctx.spendable(P.reserveWeeks) > 30000) {
      for (const kind of ['social', 'posters', 'radio']) {
        const q = e.marketing.quote(kind, kind === 'social' ? 'families' : null);
        if (q && q.ok !== false && (q.cost || 0) < ctx.spendable(P.reserveWeeks) * 0.2 && ctx.launchCampaign(kind, kind === 'social' ? 'families' : null)) break;
      }
    }
  }
  void MARKETING;
}

// ------------------------------------------------------------------ steps
/** lift types to try, in order: small / green: t-bar first; growth: the mid-size chair once unlocked (TSD4, else
 *  TSF2), never the big ones (they come as upgrades of saturated lifts, capacity step) */
function liftTypes(ctx, P, { green = false } = {}) {
  const ok = (t) => ctx.unlocked('lift', t);
  if (green || !P.chairFirst) return ['tbar', 'chair2', 'chair4'].filter(ok);
  return ['chair4', 'chair2', 'tbar'].filter(ok);
}

/** a new lift from a base with a piste of colour `diff` down to that base; checked together before building. Among
 *  the types tried (preference order), the first one the bot can pay wins; if none, it saves for the cheapest. */
function liftWithPiste(ctx, P, budget, base, diff, prio, why, opts = {}) {
  const plan = ctx.plan;
  const types = opts.types || liftTypes(ctx, P, { green: diff === 0 });
  const to = opts.to ?? (opts.fromTop ? 'any' : base ? base.id : 'any');
  const combos = [];
  for (const type of types.slice(0, 3)) {
    const lift = opts.fromTop ? plan.liftFromTop(opts.fromTop, type, { slope: SLOPE_FOR[diff] }) : plan.liftFromBase(base, type, { slope: SLOPE_FOR[diff], lenPref: opts.lenPref });
    if (!lift) continue;
    const L = { id: -1, type, ax: lift.a.x, az: lift.a.z, ay: lift.ay, bx: lift.b.x, bz: lift.b.z, by: lift.by, len: Math.hypot(lift.b.x - lift.a.x, lift.b.z - lift.a.z), base: base ? base.id : null };
    const piste = plan.pisteFrom(L, diff, { to, budget: 160 });
    if (!piste) continue;
    if (opts.level != null && !enjoys(opts.level, piste.difficulty)) continue;
    combos.push({ type, lift, piste, cost: lift.cost + piste.cost });
  }
  if (!combos.length) return false;
  const room = ctx.spendable(P.reserveWeeks);
  const pick = combos.find((c) => c.cost <= room) || combos.slice().sort((a, b) => a.cost - b.cost)[0];
  if (!afford(ctx, P, budget, pick.cost, prio, `${why}: ${pick.type}+piste`)) return false;
  const id = ctx.build(pick.lift, why);
  if (id == null) return false;
  // re-plan the piste on the real lift (the network changed: stations, trees)
  const real = ctx.plan.lifts().find((l) => l.id === id);
  const p2 = (real && ctx.plan.pisteFrom(real, diff, { to, budget: 160 })) || pick.piste;
  if (ctx.build(p2, `${why}: piste`) == null) {
    // never leave a trap: any piste down
    const any = real && ctx.plan.pisteFrom(real, diff, { budget: 220 });
    if (any) ctx.build(any, `${why}: way down`);
  }
  return true;
}

const MISSION_STEP = {
  firstLift: (ctx, P, b) => { const base = ctx.plan.bases()[0]; return base && liftWithPiste(ctx, P, b, base, 0, 3, 'mission firstLift', { types: ['tbar'] }); },
  firstPiste: (ctx, P, b) => pisteForColour(ctx, P, b, 0, 3, 'mission firstPiste'),
  firstFood: (ctx, P, b) => buildIf(ctx, P, b, ctx.plan.building('cafe'), 3, 'mission café'),
  rental: (ctx, P, b) => buildIf(ctx, P, b, ctx.plan.building('rental'), 3, 'mission rental'),
  bluePiste: (ctx, P, b) => pisteForColour(ctx, P, b, 1, 3, 'mission bluePiste'),
  threeColors: (ctx, P, b) => {
    const conn = ctx.game.graph.connectedPisteLength();
    for (let d = 0; d < 3; d++) if (!(conn[d] > 0)) return pisteForColour(ctx, P, b, d, 3, 'mission threeColors');
    return false;
  },
  school: (ctx, P, b) => ctx.unlocked('building', 'school') && buildIf(ctx, P, b, ctx.plan.building('school'), 3, 'mission school'),
  patrolPost: (ctx, P, b) => ctx.unlocked('building', 'patrolPost') && buildIf(ctx, P, b, ctx.plan.building('patrolPost', { nearTop: true }), 3, 'mission patrolPost'),
  chairlift: (ctx, P, b) => {
    if (!ctx.unlocked('lift', 'chair2')) return false;
    // the busiest t-bar becomes a chair (more seats where the skiers are), else a new chair from the village
    const tb = busiestLifts(ctx).find((l) => l.type === 'tbar');
    if (tb) {
      const up = ctx.game.lifts.upgradeOptions(tb.id).filter((u) => !u.locked && u.valid && (u.type === 'chair2' || u.type === 'chair4'));
      const best = up.sort((x, y) => throughput(y.type) - throughput(x.type))[0];
      if (best && afford(ctx, P, b, best.cost, 3, `mission chairlift: upgrade`)) return ctx.upgradeLift(tb.id, best.type, 'mission chairlift');
      if (best) return false;
    }
    const base = ctx.plan.bases()[0];
    return base && liftWithPiste(ctx, P, b, base, 1, 3, 'mission chairlift', { types: ['chair2'] });
  },
  snowmaking: (ctx, P, b) => {
    const s = ctx.state, g = ctx.game;
    if (s.pistes.some((p) => p.snowmaking)) return false;
    // the piste most skied from a village
    let best = null, bp = -1;
    for (const p of s.pistes) { const n = g.pistes.passesToday(p.id); if (n > bp) { bp = n; best = p; } }
    if (!best) return false;
    const rt = g.pistes.getRuntime(best.id), cost = Math.round((rt?.length || 0) * PISTE.SNOWMAKING_COST_PER_M);
    if (!afford(ctx, P, b, cost, 2, 'mission snowmaking')) return false;
    return ctx.setPiste(best.id, { snowmaking: true }, 'mission snowmaking');
  },
};

/** a piste of colour `diff` from the lift that gives it best (any base), else a new lift for it */
function pisteForColour(ctx, P, budget, diff, prio, why, opts = {}) {
  const plan = ctx.plan;
  let best = null;
  for (const L of plan.lifts()) {
    if (opts.base != null && L.base !== opts.base && !opts.anyLift) continue;
    const p = plan.pisteFrom(L, diff, { to: opts.base ?? 'any', budget: 140, avoidDup: true });
    if (!p) continue;
    if (opts.level != null ? !enjoys(opts.level, p.difficulty) : p.difficulty !== diff) continue;
    if (!best || p.score < best.score) best = p;
  }
  if (best) return buildIf(ctx, P, budget, best, prio, why);
  const bases = plan.bases();
  const base = opts.base != null ? bases.find((b) => b.id === opts.base) : bases[0];
  if (!base) return false;
  return liftWithPiste(ctx, P, budget, base, diff, prio, `${why} (new lift)`, { level: opts.level });
}

function busiestLifts(ctx) {
  const d = ctx.day?.lifts;
  return ctx.plan.lifts().map((l) => ({ ...l, rides: d?.get(l.id)?.rides || 0 })).sort((a, b) => b.rides - a.rides);
}

function saturatedLifts(ctx, P) {
  const d = ctx.day?.lifts;
  if (!d) return [];
  const out = [];
  for (const st of d.values()) {
    const turned = st.balks + st.abandons;
    const sat = (st.rides > 30 && turned / Math.max(1, st.rides) > P.saturation) || st.wait > P.longWait;
    if (sat) out.push({ ...st, turned });
  }
  return out.sort((a, b) => b.turned - a.turned);
}

/** pistes crowded yesterday (CROWD level >= P.widenAt), the most crowded first */
function crowdedPistes(ctx, P) {
  const d = ctx.day?.pistes;
  if (!d) return [];
  return [...d.values()].filter((x) => x.crowd >= P.widenAt).sort((a, b) => b.crowd - a.crowd);
}

const STEPS = {
  missions(ctx, P, budget) {
    const cur = ctx.game.objectives.currentMission();
    if (!cur) return null;
    const id = cur.mission.id;
    const fn = MISSION_STEP[id];
    if (!fn) return null;
    ctx.memory.tried ||= {};
    const key = `${id}:${ctx.state.time.season}:${ctx.state.time.day}`;
    if (ctx.memory.tried[key]) return null;
    ctx.memory.tried[key] = true;
    return fn(ctx, P, budget) ? 'built' : null;
  },

  returns(ctx, P, budget) {
    const g = ctx.game;
    for (const L of ctx.plan.lifts()) {
      if (g.graph.liftStatus(L.id).returns) continue;
      // twice per lift, not more (a top the planner cannot fix would take every action of every week)
      ctx.memory.retTried ||= {};
      if ((ctx.memory.retTried[L.id] || 0) >= 2) continue;
      ctx.memory.retTried[L.id] = (ctx.memory.retTried[L.id] || 0) + 1;
      const p = ctx.plan.pisteFrom(L, 0, { budget: 220 });
      if (p && buildIf(ctx, P, budget, p, 4, `way down from L${L.id}`)) return 'built';
    }
    return null;
  },

  coverage(ctx, P, budget) {
    if (mistake(ctx, P)) return 'built';
    const plan = ctx.plan, reach = plan.reach(), bases = plan.bases(), lifts = plan.lifts();
    if (!lifts.length) return null;
    // levels missing everywhere first, then per base (bases with lifts)
    for (const L of P.levels) {
      if ([...reach.values()].some((r) => r[L] > 0)) continue;
      ctx.memory.covTried ||= {};
      const key = `g${L}:${ctx.state.time.season}:${ctx.state.time.day}`;
      if (ctx.memory.covTried[key]) continue;
      ctx.memory.covTried[key] = true;
      if (pisteForColour(ctx, P, budget, DIFF_FOR_LEVEL[L], 3, `level ${L} has no piste`, { level: L })) return 'built';
    }
    if (!P.perBase) return null;
    for (const b of bases) {
      if (!lifts.some((l) => l.base === b.id)) continue;
      const r = reach.get(b.id) || [0, 0, 0, 0];
      for (const L of P.levels) {
        if (r[L] > 0) continue;
        ctx.memory.covTried ||= {};
        const key = `b${b.id}:${L}:${ctx.state.time.season}:${Math.floor(ctx.state.time.day / 3)}`;
        if (ctx.memory.covTried[key]) continue;
        ctx.memory.covTried[key] = true;
        if (pisteForColour(ctx, P, budget, DIFF_FOR_LEVEL[L], 2, `base ${b.id} level ${L}`, { base: b.id, level: L })) return 'built';
      }
    }
    return null;
  },

  capacity(ctx, P, budget) {
    if (!P.upgrades) return null;
    const g = ctx.game;
    ctx.memory.capTried ||= {};
    for (const st of saturatedLifts(ctx, P)) {
      const key = `${st.id}:${ctx.state.time.season}:${ctx.state.time.day}`;
      if (ctx.memory.capTried[key]) continue;
      ctx.memory.capTried[key] = true;
      const ups = g.lifts.upgradeOptions(st.id).filter((u) => !u.locked && u.valid && throughput(u.type) > throughput(st.type) * 1.1);
      // the cheapest euro per added seat/s among the real gains (a 2-seat chair over a t-bar counts as one)
      ups.sort((a, b) => (throughput(b.type) - throughput(st.type)) / Math.max(1, b.cost) - (throughput(a.type) - throughput(st.type)) / Math.max(1, a.cost));
      const up = ups[0];
      if (up) {
        if (afford(ctx, P, budget, up.cost, 2, `upgrade L${st.id}`)) { if (ctx.upgradeLift(st.id, up.type, `saturated: ${st.turned} turned away`)) return 'built'; }
        continue;
      }
      // no better type: a second lift beside it, from the same base
      const L = ctx.plan.lifts().find((l) => l.id === st.id);
      const base = L && ctx.plan.bases().find((b) => b.id === L.base);
      if (base && liftWithPiste(ctx, P, budget, base, Math.max(0, Math.min(2, Math.round((L.by - L.ay) / L.len / 0.15) - 1)), 2, `double L${st.id}`)) return 'built';
    }
    return null;
  },

  crowding(ctx, P, budget) {
    if (!(P.widenAt > 0)) return null;
    const g = ctx.game, s = ctx.state;
    ctx.memory.crowdTried ||= {};
    for (const c of crowdedPistes(ctx, P)) {
      const p = s.pistes.find((x) => x.id === c.id);
      if (!p) continue;
      const key = `${p.id}:${s.time.season}:${s.time.day}`;
      if (ctx.memory.crowdTried[key]) continue;
      ctx.memory.crowdTried[key] = true;
      const w0 = p.width || PISTE.WIDTH_DEFAULT;
      // as wide as the crowding asks (the density goes down as 1 / width), in steps the ground may refuse
      for (const k of [Math.min(2.2, c.crowd * 1.05), 1.5, 1.25]) {
        const w = Math.min(PISTE.WIDTH_MAX, Math.round(w0 * k));
        if (w < w0 + 2) continue;
        const res = g.pistes.previewEdit(p.id, p.points, w);
        if (!res || !res.valid) continue;
        if (!afford(ctx, P, budget, res.cost || 0, 2, `widen P${p.id}`)) return null;
        if (ctx.setPiste(p.id, { width: w }, `crowded ${c.crowd.toFixed(1)}: ${w0} -> ${w} m`)) return 'built';
      }
      // cannot be widened (rocks, trees on a steep side, other pistes): a parallel piste of its colour from the lift above
      const rt = g.pistes.getRuntime(p.id), p0 = p.points[0];
      const up = ctx.plan.lifts().map((L) => ({ L, d: Math.hypot(L.bx - p0.x, L.bz - p0.z) })).filter((x) => x.d < 60).sort((a, b) => a.d - b.d)[0];
      if (rt && up) {
        const alt = ctx.plan.pisteFrom(up.L, rt.difficulty | 0, { to: 'any', budget: 140, avoidDup: true });
        if (alt && alt.difficulty === (rt.difficulty | 0) && buildIf(ctx, P, budget, alt, 2, `parallel to crowded P${p.id}`)) return 'built';
      }
    }
    return null;
  },

  services(ctx, P, budget) {
    const s = ctx.state, g = ctx.game;
    if (!s.lifts.length || !s.pistes.length) return null;
    const vis = Math.max(s.stats.bestDayVisitors || 0, s.stats.history.slice(-3).reduce((a, h) => Math.max(a, h.visitors || 0), 0));
    const count = (t) => s.buildings.filter((b) => b.type === t).length;
    const want = [];
    for (const [type, per] of Object.entries(P.servicesPer)) {
      if (!ctx.unlocked('building', type)) continue;
      const n = count(type);
      const need = Math.min(P.servicesMax[type] ?? 2, Math.max(type === 'cafe' || type === 'rental' ? 1 : 0, Math.floor(vis / per) + (type === 'restaurant' && vis > 90 ? 1 : 0)));
      if (n < need) want.push({ type, gap: need - n });
    }
    if (P.patrol) {
      const lifts = s.lifts.length;
      if (ctx.unlocked('building', 'patrolPost') && count('patrolPost') < Math.min(3, 1 + Math.floor(lifts / 7))) want.push({ type: 'patrolPost', gap: 1, nearTop: true });
      if (ctx.unlocked('building', 'patrolCenter') && count('patrolCenter') < 1) want.push({ type: 'patrolCenter', gap: 1 });
    }
    want.sort((a, b) => b.gap - a.gap || (BUILDINGS[a.type].cost - BUILDINGS[b.type].cost));
    // a second café / rental / school only at a base that has none (skiers use the one at their village: a twin next
    // to it stays empty); the café keeps its role beside a restaurant (the cold goes to the café)
    const bases = ctx.plan.bases(), lifts = ctx.plan.lifts();
    const at = (b, type) => s.buildings.some((x) => x.type === type && Math.hypot(x.x - b.x, x.z - b.z) < 130);
    for (const w of want) {
      if (['cafe', 'rental', 'school'].includes(w.type) && count(w.type) >= 1) {
        const free = bases.find((b) => lifts.some((l) => l.base === b.id) && !at(b, w.type));
        if (!free) continue;
        w.base = free.id;
      }
      ctx.memory.svcTried ||= {};
      const key = `${w.type}:${s.time.season}:${s.time.day}`;
      if (ctx.memory.svcTried[key]) continue;
      ctx.memory.svcTried[key] = true;
      const where = { nearTop: w.nearTop || w.type === 'summitRestaurant', base: w.base };
      // no room left around the village (pistes, lifts, lodgings): further out
      const prop = ctx.plan.building(w.type, where) || (where.nearTop ? null : ctx.plan.building(w.type, { ...where, wide: true }));
      if (buildIf(ctx, P, budget, prop, w.type === 'patrolCenter' && ctx.stars >= 3 ? 3 : 1, `service ${w.type}`)) return 'built';
    }
    void g;
    return null;
  },

  sector(ctx, P, budget) {
    const g = ctx.game, s = ctx.state, plan = ctx.plan;
    if (!(P.sectors > 0) || !(g.map.size >= 4000) || ctx.stars < 3) return null;
    const mem = ctx.memory;
    mem.sectors ||= [];
    mem.secTried ||= {};
    const key = `${s.time.season}:${s.time.day}`;
    if (mem.secTried[key]) return null;
    mem.secTried[key] = true;
    const lifts = plan.lifts();
    // 1. the open sector: chairs and pistes of every colour around the link top, then a restaurant
    for (const sec of mem.sectors) {
      const L = lifts.find((l) => l.id === sec.link);
      if (!L) continue;
      if (sec.n < P.sectorLifts && sec.fails < 4) {
        const diffs = [[1, 0, 2], [0, 1, 2], [2, 1, 0], [1, 2, 0]][sec.n % 4];
        const from = sec.n >= 3 && sec.tops.length ? lifts.find((l) => l.id === sec.tops[sec.n % sec.tops.length]) || L : L;
        const before = new Set(s.lifts.map((l) => l.id)), sav0 = budget.saving;
        const types = ['chair6', 'chair4', 'chair2'].filter((t) => ctx.unlocked('lift', t)).slice(sec.n % 2 ? 1 : 0);
        if (diffs.some((diff) => budget.saving === sav0 && liftWithPiste(ctx, P, budget, null, diff, 2, `sector L${sec.link}`, { fromTop: from, types, to: 'own' }))) {
          const id = s.lifts.map((l) => l.id).find((i) => !before.has(i));
          if (id != null) sec.tops.push(id);
          sec.n++;
          return 'built';
        }
        if (budget.saving === sav0) sec.fails++;   // nothing fits there (not a matter of money)
        if (budget.saving) return null;
      }
      if (!sec.food && sec.n >= 2) {
        const prop = plan.building('restaurant', { at: { x: L.bx, z: L.bz } });
        sec.food = true;
        if (buildIf(ctx, P, budget, prop, 1, `sector L${sec.link}: restaurant`)) return 'built';
      }
      if (!sec.home) {
        // a run back to the village when the ground allows (else the link is ridden down)
        sec.home = true;
        const p = plan.pisteFrom(L, 1, { to: L.base ?? 'any', budget: 200 });
        if (p && buildIf(ctx, P, budget, p, 1, `sector L${sec.link}: run back`)) return 'built';
      }
    }
    // 2. a new sector, once the last one is built
    if (mem.sectors.length >= P.sectors || s.lifts.length < P.sectorAfter) return null;
    if (mem.sectors.some((sec) => lifts.some((l) => l.id === sec.link) && sec.n < Math.min(3, P.sectorLifts) && sec.fails < 4)) return null;
    const types = ['gondola', 'chair6', 'chair4'].filter((t) => ctx.unlocked('lift', t));
    if (!types.length) return null;
    // from the busiest village first, then from the top of an earlier link (a sector behind a sector)
    const bases = plan.bases().filter((b) => b.type === 'home').sort((a, b) => lifts.filter((l) => l.base === b.id).length - lifts.filter((l) => l.base === a.id).length);
    const starts = bases.slice(0, 1).map((b) => ({ x: b.door.x, z: b.door.z, y: b.y }));
    for (const sec of mem.sectors) { const L = lifts.find((l) => l.id === sec.link); if (L) starts.push({ x: L.bx, z: L.bz, y: L.by, rings: [12, 20, 28] }); }
    if (mem.linkTry === s.time.season * 100 + Math.floor(s.time.day / 4)) return null;   // the search is long: once a month
    // the best link the resort can pay within about half a season of its results (a gondola for a rich one, a long chair
    // otherwise); the link alone is worth nothing: its price and a first chair with its piste
    let link = mem.linkProp && mem.linkProp.n === s.lifts.length ? mem.linkProp.p : null;
    if (!link) {
      const reach = ctx.spendable(P.reserveWeeks) + 10 * Math.max(0, ctx.avgNet(10));
      for (const type of types) {
        const p = plan.linkFrom(starts, type, {});
        if (p && (p.cost + 150000 <= reach || type === types[types.length - 1])) { link = p; break; }
      }
      if (link && link.cost + 150000 > reach * 1.5) link = null;   // not for now
    }
    mem.linkProp = link ? { p: link, n: s.lifts.length } : null;
    if (!link) { mem.linkTry = s.time.season * 100 + Math.floor(s.time.day / 4); return null; }
    const type = link.type;
    if (!afford(ctx, P, budget, link.cost + 150000, 3, `new sector: ${type}`)) { budget.noGrowth = true; return null; }   // saving: no new lift around the village meanwhile
    const id = ctx.build(link, 'new sector');
    mem.linkProp = null;
    if (id == null) return null;
    mem.sectors.push({ link: id, n: 0, tops: [], fails: 0, food: false, home: false });
    return 'built';
  },

  growth(ctx, P, budget) {
    const g = ctx.game, s = ctx.state, plan = ctx.plan;
    const next = g.map.stars?.[ctx.stars];
    const conn = g.graph.connectedPisteLength();
    const km = (conn[0] + conn[1] + conn[2] + conn[3]) / 1000;
    const lifts = plan.lifts();
    if (!lifts.length) return null;
    ctx.memory.growTried ||= {};
    const key = `${s.time.season}:${s.time.day}`;
    if (ctx.memory.growTried[key] >= 2 || budget.noGrowth) return null;
    ctx.memory.growTried[key] = (ctx.memory.growTried[key] || 0) + 1;
    // what the next star lacks: km first; visitors -> capacity / variety; reputation -> nothing to build (mood)
    const kmGap = next ? next.km - km : 0;
    const visGap = next ? next.visitors - (s.stats.bestDayVisitors || 0) : 0;
    const comfort = g.lifts.comfortCapacity();
    const lastVis = s.stats.history.length ? s.stats.history[s.stats.history.length - 1].visitors || 0 : 0;
    const crowded = lastVis > comfort * 0.9;
    if (kmGap <= 0 && visGap <= 0 && !crowded && km > 1.5 * (lifts.length + 1)) return null;
    // 1. a piste from a lift top that has few (cheap km, variety): the colour the resort has least of
    const nTop = new Map();
    for (const p of s.pistes) {
      const rt = g.pistes.getRuntime(p.id);
      if (!rt || !p.points?.length) continue;
      const p0 = p.points[0];
      for (const L of lifts) if (Math.hypot(L.bx - p0.x, L.bz - p0.z) < 35) nTop.set(L.id, (nTop.get(L.id) || 0) + 1);
    }
    if (!crowded) {
      // the colour furthest below its share of the skiers (LEVEL_MIX-like: green .3, blue .4, red .2, black .1)
      const want = [0.3, 0.4, 0.2, 0.1];
      const order = [0, 1, 2, 3].sort((a, b) => conn[a] / want[a] - conn[b] / want[b]);
      const cands = lifts.filter((L) => (nTop.get(L.id) || 0) < P.pistesPerTop).sort((a, b) => (b.by - b.ay) - (a.by - a.ay));
      for (const L of cands.slice(0, 5)) {
        for (const d of order.slice(0, 2)) {
          const p = plan.pisteFrom(L, d, { long: true, avoidDup: true, budget: 120 });
          if (p && Math.abs(p.difficulty - d) <= 1 && p.length > 120 && buildIf(ctx, P, budget, p, 1, `km for ★${ctx.stars + 1}`)) return 'built';
        }
      }
    }
    // 2. a new lift + piste: from the base with the fewest lifts per skier, or above the highest top
    const bases = plan.bases();
    const perBase = (b) => lifts.filter((l) => l.base === b.id).length;
    const base = bases.slice().sort((a, b) => perBase(a) - perBase(b))[0];
    const diff = [0, 1, 2].sort((a, b) => conn[a] / [0.3, 0.4, 0.3][a] - conn[b] / [0.3, 0.4, 0.3][b])[0];
    const highest = lifts.slice().sort((a, b) => b.by - a.by)[0];
    const chain = lifts.length >= 3 && ctx.rng() < 0.4;
    if (chain && highest && liftWithPiste(ctx, P, budget, null, Math.max(1, diff), 1, `grow above L${highest.id}`, { fromTop: highest })) return 'built';
    if (base && liftWithPiste(ctx, P, budget, base, diff, 1, `grow from base ${base.id}`)) return 'built';
    return null;
  },
};

export { STEPS, MISSION_STEP, afford, buildIf, liftWithPiste, pisteForColour, saturatedLifts };
