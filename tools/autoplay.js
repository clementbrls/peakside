// Peakside — end-to-end autoplay (browser, dev server): a scripted "reasonable player" plays the REAL game (agent
// skiers, lift queues, weather, events, missions) week after week and logs the pace, the money and the fun signals.
// Complements tools/balance-sim.mjs (aggregate model) with the real simulation.
//
// Usage (console of a running game on `npm run dev`):
//   const ap = await import('/tools/autoplay.js');
//   const log = await ap.autoplay({ weeks: 40 });      // plays 40 weeks from the current state (2 seasons)
//   ap.summary(log)                                       // per-season pace / money / mood table
// Options: weeks, reserveWeeks (cash kept for running costs, default 2), loans (borrow when a lift is >= 4 weeks
// away, default false), price ('keep': never touches the ticket, like many players; 'fair': the finance panel's fair
// price every week; 'cap': the cheapest price that still draws the most skiers), verbose (console line per week, default true).
//
// The player follows the objective card with the "Montre-moi" suggestions (src/entities/hints.js), then grows the
// resort: a return piste for every lift, the services (cafe, rental, restaurant, school), more lifts of the best
// unlocked type it can afford (from a village), blue / red pistes; a lift that turns skiers away is upgraded in place
// (saving for it when needed). It never edits the terrain, prices or decor.
// Each week runs through game.dev.startTurbo(1) (the real simulation at the fastest stable step).
import { DevTools } from '/src/ui/dev/tools.js';
import { HintSystem, hintSpec } from '/src/entities/hints.js';
import { LIFTS, BUILDINGS, LOANS, DEMAND } from '/src/config/balance.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIFT_PREF = ['gondola', 'chair6', 'chair4', 'chair2', 'tbar'];

function closeModals() {
  for (const b of document.querySelectorAll('.modal-root .panel-close, .modal .panel-close, .unlock-modal button, .report-modal .btn-primary')) {
    try { b.click(); } catch (e) { /* gone */ }
  }
}

/** where the skiers' day went, in % of their time on the resort: ski / ride / queue / walk / in buildings / other, and the mean time on the resort (s-sim) */
export function dayShare(f) {
  const tot = f.tSki + f.tRide + f.tQueue + f.tWalk + f.tIn + f.tOther;
  if (!(tot > 0)) return null;
  const p = (v) => Math.round(100 * v / tot);
  return { ski: p(f.tSki), ride: p(f.tRide), queue: p(f.tQueue), walk: p(f.tWalk), inside: p(f.tIn), other: p(f.tOther), present: f.gone ? Math.round(tot / f.gone) : 0 };
}

async function runWeek(g) {
  const dev = g.dev;
  if (!dev.startTurbo(1)) return false;
  const t0 = performance.now();
  let held = 0;
  while (dev.turbo) {
    await sleep(100);
    if (g.clock.hold) { if (++held > 8) { closeModals(); held = 0; } } else held = 0;
    if (performance.now() - t0 > 180000) { dev.stopTurbo(); console.warn('[autoplay] week timeout'); break; }
  }
  return true;
}

