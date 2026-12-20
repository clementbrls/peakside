// Peakside — friendly advice list ("Conseils") generated from today's complaints and the state of the network.
// Used by the station panel (live) and by the night report (snapshot taken by the simulation right before the
// night accounting resets stats.today). Returns structured entries; text is resolved with adviceText() so that it
// follows the language at display time.
import { t } from '../core/i18n.js';
import { BUILDINGS, PISTE, QUEUE, CHOICE, PATROL } from '../config/balance.js';

const QUEUE_WAIT = QUEUE.GREEN;   // sim seconds of estimated wait from which a lift counts as saturated (generic `queue` advice)
const _firstSeen = new WeakMap(); // game -> Map(liftId -> absolute day when the lift was first seen): "open for at least a day"

const firstBit = (m) => { for (let i = 0; i < 31; i++) if (m & (1 << i)) return i; return -1; };

/**
 * Lift-model advice (all null-safe: needs graph.liftValue / lift runtime counters, silently skipped otherwise).
 * Pushes bottleneck, returnRush, morningRush, beginnerTrap, unbalanced, overCapacity, idleLift. Returns the lift id
 * flagged by `bottleneck` (so the generic `queue` advice can step aside for the same lift) or null.
 */
function liftAdvice(g, add, vis) {
  const st = g.state, graph = g.graph, lifts = g.lifts;
  if (!graph || typeof graph.liftValue !== 'function' || !lifts || !st.lifts.length) return null;
  const today = st.stats.today, tl = today.lift || {};
  const open = st.lifts.filter((l) => l.open !== false);
  const info = [];
  for (const l of open) {
    const val = graph.liftValue(l.id), rt = lifts.getRuntime?.(l.id);
    if (!val || !rt) continue;
    const wait = lifts.estimatedWait?.(l.id) || 0;
    const critical = (val.unlockShare || 0) >= CHOICE.ACCESS_SHARE || val.role === 'return';
    info.push({ l, val, rt, wait, critical });
  }
  const sectorName = (id) => (id == null || id < 0 ? '' : graph.sectorName?.(id) || '');
  const homeOf = (id) => { const s = graph.sectors?.[id]; return s && s.homeIdx >= 0 ? s.homeIdx : -1; };
  const nameOf = (o) => (o && o.name) || '';

  // bottleneck: a critical lift (only door of a sector / the way back) that is saturated
  let bn = null;
  for (const x of info) if (x.critical && x.wait >= QUEUE.ICON_ON && (!bn || x.wait > bn.wait)) bn = x;
  if (bn) {
    const h = bn.val.role === 'return' ? firstBit(bn.val.returnFor || 0) : -1;
    const sector = h >= 0 ? (graph.homeName?.(h) || '') : sectorName(bn.val.baseTop);
    add('bottleneck', 'bad', 86, { name: nameOf(bn.l), sector, pct: Math.round((bn.val.unlockShare || 0) * 100) });
  }

  // returnRush: skiers who missed the last way back to their village
  const missed = tl.missedReturns || 0;
  if (missed > 0) {
    let bl = null, bn2 = 0, bh = -1, bhn = 0;
    for (const k in tl.missedBy || {}) if (tl.missedBy[k] > bn2) { bn2 = tl.missedBy[k]; bl = st.lifts.find((l) => l.id === +k); }
    for (const k in tl.missedVillage || {}) if (tl.missedVillage[k] > bhn) { bhn = tl.missedVillage[k]; bh = +k; }
    add('returnRush', 'bad', 84, { n: missed, village: (bh >= 0 && graph.homeName?.(bh)) || '', name: nameOf(bl) });
  }

  // morningRush: the access lift of a village is jammed in the morning and it is the only lift from that village
  let mr = null;
  const minutes = st.time?.minutes ?? 0;
  for (const x of info) {
    const hv = homeOf(x.val.baseBottom);
    if (hv < 0 || x.val.role !== 'access') continue;
    let w = minutes < CHOICE.MORNING_END ? x.wait : 0;
    const hw = x.rt.hourWait, hn = x.rt.hourN;
    if (hw && hn) {
      let sw = 0, sn = 0;
      for (let i = 0; i < 3; i++) { sw += (hw[i] || 0) * (hn[i] || 0); sn += hn[i] || 0; }
      if (sn >= 5) w = Math.max(w, sw / sn);
    }
    if (w < QUEUE.ORANGE) continue;
    const fromVillage = info.filter((y) => homeOf(y.val.baseBottom) === hv).length;
    if (fromVillage <= 1 && (!mr || w > mr.w)) mr = { x, w, hv };
  }
  if (mr) add('morningRush', 'warn', 79, { name: nameOf(mr.x.l), village: graph.homeName?.(mr.hv) || '' });

  // beginnerTrap: a village whose every open lift leads to terrain without a way down for beginners
  const bySector = new Map();
  for (const x of info) {
    if (homeOf(x.val.baseBottom) < 0) continue;
    let e = bySector.get(x.val.baseBottom);
    if (!e) { e = { all: true, best: null }; bySector.set(x.val.baseBottom, e); }
    if (!x.val.trap || !x.val.trap[0]) e.all = false;
    else if (!e.best || x.rt.throughput > e.best.rt.throughput) e.best = x;
  }
  for (const e of bySector.values()) if (e.all && e.best) { add('beginnerTrap', 'warn', 77, { name: nameOf(e.best.l) }); break; }

  // unbalanced: a parallel lift stays empty while its sibling is saturated
  let ub = null;
  for (const x of info) {
    if (x.wait < QUEUE.ICON_ON || !x.val.alts) continue;
    for (const aid of x.val.alts) {
      const y = info.find((z) => z.l.id === aid);
      if (y && y.rt.queue.length <= 1 && y.wait < QUEUE.GREEN * 0.25 && (!ub || x.wait > ub.x.wait)) { ub = { x, y }; break; }
    }
  }
  if (ub) add('unbalanced', 'warn', 63, { name: nameOf(ub.x.l), alt: nameOf(ub.y.l) });

  // overCapacity: more visitors than the comfortable capacity of the useful lifts
  const cap = typeof lifts.comfortCapacity === 'function' ? Math.round(lifts.comfortCapacity() || 0) : 0;
  if (cap > 0 && vis >= 20 && (today.visitors || 0) > cap) add('overCapacity', 'warn', 61, { visitors: today.visitors, cap });

  // idleLift: open since at least a day, < 5% of today's rides, little skiable vertical at its top
  let seen = _firstSeen.get(g);
  if (!seen) { seen = new Map(); _firstSeen.set(g, seen); }
  const absDay = (st.time?.season || 0) * 400 + (st.time?.day || 0);
  for (const x of info) if (!seen.has(x.l.id)) seen.set(x.l.id, absDay);
  let totalRides = 0, vsum = 0;
  const vmax = (v) => (v.vSki ? Math.max(...v.vSki) : 0);
  for (const x of info) { totalRides += x.rt.ridesToday || 0; vsum += vmax(x.val); }
  if (info.length >= 2 && totalRides >= 40) {
    const vavg = vsum / info.length;
    let idle = null;
    for (const x of info) {
      if (seen.get(x.l.id) >= absDay || x.val.role === 'access' || x.val.role === 'return' || x.val.role === 'beginner') continue;
      if ((x.rt.ridesToday || 0) < totalRides * 0.05 && vmax(x.val) < vavg * 0.5 && (!idle || vmax(x.val) < vmax(idle.val))) idle = x;
    }
    if (idle) add('idleLift', 'info', 35, { name: nameOf(idle.l) });
  }
  return bn ? bn.l.id : null;
}

