// Peakside — friendly advice list ("Conseils") generated from today's complaints and the state of the network.
// Used by the station panel (live) and by the night report (snapshot taken by the simulation right before the
// night accounting resets stats.today). Returns structured entries; text is resolved with adviceText() so that it
// follows the language at display time.
import { t } from '../core/i18n.js';
import { BUILDINGS, PISTE } from '../config/balance.js';

const QUEUE_WAIT = 18;    // sim seconds of estimated wait from which a lift counts as saturated (skiers start complaining at ~18)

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
  if (dryClosed.length) add(dryClosed[0].snowmaking ? 'pisteDryMaking' : 'pisteDry', 'warn', 71, { name: nameOf(dryClosed[0]) });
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
  if (worst && worstWait >= QUEUE_WAIT) add('queue', 'warn', 80 + Math.min(10, worstWait / 4), { name: nameOf(worst) });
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

  // --- snow quality
  if (sig(cmp.badSnow)) {
    let worstP = null;
    for (const p of st.pistes) if (!worstP || (p.snowDepth ?? 99) < (worstP.snowDepth ?? 99)) worstP = p;
    const ungroomed = st.pistes.find((p) => p.groom === false);
    if (ungroomed) add('badSnowGroom', 'warn', 64, { name: nameOf(ungroomed) });
    else add(worstP && !worstP.snowmaking ? 'badSnowMaking' : 'badSnow', 'warn', 64, { name: nameOf(worstP) });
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
    if (sig(cmp.expensiveTicket) || price > fair * 1.3) add('expensiveTicket', 'warn', 66, { fair, price });
    else if (price < fair * 0.55) add('cheapTicket', 'info', 30, { fair, price });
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
