// Peakside — pure demand model (GDD §7). No imports, runs in the browser and in Node.
// `balance` is the namespace of src/config/balance.js (import * as balance), `map` an entry of maps.js,
// `rng` a function returning a number in [0, 1).

/** Calendar period covering week `day` ('christmas', 'winterBreak', 'easter', 'lateSeason') or null. */
export function periodAt(day, balance) {
  const ps = balance.CALENDAR.periods;
  for (let i = 0; i < ps.length; i++) {
    if (day >= ps[i].from && day <= ps[i].to) return ps[i].id;
  }
  return null;
}

/**
 * Visitor multiplier of a season week (holidays, quiet January...).
 * @param {number} day 1-based week of the season (state.time.day)
 * @param {object} balance balance namespace
 * @returns {number}
 */
export function calendarFactor(day, balance) {
  const f = balance.CALENDAR.weekFactor;
  return f[Math.max(0, Math.min(f.length - 1, (day | 0) - 1))] ?? 1;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/**
 * Calendar dates of a season week (labels only, no leap years): first and last day, months 0-based.
 * @param {number} week 1-based
 * @returns {{d1:number, m1:number, d2:number, m2:number}}
 */
export function weekDates(week, balance) {
  const st = balance.TIME.SEASON_START;
  const at = (offset) => {
    let m = st.month, d = st.day + offset;
    while (d > MONTH_DAYS[m]) { d -= MONTH_DAYS[m]; m = (m + 1) % 12; }
    return [d, m];
  };
  const [d1, m1] = at(7 * ((week | 0) - 1)), [d2, m2] = at(7 * ((week | 0) - 1) + 6);
  return { d1, m1, d2, m2 };
}

/**
 * Snow quality multiplier from the average open-piste depth (piecewise linear, clamped).
 * @param {number} depth cm
 * @param {object} balance
 * @returns {number}
 */
export function snowFactor(depth, balance) {
  const tb = balance.DEMAND.SNOW_FACTOR;
  if (!(depth > tb[0][0])) return tb[0][1];
  for (let i = 1; i < tb.length; i++) {
    if (depth <= tb[i][0]) {
      const a = tb[i - 1], b = tb[i];
      return a[1] + ((depth - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
    }
  }
  return tb[tb.length - 1][1];
}

/**
 * Piste offer (0..1): level-weighted saturation of the suitable connected length.
 * @param {number[]} connected meters of connected pistes [green, blue, red, black]
 * @param {object} map
 * @param {object} balance
 * @returns {number}
 */
/**
 * Domain renown: past DEMAND.SIZE_REF_M of connected pistes, a bigger domain draws skiers from further
 * (SIZE_K, SIZE_MAX). 1 below that size.
 * @param {number} totalLen connected piste length (m)
 * @param {number} [k] strength (default DEMAND.SIZE_K, the market side)
 * @returns {number} multiplier >= 1
 */
export function sizeFactor(totalLen, map, balance, k = balance.DEMAND.SIZE_K) {
  const D = balance.DEMAND, ref = D.SIZE_REF_M || 0;
  if (!(ref > 0) || !(k > 0) || !(totalLen > ref)) return 1;
  return Math.min(D.SIZE_MAX || 2, 1 + k * Math.log(totalLen / ref));
}

/**
 * Linked domain: sectors of the resort (base areas reached from a village) that count, i.e. with at least
 * DEMAND.SECTOR_MIN_KM real km of served pistes (game metres x displayScale) and SECTOR_MIN_LIFTS lifts.
 * @param {{home:boolean, len:number, lifts:number}[]} stats graph.sectorStats()
 * @param {number} displayScale real metres per game metre (map.displayScale)
 * @returns {number} counted sectors, the start village's one included (0 or 1 means no linked domain)
 */
export function linkedSectors(stats, displayScale, balance) {
  const D = balance.DEMAND, sc = displayScale > 0 ? displayScale : 1;
  let n = 0;
  for (const s of stats || []) {
    if (s.lifts >= D.SECTOR_MIN_LIFTS && s.len * sc >= D.SECTOR_MIN_KM * 1000) n++;
    else if (s.home) n++;     // the start village's sector is always the first one
  }
  return n;
}

/** market multiplier of `count` linked sectors (1 for 0 or 1 sector, +SECTOR_BONUS per extra one, capped) */
export function sectorBonus(count, balance) {
  const D = balance.DEMAND;
  return 1 + Math.min(D.SECTOR_BONUS_MAX, Math.max(0, (count || 0) - 1) * D.SECTOR_BONUS);
}

/**
 * Offer of each skier level (0..1, same saturation as computeOffer, which is their LEVEL_MIX-weighted sum).
 * Display only (the "demand by level" gauges): 1 - offer = how much that level still lacks.
 * @param {number[]} connected meters of connected pistes [green, blue, red, black]
 * @returns {number[]} [beginner, intermediate, advanced, expert]
 */
export function levelOffers(connected, map, balance) {
  const mix = balance.DEMAND.OFFER_MIX;
  const ref = map.refLen > 0 ? map.refLen : 1000;
  const out = [];
  for (let l = 0; l < mix.length; l++) {
    let len = 0;
    for (let d = 0; d < 4; d++) len += (connected[d] || 0) * mix[l][d];
    out.push(1 - Math.exp(-len / ref));
  }
  return out;
}

export function computeOffer(connected, map, balance) {
  const mix = balance.DEMAND.OFFER_MIX;
  const share = balance.LEVEL_MIX;
  const ref = map.refLen > 0 ? map.refLen : 1000;
  let offer = 0;
  for (let l = 0; l < share.length; l++) {
    let len = 0;
    for (let d = 0; d < 4; d++) len += (connected[d] || 0) * mix[l][d];
    offer += share[l] * (1 - Math.exp(-len / ref));
  }
  return offer;
}

/**
 * Services score 0..1 (restaurant 0.4 or cafe-only 0.15, rental 0.3, school 0.3).
 * @param {{food?:number,cafe?:number,rental?:number,school?:number}|number} services building counts, or a ready score
 * @param {object} balance
 * @returns {number}
 */
export function servicesScore(services, balance) {
  if (typeof services === 'number') return Math.max(0, Math.min(1, services));
  if (!services) return 0;
  const S = balance.DEMAND.SERVICES;
  let s = 0;
  if (services.food > 0) s += S.food; else if (services.cafe > 0) s += S.cafeOnlyFood;
  if (services.rental > 0) s += S.rental;
  if (services.school > 0) s += S.school;
  return Math.min(1, s);
}

/**
 * "Fair" ticket price shown as advice to the player.
 * @param {number} offer 0..1
 * @param {number} stars 0..5
 * @param {object} balance
 * @returns {number} euros
 */
export function fairTicketPrice(offer, stars, balance, totalLen = 0) {
  const D = balance.DEMAND;
  return (D.PREF_BASE + D.PREF_OFFER * offer + D.PREF_STAR * stars) * sizeFactor(totalLen, null, balance, D.SIZE_PRICE_K);
}

/** Ticket price factor (cheap fills the slopes, expensive empties them). */
export function priceFactor(pref, price, balance) {
  const D = balance.DEMAND;
  if (!(price > 0)) return D.PRICE_FACTOR_MAX;
  return Math.min(D.PRICE_FACTOR_MAX, Math.pow(pref / price, D.PRICE_ELASTICITY));
}

/**
 * Stars (0..5) from metrics: highest N such that the N first thresholds are all met.
 * `patrolCenter` (optional, ski patrol): when it is exactly false, stars from `centerFromStars` (PATROL.CENTER_FROM_STARS)
 * on are locked (the resort needs an open, connected main patrol station); undefined = not checked (balance simulator).
 * @param {{reputation:number, km:number, bestDayVisitors:number, patrolCenter?:boolean, centerFromStars?:number}} metrics
 * @param {object} map
 * @returns {number}
 */
export function computeStars(metrics, map) {
  const th = map.stars;
  let n = 0;
  for (let i = 0; i < th.length; i++) {
    if (metrics.patrolCenter === false && i + 1 >= (metrics.centerFromStars || Infinity)) break;
    if (metrics.reputation >= th[i].rep && metrics.km >= th[i].km && metrics.bestDayVisitors >= th[i].visitors) n = i + 1;
    else break;
  }
  return n;
}

/**
 * Daily demand (GDD §7).
 * input: {
 *   connected: number[4]        connected piste meters per difficulty
 *   reputation: number (0..100), stars: number,
 *   services: {food,cafe,rental,school} counts | number score,
 *   price: number (ticket €), weather: 'sunny'|'cloudy'|'snow'|'storm', powderDay: boolean,
 *   avgSnowDepth: number (cm), day: number (season day) | calendar: number (override),
 *   lodgingBeds: number (beds built by investors, open and connected)
 *   eventFactor?: number (daily event multiplier of the market visitors, default 1 — src/sim/events.js)
 * }
 * @returns {{visitors:number, marketVisitors:number, lodgingGuests:number, attract:number, offer:number,
 *   pref:number, priceFactor:number, occupancy:number, services:number, calendar:number,
 *   weatherFactor:number, snowFactor:number, noise:number}}
 */
export function computeDemand(input, balance, map, rng) {
  const D = balance.DEMAND, LG = balance.LODGING;
  const connected = input.connected || [0, 0, 0, 0];
  const rep = input.reputation == null ? 40 : input.reputation;
  const stars = input.stars || 0;
  const total = (connected[0] || 0) + (connected[1] || 0) + (connected[2] || 0) + (connected[3] || 0);

  const offer = computeOffer(connected, map, balance);
  const services = servicesScore(input.services, balance);
  const attract = Math.pow(offer, D.OFFER_EXP) * (D.REP_BASE + D.REP_WEIGHT * rep / 100) *
    (D.SERVICES_BASE + D.SERVICES_WEIGHT * services);
  const pref = fairTicketPrice(offer, stars, balance, total);
  const pf = priceFactor(pref, input.price == null ? pref : input.price, balance);

  let wf = D.WEATHER[input.weather];
  if (wf == null) wf = 1;
  if (input.powderDay) wf *= D.WEATHER.powderDayBonus;
  const sf = snowFactor(input.avgSnowDepth == null ? 45 : input.avgSnowDepth, balance);
  const cal = input.calendar != null ? input.calendar : calendarFactor(input.day || 1, balance);
  const noise = D.NOISE[0] + (D.NOISE[1] - D.NOISE[0]) * (rng ? rng() : 0.5);

  // Nothing to ski on yet -> nobody comes (smooth ramp over the first 150 m of connected pistes).
  const ramp = Math.min(1, total / 150);

  const ef = input.eventFactor > 0 ? input.eventFactor : 1;
  const size = sizeFactor(total, map, balance);
  const secF = map && map.sectorBonus ? sectorBonus(input.linkedSectors, balance) : 1;
  const market = map.market * size * secF * (D.VISITOR_FLOOR + (1 - D.VISITOR_FLOOR) * attract) * pf * wf * sf * cal * noise * ramp * ef;

  // Lodging: guests come in addition to the market.
  let occupancy = 0, guests = 0;
  const beds = input.lodgingBeds || 0;
  if (beds > 0) {
    occupancy = (LG.OCCUPANCY_BASE + LG.OCCUPANCY_ATTRACT * attract) * Math.min(1, cal) * ramp;
    occupancy = Math.max(0, Math.min(0.98, occupancy));
    // a small resort cannot fill big hotels: guests are capped to a share of the market visitors
    guests = Math.min(Math.round(beds * occupancy), Math.round(LG.MAX_SHARE * Math.max(0, market)));
    occupancy = guests / beds;
  }
  const marketVisitors = Math.max(0, Math.round(market));
  return {
    visitors: marketVisitors + guests, marketVisitors, lodgingGuests: guests,
    attract, offer, pref, priceFactor: pf, occupancy, services, size, sectorF: secF, linkedSectors: input.linkedSectors || 0,
    calendar: cal, weatherFactor: wf, snowFactor: sf, noise,
  };
}