/**
 * @param {object} game
 * @param {{limit?: number, snapshot?: boolean}} [opts]
 * @returns {Array<{id: string, kind: 'bad'|'warn'|'info'|'good', weight: number, params: object}>}
 */
export function computeAdvice(game, opts = {}) {
  const limit = opts.limit ?? 4;
  const g = game, st = g.state, today = st.stats.today, map = g.map;
  const cmp = today.complaints || {};
  const vis = Math.max(1, today.visitors || 0);
  const sig = (n) => (n || 0) >= Math.max(2, Math.round(vis * 0.04));
  const out = [];
  const add = (id, kind, weight, params = {}) => out.push({ id, kind, weight, params });

  const nameOf = (o) => (o && o.name) || '';
  const hasType = (...types) => st.buildings.some((b) => types.includes(b.type));
  const services = g.buildings?.servicesSummary?.() || { food: 0, cafe: 0, rental: 0, school: 0 };
  const connected = g.graph?.connectedPisteLength?.() || [0, 0, 0, 0];

  // --- nothing built yet
  if (!st.pistes.length) { add('noPiste', 'bad', 100); }
  else if (!st.lifts.length) add('noLift', 'bad', 99);

  // --- network problems
  const loose = [];
  for (const p of st.pistes) if (g.graph?.isConnected?.('piste', p.id) === false) loose.push(p);
  for (const l of st.lifts) if (g.graph?.isConnected?.('lift', l.id) === false) loose.push(l);
  if (loose.length) add('disconnected', 'bad', 92, { name: nameOf(loose[0]), n: loose.length });
  const looseB = st.buildings.filter((b) => b.type !== 'home' && BUILDINGS[b.type] && !BUILDINGS[b.type].investor && g.graph?.isConnected?.('building', b.id) === false);
  if (looseB.length) add('buildingLoose', 'warn', 72, { name: nameOf(looseB[0]) || t(`building.name.${looseB[0].type}`) });
  if ((today.lostSkiers || 0) > 0) add('lost', 'bad', 90, { n: today.lostSkiers });

  // --- pistes closed for lack of snow (name them: that is WHERE to act)
  const dryClosed = st.pistes.filter((p) => p.autoClosed || (p.open !== false && (p.snowDepth ?? 99) < PISTE.CLOSE_BELOW_CM));
  // a lift carries the skiers down instead (riding down, LIFTS[type].download): a "valley lift", fine -> info, not a warning
  let downLift = null, downN = 0;
  for (const l of st.lifts) { const n = g.lifts?.getRuntime?.(l.id)?.ridesDown || 0; if (n > downN) { downN = n; downLift = l; } }
  if (dryClosed.length && downLift && !(today.lostSkiers > 0)) add('pisteDryDown', 'info', 66, { name: nameOf(dryClosed[0]), lift: nameOf(downLift), n: downN });
  else if (dryClosed.length) add(dryClosed[0].snowmaking ? 'pisteDryMaking' : 'pisteDry', 'warn', 71, { name: nameOf(dryClosed[0]) });
  // snow by altitude: an open piste whose BOTTOM is thin (its top may be fine) -> snowmaking fixes the low part
  else {
    let thin = null;
    for (const p of st.pistes) {
      if (p.open === false || p.snowmaking || (p.snowDepth ?? 99) >= PISTE.POOR_BELOW_CM) continue;
      if (!thin || p.snowDepth < thin.snowDepth) thin = p;
    }
    if (thin) add((thin.snowTop ?? thin.snowDepth) - thin.snowDepth >= 10 ? 'snowLowBottom' : 'snowLow', 'warn', 60,
      { name: nameOf(thin), cm: Math.round(thin.snowDepth), top: Math.round(thin.snowTop ?? thin.snowDepth) });
  }

  // --- buildings that are always full
  let fullB = null, fullCap = 0;
  for (const b of st.buildings) {
    const rt = g.buildings?.getRuntime?.(b.id);
    if (rt && rt.capacity > 0 && rt.visitsToday >= rt.capacity * 3 && rt.occupancy >= rt.capacity * 0.9 && rt.capacity > fullCap) { fullB = b; fullCap = rt.capacity; }
  }
  if (fullB) add('buildingFull', 'warn', 62, { name: nameOf(fullB) || t(`building.name.${fullB.type}`) });

  // --- saturated lifts
  let worst = null, worstWait = 0;
  for (const l of st.lifts) {
    const w = g.lifts?.estimatedWait?.(l.id) || 0;
    if (w > worstWait) { worstWait = w; worst = l; }
  }
  let qKey = null, qn = 0;
  for (const k in cmp) if (k.startsWith('queue:') && cmp[k] > qn) { qn = cmp[k]; qKey = k; }
  const bnId = liftAdvice(g, add, vis);
  if (worst && worstWait >= QUEUE_WAIT && worst.id === bnId) { /* the bottleneck advice already names this lift */ }
  else if (worst && worstWait >= QUEUE_WAIT) add('queue', 'warn', (g.graph?.liftValue ? 78 : 80) + Math.min(g.graph?.liftValue ? 4 : 10, worstWait / 4), { name: nameOf(worst) });
  else if (qKey && sig(qn)) {
    const lift = st.lifts.find((l) => l.id === +qKey.slice(6));
    if (lift) add('queue', 'warn', 78, { name: nameOf(lift) });
  }

  // --- beginners need gentle slopes near the village
  const refLen = map.refLen || 850;
  if (st.lifts.length && st.pistes.length) {
    if (connected[0] < refLen * 0.35 || (sig(cmp.tooHard) && connected[0] < refLen * 0.7)) add('beginners', 'warn', 76);
    else if (sig(cmp.tooHard)) {
      let hard = null, hd = -1;
      for (const p of st.pistes) { const d = g.pistes?.getRuntime?.(p.id)?.difficulty ?? -1; if (d > hd) { hd = d; hard = p; } }
      add('tooHard', 'info', 52, { name: nameOf(hard) });
    }
  }
  if (sig(cmp.tooEasy)) add('tooEasy', 'info', 46);

  // --- food, rental, school
  const foodSig = sig(cmp.hungry) || sig(cmp.cold);
  if (services.food + services.cafe === 0) {
    if (hasType('restaurant', 'summitRestaurant', 'cafe')) add('foodLoose', 'warn', 74);
    else if (foodSig) add('noFood', 'warn', 74);
    else if (st.lifts.length && vis >= 15) add('noFood', 'info', 42);
  } else if (foodSig) add('foodFar', 'warn', 66);
  if (sig(cmp.noRental)) add(services.rental > 0 || hasType('rental') ? 'rentalFar' : 'noRental', 'warn', 68);
  else if (!hasType('rental') && st.lifts.length && vis >= 20) add('noRental', 'info', 36);
  if (sig(cmp.noSchool)) add(hasType('school') ? 'schoolFar' : 'noSchool', 'info', 48);

  // --- ski patrol: injured skiers left waiting (bystander complaints, limped down) -> where to add a post
  {
    const pt = today.patrol || {};
    let worstP = 0, wn = 0;
    const byP = {};
    for (const k in cmp) {
      if (!k.startsWith('noPatrol:') && !k.startsWith('injuryWait:')) continue;
      const id = +k.slice(k.indexOf(':') + 1);
      byP[id] = (byP[id] || 0) + cmp[k];
      if (byP[id] > wn) { wn = byP[id]; worstP = id; }
    }
    const pName = nameOf(st.pistes.find((p) => p.id === worstP));
    if ((pt.heli || 0) > 0) add('heliRescue', 'bad', 82, { n: pt.heli, name: pName });
    if ((pt.limped || 0) > 0 || (pt.heli || 0) > 0 || sig(wn)) {
      if (!hasType('patrolPost', 'patrolCenter')) add('patrolNone', 'bad', 80, { name: pName, n: pt.limped || 0 });
      else add('patrolFar', 'warn', 75, { name: pName, n: pt.limped || 0 });
    }
    if ((pt.injuries || 0) >= 3 && (st.sandbox || (st.stars | 0) >= BUILDINGS.patrolCenter.stars) && !hasType('patrolCenter')) add('patrolNoCenter', 'info', 44);
  }

  // --- snow quality
  if (sig(cmp.badSnow)) {
    let worstP = null;
    for (const p of st.pistes) if (!worstP || (p.snowDepth ?? 99) < (worstP.snowDepth ?? 99)) worstP = p;
    const ungroomed = st.pistes.find((p) => p.groom === false);
    if (ungroomed) add('badSnowGroom', 'warn', 64, { name: nameOf(ungroomed) });
    else add(worstP && !worstP.snowmaking ? 'badSnowMaking' : 'badSnow', 'warn', 64, { name: nameOf(worstP) });
  }
  // --- crowded pistes (CROWD): the most named one -> widen it (its panel) or add a parallel piste
  {
    let cid = 0, cn = 0;
    for (const k in cmp) if (k.startsWith('crowded:') && cmp[k] > cn) { cn = cmp[k]; cid = +k.slice(8); }
    const cp = cid ? st.pistes.find((p) => p.id === cid) : null;
    if (cp && sig(cn)) add('crowdedPiste', 'warn', 65, { name: nameOf(cp) });
  }
  if (sig(cmp.closed)) {
    const shut = st.lifts.find((l) => l.open === false);
    add(shut ? 'closedLift' : 'closed', 'info', 55, { name: nameOf(shut) });
  }

  // --- prices
  let fair = 0;
  try { fair = g.economy?.fairTicketPrice?.() || 0; } catch (e) { fair = 0; }
  const price = st.prices.ticket;
  if (fair > 0 && connected.some((m) => m > 0)) {
    // advised = the highest price that still draws the most skiers (economy.advisedTicketPrice, ~70 % of fair)
    const advised = g.economy?.advisedTicketPrice?.() || fair;
    if (sig(cmp.expensiveTicket) || price > fair * 1.3) add('expensiveTicket', 'warn', 66, { fair: advised, price });
    else if (price < advised * 0.8) add('cheapTicket', 'info', 30, { fair: advised, price });
  }
  if (sig(cmp.expensiveFood)) add('expensiveFood', 'info', 40);

  out.sort((a, b) => b.weight - a.weight);
  if (!out.length) add('allGood', 'good', 1);
  return out.slice(0, limit);
}

/** localized text of one advice entry */
export function adviceText(a) {
  return t(`panel.advice.${a.id}`, a.params);
}
