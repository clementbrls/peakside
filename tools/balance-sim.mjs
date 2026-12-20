// Peakside — aggregate balance simulator (no agents).
// Usage: node tools/balance-sim.mjs [--verbose] [--map petitbois] [--seasons 6] [--runs 5] [--flat-lift-upkeep]
//        node tools/balance-sim.mjs --travel 2,2,2   (balance.js TRAVEL lift,ski,walk speed scales; same as --set TRAVEL.X=..)
//        node tools/balance-sim.mjs --events [compare|engaged|ignore] [--seasons 3]   (F4 daily events: compares a
//        season without events, a player who answers every event, and one who ignores them)
//        node tools/balance-sim.mjs --pace [--map petitbois] [--seasons 2]   (dead time: weeks without a purchase for a
//        player who buys as soon as the cash allows; a timeline with --map or --verbose; --no-sinks: without the
//        mid-price sinks, marketing campaigns and building upgrades, to compare the idle weeks)
//        node tools/balance-sim.mjs --sinks   (the scripted player of the main report also uses the sinks)
// Simulates N seasons per map with a scripted "reasonable player" (ordered build list, ~20 % cash buffer,
// ticket near the fair price, one loan in season 2; lodging is built for free by simulated INVESTORS, see below) using the REAL demand formulas (src/sim/demand.js)
// and the numbers of src/config/balance.js / maps.js. Lift capacity caps effective rides and queues
// hurt mood -> reputation, like the full game does.
// Snow uses the game's altitude model (src/sim/snow.js) at two altitudes: piste bottoms near the village floor (poor /
// auto-close) and piste tops (relief x 0.6); snowmaking (plan item SNOW) keeps a share of the pistes open in a thaw.
import * as B from '../src/config/balance.js';
import { MAPS } from '../src/config/maps.js';
import { computeDemand, calendarFactor, fairTicketPrice, computeStars, computeOffer, servicesScore, levelOffers } from '../src/sim/demand.js';
import { startDepthAt, stepNatural, stepExtra, rollTemp, tempAt, setSnowClimate } from '../src/sim/snow.js';
import { tilePrice } from '../src/sim/zoneRules.js';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const VERBOSE = flag('verbose');
const SEASONS = +opt('seasons', 6);
const RUNS = +opt('runs', 5);
const ONLY = opt('map', null);
const EV_MODE = (() => { const i = argv.indexOf('--events'); if (i < 0) return null; const v = argv[i + 1]; return v && !v.startsWith('--') ? v : 'compare'; })();
let CUR_EV_MODE = null;               // set per run by eventsReport()
let CUR_SINKS = flag('sinks');        // the scripted player uses the mid-price sinks (always in --pace unless --no-sinks)
const STARTER = +opt('starter', 0);
// --flat-lift-upkeep: the old flat lift upkeep (LIFTS[type].upkeep whatever the length) to compare with liftUpkeep()
const FLAT_LIFT_UPKEEP = flag('flat-lift-upkeep');
const liftUp = (l) => (FLAT_LIFT_UPKEEP ? B.LIFTS[l.type].upkeep : B.liftUpkeep(l.type, l.len));   // --starter N : only the first N plan items, no reactive buying (checks the GDD season-1 targets)
const TRAVEL0 = { ...B.TRAVEL };      // configured travel scales: ESTIMATED_RIDES_PER_VISITOR holds at these (travelGain)
// Experiments without editing the config:  --set DEMAND.OFFER_EXP=0.85 --set maps.petitbois.market=200
for (let i = 0; i < argv.length; i++) {
  if (argv[i] !== '--set') continue;
  const [path, val] = argv[i + 1].split('=');
  const parts = path.split('.');
  let o = parts[0] === 'maps' ? MAPS.find((m) => m.id === parts[1]) : B;
  const rest = parts[0] === 'maps' ? parts.slice(2) : parts;
  for (let j = 0; j < rest.length - 1; j++) o = o[rest[j]];
  o[rest[rest.length - 1]] = JSON.parse(val);
}
{ // --travel lift,ski,walk (a single value scales all three)
  const tv = opt('travel', null);
  if (tv) {
    const [l, s, w] = tv.split(',').map(Number);
    B.TRAVEL.LIFT_SPEED_SCALE = l; B.TRAVEL.SKI_SPEED_SCALE = s ?? l; B.TRAVEL.WALK_SPEED_SCALE = w ?? s ?? l;
  }
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- constants of the aggregate model
const OPEN_SECONDS = 183;          // lift boarding window per day at x1 (see balance.js)
const USABLE = 0.8;                // arrivals are not flat: only ~80 % of the window is usable
const RIDES = B.DEMAND.ESTIMATED_RIDES_PER_VISITOR;   // at the configured TRAVEL scales (see travelGain)
// travel time scale (balance.js TRAVEL, --travel / --set TRAVEL.X): rides per visitor follow the lap time of the built
// lifts. Lap = ride (len / cable speed) + the run down (~1.3 x len at the mix-weighted ski speed, slope factor ~0.8) +
// a short walk + a fixed line / boarding overhead that does not scale. travelGain = lap at the configured scales
// (balance.js as written) / lap at the scales of this run: exactly 1 without --travel.
const LAP_WALK_M = 100, LAP_OVERHEAD_S = 6;
const SKI_MIX = B.LEVEL_MIX.reduce((s, p, i) => s + p * B.PISTE.SKI_SPEED[i] * 0.8, 0);
function lapTime(lifts, kl, ks, kw) {
  let s = 0;
  for (const l of lifts) s += l.len / (B.LIFTS[l.type].speed * kl) + 1.3 * l.len / (SKI_MIX * ks) + LAP_WALK_M / (B.SKIER.WALK_SPEED * kw) + LAP_OVERHEAD_S;
  return s / Math.max(1, lifts.length);
}
function travelGain(lifts) {
  const T = B.TRAVEL, T0 = TRAVEL0;
  if (!lifts.length || (T.LIFT_SPEED_SCALE === T0.LIFT_SPEED_SCALE && T.SKI_SPEED_SCALE === T0.SKI_SPEED_SCALE && T.WALK_SPEED_SCALE === T0.WALK_SPEED_SCALE)) return 1;
  return lapTime(lifts, T0.LIFT_SPEED_SCALE, T0.SKI_SPEED_SCALE, T0.WALK_SPEED_SCALE) / lapTime(lifts, T.LIFT_SPEED_SCALE, T.SKI_SPEED_SCALE, T.WALK_SPEED_SCALE);
}
const WIDTH = 20;
const SHARE_GEAR = B.LEVEL_MIX.reduce((s, p, i) => s + p * B.SKIER.NEEDS_GEAR[i], 0);   // ~0.325
const EAT_RESTAURANT = 0.55, EAT_CAFE_ALONE = 0.4, EAT_CAFE_WITH_RESTO = 0.2;
const FRICTION = 8;                // unmodelled mood friction (START_MOOD is neutral since the "ski day" time model)
const PISTES_PER_DAY = 5;          // whole pistes a skier skis in a day (the snow quality mood is per piste, src/sim/skiers.js _finishRun)
// Lines, in the time scale of balance.js QUEUE (every line time is the first model's x QK = 0.4, and / the map's pace)
const QK = B.QUEUE.GREEN / 20;

const liftRides = (type) => (B.LIFTS[type].seats / B.LIFTS[type].interval) * OPEN_SECONDS * USABLE;
// Map pace (balance.js "Map pace", maps.js `pace`): every lift boards pace x the skiers and travel is pace x faster,
// to make up for lifts and runs that are about pace x longer than on Le Petit Bois. In this model the laps wanted
// follow the pace (exponent 1): the seats a visitor needs and the seats a lift gives grow together, so the capacity per
// visitor is the same on every map. Measured in the real game (tools/laps-check.js, lift rides per skier and per day):
// Le Petit Bois 4.2-4.6 (pace 1), Val Meleze 4.9-5.2 (1.3), Aiguille Blanche 4.7-5.8 (1.6), Vallee inconnue 4.3-5.3 and
// Stations reelles 3.9-6.0 (measured at pace 2). RIDES_SEEN is what the target check compares to 4-6.
const PACE_LAPS_EXP = 1;
const RIDES_SEEN = { petitbois: 4.4, valmeleze: 5.0, aiguille: 5.2, procedural: 4.8, stations: 5.0 };
const paceOf = (map) => (map.pace > 0 ? map.pace : 1);
// Lines (same rule as the game, src/sim/skiers.js): nobody waits longer than his patience (PATIENCE s-sim: the base
// patience of a skier with no other lift to go to; QUEUE.PATIENCE_MAX is the far end); past it the skier gives up the
// line (the mood of that wait, -ABANDON_MOOD, and no ride). The old model charged the whole theoretical wait (up to
// 400 s per ride): a saturated big map read mood 30 where the real game measures 60-67 (tools/autoplay.js, Les Trois
// Hameaux, about 1 abandon per skier and a mean wait of 28 s-sim).
const PATIENCE = B.QUEUE.PATIENCE_BASE * B.QUEUE.PATIENCE_NO_ALT, ABANDON_MOOD = -B.SKIER.MOOD.abandon;
// In a saturated line the skiers who do board waited about WAIT_SEEN x their patience (the others turned away before:
// measured ~9 s-sim against a patience of 16-24, tools/laps-check.js), and up to TURNED_MAX lines per ride are not even
// joined (SKIER.MOOD.balk each).
const WAIT_SEEN = 0.45, TURNED_MAX = 0.6;
const pisteCost = (map, len) => B.PISTE.COST_BASE + B.PISTE.COST_PER_M2 * WIDTH * len + B.PISTE.CLEAR_COST_PER_M2 * WIDTH * len * 0.5 * map.treeDensity; // forest share of the piste
const liftCost = (map, type, len) => B.LIFTS[type].cost + B.LIFTS[type].costPerM * len + B.PISTE.CLEAR_COST_PER_M2 * 16 * len * map.treeDensity * 2 / 3; // 16 m corridor

// ---------------------------------------------------------------- scripted build orders
// piste lengths follow the lift length x ~1.3 (winding). [difficulty, length]
// `access` (lift model, LIFT_MODEL §5 step 8): the first real lift out of a village (its artery; carpets are beginner
// lifts, not arteries). Only used by the morning-rush report (rhoPeak), weight 0 in the mood for now.
const L = (type, len, pistes, access = false) => ({ k: 'lift', type, len, pistes, access });
const Bd = (type) => ({ k: 'bld', type });
const SNOW = (len) => ({ k: 'snow', len });
// land plots (maps with zones, src/sim/zones.js): n tiles of ~`vert` m of skiable drop, needing `stars`
const LAND = (n, vert, stars = 0) => ({ k: 'land', n, vert, stars });

// Lengths respect the lift limits of balance.js (maxLen 3D, maxRise): the big faces need lifts in a row, so the
// plans chain lifts of moderate length rather than one lift to the summit. Maps with several villages
// ("pieds de pistes") need a beginner area at each village, then links between them.
const PLANS = {
  petitbois: [
    L('carpet', 80, [[0, 350]]),
    L('tbar', 420, [[0, 550], [1, 600]], true),
    Bd('cafe'), Bd('rental'),
    L('tbar', 450, [[1, 580], [2, 450]]),
    Bd('school'),
    L('chair2', 550, [[1, 700], [2, 600]]),
    Bd('restaurant'),
    L('tbar', 420, [[0, 550], [1, 550]]),          // back side: Combe de l'Envers
    L('chair2', 500, [[2, 650], [3, 400]]),
    L('chair4', 600, [[1, 750], [2, 700]]),
    SNOW(2500),
    L('chair4', 600, [[2, 700], [3, 550]]),
    Bd('restaurant'),
  ],
  valmeleze: [
    L('carpet', 90, [[0, 400]]),
    L('tbar', 600, [[0, 750], [1, 800]], true),
    Bd('cafe'), Bd('rental'),
    L('tbar', 600, [[1, 800], [2, 700]]),
    Bd('school'),
    L('chair2', 800, [[1, 1000], [2, 900]]),
    Bd('restaurant'),
    L('carpet', 90, [[0, 400]]),                   // Les Chalets d'Or
    L('chair2', 800, [[1, 1000], [2, 850], [3, 450]], true),
    L('chair4', 1000, [[1, 1200], [2, 1100]]),
    SNOW(4000),
    Bd('restaurant'),
    L('chair4', 1000, [[0, 900], [1, 1200], [2, 1000]]),
    L('chair4', 1000, [[2, 1200], [3, 900]]),
    Bd('summitRestaurant'),
    L('chair6', 1100, [[1, 1400], [2, 1200], [3, 700]]),
    L('gondola', 1300, [[1, 1600], [2, 1400], [3, 900]]),
    L('chair6', 1100, [[1, 1400], [2, 1200], [3, 700]]),
  ],
  // Aiguille Blanche: three villages, one per face; lifts chained up each face, links over the crest/plateau
  aiguille: [
    L('carpet', 100, [[0, 450]]),
    L('tbar', 650, [[0, 800], [1, 900]], true),
    Bd('cafe'), Bd('rental'),
    L('chair2', 900, [[1, 1150], [2, 950]]),
    Bd('school'), Bd('restaurant'),
    L('carpet', 100, [[0, 450]]),                  // second village
    L('tbar', 650, [[1, 850], [2, 700]], true),
    L('chair2', 900, [[1, 1150], [2, 1000], [3, 500]]),
    L('chair4', 1200, [[1, 1500], [2, 1300]]),
    SNOW(5000),
    L('chair4', 1200, [[0, 1100], [1, 1500], [2, 1300]]),
    L('chair4', 1200, [[2, 1500], [3, 1000]]),
    Bd('summitRestaurant'), Bd('restaurant'),
    L('chair6', 1500, [[1, 1900], [2, 1700], [3, 1000]]),
    L('gondola', 2000, [[1, 2400], [2, 2200], [3, 1400]]),
    L('chair6', 1500, [[2, 1800], [3, 1300]]),
    L('gondola', 2000, [[1, 2400], [2, 2200], [3, 1400]]),
  ],
  // Uncharted Valley (procedural): starts at the start village with 12 plots (~900 x 1200 m, ~350 m of drop); land is bought
  // plot by plot before the bigger lifts; the valley village (2-3 star plots) is linked by an access chair later.
  procedural: [
    L('carpet', 90, [[0, 400]]),
    L('tbar', 520, [[0, 650], [1, 700]], true),
    Bd('cafe'), Bd('rental'),
    LAND(2, 220),
    L('tbar', 550, [[1, 720], [2, 600]]),
    Bd('school'),
    LAND(2, 260),
    L('chair2', 800, [[1, 1000], [2, 900]]),
    Bd('restaurant'),
    LAND(3, 300, 1),
    L('chair4', 1000, [[1, 1300], [2, 1100]]),
    SNOW(3500),
    LAND(3, 160, 2),                              // down the step to the valley village
    L('chair4', 1000, [[1, 1400]], true),         // access lift from the valley + long return piste
    LAND(3, 320, 2),
    L('chair4', 1100, [[2, 1300], [3, 900]]),
    Bd('summitRestaurant'), Bd('restaurant'),
    LAND(3, 320, 3),
    L('chair6', 1300, [[1, 1600], [2, 1400], [3, 900]]),
    L('gondola', 1700, [[1, 2100], [2, 1800], [3, 1200]]),
  ],
  // Les Trois Hameaux: three villages; each needs its own beginner area, then links
  troishameaux: [
    L('carpet', 100, [[0, 400]]),
    L('tbar', 650, [[0, 800], [1, 850]], true),
    Bd('cafe'), Bd('rental'),
    L('chair2', 900, [[1, 1150], [2, 950]]),
    Bd('school'),
    L('carpet', 100, [[0, 400]]),
    L('tbar', 650, [[1, 850], [2, 750]], true),
    Bd('restaurant'),
    L('chair2', 900, [[1, 1150], [2, 1000], [3, 500]]),
    L('chair4', 1200, [[1, 1500], [2, 1300]]),
    SNOW(5000),
    L('chair4', 1200, [[0, 1100], [1, 1400], [2, 1200]]),
    Bd('restaurant'), Bd('summitRestaurant'),
    L('chair6', 1400, [[1, 1700], [2, 1600], [3, 1000]]),
    L('gondola', 1900, [[1, 2200], [2, 2000], [3, 1300]]),
    L('chair6', 1400, [[2, 1700], [3, 1200]]),
  ],
};

// typical lift lengths per map (limited by relief / map size and by LIFTS maxLen / maxRise)
const LEN = {
  petitbois: { carpet: 80, tbar: 420, chair2: 550, chair4: 600, chair6: 600, gondola: 650 },
  valmeleze: { carpet: 90, tbar: 600, chair2: 800, chair4: 1000, chair6: 1100, gondola: 1300 },
  aiguille: { carpet: 100, tbar: 650, chair2: 900, chair4: 1200, chair6: 1500, gondola: 2000 },
  troishameaux: { carpet: 100, tbar: 650, chair2: 900, chair4: 1200, chair6: 1400, gondola: 1900 },
  procedural: { carpet: 90, tbar: 550, chair2: 850, chair4: 1100, chair6: 1300, gondola: 1700 },
};
for (const id in LEN) for (const type in LEN[id]) {
  if (LEN[id][type] > B.LIFTS[type].maxLen) throw new Error(`LEN.${id}.${type} exceeds LIFTS.${type}.maxLen`);
}
function itemCost(map, it) {
  if (it.k === 'bld') return B.BUILDINGS[it.type].cost;
  if (it.k === 'snow') return B.PISTE.SNOWMAKING_COST_PER_M * it.len;
  if (it.k === 'land') return it.n * tilePrice(map.zones, it.vert); // flat per tile (never the land already owned)
  let c = liftCost(map, it.type, it.len);
  for (const [, len] of it.pistes) c += pisteCost(map, len);
  return c;
}
const itemStars = (it) => (it.k === 'bld' ? B.BUILDINGS[it.type].stars : it.k === 'lift' ? B.LIFTS[it.type].stars : it.k === 'land' ? it.stars : 0);
const itemName = (it) => (it.k === 'bld' ? it.type : it.k === 'snow' ? 'snowmaking' : it.k === 'land' ? `land x${it.n}` : `${it.type}${it.len}m`);

// ---------------------------------------------------------------- simulation
function newGame(map, rng) {
  return {
    map, rng, money: map.startMoney, rep: B.REPUTATION.START, stars: 0, bestDay: 0,
    lifts: [], pistes: [], blds: {}, inv: { chalet: 0, hotel: 0, palace: 0 }, partnerBeds: 0, partnerSpend: 0, lastInvDay: -999, lastOcc: 0, lastAttract: 0, lastMarket: 0, loans: [], bought: new Set(), built: [],
    wx: 'sunny', snowLen: 0, price: null, k: 1.0,
    season: 1, day: 1, seasonNet: 0,
    evMode: CUR_EV_MODE, evRng: null, evRecent: [], revHist: [], visHist: [], moodHist: [], evStats: {}, evDays: 0,
    sinks: CUR_SINKS, upg: {}, mk: { active: [], last: {}, fatigue: 0 }, calHist: [], mkStats: { n: 0, cost: 0, rev: 0, vis: 0, byKind: {} }, upgSpend: 0,
  };
}
function addBld(S, t) { S.blds[t] = (S.blds[t] || 0) + 1; }
function bedsOf(S) { return S.inv.chalet * B.BUILDINGS.chalet.beds + S.inv.hotel * B.BUILDINGS.hotel.beds + S.inv.palace * B.BUILDINGS.palace.beds; }
// Investor offers (same rules as src/sim/investors.js): a type is offered only when its beds would still fill
// (LODGING.MAX_SHARE caps the guests); the scripted player accepts at once, in partnership when it keeps a reserve.
function investorsNight(S) {
  const I = B.INVESTORS, LG = B.LODGING, abs = (S.season - 1) * B.TIME.SEASON_WEEKS + S.day;
  if (abs <= I.GRACE_DAYS || abs - S.lastInvDay < I.MIN_GAP_DAYS) return;
  const occ = Math.min(0.98, LG.OCCUPANCY_BASE + LG.OCCUPANCY_ATTRACT * S.lastAttract), cap = LG.MAX_SHARE * S.lastMarket, beds = bedsOf(S);
  const fills = (ty) => { const nb = B.BUILDINGS[ty].beds; return Math.min((beds + nb) * occ, cap) - Math.min(beds * occ, cap) >= I.MIN_FILL * nb * occ; };
  const types = Object.keys(I.TYPES).filter((ty) => {
    const r = I.TYPES[ty];
    return S.stars >= r.stars && S.rep >= r.rep && S.inv[ty] < r.caps[Math.min(S.stars, r.caps.length - 1)] && fills(ty);
  });
  if (!types.length) return;
  if (S.rng() >= I.CHANCE) return;
  let tot = 0; for (const ty of types) tot += I.TYPES[ty].weight;
  let r = S.rng() * tot, pick = types[types.length - 1];
  for (const ty of types) { r -= I.TYPES[ty].weight; if (r <= 0) { pick = ty; break; } }
  S.inv[pick]++; S.lastInvDay = abs;
  const cost = I.PARTNER_COST[pick] || 0, partner = cost > 0 && S.money - cost >= 30000 + 2 * dailyFixed(S);
  if (partner) { S.money -= cost; S.partnerSpend += cost; S.partnerBeds += B.BUILDINGS[pick].beds; }
  S.built.push(`(inv)${pick}${partner ? '+' : ''}`);
}
function connected(S) { const c = [0, 0, 0, 0]; for (const p of S.pistes) c[p.d] += p.len; return c; }
function dailyFixed(S) {
  let c = B.BUILDINGS.home.upkeep;
  let lu = 0; for (const l of S.lifts) lu += liftUp(l);
  c += lu * B.liftFleetFactor(S.lifts.length);
  for (const t in S.blds) c += B.BUILDINGS[t].upkeep * S.blds[t];
  c += upgUpkeep(S);
  let area = 0; for (const p of S.pistes) area += p.len * WIDTH;
  return c + area * B.PISTE.GROOM_COST_PER_M2;
}
function maxDebt(S) { return B.LOANS.MAX_DEBT_BASE + B.LOANS.MAX_DEBT_PER_STAR * S.stars; }
function debt(S) { return S.loans.reduce((s, l) => s + (l.free ? 0 : l.remaining / (1 + B.LOANS.FLAT_INTEREST)), 0); }

// ---------------------------------------------------------------- mid-price sinks (MARKETING, BUILDING_UPGRADES)
// Same rules as src/sim/marketing.js and src/entities/buildings.js upgrade(), on the aggregate model. The scripted player
// (--pace, or --sinks) buys a building upgrade when it costs <= SINK_SHARE of the next planned item and keeps its reserve,
// and launches the campaign with the best expected return (>= MK_MIN_ROI) when the lifts have room (rho < MK_MAX_RHO).
const MK = B.MARKETING, UPG = B.BUILDING_UPGRADES;
const SINK_SHARE = 0.25, MK_MIN_ROI = 1.1, MK_MAX_RHO = 1.0, FENCE_BELOW_CM = 45;
const absW = (S) => (S.season - 1) * B.TIME.SEASON_WEEKS + S.day;
const weekOf = (abs) => ((abs - 1) % B.TIME.SEASON_WEEKS) + 1;
const holidayWeek = (d) => B.CALENDAR.phases.some((p) => p.holiday && d >= p.from && d <= p.to);
function upgOf(type) { const u = UPG[type]; return u ? Object.values(u)[0] : null; }
function upgUpkeep(S) { let c = 0; for (const t in S.upg || {}) c += (upgOf(t)?.upkeep || 0) * S.upg[t]; return c; }
function upgShare(S, type) { const n = S.blds[type] || 0; return n > 0 ? Math.min(1, (S.upg[type] || 0) / n) : 0; }
function mkFit(S, target) {
  const T = target && MK.TARGETS[target];
  if (!T) return 1;
  const lv = levelOffers(connected(S), S.map, B);
  let f = 0; for (let i = 0; i < 4; i++) f += T[i] * lv[i];
  return Math.max(0, Math.min(1, f / MK.FIT_FULL));
}
function mkBoost(c, abs) {
  if (abs < c.from || abs >= c.from + c.weeks) return 0;
  const K = MK.KINDS[c.kind];
  return (K.holidayBoost != null && holidayWeek(weekOf(abs)) ? K.holidayBoost : K.boost) * c.mult * c.fit;
}
function mkFactor(S, abs) { let f = 1; for (const c of S.mk.active) f += mkBoost(c, abs); return f; }
/** price and expected return of a campaign launched now (works from next week), as marketing.quote() */
function mkQuote(S, kind, target) {
  const K = MK.KINDS[kind], abs = absW(S), from = abs + 1;
  const n = Math.min(MK.REF_WEEKS, S.revHist.length);
  const rh = S.revHist.slice(-n), vh = S.visHist.slice(-n), ch = S.calHist.slice(-n);
  const R = Math.max(MK.REF_MIN, n ? avg(rh) : 0), refCal = n ? avg(ch) : 1, vis = n ? avg(vh) : 0;
  let cal = 0; for (let i = 0; i < K.weeks; i++) cal += calendarFactor(weekOf(from + i), B);
  cal /= K.weeks;
  const cost = Math.max(K.min, Math.round(K.cost * R * (n ? cal / Math.max(0.3, refCal) : cal) / MK.ROUND) * MK.ROUND);
  const c = { kind, target, from, weeks: K.weeks, mult: 1 - S.mk.fatigue, fit: mkFit(S, target), cost };
  const perVis = vis > 0 ? R / vis : 0;
  let gain = 0;
  for (let i = 0; i < K.weeks; i++) gain += mkBoost(c, from + i) * vis * calendarFactor(weekOf(from + i), B) / Math.max(0.3, refCal) * perVis;
  return { c, cost, gain, roi: cost > 0 ? gain / cost : 0 };
}
function mkLaunch(S, q) {
  const K = MK.KINDS[q.c.kind];
  S.money -= q.cost; S.mk.active.push({ ...q.c, rev: 0, vis: 0 }); S.mk.last[q.c.kind] = q.c.from + q.c.weeks - 1;
  S.mk.fatigue = Math.min(MK.FATIGUE_MAX, S.mk.fatigue + K.fatigue);
  const ms = S.mkStats; ms.n++; ms.cost += q.cost;
  const k = ms.byKind[q.c.kind] || (ms.byKind[q.c.kind] = { n: 0, cost: 0, rev: 0 }); k.n++; k.cost += q.cost;
}
/** the scripted player's sinks of the week: one upgrade and/or one campaign (labels for the pace log) */
function sinkPhase(S, nextCost) {
  if (!S.sinks || !S.lifts.length) return [];
  const got = [], reserve = 2 * dailyFixed(S), cap = nextCost > 0 ? SINK_SHARE * nextCost : Infinity;
  // upgrades: the cheapest one missing
  let best = null;
  for (const t in S.blds) {
    const u = upgOf(t);
    if (!u || (S.upg[t] || 0) >= S.blds[t]) continue;
    if (!best || u.cost < best.u.cost) best = { t, u };
  }
  if (best && best.u.cost <= cap && S.money - best.u.cost >= reserve) {
    S.money -= best.u.cost; S.upg[best.t] = (S.upg[best.t] || 0) + 1; S.upgSpend += best.u.cost; got.push('~upg ' + best.t);
  }
  // snow fences: on the longest unfenced piste when the piste bottoms are getting thin (< FENCE_BELOW_CM)
  if (S.snowLow + (S.extraPk || 0) < FENCE_BELOW_CM) {
    const pi = S.pistes.map((p, i) => i).filter((i) => !S.pistes[i].fenced).sort((a, b) => S.pistes[b].len - S.pistes[a].len)[0];
    const cost = pi != null ? S.pistes[pi].len * B.PISTE_EXTRAS.FENCE_COST_PER_M : 0;
    if (pi != null && cost <= cap && S.money - cost >= reserve) {
      S.money -= cost; S.pistes[pi].fenced = true; S.fenceLen = (S.fenceLen || 0) + S.pistes[pi].len; S.upgSpend += cost; got.push('~fence ' + S.pistes[pi].len + 'm');
    }
  }
  // campaigns: the best expected return, lifts not saturated
  if (S.revHist.length >= 2 && (S.rhoAvg ?? 0) < MK_MAX_RHO) {
    const abs = absW(S);
    let pick = null;
    for (const kind of MK.ORDER) {
      const K = MK.KINDS[kind];
      if ((K.stars || 0) > S.stars) continue;
      if (S.mk.active.some((c) => c.kind === kind)) continue;
      const lastEnd = S.mk.last[kind];
      if (lastEnd != null && abs < lastEnd + K.gap) continue;
      for (const target of K.targets || [null]) {
        const q = mkQuote(S, kind, target);
        if (q.roi >= MK_MIN_ROI && q.cost <= cap && S.money - q.cost >= reserve && (!pick || q.roi > pick.roi)) pick = q;
      }
    }
    if (pick) { mkLaunch(S, pick); got.push('~ad ' + pick.c.kind + (pick.c.target ? ':' + pick.c.target : '')); }
  }
  return got;
}
/** night: credit the running campaigns with the revenue they brought, retire the finished ones, saturation decays */
function mkNight(S, extraVis, extraRev) {
  const abs = absW(S);
  let tot = 0; for (const c of S.mk.active) tot += mkBoost(c, abs);
  for (const c of S.mk.active) {
    const sh = tot > 0 ? mkBoost(c, abs) / tot : 0;
    c.rev += extraRev * sh; c.vis += extraVis * sh;
  }
  S.mkStats.rev += extraRev; S.mkStats.vis += extraVis;
  S.mk.active = S.mk.active.filter((c) => {
    if (abs < c.from + c.weeks - 1) return true;
    S.mkStats.byKind[c.kind].rev += c.rev;
    return false;
  });
  S.mk.fatigue *= MK.FATIGUE_KEEP;
}

function buyPhase(S, plan) {
  const map = S.map;
  for (let i = 0; i < plan.length; i++) {
    if (S.bought.has(i)) continue;
    const it = plan[i];
    if (itemStars(it) > S.stars) continue;               // locked: skip to the next one
    const cost = itemCost(map, it);
    const reserve = Math.max(0.2 * S.money, 7 * dailyFixed(S));
    if (S.money - cost < reserve) break;                 // save up for it
    S.money -= cost; S.bought.add(i); S.built.push(itemName(it)); S.buildSpend = (S.buildSpend || 0) + cost;
    if (it.k === 'lift') { S.lifts.push({ type: it.type, len: it.len, access: !!it.access }); for (const [d, len] of it.pistes) S.pistes.push({ d, len }); }
    else if (it.k === 'bld') addBld(S, it.type);
    else if (it.k === 'land') S.land = (S.land || 0) + it.n;
    else S.snowLen += it.len;
  }
  if (!S.starter && S.rhoAvg > 0.9 && S.day > 3) { if (extraLift(S) || upgradeLift(S)) S.rhoAvg = 0.7; }
}

// Reactive purchase: when lifts are saturated, a sensible player adds capacity (best affordable type).
const CAPS = { petitbois: { lifts: 8, km: 7 }, valmeleze: { lifts: 13, km: 15 }, aiguille: { lifts: 26, km: 42 }, troishameaux: { lifts: 26, km: 47 }, procedural: { lifts: 22, km: 28 } }; // what the terrain can host (big maps: past the km of their 5th star; the old 26-27 km stopped under the 4th)
// No room for one more lift (or not the cash): the player upgrades in place the smallest real lift to the best unlocked
// type (src/entities/lifts.js upgrade(): the new lift's price minus half of what the old one cost). The pistes stay.
function upgradeLift(S) {
  const map = S.map, order = B.LIFT_ORDER;
  let best = null;
  for (const l of S.lifts) {
    if (l.type === 'carpet') continue;
    if (!best || liftRides(l.type) < liftRides(best.type)) best = l;
  }
  if (!best) return false;
  for (let i = order.length - 1; i > order.indexOf(best.type); i--) {
    const type = order[i], def = B.LIFTS[type];
    if (def.stars > S.stars || best.len > def.maxLen || best.len < def.minLen) continue;
    const cost = Math.max(0, liftCost(map, type, best.len) - 0.5 * liftCost(map, best.type, best.len));
    const reserve = Math.max(0.2 * S.money, 7 * dailyFixed(S));
    if (S.money - cost < reserve) continue;
    S.money -= cost; S.buildSpend = (S.buildSpend || 0) + cost; S.built.push(`^${best.type}>${type}`);
    best.type = type;
    return true;
  }
  return false;
}
function extraLift(S) {
  const map = S.map;
  if (S.lifts.length >= CAPS[map.id].lifts || connected(S).reduce((a, b) => a + b, 0) / 1000 >= CAPS[map.id].km) return false;
  if (map.zones && S.lifts.length >= 6 + (S.land || 0)) return false; // maps with zones: no room without more land
  const order = ['gondola', 'chair6', 'chair4', 'chair2', 'tbar'];
  for (const type of order) {
    if (B.LIFTS[type].stars > S.stars) continue;
    const len = LEN[map.id][type];
    const pistes = [[1, len * 1.3], [2, len * 1.1]];
    const cost = liftCost(map, type, len) + pistes.reduce((a, [, l]) => a + pisteCost(map, l), 0);
    const reserve = Math.max(0.2 * S.money, 7 * dailyFixed(S));
    // prefer comfort lifts only if they eat < 60 % of the cash, otherwise fall through to cheaper ones
    if (S.money - cost >= reserve && cost <= 0.6 * S.money) {
      S.money -= cost; S.buildSpend = (S.buildSpend || 0) + cost; S.built.push(`+${type}${len}m`);
      // lift model: with a morning rush on the arteries (rhoPeak > 1) the player doubles the artery first (advice morningRush)
      S.lifts.push({ type, len, access: (S.rhoPeakAvg || 0) > 1 }); for (const [d, l] of pistes) S.pistes.push({ d, len: l });
      return true;
    }
  }
  return false;
}

function moodModel(S, ctx) {
  const map = S.map, M = B.SKIER.MOOD;
  const conn = connected(S);
  // average run mood per level from the connected pistes (weighted by CHOICE_WEIGHT x length)
  let runMood = 0;
  for (let lv = 0; lv < 4; lv++) {
    let wsum = 0, msum = 0;
    for (let d = 0; d < 4; d++) {
      if (!conn[d]) continue;
      const fit = B.FIT[lv][d];
      const w = conn[d] * B.CHOICE_WEIGHT[fit];
      const m = fit === 2 ? M.runGoodFit : fit === 1 ? M.runOkFit : fit === 0 ? M.runTooEasy : fit === -1 ? M.runTooHard : M.runWayTooHard;
      wsum += w; msum += w * m;
    }
    runMood += B.LEVEL_MIX[lv] * (wsum ? msum / wsum : M.runWayTooHard);
  }
  const rides = ctx.ridesPerVisitor;
  let mood = B.SKIER.START_MOOD + FRICTION;
  mood += runMood * rides;
  mood += WEATHER_MOOD(S.wx);
  mood += Math.max(M.ticketMin, Math.min(M.ticketMax, ((ctx.pref - S.price) / ctx.pref) * 20));
  mood += M.qualityFactor * PISTES_PER_DAY * (ctx.quality - 0.5);
  // lift comfort (weighted by capacity) and tbar penalty for beginners
  let capSum = 0, comfort = 0, tbar = 0;
  for (const l of S.lifts) { const r = liftRides(l.type); capSum += r; comfort += r * B.LIFTS[l.type].comfort; if (l.type === 'tbar') tbar += r; }
  if (capSum) { mood += M.liftComfort * rides * (comfort / capSum); mood += M.beginnerOnTbar * B.LEVEL_MIX[0] * rides * (tbar / capSum); }
  // queue: the tolerated wait grows with the ride (LIFT_MODEL §3.4): free = FREE_BASE + FREE_RIDE x mean ride time
  let rideSum = 0;
  for (const l of S.lifts) rideSum += l.len / B.LIFTS[l.type].speed;
  const free = (B.QUEUE.FREE_BASE + B.QUEUE.FREE_RIDE * (S.lifts.length ? rideSum / S.lifts.length : 60));
  // calibration: QUEUE times are the same on every map, but on a map of pace k the lines move k x faster and the skiers
  // leave a slow line k x sooner for another lift; with the plain patience the model's mood on the big maps was 12-15
  // points under the real game (Aiguille Blanche 58 / 64 / 67 over three seasons, tools/laps-check.js)
  const pat = PATIENCE / ctx.pace;
  const waited = Math.min(ctx.wait, WAIT_SEEN * pat + free);
  mood += M.queuePerSecond * Math.max(0, waited - free) * rides;
  // lines that look too long are not joined (balks): none while the wait is tolerated, TURNED_MAX per ride at the patience
  mood += M.balk * TURNED_MAX * Math.max(0, Math.min(1, (ctx.wait - free) / Math.max(1, pat - free))) * rides;
  // rides wanted but not served = lines given up after the patience
  const gaveUp = Math.min(B.QUEUE.FEDUP_ABANDONS, Math.max(0, ctx.ridesWanted - rides));
  if (ctx.wait > pat) mood += (M.queuePerSecond * Math.max(0, pat - free) - ABANDON_MOOD) * gaveUp;
  // services
  const hasRestaurant = (S.blds.restaurant || 0) + (S.blds.summitRestaurant || 0) > 0;
  const hasCafe = (S.blds.cafe || 0) > 0;
  if (!hasRestaurant) mood += M.starvingPerSecond * 100 * (hasCafe ? 0.5 : 1) * 0.6;
  if (hasRestaurant) mood += B.BUILDINGS.restaurant.mood * EAT_RESTAURANT * ctx.foodServed;
  if (hasCafe) mood += B.BUILDINGS.cafe.mood * (hasRestaurant ? EAT_CAFE_WITH_RESTO : EAT_CAFE_ALONE);
  if (!(S.blds.rental > 0)) mood += M.noRental * SHARE_GEAR;
  if (S.blds.school > 0) mood += B.BUILDINGS.school.mood * B.LEVEL_MIX[0] * B.SKIER.TAKES_LESSON;
  mood += 2 * Math.min(1, (S.inv.hotel * 4 + S.inv.palace * 8) / 10) * (bedsOf(S) ? 0.5 : 0);
  return Math.max(0, Math.min(100, mood));
}
// weather mood shim (kept out of balance.js namespace on purpose)
const WEATHER_MOOD = (w) => B.SKIER.MOOD.weather[w] || 0;

// ---------------------------------------------------------------- F4 daily events (aggregate model of src/sim/events.js)
// 'engaged' answers every event (accepts) ; 'ignore' never answers (choices declined at their deadline).
// Mini-goals use the modelled day mood; celebrity / inspection success rates are assumptions (see below).
const EVT = B.EVENTS;
const roundM = (x) => Math.max(EVT.ROUND, Math.round(x / EVT.ROUND) * EVT.ROUND);
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const meanOf = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
function evEligible(id, S, conn, sv, temp) {
  const T = EVT.TYPES[id], dayOk = (m) => S.season > 1 || S.day >= (m || 0);
  const expected = meanOf(S.visHist.slice(-EVT.REF_DAYS)), hot = sv.food + sv.cafe > 0;
  switch (id) {
    case 'beginnerClub': return conn[0] >= T.minGreen && expected > 0;
    case 'journalist': return S.moodHist.length > 0 && dayOk(T.minDay);
    case 'slalom': return S.stars >= T.stars && expected > 0 && S.pistes.length >= 2 && conn[2] + conn[3] > 0;
    case 'festival': return hot && expected > 0;
    case 'coldSnap': return S.wx !== 'storm' && S.day <= T.maxDay;
    case 'thaw': return dayOk(T.minDay) && S.day <= T.maxDay && (S.wx === 'sunny' || S.wx === 'cloudy') && S.pistes.length > 0 && S.snowBottom < T.maxDepth;
    case 'breakdown': return dayOk(T.minDay) && S.lifts.length >= T.minLifts;
    case 'celebrity': return S.stars >= T.stars;
    case 'torchlight': return dayOk(T.minDay) && conn[0] + conn[1] >= T.minLen && hot;
    case 'inspection': return dayOk(T.minDay) && S.pistes.length >= T.minPistes;
  }
  return false;
}
function eventRoll(S, conn, sv, temp) {
  if (S.season === 1 && S.day <= EVT.GRACE_DAYS) return null;
  const r = S.evRng;
  if (r() >= EVT.CHANCE) return null;
  const abs = (S.season - 1) * B.TIME.SEASON_WEEKS + S.day;
  const ids = Object.keys(EVT.TYPES).filter((id) => !S.evRecent.some((x) => x.id === id && abs - x.abs < EVT.NO_REPEAT_DAYS) && evEligible(id, S, conn, sv, temp));
  if (!ids.length) return null;
  let tot = 0; for (const id of ids) tot += EVT.TYPES[id].weight;
  let x = r() * tot, id = ids[ids.length - 1];
  for (const k of ids) { x -= EVT.TYPES[k].weight; if (x <= 0) { id = k; break; } }
  S.evRecent.push({ id, abs }); if (S.evRecent.length > 12) S.evRecent.shift();
  const T = EVT.TYPES[id], engaged = S.evMode === 'engaged';
  const R = Math.max(EVT.REF_MIN, meanOf(S.revHist.slice(-EVT.REF_DAYS)));
  const expected = meanOf(S.visHist.slice(-EVT.REF_DAYS));
  const lastMood = meanOf(S.moodHist.slice(-EVT.REF_DAYS));
  const E = { id, demand: 1, extra: 0, food: 1, money: 0, rep: 0, snow: 0, temp: null, closeLift: -1, R };
  switch (id) {
    case 'beginnerClub': E.extra = clampN(Math.round(expected * T.extraShare), T.extraMin, T.extraMax); break;
    case 'journalist': E.target = clampN(5 * Math.round((lastMood + T.goalAbove) / 5), T.goalMin, T.goalMax); break;
    case 'slalom': if (engaged) { E.extra = clampN(Math.round(expected * T.extraShare), T.extraMin, T.extraMax); E.money += roundM(R * T.reward); E.rep += T.rep; } break;
    case 'festival': { const o = engaged ? T.accept : T.decline; E.extra = Math.max(1, Math.round(expected * o.share)); E.food = o.food; if (engaged) E.money -= roundM(R * T.cost); break; }
    case 'coldSnap': E.demand = T.demand; if (sv.food + sv.cafe > 0) E.food = T.food; E.temp = Math.min(temp, T.temp + r() * 2); break;
    case 'thaw': {
      // warm day: tonight's melt follows from the raised temperature (snowNight); protective grooming = packed layer
      E.demand = T.demand;
      E.temp = Math.max(temp, T.temp + r() * 1.5);
      if (engaged) { E.money -= roundM(R * T.cost); E.snow = T.protectCm; }
      break;
    }
    case 'breakdown': {
      let idx = S.lifts.map((l, i) => (l.type !== 'carpet' ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) idx = S.lifts.map((l, i) => i);
      const li = idx[Math.floor(r() * idx.length)];
      const up = B.LIFTS[S.lifts[li].type].upkeep;
      const cost = roundM(clampN(up * T.repairUpkeepDays, T.repairMin, Math.max(T.repairMin, R * T.repairMax)));
      if (engaged) E.money -= cost; else E.closeLift = li;
      break;
    }
    case 'celebrity': {
      // assumption: an engaged player satisfies 80 % of the requests (sometimes by building), mean reward between easy and hard;
      // someone ignoring it only wins when the request already exists (~40 %)
      if (r() < (engaged ? 0.8 : 0.4)) { E.money += roundM(R * (engaged ? (T.reward + T.rewardEasy) / 2 : T.rewardEasy)); E.rep += engaged ? (T.rep + T.repEasy) / 2 : T.repEasy; }
      break;
    }
    case 'torchlight': if (engaged) { E.money -= roundM(R * T.cost); E.food = T.food; E.rep += T.rep; } break;
    case 'inspection':
      // assumption: pass rate 90 % when engaged (groom / close bad pistes), 50 % when ignored
      if (r() < (engaged ? 0.9 : 0.5)) E.rep += T.repWin;
      else { E.rep += T.repLose; E.money -= Math.max(T.fineMin, roundM(R * T.fine)); }
      break;
  }
  return E;
}
function eventResolve(S, E, mood) {
  const T = EVT.TYPES[E.id];
  if (E.id === 'beginnerClub' && mood != null && mood - 2 >= T.moodGoal) { E.money += roundM(E.R * T.reward); E.rep += T.rep; }
  if (E.id === 'journalist' && mood != null) E.rep += mood >= E.target ? T.repWin : T.repLose;
  S.rep = Math.max(0, Math.min(100, S.rep + E.rep));
}

// ---------------------------------------------------------------- snow by altitude (same rules as src/sim/weather.js night())
// Two altitudes: the piste BOTTOMS near the village floor (LOW, drives poor / closing) and the piste TOPS up the mountain
// (HIGH). Pistes with snowmaking (share = bought length / piste length) carry their own resort layer (machine snow +
// packing), the others only the packing layer.
// Real-terrain maps (map.dem) have an Alpine climate on the real altitude (src/world/procgen.js map.climate,
// WEATHER.REAL): simulated with a representative start village (y = 0 here) at SIM_REAL_VILLAGE_M real m (Vallée
// inconnue seeds: ~1350-2350 m, median ~1750).
const SIM_REAL_VILLAGE_M = 1600;
function simClimate(map) {
  if (!map.dem) { setSnowClimate(map); return; }
  setSnowClimate({ climate: { altBase: SIM_REAL_VILLAGE_M, scale: map.displayScale || 1, ref: 0 } });
}
const snowAlt = (map) => { const r = (map.terrain && map.terrain.relief) || 300; return { low: Math.round(r * 0.05), high: Math.round(r * 0.6) }; };
function resetSnow(S) {
  const a = snowAlt(S.map);
  S.snowLow = startDepthAt(a.low); S.snowHigh = startDepthAt(a.high);
  S.extraSM = 0; S.extraPk = 0; S.tAnom = 0; S.temp = null; S.smRan = false; S.closedSM = false; S.closedPk = false; S.extraFc = 0; S.closedSMF = false; S.closedPkF = false;
}
function smShare(S) { const tot = S.pistes.reduce((s, p) => s + p.len, 0); return tot > 0 ? Math.min(1, S.snowLen / tot) : 0; }
/** the night after yesterday (temp S.temp, weather `prev`, snowfall `fresh`); `nextTemp` = today's village temperature */
function snowNight(S, prev, fresh, nextTemp) {
  const a = snowAlt(S.map), P = B.PISTE;
  const day = { snowCm: fresh, dayTempC: S.temp, weather: prev };
  const lowBefore = S.snowLow;
  const ls = stepNatural(S.snowLow, a.low, day);
  S.snowLow = ls.depth;
  S.snowHigh = stepNatural(S.snowHigh, a.high, day).depth;
  const pack = P.PACKED_MELT_SAVE * Math.min(ls.melt, lowBefore + ls.fall);
  S.extraPk = Math.min(P.MAX_EXTRA_CM, stepExtra(S.extraPk, lowBefore, ls) + pack);
  let sm = stepExtra(S.extraSM, lowBefore, ls) + pack;
  S.smRan = false;
  if (S.snowLen > 0 && tempAt(nextTemp, a.low) - B.WEATHER.NIGHT_COOLING <= P.SNOWMAKING_MAX_TEMP && S.snowLow + sm < P.SNOWMAKING_TARGET_CM) {
    sm += Math.min(P.SNOWMAKING_CM_PER_NIGHT, P.SNOWMAKING_TARGET_CM - (S.snowLow + sm));
    S.smRan = true;
  }
  S.extraSM = Math.min(P.MAX_EXTRA_CM, sm);
  // snow fences (PISTE_EXTRAS) on a share of the pistes: an extra layer on top of theirs
  const FX = B.PISTE_EXTRAS;
  S.extraFc = S.fenceLen > 0 ? Math.min(P.MAX_EXTRA_CM, stepExtra(S.extraFc || 0, lowBefore, ls) + FX.FENCE_SAVE * Math.min(ls.melt, lowBefore + ls.fall) + FX.FENCE_CATCH * ls.fall) : 0;
}
function fenceShare(S) { const tot = S.pistes.reduce((a, p) => a + p.len, 0); return tot > 0 ? Math.min(1, (S.fenceLen || 0) / tot) : 0; }
/** today's piste snow: open share, mean skied depth of the open pistes, share of open pistes with a poor bottom */
function snowToday(S) {
  const P = B.PISTE, s = smShare(S);
  const f = fenceShare(S), fc = S.extraFc || 0;   // fenced share of the pistes (independent of snowmaking)
  const segs = [[s * (1 - f), S.extraSM, 'closedSM'], [(1 - s) * (1 - f), S.extraPk, 'closedPk'], [s * f, S.extraSM + fc, 'closedSMF'], [(1 - s) * f, S.extraPk + fc, 'closedPkF']];
  let open = 0, avgD = 0, botD = 0, poor = 0;
  for (const [w, extra, key] of segs) {
    const bot = S.snowLow + extra, top = S.snowHigh + extra;
    S[key] = S[key] ? bot < P.CLOSE_BELOW_CM + 5 : bot < P.CLOSE_BELOW_CM;  // hysteresis like the game
    if (w <= 0 || S[key]) continue;
    open += w; avgD += w * (bot + top) / 2; botD += w * bot; if (bot < P.POOR_BELOW_CM) poor += w;
  }
  return { open: S.pistes.length ? open : 1, avg: open > 0 ? avgD / open : S.snowLow, bottom: open > 0 ? botD / open : S.snowLow, poor: open > 0 ? poor / open : 0 };
}

function simDay(S, plan, st) {
  const map = S.map, rng = S.rng;
  // --- weather
  const row = B.WEATHER.TRANSITIONS[B.WEATHER.STATES.indexOf(S.wx)];
  let r = rng(), nx = 0, acc = 0;
  for (nx = 0; nx < row.length; nx++) { acc += row[nx]; if (r < acc) break; }
  const prev = S.wx; S.wx = B.WEATHER.STATES[Math.min(nx, 3)];
  const rt = rollTemp(S.day, B.TIME.SEASON_WEEKS, S.wx, S.tAnom, rng);
  S.tAnom = rt.anom;
  let temp = rt.temp;
  let fresh = 0;
  if (prev === 'snow' || prev === 'storm') { const [a, b] = B.WEATHER.SNOWFALL_CM[prev]; fresh = a + rng() * (b - a); }
  if (S.temp != null) snowNight(S, prev, fresh, temp);   // no night before day 1
  S.temp = temp;
  const powder = fresh >= B.PISTE.FRESH_SNOW_RESET_CM;
  const snow = snowToday(S);
  S.snowBottom = snow.bottom;   // events (thaw eligibility) look at the piste bottoms, like src/sim/events.js

  // --- demand
  const conn = connected(S);
  const services = { food: (S.blds.restaurant || 0) + (S.blds.summitRestaurant || 0), cafe: S.blds.cafe || 0, rental: S.blds.rental || 0, school: S.blds.school || 0 };
  const offer = computeOffer(conn, map, B);
  const pref = fairTicketPrice(offer, S.stars, B, conn[0] + conn[1] + conn[2] + conn[3]);
  // the player follows the finance panel's advised price (economy.advisedTicketPrice: the highest price that still
  // draws the most skiers, ~70 % of the fair price); season 1 starts at the default ticket
  const advised = pref * Math.pow(B.DEMAND.PRICE_FACTOR_MAX, -1 / B.DEMAND.PRICE_ELASTICITY);
  if (S.price == null) S.price = S.season === 1 ? B.PRICES.TICKET_DEFAULT : Math.round(advised);
  const cal = calendarFactor(S.day, B);
  const E = S.evMode && S.evMode !== 'none' ? eventRoll(S, conn, services, temp) : null;
  const mkF = mkFactor(S, absW(S));   // marketing campaigns running this week
  if (E && E.temp != null) { temp = E.temp; S.temp = temp; }
  const connOpen = snow.open < 1 ? conn.map((v) => v * snow.open) : conn;   // auto-closed pistes are not offered
  const d = computeDemand({ connected: connOpen, reputation: S.rep, stars: S.stars, services, price: S.price, weather: S.wx, powderDay: powder, avgSnowDepth: snow.avg, day: S.day, lodgingBeds: bedsOf(S), eventFactor: (E ? E.demand : 1) * mkF }, B, map, rng);
  let visitors = d.visitors;
  const closed = snow.open <= 0;   // every piste auto-closed
  if (closed) visitors = 0;
  const v0 = E && visitors > 0 ? Math.round(visitors / E.demand) : visitors;   // visitors without the event
  if (E && visitors > 0) visitors += E.extra;

  // --- lift capacity
  let cap = 0;
  for (let li = 0; li < S.lifts.length; li++) { const l = S.lifts[li]; if (E && E.closeLift === li) continue; if (S.wx === 'storm' && B.LIFTS[l.type].windClosed) continue; cap += liftRides(l.type) * paceOf(map); }
  const rides0 = RIDES * travelGain(S.lifts) * Math.pow(paceOf(map), PACE_LAPS_EXP);   // rides per visitor wanted (lifts not saturated)
  const need = visitors * rides0;
  const rho = cap > 0 ? need / cap : (need > 0 ? 9 : 0);
  const lineK = QK / paceOf(map);
  const waitOf = (x) => lineK * (x <= 0 ? 0 : x < 0.97 ? 5 + (12 * x * x) / (1.05 - x) : Math.min(400, 100 + 250 * (x - 0.97)));
  const wait = waitOf(rho);
  S.rhoAvg = S.rhoAvg == null ? rho : S.rhoAvg * 0.8 + rho * 0.2;
  // morning rush on the arteries (LIFT_MODEL §5 step 8, REPORTED ONLY, weight 0): 35 % of the visitors leave the
  // villages within ~40 s-sim and all of them ride an access lift
  let capAccess = 0;
  for (let li = 0; li < S.lifts.length; li++) {
    const l = S.lifts[li];
    if (!l.access || (E && E.closeLift === li) || (S.wx === 'storm' && B.LIFTS[l.type].windClosed)) continue;
    capAccess += B.LIFTS[l.type].seats / B.LIFTS[l.type].interval * 40 * paceOf(map);
  }
  const rhoPeak = capAccess > 0 ? 0.35 * visitors / capAccess : 0;
  const waitPeak = waitOf(rhoPeak);
  S.rhoPeakAvg = S.rhoPeakAvg == null ? rhoPeak : S.rhoPeakAvg * 0.8 + rhoPeak * 0.2;
  const served = rho > 1 ? 1 / rho : 1;
  const ridesPerVisitor = rides0 * served;
  const qOk = Math.max(0.5, 0.82 - 0.2 * Math.min(1, visitors / Math.max(1, snow.open * S.pistes.reduce((s, p) => s + p.len, 0) / 5)));
  const quality = snow.poor * 0.45 + (1 - snow.poor) * qOk;   // poor = thin snow at the piste bottom

  // --- extras (food / rental / school)
  const hasRestaurant = services.food > 0, hasCafe = services.cafe > 0;
  const eatDemand = visitors * (hasRestaurant ? EAT_RESTAURANT : 0);
  const upCap = (t) => (S.upg[t] || 0) * (upgOf(t)?.capacity || 0);   // building upgrades (terrace, instructors...)
  const restoCap = (((S.blds.restaurant || 0) * B.BUILDINGS.restaurant.capacity + upCap('restaurant')) / B.BUILDINGS.restaurant.service +
    ((S.blds.summitRestaurant || 0) * B.BUILDINGS.summitRestaurant.capacity + upCap('summitRestaurant')) / B.BUILDINGS.summitRestaurant.service) * B.TIME.DAY_SECONDS * 0.6;
  const foodServed = eatDemand > 0 ? Math.min(1, restoCap / eatDemand) : 1;
  const restoPrice = (S.blds.summitRestaurant ? B.BUILDINGS.summitRestaurant.price : B.BUILDINGS.restaurant.price);
  let food = eatDemand * foodServed * restoPrice * 1.0;
  if (hasCafe) food += visitors * (hasRestaurant ? EAT_CAFE_WITH_RESTO : EAT_CAFE_ALONE) * B.BUILDINGS.cafe.price;
  let rental = 0;
  // premium skis: + price for the renters who can afford them (~80 %) in the upgraded shops
  if (services.rental) rental = Math.min(visitors * SHARE_GEAR, (S.blds.rental * B.BUILDINGS.rental.capacity / B.BUILDINGS.rental.service) * B.TIME.DAY_SECONDS * 0.6) * (B.BUILDINGS.rental.price + 0.8 * upgShare(S, 'rental') * (upgOf('rental')?.price || 0));
  let school = 0;
  if (services.school) school = Math.min(visitors * B.LEVEL_MIX[0] * B.SKIER.TAKES_LESSON, ((S.blds.school * B.BUILDINGS.school.capacity + upCap('school')) / B.BUILDINGS.school.service) * B.TIME.DAY_SECONDS * 0.4) * B.BUILDINGS.school.price;
  // spending budget cap (extras beyond the ticket)
  const budget = visitors * B.SKIER.BUDGET_MEAN * (1 + 0.1 * S.stars) * 0.9;
  const extras = food + rental + school;
  const scale = extras > budget && extras > 0 ? budget / extras : 1;
  // a round is a week: operating revenue = the day's spending x WEEK_MONEY (economy.earn)
  const WM = B.TIME.WEEK_MONEY;
  food *= scale * WM; rental *= scale * WM; school *= scale * WM;
  const foodBase = food;
  if (E) food *= E.food;
  const ticket = visitors * S.price * WM;
  // lodging income for the resort = tourist tax; the guests' own tickets/extras are already inside `visitors`
  const guests = closed ? 0 : d.lodgingGuests;
  const bedsNow = bedsOf(S);
  const lodging = guests * B.LODGING.TOURIST_TAX * (1 + B.LODGING.TAX_PER_STAR * S.stars) * WM
    + (bedsNow > 0 ? guests * (S.partnerBeds / bedsNow) * B.INVESTORS.PARTNER_PER_GUEST * WM : 0);
  const guestRev = lodging + (visitors > 0 ? guests * (S.price * WM + (food + rental + school) / visitors) : 0);
  S.lastOcc = d.occupancy; S.lastAttract = d.attract; S.lastMarket = d.marketVisitors / Math.max(0.3, d.calendar || 1);

  // --- mood & reputation
  // upgrades: terrace in the sun, heated terrace in the cold, premium skis (share of the visitors concerned)
  const cold = S.wx === 'snow' || S.wx === 'storm' || temp <= B.UPGRADE_COLD_TEMP;
  const upMood = (S.wx === 'sunny' ? EAT_RESTAURANT * foodServed * ((upgOf('restaurant').sunMood * (S.upg.restaurant || 0) + upgOf('summitRestaurant').sunMood * (S.upg.summitRestaurant || 0)) / Math.max(1, services.food)) : 0)
    + (cold && hasCafe ? (hasRestaurant ? EAT_CAFE_WITH_RESTO : EAT_CAFE_ALONE) * upgOf('cafe').coldMood * upgShare(S, 'cafe') : 0)
    + SHARE_GEAR * 0.8 * upgOf('rental').mood * upgShare(S, 'rental');
  const mood = visitors > 0 ? Math.min(100, moodModel(S, { ridesPerVisitor, ridesWanted: rides0, wait, quality, pref, foodServed, pace: paceOf(map) }) + upMood) : null;
  let schoolBonus = S.blds.school > 0 ? B.BUILDINGS.school.reputationBonus : 0;
  if (E) eventResolve(S, E, mood);
  if (mood != null) S.rep += (Math.min(100, mood + schoolBonus) - S.rep) * B.REPUTATION.LERP;

  // --- costs
  let upLift = 0, upB = B.BUILDINGS.home.upkeep;
  for (const l of S.lifts) upLift += liftUp(l);
  upLift *= B.liftFleetFactor(S.lifts.length);
  for (const t in S.blds) upB += B.BUILDINGS[t].upkeep * S.blds[t];
  upB += upgUpkeep(S);
  let area = 0; for (const p of S.pistes) area += p.len * WIDTH;
  const groom = area * Math.min(1, snow.open) * B.PISTE.GROOM_COST_PER_M2 + (S.fenceLen || 0) * B.PISTE_EXTRAS.FENCE_UPKEEP_PER_M;   // skiable (open) pistes are groomed; snow fences
  const snowcost = S.smRan ? Math.min(S.snowLen, S.pistes.reduce((s, p) => s + p.len, 0)) * WIDTH * B.PISTE.SNOWMAKING_RUN_COST_PER_M2 : 0;
  let loanPay = 0, interest = 0;
  for (const ln of S.loans) {
    const pay = Math.min(ln.daily, ln.remaining);
    ln.remaining -= pay; ln.days--;
    const fi = ln.free ? 0 : B.LOANS.FLAT_INTEREST;   // free: --instal what-if (construction paid in instalments)
    interest += pay * fi / (1 + fi); loanPay += pay - pay * fi / (1 + fi);
  }
  S.loans = S.loans.filter((l) => l.remaining > 1 && l.days > 0);
  const rev = ticket + food + rental + school + lodging;
  investorsNight(S);
  S.money += rev - upLift - upB - groom - snowcost - loanPay - interest;
  if (S.money < 0) { const ov = -S.money * B.LOANS.OVERDRAFT_DAILY_RATE; S.money -= ov; interest += ov; }
  const opex = upLift + upB + groom + snowcost + interest;
  const net = rev - opex;
  S.seasonNet += net;
  if (E) {
    S.money += E.money; S.seasonNet += E.money; if (E.snow) { S.extraSM += E.snow; S.extraPk += E.snow; }
    const k = visitors > 0 ? v0 / visitors : 1;
    const revNo = (ticket + foodBase + rental + school) * k + lodging;
    const impact = revNo > 0 ? (rev - revNo + E.money) / revNo : 0;
    const es = S.evStats[E.id] || (S.evStats[E.id] = { n: 0, imp: 0, min: 1e9, max: -1e9, rep: 0 });
    es.n++; es.imp += impact; es.min = Math.min(es.min, impact); es.max = Math.max(es.max, impact); es.rep += E.rep;
    S.evDays++;
  }
  if (mkF > 1 || S.mk.active.length) mkNight(S, visitors > 0 ? visitors * (1 - 1 / mkF) : 0, (ticket + food + rental + school) * (1 - 1 / mkF));
  S.revHist.push(rev); S.visHist.push(visitors); S.calHist.push(calendarFactor(S.day, B)); if (S.calHist.length > 8) S.calHist.shift();
  if (mood != null) S.moodHist.push(mood);
  if (S.revHist.length > 8) { S.revHist.shift(); S.visHist.shift(); }
  if (S.moodHist.length > 8) S.moodHist.shift();
  S.bestDay = Math.max(S.bestDay, visitors);
  const km = conn.reduce((a, b) => a + b, 0) / 1000;
  const ns = computeStars({ reputation: S.rep, km, bestDayVisitors: S.bestDay }, map);
  if (ns > S.stars) S.stars = ns;

  // adaptive ticket price (player looks at queues/visitors every few days)
  if (S.day % 3 === 0) {
    // long lines: dearer, up to the fair price (1 / 0.7 of the advised one); empty lifts: back down
    if (wait > 45 * lineK) S.k = Math.min(1.45, S.k + 0.06); else if (rho < 0.7) S.k = Math.max(0.9, S.k - 0.04);
    S.price = Math.max(5, Math.round(advised * S.k));
  }

  st.days++; st.visitors += visitors; st.mood += mood == null ? 0 : mood; st.moodDays += mood == null ? 0 : 1;
  st.ticket += ticket; st.food += food; st.rental += rental; st.school += school; st.lodging += lodging; st.guestRev += guestRev; st.rev += rev; if (S.stars >= 4) { st.rev4 += rev; st.guest4 += guestRev; }
  st.upLift += upLift; st.upB += upB; st.groom += groom + snowcost; st.interest += interest; st.loan += loanPay;
  st.ridesPV += ridesPerVisitor * visitors; st.wait += wait; st.rho += rho; st.rhoPeak += rhoPeak; st.waitPeak += waitPeak; st.guests += d.lodgingGuests; st.price += S.price; st.pref += pref;
  st.maxDay = Math.max(st.maxDay, visitors); st.minMoney = Math.min(st.minMoney, S.money);
  st.closedAll += closed && S.pistes.length ? 1 : 0; st.closedPart += snow.open > 0 && snow.open < 1 ? 1 : 0; st.poor += snow.poor > 0 ? 1 : 0; st.smNights += S.smRan ? 1 : 0;
  st.low += S.snowLow; st.high += S.snowHigh; if (S.day === B.TIME.SEASON_WEEKS) { st.lowEnd = S.snowLow; st.highEnd = S.snowHigh; }
  if (VERBOSE) console.log(`  d${String(S.day).padStart(2)} ${S.wx.padEnd(6)} snow${S.snowLow.toFixed(0).padStart(4)}/${S.snowHigh.toFixed(0).padStart(3)}+${S.extraSM.toFixed(0)}|${S.extraPk.toFixed(0)} ${temp.toFixed(0).padStart(3)}°C open${(snow.open * 100).toFixed(0).padStart(3)}% vis${String(visitors).padStart(5)} rho${rho.toFixed(2)} wait${wait.toFixed(0).padStart(4)} peak${rhoPeak.toFixed(2)}/${waitPeak.toFixed(0).padStart(3)} mood${mood == null ? ' - ' : mood.toFixed(0)} rep${S.rep.toFixed(0)} price${S.price}/${pref.toFixed(0)} rev${rev.toFixed(0)} money${S.money.toFixed(0)}`);
}

function runMap(map, seed, starter = STARTER, nSeasons = SEASONS) {
  const rng = mulberry32(seed);
  simClimate(map);
  const S = newGame(map, rng);
  S.evRng = mulberry32((Math.imul(seed, 2654435761) ^ 0x5bd1e995) >>> 0); // own stream: the main rng sequence is unchanged
  S.starter = starter;
  const plan = starter ? PLANS[map.id].slice(0, starter) : PLANS[map.id];
  const seasons = [];
  for (let s = 1; s <= nSeasons; s++) {
    S.season = s; S.seasonNet = 0; resetSnow(S); S.wx = 'cloudy'; S.k = 1.0; S.price = null;
    const moneyStart = S.money, builtBefore = S.built.length, spendBefore = S.buildSpend || 0;
    buyPhase(S, plan);
    // season-2 loan: take the largest standard loan allowed when the next planned item is out of reach
    if (s === 2 && S.loans.length === 0) {
      const next = plan.find((it, i) => !S.bought.has(i) && itemStars(it) <= S.stars);
      if (next) {
        const need = itemCost(map, next);
        const room = maxDebt(S) - debt(S);
        const ok = B.LOANS.AMOUNTS.filter((a) => a <= room && a <= need * 1.1 + 1).pop();
        if (ok) { const rem = ok * (1 + B.LOANS.FLAT_INTEREST); S.money += ok; S.loans.push({ remaining: rem, daily: rem / B.LOANS.DURATION_DAYS, days: B.LOANS.DURATION_DAYS }); S.loanTaken = ok; buyPhase(S, plan); }
      }
    }
    const st = { days: 0, visitors: 0, mood: 0, moodDays: 0, ticket: 0, food: 0, rental: 0, school: 0, lodging: 0, guestRev: 0, rev: 0, rev4: 0, guest4: 0, upLift: 0, upB: 0, groom: 0, interest: 0, loan: 0, ridesPV: 0, wait: 0, rho: 0, rhoPeak: 0, waitPeak: 0, guests: 0, price: 0, pref: 0, maxDay: 0, minMoney: Infinity, closedAll: 0, closedPart: 0, poor: 0, smNights: 0, low: 0, high: 0, lowEnd: 0, highEnd: 0 };
    if (VERBOSE) console.log(`${map.id} season ${s}`);
    for (let day = 1; day <= B.TIME.SEASON_WEEKS; day++) {
      S.day = day; simDay(S, plan, st);
      if (day % 3 === 0 || day === B.TIME.SEASON_WEEKS) buyPhase(S, plan);
      if (S.sinks) { const nx = plan.find((it, i) => !S.bought.has(i) && itemStars(it) <= S.stars); sinkPhase(S, nx ? itemCost(map, nx) : 0); }
    }
    seasons.push({ s, moneyStart, moneyEnd: S.money, st, rep: S.rep, stars: S.stars, built: S.built.slice(builtBefore), invest: (S.buildSpend || 0) - spendBefore, net: S.seasonNet, loans: S.loans.length, loanTaken: S.loanTaken, snapshot: { lifts: S.lifts.slice(), blds: { ...S.blds }, pistes: S.pistes.length, km: connected(S).reduce((a, b) => a + b, 0) / 1000 } });
  }
  return { seasons, S };
}

// ---------------------------------------------------------------- reporting
const fmt = (n) => (Math.abs(n) >= 1000 ? (n / 1000).toFixed(1) + 'k' : n.toFixed(0));
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;

function summarize(map) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(runMap(map, 1000 + i * 77));
  const first = runs[0];
  console.log(`\n=== ${map.id} (start ${fmt(map.startMoney)}, market ${map.market}) — mean of ${RUNS} runs ===`);
  console.log('season | money start -> end |  vis/day (max) | ticket/pref | revenue/day (tkt food rent schl lodg) | costs/day (lift bld groom int) | opNet | mood | rep | ★ | invest | min€ | lodging%');
  for (let s = 0; s < SEASONS; s++) {
    const ss = runs.map((r) => r.seasons[s]);
    const m = (f) => avg(ss.map(f));
    const d = (f) => m((x) => f(x) / x.st.days);
    const rev = d((x) => x.st.ticket + x.st.food + x.st.rental + x.st.school + x.st.lodging);
    const cost = d((x) => x.st.upLift + x.st.upB + x.st.groom + x.st.interest);
    console.log(
      `S${s + 1}     | ${fmt(m((x) => x.moneyStart)).padStart(7)} -> ${fmt(m((x) => x.moneyEnd)).padStart(7)} | ${d((x) => x.st.visitors).toFixed(0).padStart(5)} (${m((x) => x.st.maxDay).toFixed(0).padStart(4)}) | ${d((x) => x.st.price).toFixed(0)}/${d((x) => x.st.pref).toFixed(0)} | ` +
      `${fmt(rev).padStart(6)} (${fmt(d((x) => x.st.ticket))} ${fmt(d((x) => x.st.food))} ${fmt(d((x) => x.st.rental))} ${fmt(d((x) => x.st.school))} ${fmt(d((x) => x.st.lodging))}) | ` +
      `${fmt(cost).padStart(5)} (${fmt(d((x) => x.st.upLift))} ${fmt(d((x) => x.st.upB))} ${fmt(d((x) => x.st.groom))} ${fmt(d((x) => x.st.interest))}) | ` +
      `${fmt(m((x) => x.net)).padStart(6)} | ${m((x) => x.st.mood / Math.max(1, x.st.moodDays)).toFixed(0)} | ${m((x) => x.rep).toFixed(0)} | ${m((x) => x.stars).toFixed(1)} | ${fmt(m((x) => x.invest)).padStart(6)} | ${fmt(m((x) => x.st.minMoney))} | ${(100 * m((x) => x.st.guestRev / Math.max(1, x.st.rev))).toFixed(0)}%`);
  }
  const al = snowAlt(map);
  console.log(`snow (piste bottoms ~${al.low} m / tops ~${al.high} m; days per season, mean of runs): season | mean bottom/top cm | end bottom/top | all closed | some closed | poor bottoms | snowmaking nights`);
  for (let s = 0; s < SEASONS; s++) {
    const ss = runs.map((r) => r.seasons[s]); const m = (f) => avg(ss.map(f));
    console.log(`  S${s + 1} | ${m((x) => x.st.low / x.st.days).toFixed(0).padStart(3)}/${m((x) => x.st.high / x.st.days).toFixed(0).padStart(3)} | ${m((x) => x.st.lowEnd).toFixed(0).padStart(3)}/${m((x) => x.st.highEnd).toFixed(0).padStart(3)} | ${m((x) => x.st.closedAll).toFixed(1)} | ${m((x) => x.st.closedPart).toFixed(1)} | ${m((x) => x.st.poor).toFixed(1)} | ${m((x) => x.st.smNights).toFixed(1)}`);
  }
  // lift model (LIFT_MODEL §5 step 8): queue + morning rush on the arteries, reported only (weight 0 in the mood)
  console.log('lift lines (mean of runs): season | wait s-sim (≈ min) | rho | morning rush rhoPeak | waitPeak s-sim (≈ min)');
  for (let s = 0; s < SEASONS; s++) {
    const ss = runs.map((r) => r.seasons[s]); const m = (f) => avg(ss.map(f));
    const w = m((x) => x.st.wait / x.st.days), wp = m((x) => x.st.waitPeak / x.st.days);
    console.log(`  S${s + 1} | ${w.toFixed(0).padStart(3)} (≈ ${B.waitMinutes(w)}) | ${m((x) => x.st.rho / x.st.days).toFixed(2)} | ${m((x) => x.st.rhoPeak / x.st.days).toFixed(2)} | ${wp.toFixed(0).padStart(3)} (≈ ${B.waitMinutes(wp)})`);
  }
  console.log('built by season (run 1):');
  first.seasons.forEach((x) => console.log(`  S${x.s}: ${x.built.join(', ') || '-'}${x.loanTaken ? `   [loan ${fmt(x.loanTaken)}]` : ''}`));
  return runs;
}

function paybackTable(map, runs) {
  // reference usage: last-but-two season of run 1 (or the last), per-visitor revenue
  const ref = runs[0].seasons[Math.min(2, SEASONS - 1)];
  const st = ref.st;
  const visDay = st.visitors / st.days;
  const ticket = st.ticket / Math.max(1, st.visitors);
  const extrasPerVisitor = (st.food + st.rental + st.school) / Math.max(1, st.visitors);
  const revPerVisitor = ticket + extrasPerVisitor;
  const planGain = travelGain((PLANS[map.id] || []).filter((it) => it.k === 'lift'));
  const typicalLen = { carpet: 80, tbar: 0.35 * map.terrain.relief * 2.2, chair2: 0.35 * map.terrain.relief * 2.6, chair4: 0.35 * map.terrain.relief * 2.8, chair6: 0.35 * map.terrain.relief * 3.1, gondola: 0.35 * map.terrain.relief * 3.6 };
  console.log(`\n--- payback @ ${map.id} (usage of season ${ref.s}: ${visDay.toFixed(0)} visitors/week, ${ticket.toFixed(0)} € ticket + ${extrasPerVisitor.toFixed(0)} € extras per visitor, x WEEK_MONEY) ---`);
  console.log('type'.padEnd(18) + 'cost'.padStart(9) + '  net/week'.padStart(10) + '  payback(weeks)'.padStart(15) + '  (seasons)');
  const row = (name, cost, net) => console.log(name.padEnd(18) + fmt(cost).padStart(9) + fmt(net).padStart(10) + (net > 0 ? (cost / net).toFixed(0) : 'never').padStart(15) + (net > 0 ? ('  ' + (cost / net / B.TIME.SEASON_WEEKS).toFixed(1)) : ''));
  for (const t of B.LIFT_ORDER) {
    const len = Math.max(B.LIFTS[t].minLen, Math.min(B.LIFTS[t].maxLen, typicalLen[t]));
    const cost = liftCost(map, t, len);
    // marginal: carries 70 % of its capacity worth of visitors, bottleneck assumed
    const carried = (liftRides(t) * paceOf(map) * 0.7) / (RIDES * planGain * Math.pow(paceOf(map), PACE_LAPS_EXP));
    row(`${t} ${len.toFixed(0)}m`, cost, carried * revPerVisitor - liftUp({ type: t, len }));
  }
  const N = visDay;
  const eat = (t) => N * (t === 'cafe' ? EAT_CAFE_ALONE : EAT_RESTAURANT) * B.BUILDINGS[t].price;
  row('cafe', B.BUILDINGS.cafe.cost, eat('cafe') - B.BUILDINGS.cafe.upkeep);
  row('restaurant', B.BUILDINGS.restaurant.cost, eat('restaurant') - B.BUILDINGS.restaurant.upkeep);
  row('summitRestaurant', B.BUILDINGS.summitRestaurant.cost, N * EAT_RESTAURANT * B.BUILDINGS.summitRestaurant.price - B.BUILDINGS.summitRestaurant.upkeep);
  row('rental', B.BUILDINGS.rental.cost, N * SHARE_GEAR * B.BUILDINGS.rental.price - B.BUILDINGS.rental.upkeep);
  row('school', B.BUILDINGS.school.cost, N * B.LEVEL_MIX[0] * B.SKIER.TAKES_LESSON * B.BUILDINGS.school.price - B.BUILDINGS.school.upkeep);
  // lodging is built by investors: free, no upkeep. Per building: tourist tax + the guests' own tickets/extras.
  const occ = 0.45; // measured average occupancy (attract ~0.5)
  const tax = B.LODGING.TOURIST_TAX * (1 + B.LODGING.TAX_PER_STAR * Math.max(1, ref.stars));
  for (const t of B.LODGING_ORDER) {
    const b = B.BUILDINGS[t];
    const guests = b.beds * occ;
    row(t + ' (investor)', 0, guests * (tax + revPerVisitor * 0.5));
    // partnership: the share alone pays the resort's part back (target 1-3 seasons)
    row(t + ' (partner share)', B.INVESTORS.PARTNER_COST[t], guests * B.INVESTORS.PARTNER_PER_GUEST * B.TIME.WEEK_MONEY);
  }
}

function targetsCheck(allRuns) {
  const ok = (c) => (c ? 'PASS' : 'FAIL');
  const pb = MAPS.find((m) => m.id === 'petitbois'), vm = MAPS.find((m) => m.id === 'valmeleze');
  console.log('\n=== GDD target check ===');
  if (pb && (!ONLY || ONLY === 'petitbois')) {
    const st = []; for (let i = 0; i < RUNS; i++) st.push(runMap(pb, 500 + i, 4, 1).seasons[0]);
    const vis = avg(st.map((x) => x.st.visitors / x.st.days)), inv = avg(st.map((x) => x.invest)), net = avg(st.map((x) => x.net));
    console.log(`${ok(inv >= 60e3 && inv <= 100e3)} Petit Bois S1 invested ~80k: ${fmt(inv)}`);
    console.log(`${ok(vis >= 90 && vis <= 170)} Petit Bois S1 visitors/week 90-170: ${vis.toFixed(0)}`);
    console.log(`${ok(net >= 35e3 && net <= 90e3)} Petit Bois S1 season profit 40-80k (starter build only): ${fmt(net)}`);
    const full = allRuns.petitbois;
    if (full) {
      const reach2 = full.filter((r) => r.seasons[1].stars >= 2).length / full.length;
      console.log(`${ok(reach2 >= 0.75)} Petit Bois ★2 reached by end of season 2 in ${(reach2 * 100).toFixed(0)}% of runs`);
    }
  }
  // Lift rides per skier and per day (the "ski day" time model, docs/GDD.md): what a skier rides when the lifts are free
  // (measured in the real game, RIDES_SEEN) x the share of the wanted rides that the scripted player's lifts serve.
  for (const map of MAPS) {
    const rs = allRuns[map.id], seen = RIDES_SEEN[map.id];
    if (!rs || !seen) continue;
    const wanted = RIDES * Math.pow(paceOf(map), PACE_LAPS_EXP);
    // seasons 3-5: in seasons 1-2 the scripted player of the big maps runs saturated lifts on purpose (it saves for the
    // next one), which the bot of the real game does not (4.3-5.3 rides there from season 1)
    const per = [2, 3, 4].map((i) => avg(rs.map((r) => (r.seasons[i].st.ridesPV / Math.max(1, r.seasons[i].st.visitors) / wanted) * seen)));
    const lo = Math.min(...per), hi = Math.max(...per);
    console.log(`${ok(lo >= 3.4 && hi <= 6.5)} ${map.id}: lift rides per skier and per day, seasons 3-5, about 4-6: ${per.map((x) => x.toFixed(1)).join(' / ')}`);
  }
  if (allRuns.valmeleze) {
    const rs = allRuns.valmeleze;
    const m = (f) => avg(rs.flatMap((r) => [2, 3].map((i) => f(r.seasons[i]))));
    const vis = m((x) => x.st.visitors / x.st.days), rev = m((x) => (x.st.ticket + x.st.food + x.st.rental + x.st.school + x.st.lodging) / x.st.days), cost = m((x) => (x.st.upLift + x.st.upB + x.st.groom + x.st.interest) / x.st.days);
    console.log(`${ok(vis >= 600 && vis <= 900)} Val Meleze S3-4 visitors/week ~750: ${vis.toFixed(0)}`);
    console.log(`${ok(rev >= 40e3 && rev <= 62e3)} Val Meleze S3-4 revenue/week ~50k: ${fmt(rev)}`);
    console.log(`${ok(cost >= 10.5e3 && cost <= 19.5e3)} Val Meleze S3-4 costs/week ~15k: ${fmt(cost)}`);
  }
  // big maps (Dec. 2026, map pace): the scripted player climbs the stars at the pace of Val Meleze (which has ★2 in
  // season 1-2 and ★3 by season 4) and keeps something to buy: no season without an investment up to season 5.
  // Before: Les Trois Hameaux ★1.0 for 6 seasons and nothing bought from season 4 on, 5.9 M in the bank.
  for (const id of ['aiguille', 'troishameaux']) {
    const rs = allRuns[id];
    if (!rs || SEASONS < 5) continue;
    const share = (si, n) => rs.filter((r) => r.seasons[si].stars >= n).length / rs.length;
    console.log(`${ok(share(1, 2) >= 0.75)} ${id}: ★2 reached by end of season 2 in ${(share(1, 2) * 100).toFixed(0)}% of runs`);
    console.log(`${ok(share(3, 3) >= 0.75)} ${id}: ★3 reached by end of season 4 in ${(share(3, 3) * 100).toFixed(0)}% of runs`);
    const dead = Math.max(...[0, 1, 2, 3, 4].map((si) => rs.filter((r) => !(r.seasons[si].invest > 0)).length / rs.length));
    console.log(`${ok(dead <= 0.2)} ${id}: something bought every season up to season 5 (worst season: ${(dead * 100).toFixed(0)}% of runs bought nothing)`);
    const vm = allRuns.valmeleze;
    if (vm) {
      const m3 = avg(rs.map((r) => r.seasons[2].stars)), v3 = avg(vm.map((r) => r.seasons[2].stars));
      console.log(`${ok(m3 <= v3 + 0.5)} ${id}: not faster than Val Meleze (★ after season 3: ${m3.toFixed(1)} vs ${v3.toFixed(1)})`);
    }
  }
  for (const id in allRuns) {
    const rs = allRuns[id];
    let r4 = 0, g4 = 0;
    for (const r of rs) for (const x of r.seasons) { r4 += x.st.rev4; g4 += x.st.guest4; }
    if (r4 > 0) console.log(`${ok(g4 / r4 <= 0.25)} ${id}: lodging-related income (tax + guests' tickets/extras) at ★4+ = ${(100 * g4 / r4).toFixed(0)}% of revenue (target <= 25%)`);
    const last = rs.map((r) => r.seasons[r.seasons.length - 1]);
    const stars = avg(last.map((x) => x.stars));
    const minAll = Math.min(...rs.map((r) => Math.min(...r.seasons.map((x) => x.st.minMoney))));
    console.log(`${ok(stars < 5)} ${id}: still a big goal at the end (★ ${stars.toFixed(1)}/5 after ${SEASONS} seasons)`);
    console.log(`${ok(minAll > -1)} ${id}: cash never negative for the scripted player (min ${fmt(minAll)})`);
  }
}

// ---------------------------------------------------------------- F4 events report (--events)
function eventsReport() {
  const nS = argv.includes('--seasons') ? SEASONS : 3;
  const modes = EV_MODE === 'compare' ? ['none', 'engaged', 'ignore'] : ['none', EV_MODE];
  console.log(`Peakside — daily events (F4) check: ${RUNS} runs/map, ${nS} seasons, modes ${modes.join(' / ')}`);
  for (const map of MAPS) {
    if (ONLY && map.id !== ONLY) continue;
    if (!PLANS[map.id]) { console.log(`\n(${map.id}: no scripted build plan, not simulated)`); continue; }
    console.log(`\n=== ${map.id} ===`);
    console.log('mode     | season net (S1 S2 S3...)              | money end | rep | ★   | event days');
    const per = {};
    for (const mode of modes) {
      CUR_EV_MODE = mode;
      const runs = [];
      for (let i = 0; i < RUNS; i++) runs.push(runMap(map, 1000 + i * 77, 0, nS));
      CUR_EV_MODE = null;
      const nets = []; for (let s = 0; s < nS; s++) nets.push(fmt(avg(runs.map((r) => r.seasons[s].net))).padStart(7));
      const last = runs.map((r) => r.seasons[nS - 1]);
      const evd = avg(runs.map((r) => r.S.evDays)) / (nS * B.TIME.SEASON_WEEKS);
      console.log(`${mode.padEnd(8)} | ${nets.join(' ')} | ${fmt(avg(runs.map((r) => r.S.money))).padStart(9)} | ${avg(last.map((x) => x.rep)).toFixed(0).padStart(3)} | ${avg(last.map((x) => x.stars)).toFixed(1)} | ${(evd * 100).toFixed(0)} %`);
      per[mode] = runs;
    }
    for (const mode of modes) {
      if (mode === 'none') continue;
      const agg = {};
      for (const r of per[mode]) for (const id in r.S.evStats) {
        const a = agg[id] || (agg[id] = { n: 0, imp: 0, min: 1e9, max: -1e9, rep: 0 }), e = r.S.evStats[id];
        a.n += e.n; a.imp += e.imp; a.min = Math.min(a.min, e.min); a.max = Math.max(a.max, e.max); a.rep += e.rep;
      }
      console.log(`  ${mode}: impact on the day's revenue (incl. event costs/rewards) — mean [min..max], reputation per event`);
      for (const id of Object.keys(EVT.TYPES)) {
        const a = agg[id];
        if (!a) { console.log(`    ${id.padEnd(13)} never`); continue; }
        const pc = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`;
        console.log(`    ${id.padEnd(13)} n=${String(a.n).padStart(3)}  ${pc(a.imp / a.n).padStart(5)} [${pc(a.min)}..${pc(a.max)}]  rep ${(a.rep / a.n >= 0 ? '+' : '') + (a.rep / a.n).toFixed(1)}`);
      }
    }
  }
}

// ---------------------------------------------------------------- --pace: dead time for an eager player
// How long does a player who buys the next plan item as soon as the cash allows (a 2-week reserve) wait with nothing
// affordable to build? Weekly buys (not every 3 weeks), the tutorial missions' rewards (approximated from the plan:
// first lift, food, rental, blue, school, chair, visitors, profitable season, ★2) and a loan in season 2 like the
// scripted player. A "stall" = consecutive weeks where the next unlocked item is out of reach. Waiting for a star
// (item locked) is reported apart: it has a goal on screen. Real time: one week = TIME.DAY_SECONDS at x1.
// Per season (mean of runs): purchases, weeks waiting for cash / for a star, mean weekly operating result, cost of the
// item waited for in weeks of that result, lowest / highest cash. What-ifs (analysis only, nothing in the game):
//   --borrow        the player also takes the bank's loan whenever the next item is out of reach (the game offers it in
//                   the "not enough money" toast), if the weekly repayment stays <= half the recent weekly result
//   --instal W      lifts over 50 k are paid 25 % at once and the rest over W weeks without interest
//   --set ...       any balance number (e.g. --set LIFTS.chair2.cost=22000 --set DEMAND.VISITOR_FLOOR=0.1)
const PACE = flag('pace');
function paceRun(map, seed, nSeasons, sinks = !flag('no-sinks')) {
  const rng = mulberry32(seed);
  simClimate(map);
  const S = newGame(map, rng);
  S.sinks = sinks;
  S.evRng = mulberry32((Math.imul(seed, 2654435761) ^ 0x5bd1e995) >>> 0);
  const plan = PLANS[map.id];
  const done = new Set(), log = [];
  const BORROW = flag('borrow'), INSTAL = +opt('instal', 0);
  const opHist = [];
  const reward = (id) => { if (done.has(id)) return 0; done.add(id); const m = B.MISSIONS.find((x) => x.id === id); const r = Math.round((m ? m.reward : 0) * (map.rewardScale || 1)); S.money += r; return r; };
  const missions = (vis) => {
    let r = 0;
    if (S.lifts.length) r += reward('firstLift') + reward('firstPiste') + (vis > 0 ? reward('firstSkiers') : 0);
    if ((S.blds.restaurant || 0) + (S.blds.cafe || 0)) r += reward('firstFood');
    if (S.blds.rental) r += reward('rental');
    const c = connected(S);
    if (c[1] > 0) r += reward('bluePiste');
    if (c[0] > 0 && c[1] > 0 && c[2] > 0) r += reward('threeColors');
    if (S.blds.school) r += reward('school');
    if (S.lifts.some((l) => l.type !== 'carpet' && l.type !== 'tbar')) r += reward('chairlift');
    if (vis >= map.missionVisitors[0]) r += reward('visitors1');
    if (vis >= map.missionVisitors[1]) r += reward('visitors2');
    if (S.stars >= 2) r += reward('stars2');
    if (S.stars >= 3) r += reward('stars3');
    return r;
  };
  const buy = (wk) => {
    // a real player does not save for the big lift while a cheaper planned item is affordable: look up to 3 open
    // items ahead and take any that fits (plan order otherwise)
    const got = [];
    let seen = 0;
    for (let i = 0; i < plan.length && seen < 3; i++) {
      if (S.bought.has(i)) continue;
      const it = plan[i];
      if (itemStars(it) > S.stars) continue;
      seen++;
      const cost = itemCost(map, it);
      const inst = INSTAL > 0 && it.k === 'lift' && cost > 50000;
      const upfront = inst ? 0.25 * cost : cost;
      if (S.money - upfront < 2 * dailyFixed(S)) {
        // --borrow: the smallest bank loan that covers the gap, if the ceiling and the weekly result allow it
        const recent = opHist.length ? opHist.slice(-3).reduce((a, b) => a + b, 0) / Math.min(3, opHist.length) : 0;
        const gap = upfront + 2 * dailyFixed(S) - S.money;
        const amt = BORROW ? B.LOANS.AMOUNTS.find((a) => a >= gap) : 0;
        if (!amt || debt(S) + amt > maxDebt(S) + 0.5 || amt * (1 + B.LOANS.FLAT_INTEREST) / B.LOANS.DURATION_DAYS > 0.5 * recent) continue;
        const rem = amt * (1 + B.LOANS.FLAT_INTEREST); S.money += amt; S.loans.push({ remaining: rem, daily: rem / B.LOANS.DURATION_DAYS, days: B.LOANS.DURATION_DAYS });
        got.push('loan ' + fmt(amt));
      }
      seen--;
      S.money -= upfront; S.bought.add(i); got.push(itemName(it) + (inst ? ' (instal.)' : ''));
      if (inst) S.loans.push({ free: true, remaining: cost - upfront, daily: (cost - upfront) / INSTAL, days: INSTAL });
      if (it.k === 'lift') { S.lifts.push({ type: it.type, len: it.len, access: !!it.access }); for (const [d, len] of it.pistes) S.pistes.push({ d, len }); }
      else if (it.k === 'bld') addBld(S, it.type);
      else if (it.k === 'land') S.land = (S.land || 0) + it.n;
      else S.snowLen += it.len;
    }
    return got;
  };
  const nextOpen = () => { for (let i = 0; i < plan.length; i++) if (!S.bought.has(i) && itemStars(plan[i]) <= S.stars) return plan[i]; return null; };
  const nextAny = () => { for (let i = 0; i < plan.length; i++) if (!S.bought.has(i)) return plan[i]; return null; };
  let wk = 0;
  for (let s = 1; s <= nSeasons; s++) {
    S.season = s; S.seasonNet = 0; resetSnow(S); S.wx = 'cloudy'; S.k = 1.0; S.price = null;
    const st = { days: 0, visitors: 0, mood: 0, moodDays: 0, ticket: 0, food: 0, rental: 0, school: 0, lodging: 0, guestRev: 0, rev: 0, rev4: 0, guest4: 0, upLift: 0, upB: 0, groom: 0, interest: 0, loan: 0, ridesPV: 0, wait: 0, rho: 0, rhoPeak: 0, waitPeak: 0, guests: 0, price: 0, pref: 0, maxDay: 0, minMoney: Infinity, closedAll: 0, closedPart: 0, poor: 0, smNights: 0, low: 0, high: 0, lowEnd: 0, highEnd: 0 };
    const got0 = buy(wk);
    missions(0); got0.push(...buy(wk));
    if (s === 2 && S.loans.length === 0) {
      const next = nextOpen();
      if (next) {
        const need = itemCost(map, next), room = maxDebt(S) - debt(S);
        const ok = B.LOANS.AMOUNTS.filter((a) => a <= room && a <= need * 1.1 + 1).pop();
        if (ok && S.money < need) { const rem = ok * (1 + B.LOANS.FLAT_INTEREST); S.money += ok; S.loans.push({ remaining: rem, daily: rem / B.LOANS.DURATION_DAYS, days: B.LOANS.DURATION_DAYS }); got0.push('loan ' + fmt(ok)); got0.push(...buy(wk)); }
      }
    }
    if (got0.length) log.push({ wk, s, d: 0, got: got0, money: S.money });
    for (let day = 1; day <= B.TIME.SEASON_WEEKS; day++) {
      S.day = day; wk++;
      const v0 = st.visitors, n0 = S.seasonNet; simDay(S, plan, st);
      const op = S.seasonNet - n0; opHist.push(op);
      const vis = st.visitors - v0;
      const rw = missions(vis);
      if (day === B.TIME.SEASON_WEEKS && S.seasonNet > 0) reward('profitableSeason');
      const got = buy(wk);
      // the next planned item waits for a star: a player with cash adds lifts / km (the stars need km too)
      if (!got.length && !nextOpen() && nextAny()) { const n0 = S.built.length; if (extraLift(S)) got.push(...S.built.slice(n0)); }
      const nx = nextOpen(), na = nextAny();
      // mid-price sinks (upgrade, campaign) while saving for the next item: decisions, not purchases of the plan
      const sinks = got.length ? [] : sinkPhase(S, nx ? itemCost(map, nx) : 0);
      log.push({ wk, s, d: day, got, sinks, money: S.money, vis, rw, op, waitCost: !got.length && nx ? itemCost(map, nx) : 0, waitFor: !got.length && nx ? itemName(nx) + ' ' + fmt(itemCost(map, nx)) : null, locked: !got.length && !nx && na ? itemName(na) + ' ★' + itemStars(na) : null, stars: S.stars, debt: debt(S) });
    }
  }
  log.S = S;
  return log;
}
/** decision density: per season, weeks with neither a purchase of the plan nor a sink (mean of the runs) */
function idleWeeks(logs, ss) {
  return avg(logs.map((lg) => lg.filter((e) => e.s === ss && e.d > 0 && !e.got.some((x) => !x.startsWith('loan')) && !(e.sinks && e.sinks.length)).length));
}
/** GDD target: decision density on the small maps (an idle week = nothing bought, no campaign, no upgrade) */
function densityCheck() {
  const ok = (c) => (c ? 'PASS' : 'FAIL');
  for (const id of ['petitbois', 'valmeleze']) {
    if (ONLY && ONLY !== id) continue;
    const map = MAPS.find((m) => m.id === id);
    if (!map) continue;
    const logs = [], base = [];
    for (let r = 0; r < 5; r++) { logs.push(paceRun(map, 1000 + r * 7919, 2, true)); base.push(paceRun(map, 1000 + r * 7919, 2, false)); }
    const i1 = idleWeeks(logs, 1), i2 = idleWeeks(logs, 2), m = (i1 + i2) / 2, m0 = (idleWeeks(base, 1) + idleWeeks(base, 2)) / 2;
    // a week where the lifts are saturated (rho > 1) has no sensible campaign: the decision there is a lift
    console.log(`${ok(m <= 13 && m <= 0.75 * m0)} ${id}: idle weeks per season (eager player, S1-S2) <= 13/20 and >= 25 % fewer than without the sinks: ${m.toFixed(1)} (S1 ${i1.toFixed(1)}, S2 ${i2.toFixed(1)}) vs ${m0.toFixed(1)}`);
    let cost = 0, rev = 0;
    for (const lg of logs) { cost += lg.S.mkStats.cost; rev += lg.S.mkStats.rev; }
    console.log(`${ok(cost === 0 || (rev / cost >= 0.8 && rev / cost <= 1.8))} ${id}: marketing returns 0.8-1.8x its cost (no money printer): ${cost ? (rev / cost).toFixed(2) : '-'}x on ${fmt(cost / logs.length)} per player`);
  }
}
function paceReport() {
  const nS = +opt('seasons', 2), runs = +opt('runs', 5), WEEK_MIN = B.TIME.DAY_SECONDS / 60;
  console.log(`Peakside pace — eager player (buys weekly, 2-week reserve, mission rewards). 1 week = ${WEEK_MIN} min at x1, ${WEEK_MIN / 4} min at x4.`);
  for (const map of MAPS) {
    if (ONLY && map.id !== ONLY) continue;
    if (!PLANS[map.id]) continue;
    const stalls = [], firstHour = [], lockedW = [], gaps = [], allLogs = [];
    let sample = null;
    for (let r = 0; r < runs; r++) {
      const log = paceRun(map, 1000 + r * 7919, nS);
      allLogs.push(log);
      if (!sample) sample = log;
      let cur = 0, longest = 0, cash1h = 0, lk = 0;
      for (const e of log) {
        if (e.waitFor) { cur++; longest = Math.max(longest, cur); if (e.wk * WEEK_MIN <= 60) cash1h++; } else cur = 0;
        if (e.locked) lk++;
      }
      stalls.push(longest); firstHour.push(cash1h); lockedW.push(lk);
      // longest run of weeks without any purchase, per season (a purchase at week 0 of a season counts)
      const g = [];
      for (let ss = 1; ss <= nS; ss++) { let run = 0, mx = 0; for (const e of log) { if (e.s !== ss) continue; if (e.got.length) run = 0; else { run++; mx = Math.max(mx, run); } } g.push(mx); }
      gaps.push(g);
    }
    console.log(`\n=== ${map.id} (start ${fmt(map.startMoney)}) ===`);
    console.log(`longest stretch with nothing affordable: ${stalls.map((w) => w + ' wk').join(', ')}  (= up to ${Math.max(...stalls) * WEEK_MIN} min at x1, ${Math.max(...stalls) * WEEK_MIN / 4} min at x4)`);
    console.log(`longest run of weeks without a purchase, per season (S1/S2/...): ${gaps.map((g) => g.join('/')).join(', ')}`);
    console.log(`weeks waiting for cash within the first hour at x1 (15 weeks): ${firstHour.join(', ')}; weeks waiting for a star: ${lockedW.join(', ')}`);
    console.log('  season | buys | sinks | idle wk | wk waiting cash | wk waiting ★ | op. result/wk | item waited for = weeks of result | cash min / max | debt end');
    for (let ss = 1; ss <= nS; ss++) {
      const per = allLogs.map((lg) => lg.filter((e) => e.s === ss && e.d > 0));
      const mean = (f) => avg(per.map(f));
      const buys = mean((es) => es.filter((e) => e.got.some((x) => !x.startsWith('loan'))).length);
      const sk = mean((es) => es.filter((e) => e.sinks && e.sinks.length).length), idle = idleWeeks(allLogs, ss);
      const wc = mean((es) => es.filter((e) => e.waitFor).length), wl = mean((es) => es.filter((e) => e.locked).length);
      const op = mean((es) => avg(es.map((e) => e.op)));
      const ratio = mean((es) => { const w = es.filter((e) => e.waitFor); return w.length ? avg(w.map((e) => e.waitCost / Math.max(1000, op))) : 0; });
      console.log(`  S${ss}     | ${buys.toFixed(1).padStart(4)} | ${sk.toFixed(1).padStart(5)} | ${idle.toFixed(1).padStart(7)} | ${wc.toFixed(1).padStart(15)} | ${wl.toFixed(1).padStart(12)} | ${fmt(op).padStart(13)} | ${ratio ? ratio.toFixed(1) : '-'} | ${fmt(mean((es) => Math.min(...es.map((e) => e.money))))} / ${fmt(mean((es) => Math.max(...es.map((e) => e.money))))} | ${fmt(mean((es) => es[es.length - 1].debt))}`);
    }
    {
      // sinks of the eager player: campaigns (cost, revenue they brought) by kind, upgrades bought
      let cost = 0, rev = 0, n = 0, up = 0;
      const kinds = {};
      for (const lg of allLogs) {
        const ms = lg.S.mkStats; cost += ms.cost; rev += ms.rev; n += ms.n; up += lg.S.upgSpend;
        for (const k in ms.byKind) { const a = kinds[k] || (kinds[k] = { n: 0, cost: 0, rev: 0 }); a.n += ms.byKind[k].n; a.cost += ms.byKind[k].cost; a.rev += ms.byKind[k].rev; }
        for (const c of lg.S.mk.active) kinds[c.kind].rev += c.rev;   // still running at the end
      }
      const R = allLogs.length;
      if (n || up) {
        console.log(`  sinks per player over ${nS} seasons: ${(n / R).toFixed(1)} campaigns, ${fmt(cost / R)} -> ${fmt(rev / R)} revenue (${cost ? (rev / cost).toFixed(2) : '-'}x); upgrades ${fmt(up / R)}`);
        console.log('    ' + Object.keys(kinds).map((k) => `${k} ${(kinds[k].n / R).toFixed(1)}x ${kinds[k].cost ? (kinds[k].rev / kinds[k].cost).toFixed(2) : '-'}x`).join(' · '));
      }
    }
    if (VERBOSE || ONLY) for (const e of sample) {
      const sk = e.sinks && e.sinks.length ? e.sinks.join(', ').replace(/~/g, '') : '';
      const what = e.got.length ? 'BUY ' + e.got.join(', ') : sk ? '  + ' + sk + (e.waitFor ? '   (saving for ' + e.waitFor + ')' : '') : e.waitFor ? '  … waiting for ' + e.waitFor : e.locked ? '  … next is locked: ' + e.locked : '  (plan done)';
      console.log(`  S${e.s} w${String(e.d).padStart(2)} t=${String(Math.round(e.wk * WEEK_MIN)).padStart(3)}min  cash ${fmt(e.money).padStart(7)}  vis ${String(e.vis ?? '-').padStart(4)}${e.rw ? '  +mission ' + fmt(e.rw) : ''}  ${what}`);
    }
  }
}

if (PACE) paceReport();
else if (EV_MODE) eventsReport();
else {
  console.log('Peakside balance simulation — aggregate model, scripted player');
  console.log(`SANDBOX start ${fmt(B.LIFTS ? 5e6 : 0)} (not simulated). ${RUNS} runs/map, ${SEASONS} seasons.`);
  const allRuns = {};
  for (const map of MAPS) {
    if (ONLY && map.id !== ONLY) continue;
    if (!PLANS[map.id]) { console.log(`
(${map.id}: no scripted build plan, not simulated)`); continue; }
    const runs = summarize(map);
    allRuns[map.id] = runs;
    paybackTable(map, runs);
  }
  targetsCheck(allRuns);
  densityCheck();
}