export async function autoplay(opts = {}) {
  const g = window.__peakside;
  if (!g) throw new Error('start a game first');
  const o = { weeks: 20, reserveWeeks: 2, loans: false, price: 'keep', verbose: true, saturated: 40, ...opts };
  if (!g.dev) g.dev = new DevTools(g);
  if (!g.hints) g.hints = new HintSystem(g);
  const H = g.hints, s = g.state;
  const log = [];
  let sinceBuild = 0;
  // flow telemetry of the week that just ended (skiers.flow is reset when the next one starts): laps per real skier,
  // share who saw >= 2 sectors, abandons, and how the rides spread over the lifts (share of the lifts carrying 80 %)
  let flow = null;
  let turned = [];   // lifts that turned skiers away last week: [{id, n}] (abandons + balks), worst first
  const offFlow = g.events.on('day:end', () => {
    try {
      const f = g.skiers.flow, rides = [];
      turned = [];
      for (const rec of s.lifts || []) {
        const rt = g.lifts.getRuntime(rec.id);
        if (!rt) continue;
        rides.push(rt.ridesToday || 0);
        const n = (rt.abandons || 0) + (rt.balks || 0);
        if (n >= o.saturated) turned.push({ id: rec.id, n });
      }
      turned.sort((x, y) => y.n - x.n);
      rides.sort((x, y) => y - x);
      const tot = rides.reduce((x, y) => x + y, 0);
      let acc = 0, n80 = 0;
      for (const r of rides) { if (acc >= 0.8 * tot) break; acc += r; n80++; }
      flow = { agents: f.gone, laps: f.gone ? Math.round(100 * f.rides / f.gone) / 100 : 0, seen2: f.gone ? Math.round(100 * f.seen2 / f.gone) : 0,
        runs: f.gone ? Math.round(100 * f.runs / f.gone) / 100 : 0, share: dayShare(f), tired: f.gone ? Math.round(100 * f.tired / f.gone) : 0, left: { fedUp: f.lvFedUp, blocked: f.lvBlocked, nothing: f.lvNothing, noExit: f.lvNoExit, sad: f.lvSad, rush: f.lvRush, tired: f.tired, homeRush: f.homeRush, missed: f.missed },
        abandons: f.abandons, balks: f.balks, liftRides: tot, lifts80: rides.length ? Math.round(100 * n80 / rides.length) : 0, idleLifts: rides.filter((r) => r < 5).length };
    } catch (e) { flow = null; }
  });

  const money = () => s.money;
  const weekCosts = () => {
    const h = s.stats.history[s.stats.history.length - 1];
    if (!h) return 3000;
    const e = h.expenses || {};
    return (e.liftUpkeep || 0) + (e.buildingUpkeep || 0) + (e.grooming || 0) + (e.snowmaking || 0) + (e.loan || 0) + (e.interest || 0);
  };
  const reserve = () => Math.max(3000, o.reserveWeeks * weekCosts());
  const count = (type) => (s.buildings || []).filter((b) => b.type === type).length;
  const tryBuild = (sug, what, done) => {
    if (!sug || !sug.ok || !sug.canBuild) return false;
    if ((sug.cost || 0) > money() - reserve()) return false;
    H.active = sug;
    const id = H.build();
    H.clear();
    if (id == null) return false;
    try { g.objectives.check(); } catch (e) { /* next frame will */ }
    done.push(`${what} ${Math.round((sug.cost || 0) / 1000)}k`);
    return true;
  };

  for (let w = 0; w < o.weeks; w++) {
    if (s.time.phase === 'offseason' || s.time.phase === 'night') {
      closeModals(); await sleep(300);
      if (s.time.phase === 'offseason') { g.dev.nextSeason(); await sleep(500); }
    }
    if (o.price === 'fair') g.economy.setTicketPrice(g.economy.fairTicketPrice());
    // 'cap': the cheapest price that still draws the most skiers (demand factor capped at PRICE_FACTOR_MAX)
    else if (o.price === 'cap') g.economy.setTicketPrice(Math.round(g.economy.fairTicketPrice() * Math.pow(DEMAND.PRICE_FACTOR_MAX, -1 / DEMAND.PRICE_ELASTICITY)));
    const done = [];
    // investor offer: placed on the suggested spot; partnership when it leaves the reserve, else turnkey
    const inv = g.economy.investors, offer = inv && inv.offer;
    if (offer) {
      const sp = inv._findSpot(offer.type);
      const deal = inv.partnerCost(offer.type) <= money() - reserve() - 30000 ? 'partner' : 'free';
      if (sp && g.economy.acceptInvestorOffer(deal, sp.x, sp.z, sp.rot) != null) done.push(`${offer.type} (${deal})`);
      else if (!sp) g.economy.declineInvestorOffer();
    }
    const tried = new Set();   // missions already acted on this week (their check may need the night)
    let wanting = null;
    // ---- build phase (several actions per week)
    for (let k = 0; k < 8; k++) {
      let acted = false;
      // 1. the objective card (only the build missions)
      const cur = g.objectives.currentMission();
      if (cur && !tried.has(cur.mission.id)) {
        const spec = hintSpec(cur.mission.id);
        if (spec.kind === 'lift' || spec.kind === 'piste' || spec.kind === 'building') {
          const sug = H.suggest(cur.mission.id);
          tried.add(cur.mission.id);
          if (tryBuild(sug, `[${cur.mission.id}] ${sug.type || (sug.kind === 'piste' ? 'piste' : '')}`, done)) { acted = true; continue; }
          if (sug.ok && !sug.locked && sug.canBuild === false && sug.cost) wanting = wanting || `${cur.mission.id} ${Math.round(sug.cost / 1000)}k`;
        }
      }
      // 2. every lift needs a way back down
      const noReturn = (s.lifts || []).find((l) => g.graph?.liftStatus && !g.graph.liftStatus(l.id).returns);
      if (noReturn && !tried.has('return') && (tried.add('return'), true) && tryBuild(H._suggestPiste(0), 'return piste', done)) { acted = true; continue; }
      // 3. services
      for (const [type, need] of [['cafe', 1], ['rental', 1], ['restaurant', 1], ['school', 1], ['patrolPost', 1], ['restaurant', (s.stats.bestDayVisitors || 0) > 350 ? 2 : 1], ['patrolCenter', 1], ['summitRestaurant', 1]]) {
        if (count(type) >= need || (BUILDINGS[type].stars || 0) > (s.stars || 0)) continue;
        if (tried.has(type)) continue;
        tried.add(type);
        if (tryBuild(H._suggestBuilding(type), type, done)) { acted = true; break; }
        wanting = wanting || `${type} ${Math.round(BUILDINGS[type].cost / 1000)}k`;
      }
      if (acted) continue;
      // 3b. a lift that turned skiers away last week (>= o.saturated abandons + balks; the game shows its "saturated"
      // icon): upgrade it in place to the best unlocked type, the worst line first. When the upgrade exists but the cash
      // does not, the player SAVES for it (no new lift meanwhile) rather than adding lifts elsewhere.
      let saving = false;
      for (const tn of turned) {
        if (tried.has('up' + tn.id)) continue;
        tried.add('up' + tn.id);
        const ups = (g.lifts.upgradeOptions(tn.id) || []).filter((u) => !u.locked && u.valid);
        if (!ups.length) continue;
        const up = ups.filter((u) => u.cost <= money() - reserve()).pop();
        if (up && g.lifts.upgrade(tn.id, up.type)) { done.push(`upgrade ${up.type} ${Math.round(up.cost / 1000)}k`); acted = true; break; }
        saving = true;
        wanting = wanting || `upgrade ${ups[0].type} ${Math.round(ups[0].cost / 1000)}k`;
        break;
      }
      if (acted) continue;
      // 4. colours: a blue, then a red piste
      const conn = g.graph?.connectedPisteLength?.() || [0, 0, 0, 0];
      for (const d of [1, 2]) {
        if (conn[d] > 0 || tried.has('d' + d)) continue;
        tried.add('d' + d);
        if (tryBuild(H._suggestPiste(d), `piste d${d}`, done)) { acted = true; break; }
      }
      if (acted) continue;
      // 4b. the next star needs more km of pistes: draw one (the colour with the fewest metres), twice a week at most
      const nextStar = g.map.stars?.[s.stars || 0];
      const kmNow = conn.reduce((a, b) => a + b, 0) / 1000;
      if (nextStar && kmNow < nextStar.km && !tried.has('km2')) {
        tried.add(tried.has('km1') ? 'km2' : 'km1');
        const d = [0, 1, 2].sort((p, q) => conn[p] - conn[q])[0];
        if (tryBuild(H._suggestPiste(d), `piste d${d} (km for ★${(s.stars || 0) + 1})`, done)) { acted = true; continue; }
      }
      // 5. a new lift of the best unlocked type the cash allows (plus a piste next loop)
      const hist = s.stats.history[s.stats.history.length - 1];
      // an eager player grows whenever the cash allows (lines or not)
      const busy = !saving;
      if (busy) {
        let best = null;
        // the best unlocked type it can afford; a t-bar / carpet only while the network is small (a player saves
        // for the chairlift rather than filling the hill with t-bars)
        for (const type of LIFT_PREF) {
          if ((LIFTS[type].stars || 0) > (s.stars || 0)) continue;
          if (type === 'tbar' && (s.lifts || []).length >= 4) continue;
          const sug = H._suggestLift(type);
          if (!sug.ok || sug.locked) continue;
          if (tryBuild(sug, `lift ${type}`, done)) {
            best = 'built';
            // and a piste down from the lifts (the colour with the fewest metres)
            const c2 = g.graph?.connectedPisteLength?.() || [0, 0, 0, 0];
            const d = [0, 1, 2].sort((p, q) => c2[p] - c2[q])[0];
            tryBuild(H._suggestPiste(d), `piste d${d}`, done);
            break;
          }
          if (!best) best = sug;   // the best type we cannot afford yet
        }
        if (best === 'built') { acted = true; continue; }
        if (best && best.cost) {
          wanting = wanting || `lift ${best.type} ${Math.round(best.cost / 1000)}k`;
          // optional loan for a lift >= 4 weeks away
          if (o.loans && sinceBuild >= 4 && !(s.loans || []).length) {
            const gap = best.cost - (money() - reserve());
            const amt = LOANS.AMOUNTS.find((a) => a >= gap && g.economy.canBorrow(a));
            if (amt && g.economy.takeLoan(amt)) { done.push(`loan ${amt / 1000}k`); acted = true; continue; }
          }
        }
      }
      if (!acted) break;
    }
    sinceBuild = done.length ? 0 : sinceBuild + 1;
    // ---- play the week
    const before = { money: money(), season: s.time.season, day: s.time.day };
    await runWeek(g);
    const h = s.stats.history[s.stats.history.length - 1] || {};
    const row = {
      season: before.season, week: before.day, built: done, wanting: done.length ? null : wanting, sinceBuild,
      money: Math.round(money()), ticket: s.prices.ticket, net: Math.round(h.net || 0), visitors: h.visitors || 0, mood: Math.round(h.mood || 0),
      wait: Math.round((h.wait || 0) * 10) / 10, stars: s.stars || 0, rep: Math.round(s.reputation || 0),
      lifts: (s.lifts || []).length, km: Math.round((g.graph?.connectedPisteLength?.() || []).reduce((a, b) => a + b, 0) / 100) / 10,
      missions: Object.keys(s.missions).filter((k) => !k.startsWith('flag_') && s.missions[k]).length,
      flow,
    };
    flow = null;
    row.t = log.length + 1;   // weeks played
    log.push(row);
    if (o.verbose) console.log(`[autoplay] S${row.season} w${String(row.week).padStart(2)}  ${String(row.money).padStart(8)}€  net ${String(row.net).padStart(7)}  vis ${String(row.visitors).padStart(4)}  mood ${row.mood}  wait ${row.wait}  ★${row.stars} rep ${row.rep}  lifts ${row.lifts} km ${row.km}  ${done.length ? 'BUILT ' + done.join(', ') : '… ' + (wanting || 'nothing to do')}`);
    if (s.time.phase === 'offseason') { closeModals(); await sleep(300); g.dev.nextSeason(); await sleep(500); }
  }
  if (typeof offFlow === 'function') offFlow();
  return log;
}

/** per-season table: weeks without a purchase (longest run), money, visitors, mood, wait, stars */
export function summary(log) {
  const by = {};
  for (const r of log) (by[r.season] ||= []).push(r);
  const out = [];
  for (const k of Object.keys(by)) {
    const rows = by[k];
    let run = 0, longest = 0;
    for (const r of rows) { if (r.built.length) run = 0; else { run++; longest = Math.max(longest, run); } }
    const avg = (f) => Math.round(rows.reduce((a, r) => a + f(r), 0) / rows.length);
    out.push({
      season: +k, weeks: rows.length, buys: rows.filter((r) => r.built.length).length, longestNoBuy: longest,
      endMoney: rows[rows.length - 1].money, netPerWeek: avg((r) => r.net), visitors: avg((r) => r.visitors),
      mood: avg((r) => r.mood), wait: Math.round(rows.reduce((a, r) => a + r.wait, 0) / rows.length * 10) / 10,
      stars: rows[rows.length - 1].stars, lifts: rows[rows.length - 1].lifts, km: rows[rows.length - 1].km,
    });
  }
  return out;
}
