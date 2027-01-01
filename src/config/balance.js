// Peakside — single source of truth for every gameplay number.
// Pure data: no imports, usable from the browser and from Node (tools/balance-sim.mjs).
// Units: distances in meters, time in SIM SECONDS at speed x1 unless stated, money in €.

export const TIME = {
  // One played round (the 07:30 -> 18:00 clock, then the night and its report) is ONE WEEK of the season: the day on
  // screen is the typical day of that week. state.time.day is the week number (1..SEASON_WEEKS; the field kept its old
  // name for the saves). Every "per day / per night / *_DAYS" amount in this file is per round = per week.
  DAY_SECONDS: 240,          // real seconds for one round at x1 (07:30 -> 18:00)
  DAY_START_MIN: 7 * 60 + 30, // clock minutes at day start
  DAY_END_MIN: 18 * 60,       // clock minutes at day end -> night
  LIFTS_OPEN_MIN: 8 * 60 + 30,
  LAST_RIDE_MIN: 16 * 60 + 30, // lifts stop boarding
  ARRIVAL_START_MIN: 8 * 60,
  ARRIVAL_END_MIN: 13 * 60,    // arrivals spread, ~70% before 11:00
  REPORT_SECONDS: 6,           // the week report card is up this long before the next week starts by itself (unless "pause at the report")
  NIGHT_SECONDS: 4,            // short night animation before the week report
  SPEEDS: [0, 1, 2, 4],        // pause, x1, x2, x4
  SEASON_WEEKS: 20,            // early December -> late April
  SEASON_START: { month: 11, day: 6 }, // week 1 starts on 6 December (month 0-based; labels only)
  // A week brings more than the one day on screen: the operating revenue of a round (tickets, food, rental, school,
  // tourist tax) is what the visitors spend on that day x WEEK_MONEY (economy.earn), and the running costs below
  // (upkeep, grooming, snowmaking, patrol) are given per week on the same scale. Construction prices do not change, so a
  // season of 20 weeks earns what the old 30-day season did.
  WEEK_MONEY: 1.5,
};
// game minutes per real second at x1 = (DAY_END_MIN - DAY_START_MIN) / DAY_SECONDS = 2.625

// Attendance along the season, one factor per week (mean ~1.2, as the old weekday x holiday calendar): quiet opening,
// Christmas / New Year rush, quiet January, February holidays (the French zones overlap: 4 busy weeks), a fine March,
// Easter holidays, last week. `periods` only name the holidays for the HUD and the report.
export const CALENDAR = {
  weekFactor: [
    0.85, 1.0, 1.65, 1.75, 0.95, 0.9, 0.9, 0.95, 1.05, // 6 Dec .. 6 Feb
    1.55, 1.85, 1.85, 1.55, 1.15, 1.05, 1.0, 0.95,     // 7 Feb .. 3 Apr
    1.25, 1.15, 0.75,                                  // 4 Apr .. 24 Apr
  ],
  periods: [
    { id: 'christmas', from: 3, to: 4 },
    { id: 'winterBreak', from: 10, to: 13 },
    { id: 'easter', from: 18, to: 19 },
    { id: 'lateSeason', from: 20, to: 20 },
  ],
  // Whole-season timeline of the HUD date chip (labels only, contiguous weeks 1..SEASON_WEEKS); `holiday` = busy period.
  phases: [
    { id: 'opening', from: 1, to: 2 },
    { id: 'christmas', from: 3, to: 4, holiday: true },
    { id: 'january', from: 5, to: 9 },
    { id: 'winterBreak', from: 10, to: 13, holiday: true },
    { id: 'march', from: 14, to: 17 },
    { id: 'easter', from: 18, to: 19, holiday: true },
    { id: 'lateSeason', from: 20, to: 20 },
  ],
};

export const LEVELS = ['beginner', 'intermediate', 'advanced', 'expert'];
export const LEVEL_MIX = [0.3, 0.4, 0.2, 0.1]; // share of visitors by level

// Piste difficulty = its hardest SUSTAINED passage ("the wall"), like real pistes: the steepest mean slope (rise/run)
// over WALL_LEN metres of centerline (the whole piste if shorter). Calibrated on the real pistes of Tignes (OSM, on the
// game's DEM terrain, docs/GDD.md "Piste colour"): the old rule (85th percentile of 10 m windows, black > 60 %)
// came out about one colour easier than the official one.
export const PISTE = {
  DIFFICULTY_THRESHOLDS: [0.25, 0.4, 0.5], // wall slope <=0.25 green, <=0.40 blue, <=0.50 red, else black
  WALL_LEN: 50,            // game m (75 m displayed) of the sustained window that decides the colour
  MAX_SLOPE: 1.0,          // > 100% is not buildable (shown red in preview)
  MIN_DESCENT: -0.03,      // a segment may climb at most 3% (skiers glide); steeper uphill = invalid
  WIDTH_MIN: 8, WIDTH_MAX: 36, WIDTH_DEFAULT: 16,
  LEVEL: [0.6, 0.5, 0.27, 0],       // ground levelled across the piste, per colour (share of the side slope removed; drawing only, src/entities/pisteGround.js)
  WIDTH_PRESETS: [10, 16, 24, 34],   // piste tool: narrow / normal / wide / boulevard (default = normal)
  MIN_LENGTH: 40,
  SNAP_RADIUS: 24,         // cursor magnet (lift ends / piste ends & lines / home). Keep < WALK_LINK_RADIUS: a snapped
                           // point is always connected; an unsnapped one still is within the walk circle.
  COST_BASE: 500,
  COST_PER_M2: 0.5,
  CLEAR_COST_PER_M2: 0.3,       // forest clearing, per m2 of closed forest felled: a tree costs this / the map's trees
                                 // per m2 of closed forest (src/world/trees.js costPerTree), so denser maps don't cost more
  SNOWMAKING_COST_PER_M: 40,     // one-time install
  GROOM_COST_PER_M2: 0.0225,     // per week, if grooming is enabled
  SNOWMAKING_RUN_COST_PER_M2: 0.018, // per week when it runs
  SNOWMAKING_CM_PER_NIGHT: 9,    // machine snow added per week (uniform layer: it lifts the piste BOTTOM first)
  SNOWMAKING_MAX_TEMP: -3,       // runs only when the night temperature at the piste bottom is <= this
  SNOWMAKING_TARGET_CM: 80,      // stops when the depth at the piste bottom reaches this
  PACKED_MELT_SAVE: 0.25,        // groomed (packed) piste snow melts this much slower than the snow around it
  MAX_EXTRA_CM: 150,             // cap of the resort-made layer (machine snow + packing) on a piste
  QUALITY_LOSS_PER_PASS: 0.00075, // scaled by 20 / width (was 0.002 with ~1.7 rides a day: same wear per skier-day)
  QUALITY_LOSS_UNGROOMED_NIGHT: 0.15, // per week
  FRESH_SNOW_RESET_CM: 10,       // >= this much fresh snow resets quality to 1
  CLOSE_BELOW_CM: 15,            // piste auto-closes
  POOR_BELOW_CM: 35,             // quality capped at 0.5
  // skier speed on piste (m/s) by level, x TRAVEL.SKI_SPEED_SCALE x the slope factor (src/sim/skiers.js _stepSki).
  // Levels are closer than they were (7 / 11 / 15 / 19 at scale 2): the experts already looked fast, the beginners crawled
  SKI_SPEED: [8, 10.5, 13, 14.5],
};

// ---- Piste crowding (Dec. 2026, docs/GDD.md "Crowded pistes"). The width of a piste is its capacity: every piste is
// cut in BIN-metre sections and the skiers on each section are counted every PERIOD (time-averaged, weighted by the
// people each agent stands for, SKIER.SIM_AGENTS: never by the skiers drawn, so it does not depend on the graphics
// quality). crowding = people x COMFORT_M2 / (section length x width): 1 = the section starts to feel busy. Over 1 the
// skiers slow down, enjoy the run less, choose another piste when they can and say "Crowded piste: <name>"; the
// injury risk already grows with the skiers per metre (PATROL.RISK_CROWD, now / width). Widening a piste (its info
// panel) or adding a parallel one is the fix.
// Calibration: a real blue run feels comfortable at ~1 skier per 100-200 m2. The game compresses the day (skiers ski
// ~5 x faster than they ride and wait, TRAVEL), so a full lift spreads its skiers ~2-3 x thinner on the snow than in
// reality: the threshold is set where a busy single 16 m piste under a chair4 / chair6 at peak goes over 1 (a chair4
// boards 5 skiers/s, ~40-50 m/s on a blue: ~150 game m2 per skier) and a resort whose lifts each feed 2+ pistes stays
// under it (tools/playtest metric `crowd`: share of the skiing time on a crowded section).
export const CROWD = {
  BIN: 40,                 // game m: length of a counted section
  PERIOD: 1,               // s-sim between two counts (the skiers' time on each section over the period)
  COMFORT_M2: 190,         // game m2 of piste per skier at which a section reads busy (crowding 1)
  FULL: 2.2,               // crowding at which every effect below is full (linear from 1)
  SLOW: 0.3,               // speed lost at full crowding
  MOOD: -1.6,              // mood per whole run at full crowding (scaled by the share of the run and the excess)
  COMPLAIN: 0.3,           // mean excess (0..1) over a run from which the skier complains (named piste)
  AVOID: 0.6,              // choice: weight of a piste x (1 - AVOID x its excess) (they go elsewhere when they can)
  BUSY: 0.75,              // info panel: crowding from which a piste reads "busy" (>= 1: "crowded")
  EMA_TAU: 6,              // s-sim: smoothing of the piste level shown in the panel / used for the choice
};

// ---- Time model of a ski day (Dec. 2026, docs/GDD.md "Rhythm of a ski day"). A round is 240 s at x1 and a
// skier stays ~170 s on the resort. With the first scales (2 / 2 / 2) a lap (line + ride + run + the walk between them)
// took ~95 s on Le Petit Bois: ~1.7 lift rides a day (measured, tools/laps-check.js), 40 % of the day on a lift, 16 %
// on foot. A real skier does 8-15 runs. The target is 4-6 lift rides per skier and per day on every map:
//   - travel: cable x3.25 (LIFT 6.5), skiing x1.9-2.9 (SKI 5 with PISTE.SKI_SPEED, the slow levels gain the most),
//     walking x4.5 (WALK 9: they skate between two lifts);
//   - lifts board 2.5 x the skiers (LIFTS[type].interval / 2.5): same visitors, 2.5 x the rides;
//   - every time in a line is / 2.5 (QUEUE: patience, tolerated wait, thresholds; a "felt minute" is 1.6 s-sim);
//   - what a skier gets PER RUN or PER RIDE is / ~2.7 so that a day adds up as before: fatigue, run / comfort mood,
//     snow wear per pass; hunger, cold and injuries run per second and did not move (same meals, same falls a day).
// The scales multiply the cable speed of every lift (ride time = length / (speed x LIFT)), the ski speed on pistes
// (PISTE.SKI_SPEED x SKI) and the walk speed (SKIER.WALK_SPEED / STUCK_WALK_SPEED x WALK). Used for the animation AND
// every travel-time estimate (graph edge costs, route tables, lift values, way-home deadlines, balance-sim lap model)
// so they always agree. Mutable at runtime ONLY through game.setTravelScale().
export const TRAVEL = {
  LIFT_SPEED_SCALE: 6.5,
  SKI_SPEED_SCALE: 5,
  WALK_SPEED_SCALE: 9,
  PACE: 1,                 // the map's pace (maps.js `pace`, set by setMapPace when a game is created): see below
};
// ---- Map pace. The day is the same 240 s on every map, but lifts and runs are 1.5 to 3 x longer on the bigger maps
// than on Le Petit Bois (the reference, pace 1): at the same speeds a skier of Les Trois Hameaux would ride one lift
// when a skier of Le Petit Bois rides three. `pace` k (maps.js) is the map's own time factor: the mountain "turns" k x
// faster: cable, ski and walk speeds x k AND every lift boards k x the skiers (interval / k: the carriers keep the same
// spacing on the line), so that a lap takes about the same time, and a skier does about the same number of runs,
// whatever the size of the map. Costs, prices and demand do not change. The numbers of this file are those of pace 1.
export const TRAVEL_DEFAULT = Object.freeze({ LIFT_SPEED_SCALE: 6.5, SKI_SPEED_SCALE: 5, WALK_SPEED_SCALE: 9 });
/** apply a map's pace (createGame): resets the three travel scales to their default x k, and the lift flow x k */
export function setMapPace(k) {
  const p = k > 0 ? k : 1;
  TRAVEL.LIFT_SPEED_SCALE = TRAVEL_DEFAULT.LIFT_SPEED_SCALE * p;
  TRAVEL.SKI_SPEED_SCALE = TRAVEL_DEFAULT.SKI_SPEED_SCALE * p;
  TRAVEL.WALK_SPEED_SCALE = TRAVEL_DEFAULT.WALK_SPEED_SCALE * p;
  TRAVEL.PACE = p;
  return p;
}
/** skiers a lift type boards per sim second on the current map (seats / interval x the map's pace) */
export function liftFlow(type) {
  const d = LIFTS[type];
  return d && d.interval > 0 ? (d.seats / d.interval) * TRAVEL.PACE : 0;
}

// Lift types. interval = seconds between carriers, seats per carrier. upkeep = per week at LIFT_UPKEEP.REF_LEN (liftUpkeep()).
// throughput (skiers/s) = seats / interval (x the map's pace). Open window ≈ 183 s/day at x1. `speed` = cable speed
// before TRAVEL.LIFT_SPEED_SCALE. Intervals were / 2.5 with the "ski day" time model (TRAVEL above): a skier rides ~4.5
// lifts a day instead of ~1.7, so the same visitors need 2.5 x the seats (the carriers keep about the same spacing on a
// cable that runs 3 x faster).
export const LIFTS = {
  carpet:   { cost: 2500,   costPerM: 30,  upkeep: 60,   interval: 0.4, seats: 1, speed: 2.5, minLen: 15, maxLen: 120, maxRise: 20,  maxSlope: 0.25, stars: 0, comfort: 0, windClosed: false, beginnerFriendly: true,  ground: true,  clearance: 0, download: false },
  tbar:     { cost: 12000,  costPerM: 55,  upkeep: 300,  interval: 0.96, seats: 2, speed: 6.5, minLen: 60, maxLen: 700, maxRise: 220, maxSlope: 0.8,  stars: 0, comfort: 0, windClosed: false, beginnerFriendly: false, ground: true,  clearance: 0, download: false },
  chair2:   { cost: 32000,  costPerM: 95,  upkeep: 675,  interval: 0.7, seats: 2, speed: 6.0, minLen: 80, maxLen: 1000, maxRise: 330, maxSlope: 1.2,  stars: 1, comfort: 1, windClosed: true,  beginnerFriendly: true,  ground: false, clearance: 6, download: true },
  chair4:   { cost: 105000, costPerM: 185, upkeep: 1650, interval: 0.8, seats: 4, speed: 10.0, minLen: 120, maxLen: 1400, maxRise: 450, maxSlope: 1.2, stars: 2, comfort: 2, windClosed: true,  beginnerFriendly: true,  ground: false, clearance: 7, download: true },
  chair6:   { cost: 200000, costPerM: 270, upkeep: 2850, interval: 0.9, seats: 6, speed: 10.0, minLen: 150, maxLen: 1700, maxRise: 550, maxSlope: 1.2, stars: 3, comfort: 3, windClosed: true,  beginnerFriendly: true,  ground: false, clearance: 7, download: true },
  gondola:  { cost: 270000, costPerM: 320, upkeep: 3600, interval: 1.0, seats: 8, speed: 12.0, minLen: 200, maxLen: 2600, maxRise: 900, maxSlope: 2.0, stars: 4, comfort: 4, windClosed: false, beginnerFriendly: true,  ground: false, clearance: 10, download: true },
};
// Chair / gondola prices (-30 % in Dec. 2026): the first chairlift took 10-15 weeks of saving (10-15 min at x4) and a
// TSD 4 a whole season at Petit Bois; `node tools/balance-sim.mjs --pace` measures the weeks without a purchase.
// download: skiers may ride it DOWN (top -> bottom) on the way home (valley access, closed valley runs): every
// cable lift with seats (chairs, gondola), never a surface lift. See QUEUE.DOWN_* and docs/ARCHITECTURE.md.
// maxLen = 3D length between stations, maxRise = vertical drop between them (m): big faces need lifts in a row.
export const LIFT_ORDER = ['carpet', 'tbar', 'chair2', 'chair4', 'chair6', 'gondola'];
export const LIFT_TREE_CORRIDOR = 8; // meters each side cleared of trees (cost: trees.costPerTree each)

// Buildings. capacity = simultaneous customers; service = seconds inside.
export const BUILDINGS = {
  // the welcome centre is also a basic medical centre (ski patrol, see PATROL): few beds, slow care
  home:       { cost: 0,      upkeep: 0,    w: 18, d: 14, stars: 0, unique: true, careBeds: 2, healMin: 120 },
  cafe:       { cost: 10000,  upkeep: 150,  w: 8,  d: 8,  stars: 0, capacity: 10, service: 5,  price: 6,  need: 'cold',   mood: 3 },
  restaurant: { cost: 40000,  upkeep: 525,  w: 16, d: 12, stars: 0, capacity: 30, service: 12, price: 18, need: 'hunger', mood: 5 },
  summitRestaurant: { cost: 110000, upkeep: 1200, w: 18, d: 14, stars: 3, capacity: 40, service: 12, price: 26, need: 'hunger', mood: 10, minAltitudeRatio: 0.55, maxHeightDelta: 15 }, // built on a terrace: steep summits allowed
  rental:     { cost: 20000,  upkeep: 300,  w: 10, d: 8,  stars: 0, capacity: 15, service: 4,  price: 22, need: 'gear',   mood: 0 },
  school:     { cost: 35000,  upkeep: 675,  w: 12, d: 10, stars: 1, capacity: 20, service: 25, price: 45, need: 'lesson', mood: 10, reputationBonus: 3 },
  // Arrival base (procedural map, near the road only: `road` = max distance in m from the road centre line). `base`:
  // a home node for the sim like a village (arrivals, ways home); `arrivals` = arrival weight vs a village (1);
  // `spaces` = parking bays (shown in the info).
  parking:    { cost: 25000,  upkeep: 225,  w: 24, d: 16, stars: 0, base: true, arrivals: 0.8, spaces: 120, road: 45 },
  // Ski patrol (see PATROL): posts send patrollers along the pistes to injured skiers; the main station heals them.
  // Posts unlock at PATROL.UNLOCK_STARS (skiers only get injured from then on: src/sim/skiers.js patrolUnlocked); the
  // main station one star later (the welcome center heals until then). PATROL.CENTER_FROM_STARS must stay above it.
  patrolPost:   { cost: 25000, upkeep: 375, w: 8,  d: 8,  stars: 2, patrollers: 2 },
  patrolCenter: { cost: 60000, upkeep: 900, w: 14, d: 12, stars: 3, patrollers: 2, careBeds: 6, healMin: 60 },   // also a base for its own patrollers
  // Lodging is built by INVESTORS (see INVESTORS below): free for the player, no upkeep, not demolishable.
  // `stars` = stars the resort needs before investors consider this type.
  chalet:     { cost: 0, upkeep: 0, w: 10, d: 10, stars: 1, beds: 24,  investor: true },
  hotel:      { cost: 0, upkeep: 0, w: 20, d: 16, stars: 2, beds: 80,  investor: true, guestMood: 4 },
  palace:     { cost: 0, upkeep: 0, w: 26, d: 20, stars: 4, beds: 140, investor: true, guestMood: 8 },
};
export const BUILDING_ORDER = ['cafe', 'restaurant', 'summitRestaurant', 'rental', 'school', 'patrolPost', 'patrolCenter', 'parking']; // parking: maps with a road only
// Ski patrol (src/sim/patrol.js + injuries in src/sim/skiers.js). Times in sim seconds unless named *_MIN (game minutes).
export const PATROL = {
  UNLOCK_STARS: 2,          // the ski patrol unlocks (buildings) and skiers start getting injured at this star count
  INJURY_RATE: 6e-5,        // injury chance per second of skiing, before risk factors (~1 injury per 1500 runs)
  RISK_MISMATCH: 4,         // piste too hard for the skier's level (FIT < 0)
  RISK_POOR_SNOW: 2,        // snow quality below 0.5 (scaled in between)
  RISK_UNGROOMED: 1.3,
  RISK_STORM: 1.5,
  RISK_TIRED: 1.6,          // at full fatigue (scaled from half fatigue)
  RISK_CROWD: 0.08,         // + per skier within CROWD_R (capped at x2)
  CROWD_R: 15,
  NETS_FACTOR: 0.5,         // safety nets on a piste: injury rate x this
  NETS_COST_PER_M: 25,      // one-time install (per metre of piste)
  NETS_UPKEEP_PER_M: 0.225, // per week (booked with grooming: piste maintenance)
  NETS_MIN_SLOPE: 0.3,      // nets are drawn where the piste is at least this steep (else on its steepest third)
  SPEED_DOWN: 13,           // patroller speed going down a piste (m/s, x TRAVEL.SKI_SPEED_SCALE)
  SPEED_UP: 5.5,            // ... going up it (snowmobile)
  SPEED_FLAT: 8.5,            // ... on walk links / patrol links
  LINK_R: 120,              // m: patrol-only snowmobile links between any two network points closer than this
  LIFT_TOP_R: 40, LIFT_TOP_SPEED: 1.25,   // a patrol base within this of a lift top station: its patrollers are 25 % faster
  // lost skiers (patrol missions): some afternoons a skier gets lost off-piste and waits for a patroller to drive him back
  LOST_CHANCE: 0.5,                         // chance of a lost skier on a given day (a second one: half of it again)
  LOST_FROM_MIN: 13 * 60, LOST_TO_MIN: 16 * 60 + 30,   // when (clock minutes)
  LOST_WAIT: 25,                            // s waiting before walking back alone (complaint)
  MOOD_LOST: -10, MOOD_FOUND: 14,           // getting lost / found and driven back by the patrol (net positive)
  STAFF_MIN: 1, STAFF_MAX: 4,    // patrollers per post / main station, set by the player (b.patrollers)
  UPKEEP_PER_PATROLLER: 150,     // per week, for each patroller above or below the building's default team
  LIFT_BOARD: 1.2,            // s to board a lift (patrollers skip the queue; never while towing a casualty)
  FIRST_AID: 2.5,             // s kneeling next to the casualty (a game day lasts TIME.DAY_SECONDS = 240 s)
  HANDOVER: 1,              // s at the door of the care building
  MAX_WAIT: 50,             // s an injured skier waits for a patroller before limping down alone (~30 felt minutes)
  UNREACHABLE_WAIT: 8,      // s before limping down when no post can reach the piste at all
  SLOW_WAIT: 12,            // s after which bystanders complain about the patrol
  BYSTANDER_R: 25,          // m
  LIMP_SPEED: 0.45,         // m/s (x TRAVEL.WALK_SPEED_SCALE)
  // end of the day (skiers.nightReady): at TIME.DAY_END_MIN the night waits until every skier is home or stuck on the
  // mountain (injured nobody is coming for, limping down, lost); at most DUSK_MAX_WAIT s-sim in all for the ones still on
  // their way. The stuck ones are collected in turn by one rescue helicopter (src/sim/helicopter.js) and flown to the
  // valley hospital (they leave the game); free, no reputation loss (the pressure is in the skiers' thoughts). The night waits until it has left, within DUSK_MAX_WAIT.
  DUSK_MAX_WAIT: 60,
  HELI_FROM_MIN: 17 * 60,   // clock minutes: from then on (and until the night) stuck skiers are picked up at once
  HELI_SCALE: 2.5,          // model size (readable next to the buildings)
  HELI_SPEED: 90,           // m/s (sim time) cruising
  HELI_CLIMB: 10,           // m/s climbing / descending
  HELI_CRUISE: 70,          // m above the ground while cruising
  HELI_HOVER: 20,           // m above the casualty while winching (skids)
  HELI_WINCH: 5,            // s to winch the casualty up
  HELI_SPAWN_MAX: 1800,     // m: appears at most this far from the casualty (valley side), leaves the same way
  BACK_TO_SKI: 0.3,         // share of healed skiers that go back skiing (light injury)
  MOOD_INJURED: -20, MOOD_LIMPED: -25, MOOD_HEALED: 10, MOOD_HEALED_HOME: 4, MOOD_NO_PATROL: -6, MOOD_FAST: 3,
  CENTER_FROM_STARS: 4,     // (> the station's own unlock, 3★) from this star on, the resort needs an open, connected main patrol station
  COVER_BANDS_MIN: [5, 10, 17], // coverage overlay bands in displayed minutes (waitMinutes): green / yellow / orange / red beyond
};
export const LODGING_ORDER = ['chalet', 'hotel', 'palace']; // built by investors only
export const BUILDING_MAX_HEIGHT_DELTA = 5;  // max terrain height difference under footprint
// Connection rule (see docs/ARCHITECTURE.md "Amendment: connection rule"): skiers walk between any two network points
// (lift station, piste start/end, piste line) closer than WALK_LINK_RADIUS, and between the village and any point
// within HOME_WALK_RADIUS, as long as the walk climbs no more than WALK_MAX_RISE. Shown as circles in the tools.
export const HOME_WALK_RADIUS = 110;         // village hub: lifts/pistes/buildings within this of a home connect to it
export const WALK_LINK_RADIUS = 30;          // auto walk links between nearby nodes (also: piste end -> piste line junction)
export const WALK_MAX_RISE = 12;             // a walk link never climbs more than this (m)
// route cost of a walk link: its length + WALK_RISE_COST m per metre it climbs (boots, skis on the shoulder: Naismith's
// rule says ~8 for a hiker). Was 1.2: a 12 m climb cost as much as 14 m on the flat, so walking up to join a piste
// half-way looked as cheap as walking along the flat to the lift.
export const WALK_RISE_COST = 6;
// buildings follow the same rule: a network point within WALK_LINK_RADIUS of the building's footprint edge
export const BUILDING_ACCESS_RADIUS = WALK_LINK_RADIUS;

export const DECORATIONS = {
  fir:        { cost: 50,   mood: 0.2, radius: 15 },
  bench:      { cost: 300,  mood: 0.5, radius: 20 },
  lamp:       { cost: 400,  mood: 0.4, radius: 20 },
  snowman:    { cost: 600,  mood: 1.0, radius: 25 },
  igloo:      { cost: 1500, mood: 1.5, radius: 30 },
  flags:      { cost: 800,  mood: 0.8, radius: 25 },
  // resort sign: "#NAME" in big 3D letters on a plinth (src/core/resort.js, meshes.js buildSignModel); a reward for
  // the 5th star (`stars`). Its width follows the name: both ends must stay clear of pistes and buildings too
  sign:       { cost: 3000, mood: 1.5, radius: 30, stars: 5, sign: true },
};
export const DECORATION_MOOD_CAP = 6; // max mood bonus from decorations per node visit

// Skier needs (per sim second at x1) and mood (0..100).
export const SKIER = {
  // Simulated skiers: the same pool on every machine and at every graphics quality (the quality only sets how many of
  // them are DRAWN, QUALITY_PRESETS.maxDrawn), so that queues, mood and money never depend on the settings. Up to
  // SIM_AGENTS x SIM_FILL visitors a day, one agent is one visitor; past that, every agent of the day stands for
  // w = visitors / (SIM_AGENTS x SIM_FILL) people ("sample weight", src/sim/skiers.js): it takes w seats, pays w
  // tickets, counts w times in the statistics. Everybody queues: there are no "virtual" visitors any more.
  // 3000: one agent per visitor up to 2700 visitors a day (every map but the 5-star holiday weeks of the biggest
  // ones); an agent costs ~0.6 us of CPU per frame while on the resort, nothing while the pool slot is free.
  SIM_AGENTS: 3000,
  SIM_FILL: 0.9,           // share of the pool the day's arrivals may fill (the rest: event extras, late leavers)
  START_MOOD: 50,          // neutral on arrival: the resort earns the rest (was 65: every skier left at 80+ whatever was built,
                           // the reputation ran to the 4th star in one season on Le Petit Bois)
  HUNGER_START: [0.05, 0.35],
  HUNGER_RATE: 0.004,      // ~150 s to go from 0.1 to 0.7
  HUNGER_SEEK: 0.7,
  COLD_START: [0, 0.3],
  COLD_RATE: 0.0045,        // multiplied by coldness (temp <= -5 => 1.5, sunny => 0.6)
  COLD_SEEK: 0.75,
  FATIGUE_PER_RUN: [0.16, 0.11, 0.09, 0.08], // by level, per whole piste; leaves when >= 1 (or end of day): ~6 / 9 / 11 / 12 pistes
  NEEDS_GEAR: [0.6, 0.3, 0.1, 0.05],
  TAKES_LESSON: 0.6,       // share of beginners who take a lesson if a school exists
  BUDGET_MEAN: 35,         // € extra spending budget beyond the ticket, x(1 + 0.1*stars)
  BUDGET_SPREAD: 0.5,      // lognormal sigma
  MOOD: {
    // per run / per ride amounts are those of the first model / 2.7 (a day has 2.7 x the runs: the day adds up the same)
    runGoodFit: 2.2, runOkFit: 0.75, runTooHard: -3.7, runWayTooHard: -6.7, runTooEasy: 0.2,
    qualityFactor: 1.2,     // mood += qualityFactor * (quality - 0.5) per whole piste (~6 x (q - 0.5) a day)
    queueFreeSeconds: 6, queuePerSecond: -0.3,    // per second over the tolerated wait (-0.5 per felt minute)
    liftComfort: 0.4,       // x lift.comfort
    beginnerOnTbar: -1.5,
    abandon: -2.5,          // gave up a line after waiting past his patience
    balk: -1.5,             // did not even join a line that looked too long (went elsewhere)
    decor: 0.2,             // x the decoration bonus of a place, each time he comes by (was 0.5)
    starvingPerSecond: -0.05,
    noRental: -10,
    weather: { sunny: 5, cloudy: 0, snow: -2, storm: -10 },
    stuckWalking: -15,
    ticketMax: 8, ticketMin: -20, // arrival: clamp((Pref - P)/Pref * 20, min, max)
    foodPriceFactor: -8,    // x (foodMult - 1)
  },
  WALK_SPEED: 3.2,
  STUCK_WALK_SPEED: 2.4,
};

// ---- Lift queues & lift choice (docs/LIFT_MODEL.md). All times in sim seconds (s-sim).
// Waits are shown to the player as "felt minutes": minutes = s-sim x DISPLAY_MIN_PER_S (8 s -> 5 min, 24 s -> 15 min).
// Every time below is the first model's / 2.5 (TRAVEL: 2.5 x the rides a day, lifts boarding 2.5 x faster), so a line of
// the same length reads the same felt minutes and costs the same share of the day as before.
export const QUEUE = {
  DISPLAY_MIN_PER_S: 0.625, GREEN: 8, ORANGE: 24, ICON_ON: 16, ICON_OFF: 11, SAT_WAIT: 24, SAT_TIME: 10,
  FREE_BASE: 3.2, FREE_RIDE: 0.048,   // tolerated wait = FREE_BASE + FREE_RIDE x the ride at the lift's own speed (rideBase)
  PATIENCE_BASE: 16, PATIENCE_MIN: 6, PATIENCE_MAX: 60,
  PATIENCE_LEVEL: [1.2, 1, 0.9, 0.85], PATIENCE_NO_ALT: 1.5, PATIENCE_RETURN: 2,
  BAN_SECONDS: 16, FEDUP_ABANDONS: 3, FEDUP_CHANCE: 0.4,
  CHECK_EVERY: 0.4,        // s-sim between two looks at the line (patience, closed lift); SWITCH_EVERY counts them
  SWITCH_EVERY: 2, SWITCH_RATIO: 1.6, SWITCH_MIN_LEFT: 6, PERCEIVE_LEN_W: 0.12, PERCEIVE_SIGMA: 0.25,
  EMA_TAU: 8, ROUTE_REFRESH: 4,
  SHUFFLE_SPEED: 7.5,      // m/s a line moves up (display)
  // riding down (LIFTS[type].download): route cost = (ride + down-line wait) x DOWN_COST_K + DOWN_PENALTY s-sim, so an
  // open run home at the skier's level wins unless it is about twice as long (timing of the way home uses the real
  // ride + wait). Riding down goes on until the end of the day (the lines are cleared); a way home that only rides
  // down is planned to be done DOWN_GRACE_MIN game minutes after the last ride up ("last descent")
  DOWN_COST_K: 2, DOWN_PENALTY: 12, DOWN_GRACE_MIN: 45,
};
export const CHOICE = {
  FIT_W: { 2: 1, 1: 0.7, 0: 0.25, '-1': -0.6 }, HARD_TOL: 60, VARIETY_STEP: 0.12, VARIETY_MAX: 5,
  WALK_AV: 1.5, WAIT_AV: 2.0, COMFORT_RIDE: 0.08, RATE_REF: 4, SHARPNESS: 1.5, MIXED_LIFT: 0.35, TRAP: 0.02,
  NOVEL_TOP: 0.6, NEW_BASES: 0.3, FAV: 0.5, REPEAT_EXPLORER: 0.3, NOISE: [0.75, 1.25],
  MORNING_END: 630, MORNING_UP: 0.3, RETURN_FROM: 840, RETURN_MARGIN: 10, RETURN_MARGIN_PCT: 0.2,
  PLAN_SLACK: 24,          // s-sim of slack on the way back under which a lift top loses its appeal (_planFactor)
  WALK_COST: 12,           // s-sim on foot that halve the weight of a candidate (local choice)
  // a piste reached ON FOOT (local choice) weighs x clamp(V / WALK_JOIN_V, WALK_JOIN_MIN, 1), V = its vertical + the
  // best compatible descent after it (graph.vDownAt): skiers no longer walk to the flat tail of a piste that ends at
  // the lift next door, nor walk back up a junction to ski the same few metres again and again
  WALK_JOIN_V: 30, WALK_JOIN_MIN: 0.03,
  FIRST_TIMERS: 0.5, CARPET_BOOST: 4, CONF_CARPET: 0.25, CONF_GREEN: 0.15, CONF_LESSON: 0.5,
  LUNCH: { from: 705, to: 795, hunger: 1.8 }, SHUTTLE_MOOD: -8, ACCESS_SHARE: 0.25,
  PLAN_NO_WAY_BACK: 0.01, // lift-model addition: weight x of a top from which the way home (needs a lift) can no longer fit before 16:30
  ACCESS_SHARE_HOME: 0.8,  // several villages / bases: a lift the bottom's own village needs for >= 80 % of its reach is its access lift
  LINK_V: 0.8,             // a lift with no run of its own (gondola to a village / mid station): value = LINK_V x best lift at its top
  // day plan (skiers.js _planDay, Dec. 2026): at the first choice of the day a skier weighs every lift he can reach
  // (walks, pistes of his level, lifts) over this many clock minutes: U = (metres skied on the way + (H - way) x u) / H
  PLAN_HORIZON: 180,       // (~2 laps: a lap takes ~80-90 clock minutes at the TRAVEL scales; was the whole lift day when a lap took 2-3 h)
  LINK_LAPS: 3,            // laps a skier expects to do at the top of a link (a lift with no run of its own): its ride is spread over them
  PLAN_WALK_MAX: 250,      // m on foot at most on the way to the planned lift (the local choice walks <= 2 links)
};
/** a wait in s-sim as rounded "felt minutes" for display (see QUEUE.DISPLAY_MIN_PER_S) */
/** patrollers of a patrol building: the player's choice (b.patrollers) or the type's default team */
export function staffOf(b) {
  const def = BUILDINGS[b.type];
  if (!def || !def.patrollers) return 0;
  const n = b.patrollers ?? def.patrollers;
  return Math.max(PATROL.STAFF_MIN, Math.min(PATROL.STAFF_MAX, n | 0));
}

// Lift fleet economies of scale (Dec. 2026): a big network shares its workshop, spare parts and staff. Past FREE_UPTO
// lifts, every lift's upkeep is x (FREE_UPTO / lifts)^EXP (52 lifts: x0.69), so the total still grows (~ lifts^0.7).
// A real Tignes rebuilt in game paid 91 k EUR of lift upkeep a week and lost money; small maps (<= 15 lifts) unchanged.
export const LIFT_FLEET = { FREE_UPTO: 15, EXP: 0.3 };
/** upkeep multiplier of every lift for a network of n lifts (1 up to LIFT_FLEET.FREE_UPTO) */
export function liftFleetFactor(n) {
  const F = LIFT_FLEET;
  return n > F.FREE_UPTO ? Math.pow(F.FREE_UPTO / n, F.EXP) : 1;
}

// Lift upkeep by length (Dec. 2026): LIFTS[type].upkeep is the weekly upkeep of a lift of REF_LEN[type] m; half of it is
// fixed (stations, drive, staff: FIXED), the other half follows the length (cable, towers, carriers, energy). A short
// chair costs less to run than a long one of the same type, as its price already does (costPerM). REF_LEN = the mean
// length of each type in the balance-sim plans, so a typical resort pays what it paid with the old flat upkeep
// (`node tools/balance-sim.mjs` vs `--flat-lift-upkeep`: lift upkeep -15 % at Petit Bois, short lifts; +7 to +8 % at
// L'Aiguille / Trois Hameaux, long ones; ~0 elsewhere; total running costs within -8 % / +3 %).
export const LIFT_UPKEEP = {
  FIXED: 0.5,
  REF_LEN: { carpet: 80, tbar: 550, chair2: 800, chair4: 1000, chair6: 1200, gondola: 1500 },
};
/**
 * weekly upkeep of an open lift of `type`, `len` game m long (before liftFleetFactor and the closed-lift share)
 * @param {string} type key of LIFTS
 * @param {number} [len] 3D length between the stations (game m); unknown -> the reference length
 */
export function liftUpkeep(type, len) {
  const def = LIFTS[type];
  if (!def) return 0;
  const ref = LIFT_UPKEEP.REF_LEN[type] || 0;
  if (!(len > 0) || !ref) return def.upkeep;
  return def.upkeep * (LIFT_UPKEEP.FIXED + (1 - LIFT_UPKEEP.FIXED) * len / ref);
}
/** 3D length (game m) of a lift state record from its runtime (`game.lifts`), else from its stations on the terrain */
export function liftRecLength(game, l) {
  const rt = game && game.lifts && game.lifts.getRuntime ? game.lifts.getRuntime(l.id) : null;
  if (rt && rt.length > 0) return rt.length;
  if (!l.a || !l.b) return 0;
  const tr = game && game.terrain;
  const dy = tr && tr.heightAt ? tr.heightAt(l.b.x, l.b.z) - tr.heightAt(l.a.x, l.a.z) : 0;
  return Math.hypot(l.b.x - l.a.x, l.b.z - l.a.z, dy);
}

/** daily upkeep of a building when open (patrol buildings: + / - PATROL.UPKEEP_PER_PATROLLER per patroller vs the default) */
export function buildingUpkeep(b) {
  const def = BUILDINGS[b.type];
  if (!def) return 0;
  return (def.upkeep || 0) + (def.patrollers ? (staffOf(b) - def.patrollers) * PATROL.UPKEEP_PER_PATROLLER : 0);
}

export function waitMinutes(s) { return Math.max(0, Math.round((s || 0) * QUEUE.DISPLAY_MIN_PER_S)); }

// Fit of a piste difficulty (0 green..3 black) for a skier level (0..3). Used for choice weights and mood.
// value: 2 = great, 1 = ok, 0 = too easy (boring), -1 = too hard, -2 = way too hard
export const FIT = [
  //  green blue red black
  [2, -1, -2, -2], // beginner
  [1, 2, -1, -2],  // intermediate
  [0, 1, 2, 1],    // advanced
  [0, 0, 1, 2],    // expert
];
export const CHOICE_WEIGHT = { 2: 1.0, 1: 0.45, 0: 0.12, '-1': 0.03, '-2': 0.005 };

export const DEMAND = {
  // offer: per level suitable length L_level = sum(len_d * OFFER_MIX[level][d]); s = 1 - exp(-L / map.refLen)
  OFFER_MIX: [
    [1, 0.3, 0, 0],
    [0.6, 1, 0.5, 0],
    [0, 0.6, 1, 0.6],
    [0, 0, 0.5, 1],
  ],
  OFFER_EXP: 1.0,                           // balance: was 0.7 (steeper growth: poor early game, rich late game)
  REP_BASE: 0.3, REP_WEIGHT: 0.7,           // x (0.3 + 0.7 * R/100)  (balance: was 0.4 / 0.6)
  SERVICES_BASE: 0.75, SERVICES_WEIGHT: 0.25,
  SERVICES: { food: 0.4, cafeOnlyFood: 0.15, rental: 0.3, school: 0.3 },
  VISITOR_FLOOR: 0.06,                      // market * (floor + (1-floor) * attract)  (playtest: 0.03 starved the first station)
  NOISE: [0.92, 1.08],
  // domain renown (Dec. 2026): the offer saturates after a few km, so a big domain drew no one more and lost money
  // (a real Tignes rebuilt in game: 115 k revenue vs 131 k costs a week). Past SIZE_REF_M of connected pistes (only the
  // big maps get there) a big domain is worth a dearer pass (fair price x (1 + SIZE_PRICE_K * ln(len / SIZE_REF_M))) and
  // draws skiers from further (market x (1 + SIZE_K * ln(...))); each capped at SIZE_MAX. The price side adds no queues.
  SIZE_REF_M: 20000, SIZE_K: 0.2, SIZE_PRICE_K: 0.8, SIZE_MAX: 2,
  // linked domain (maps with `sectorBonus`, the real-terrain ones): each linked sector beyond the start village's
  // (>= SECTOR_MIN_KM real km of served pistes and >= SECTOR_MIN_LIFTS lifts, reached from the village) draws +SECTOR_BONUS
  // of market, up to +SECTOR_BONUS_MAX (src/sim/demand.js linkedSectors / sectorBonus)
  SECTOR_BONUS: 0.06, SECTOR_BONUS_MAX: 0.30, SECTOR_MIN_KM: 3, SECTOR_MIN_LIFTS: 2,
  // reference ("fair") ticket price
  PREF_BASE: 8, PREF_OFFER: 16, PREF_STAR: 2.2, // balance: was 12 / 30 / 6
  PRICE_ELASTICITY: 1.3, PRICE_FACTOR_MAX: 1.6,
  WEATHER: { sunny: 1.1, cloudy: 1.0, snow: 0.85, storm: 0.5, powderDayBonus: 1.15 },
  SNOW_FACTOR: [[0, 0.3], [20, 0.6], [40, 0.9], [70, 1.05]], // piecewise linear on avg open piste depth (cm)
  ESTIMATED_RIDES_PER_VISITOR: 4.5,         // lift rides per skier and per day (tools/laps-check.js); balance-sim (at the TRAVEL scales as configured) + lifts.comfortCapacity()
};

export const LODGING = {
  OCCUPANCY_BASE: 0.15, OCCUPANCY_ATTRACT: 0.55, // occupancy = (base + k*attract) * min(1, calendar)
  MAX_SHARE: 0.25,         // guests never exceed this share of the market visitors: a small resort cannot fill big hotels (occupancy drops, investors wait)
  TOURIST_TAX: 4,          // EUR per guest-night, x (1 + TAX_PER_STAR * stars): the resort's only direct lodging income
  TAX_PER_STAR: 0.1,
};

// Investor offers (src/sim/investors.js, Dec. 2026): when the resort is attractive and guests would still fill new beds,
// an investor offers a lodging (card, never blocking). The player places it near a village and picks the contract:
// turnkey (free, tourist tax only) or partnership (pays a share, earns per guest). Not demolishable.
export const INVESTORS = {
  GRACE_DAYS: 5,           // never during the first weeks of the very first season
  MIN_GAP_DAYS: 3,         // weeks between two placed lodgings
  CHANCE: 0.35,            // per night when a type is eligible and its beds would fill
  OFFER_DAYS: 3,           // weeks to place an offer before it lapses
  COOLDOWN_DAYS: 3,        // weeks before the next offer after one was declined or lapsed (no penalty)
  MIN_FILL: 0.5,           // offer a type only when its new beds would welcome >= this share of what they could hold
  PLACE_RADIUS: 250,       // m from a village (its door): lodging stays in the village
  SKI_IN_RADIUS: 30,       // m from a lift bottom or a piste (edge of the building): "ski-in ski-out"
  SKI_IN_MOOD: 3,          // + mood of the guests of a ski-in lodging
  // partnership: the resort pays this share of the building and earns PARTNER_PER_GUEST per guest of it per week
  // (x WEEK_MONEY like any revenue); ~2-2.5 seasons to pay back at the usual occupancy (GDD: 1-3 seasons)
  PARTNER_COST: { chalet: 10000, hotel: 30000, palace: 60000 },
  PARTNER_PER_GUEST: 12,
  // type -> requirements and caps by stars (index = stars 0..5)
  TYPES: {
    chalet: { stars: 1, rep: 40, weight: 3, caps: [0, 2, 3, 4, 5, 6] },
    hotel:  { stars: 2, rep: 50, weight: 2, caps: [0, 0, 1, 2, 3, 4] },
    palace: { stars: 4, rep: 70, weight: 1, caps: [0, 0, 0, 0, 1, 2] },
  },
  // placement search around the village (m). RING_MIN is just outside the home footprint: a lodging only
  // counts when it is within BUILDING_ACCESS_RADIUS of a network node (home, lift/piste ends).
  RING_MIN: 26, RING_MAX: 250, RING_STEP: 6, ANGLES: 36,
};

export const PRICES = {
  TICKET_DEFAULT: 12, TICKET_MIN: 0, TICKET_MAX: 120,
  FOOD_MULT_MIN: 0.6, FOOD_MULT_MAX: 1.8,
};

export const REPUTATION = {
  START: 40,
  LERP: 0.05,                // R += (avgMood - R) * LERP each week (0.12 then 0.07 before: the stars came within season 1)
  STARS_FROM_MISSIONS: true, // stars require map thresholds (see maps.js)
};

export const LOANS = {
  AMOUNTS: [50000, 150000, 400000, 1000000], // quick presets of the bank panel; any multiple of STEP can be borrowed
  STEP: 10000,               // loans are taken in steps of 10 k (economy.loanFor rounds a shortfall up to it)
  SAFE_SHARE: 0.4,           // loans are OFFERED (toast, build preview) only while the repayments stay <= 40 % of the result
  REF_WEEKS: 5,              // weeks of history behind the "recent weekly result" (loan burden, savings goal ETA)
  MAX_DEBT_BASE: 100000, MAX_DEBT_PER_STAR: 180000,
  FLAT_INTEREST: 0.10,       // total repaid = principal * 1.10
  DURATION_DAYS: 30,         // weeks (1.5 season)
  OVERDRAFT_DAILY_RATE: 0.02, // per week, on a negative balance at night
};

export const WEATHER = {
  STATES: ['sunny', 'cloudy', 'snow', 'storm'],
  // Markov transition matrix rows = this week, cols = next week
  TRANSITIONS: [
    [0.55, 0.3, 0.12, 0.03],
    [0.3, 0.35, 0.28, 0.07],
    [0.25, 0.35, 0.3, 0.1],
    [0.3, 0.3, 0.35, 0.05],
  ],
  // Snow by altitude (src/sim/snow.js): natural snow is a profile of depths every SNOW_BAND_M meters (band 0 = village).
  // Snow amounts are per week (the season was 30 days of 1x these, it is now 20 weeks of 1.5x: same season totals)
  SNOWFALL_CM: { snow: [18, 42], storm: [42, 75] }, // fresh snow of the week at the village (y = 0), announced as "powder"...
  OROGRAPHIC_PER_100M: 0.15,   // ... x (1 + this * y / 100) up high (orographic effect)
  FRESH_PACK_RATIO: 0.55,      // fresh powder settles: share of the fallen depth that stays in the snowpack
  START_DEPTH_CM: 40,          // natural snow at the village in week 1 of a season...
  START_DEPTH_PER_100M: 22,    // ... + this per 100 m of altitude (thin at the village, deep up high)
  // base temperature (°C at village altitude) along season progress t in [0,1]: mild start, cold heart of winter,
  // spring thaw over the last weeks (the village area goes thin or bare, the summits stay white)
  tempBase: (t) => -1 - 6 * Math.sin(Math.PI * t) + 9 * t * t,
  TEMP_NOISE: 3.4,             // weekly random part (± °C), added to a persistent anomaly...
  TEMP_PERSIST: 0.45,          // ... that keeps this share of last week's: warm / cold spells of a week or two
  TEMP_WEATHER: { sunny: 1, cloudy: 0, snow: -1.5, storm: -3 }, // offset of the week's temperature by weather
  LAPSE_PER_100M: -0.8,        // (a bit stronger than real air: the snowline must show even on small maps)
  MELT_CM_PER_DEGREE: 3,       // per week and °C above 0 at the altitude...
  MELT_WEATHER: { sunny: 1.3, cloudy: 1, snow: 0.6, storm: 0.5 }, // ... x this (spring sun melts faster)
  RAIN_FROM_C: 0.5, RAIN_FULL_C: 2.5, // precipitation turns from snow to rain between these temperatures
  RAIN_MELT_CM: 4.5,           // rain on snow: extra melt (cm) in a full rain week
  SETTLE_ABOVE_CM: 40, SETTLE_PER_DAY: 0.075, // per week: deep snowpack settles (share of the depth above SETTLE_ABOVE_CM)
  MAX_DEPTH_CM: 300,
  SNOW_BAND_M: 25,             // altitude step of the snow profile (m)
  // Exposure (src/sim/snow.js aspectShift): a shady north face keeps its snow like a slope ASPECT_NORTH_M higher, a sunny
  // south face (+z, where the sun is at noon) loses it like a slope ASPECT_SOUTH_M lower. Scaled by steepness (none on
  // flat ground, full from ASPECT_FULL_SLOPE rise/run). Kept mild on purpose: a south face is a challenge, not a trap.
  ASPECT_NORTH_M: 70, ASPECT_SOUTH_M: 40, ASPECT_FULL_SLOPE: 0.35,
  NIGHT_COOLING: 5,            // nights are this much colder than the day (snowmaking runs at night)
  // Real-terrain maps ("Uncharted Valley", "Real Resorts": map.climate, src/sim/snow.js): an Alpine climate on the
  // REAL altitude, calibrated on typical natural-snow statistics (flat open ground; day 1 ~ early December: ~1000 m
  // 0-10 cm, 1500 m 35-50, 2000 m 70-100, 2500 m 110-150, 3000 m 150+; mid-season ~1000 m 10-40 and unreliable,
  // 1500 m 60-100, 2000 m 100-150, 2500 m 150-250). Same weather chain, snowfall, melt and aspect rules as above.
  REAL: {
    START_CM: 5, START_REF_M: 1000, START_PER_100M: 8.4, // day-1 depth: 5 cm at 1000 m + this per 100 real m
    // exposure in REAL m (replaces ASPECT_NORTH_M / ASPECT_SOUTH_M here): a steep north face keeps its snow like a slope
    // 150 m higher; a south face loses it like a slope 130 m lower in winter, up to 250 m lower at the end of the season
    // (spring sun: the snowline of the sunny side climbs far above the shady one, as in the Alps)
    ASPECT_NORTH_M: 150, ASPECT_SOUTH_M: 130, ASPECT_SOUTH_SPRING_M: 120,
    REF_M: 1500,               // the day's temperature and snowfall (SNOWFALL_CM) are given at this real altitude
    // temperature at REF_M along the season (t 0..1): ~0 degC early December, ~-2 in the heart of winter (0 degC
    // isotherm ~1200-1500 m on a typical day), spring thaw at the end
    tempBase: (t) => 0.5 - 3.5 * Math.sin(Math.PI * t) + 6 * t * t,
    LAPSE_PER_100M: -0.6,      // real air
    OROGRAPHIC_PER_100M: 0.1,  // snowfall x (1 + this x (A - REF_M) / 100) above REF_M (x 1 below)
    PYRENEES_OFFSET_M: -120,   // Pyrenees: a bit warmer / drier at equal altitude (climate altitude = real - 120 m)
  },
  MACHINE_MELT_FACTOR: 0.6,    // machine snow (denser) melts slower once the natural snow under it is gone
  FORECAST_DAYS: 3,            // weeks
  VILLAGE_ALTITUDE: 1200,  // displayed altitude of terrain y=0 on the hand-made maps (real-terrain maps: map.altBase; src/world/altitude.js)
};

export const MISSIONS = [
  // reward scaled by map.rewardScale. ORDER = tutorial order: the objective card shows the first one the player can act
  // on (objectives.currentMission). `kind`: none = something to build or do now, 'grow' = reached by improving the
  // resort (shown when nothing is left to build), 'wait' = comes with time (in the background, never in the way). Ids are stored in saves (state.missions): never rename one, add new ids instead.
  { id: 'firstLift', reward: 5000 },    // a lift from the village
  { id: 'firstPiste', reward: 3000 },   // a piste that works (reachable from a village and back to one)
  { id: 'firstSkiers', reward: 2000 },  // first visitors (run the clock)
  { id: 'firstFood', reward: 5000 },
  { id: 'rental', reward: 5000 },
  { id: 'bluePiste', reward: 5000 },    // a connected blue piste
  { id: 'visitors1', reward: 8000, kind: 'grow' },   // map.missionVisitors[0]
  { id: 'threeColors', reward: 8000 },
  { id: 'school', reward: 8000 },
  { id: 'chairlift', reward: 15000 },
  { id: 'profitableSeason', reward: 15000, kind: 'wait' },
  { id: 'happyDay', reward: 10000, kind: 'grow' },    // avg satisfaction >= 75
  { id: 'snowmaking', reward: 8000 },
  { id: 'firstInvestor', reward: 10000, kind: 'wait' },
  { id: 'visitors2', reward: 20000, kind: 'grow' },   // map.missionVisitors[1]
  { id: 'repayLoan', reward: 5000, kind: 'wait' },
  { id: 'stars2', reward: 15000, kind: 'grow' },
  // ski patrol (unlocked at PATROL.UNLOCK_STARS = 2 stars)
  { id: 'patrolPost', reward: 8000 },   // a patrol post linked to the network
  { id: 'healed20', reward: 10000, kind: 'wait' },    // 20 injured skiers healed (all-time)
  { id: 'noLimp5', reward: 10000, kind: 'wait' },     // 5 days in a row with injuries but nobody limping down alone
  { id: 'stars3', reward: 30000, kind: 'grow' },
  { id: 'stars4', reward: 60000, kind: 'grow' },
  { id: 'stars5', reward: 0, kind: 'grow' },
];

// pixelRatio caps the device pixel ratio: 1.5 on "high" (a Retina screen at 2x draws 78 % more pixels for a barely
// visible gain on flat-shaded low-poly, with antialiasing on); the battery saver caps it further (src/core/power.js).
// maxDrawn = skiers DRAWN at most (a stable sample of the simulated ones, src/sim/skiers.js _updateMeshes): display
// only, the simulation is the same at every quality (SKIER.SIM_AGENTS).
export const QUALITY_PRESETS = {
  low:    { pixelRatio: 1,    antialias: false, shadows: 0,    maxDrawn: 300,  treeDensity: 0.5, snowParticles: 2500, terrainStride: 2 },
  medium: { pixelRatio: 1.25, antialias: true,  shadows: 1024, maxDrawn: 700,  treeDensity: 0.8, snowParticles: 6000 },
  high:   { pixelRatio: 1.5,  antialias: true,  shadows: 2048, maxDrawn: 1200, treeDensity: 1.0, snowParticles: 10000 },
};

// F4 — weekly events (src/sim/events.js, card: src/ui/eventCard.js). At most one event per week, rolled at night for the
// next week and announced right away (night report + event card). Money amounts are SHARES of the reference day revenue
// R = mean revenue (grants excluded) of the last REF_DAYS days, so the same numbers work on every map.
// `rep` values are reputation points (0..100 scale; the nightly reputation update keeps ~88 % of them).
// Ignoring an event (no answer) always costs little: unanswered choices are declined at their deadline.
export const EVENTS = {
  CHANCE: 0.45,            // chance that tomorrow has an event (when at least one event is possible)
  GRACE_DAYS: 2,           // never during the first days of the very first season
  NO_REPEAT_DAYS: 6,       // the same event never comes back within this many days
  REF_DAYS: 5,             // reference revenue window (days)
  REF_MIN: 600,            // floor of the reference revenue (€)
  ROUND: 50,               // costs / rewards rounded to this many €
  DECIDE_BY_MIN: 10 * 60,  // default deadline of a choice (game minutes): declined automatically afterwards
  EXTRA_TO_MIN: 11 * 60 + 30, // extra visitors brought by an event arrive between 08:00 (or the answer) and this time
  TYPES: {
    // +n beginners (level 0); mini-goal: their average mood >= moodGoal -> reward + rep
    beginnerClub: { weight: 1.2, minGreen: 120, extraShare: 0.08, extraMin: 4, extraMax: 40, moodGoal: 60, reward: 0.06, rep: 1 },
    // mini-goal: average mood of the day >= goal (= last days' mood + goalAbove, rounded to 5, clamped)
    journalist: { weight: 1.0, minDay: 4, goalAbove: 3, goalMin: 55, goalMax: 75, repWin: 3, repLose: -1.5 },
    // choice: close a red/black piste for the day -> spectators + sponsor + rep
    slalom: { weight: 0.9, stars: 1, minDiff: 2, extraShare: 0.1, extraMin: 3, extraMax: 80, reward: 0.06, rep: 2 },
    // choice: pay the stage (cost) -> big effect; otherwise a small village party
    festival: { weight: 0.8, cost: 0.06, accept: { share: 0.15, food: 1.3 }, decline: { share: 0.02, food: 1.05 } },
    // very cold day: fewer visitors, hot drinks sell more, no melt (snowmaking runs)
    coldSnap: { weight: 0.8, maxDay: 17, temp: -13, demand: 0.88, food: 1.3 },
    // warm day (melts at night). choice: protective grooming (cost) saves protectCm on every piste
    thaw: { weight: 0.7, minDay: 4, maxDay: 17, maxDepth: 110, temp: 4, demand: 0.95, cost: 0.05, protectCm: 6, decideBy: 16 * 60 + 30 },
    // a lift breaks down. choice: repair (cost = upkeep x days, clamped) or leave it closed for the day
    breakdown: { weight: 0.8, minDay: 3, minLifts: 2, repairUpkeepDays: 3, repairMax: 0.12, repairMin: 250, decideBy: 16 * 60 + 30 },
    // mini-goal: have an open, connected piste colour / lift type during the day -> reward + rep (missing = harder, more)
    celebrity: { weight: 0.7, stars: 1, missingChance: 0.6, maxCostShare: 0.25, reward: 0.1, rewardEasy: 0.05, rep: 2, repEasy: 1 },
    // full moon. choice: torchlight descent (cost) -> food x and rep
    torchlight: { weight: 0.7, minDay: 3, minLen: 100, cost: 0.05, food: 1.2, rep: 1.5, decideBy: 16 * 60 },
    // mini-goal: every open piste groomed and >= minDepth cm at the end of the day; fail = small fine + rep loss
    inspection: { weight: 0.8, minDay: 5, minPistes: 2, minDepth: 35, repWin: 2, repLose: -1, fine: 0.04, fineMin: 200 },
  },
};

// ---- Mid-price sinks (Dec. 2026, docs/GDD.md "Intermediate expenses"): things to do between two big purchases
// (small maps bought something every 3-4 weeks after the opening). Optional, small, readable; never a money printer.
//
// Marketing campaigns (src/sim/marketing.js; panel: Station > Visiteurs; result in the night report). Prices are SHARES
// of the reference weekly revenue R (mean operating revenue, grants excluded, of the last REF_WEEKS weeks; floor
// REF_MIN) like EVENTS, x the expected attendance of the campaign weeks vs the reference weeks (CALENDAR: a campaign
// over the holidays costs more), so the same numbers work on every map and at any time of the season.
// A campaign starts NEXT week and multiplies the market visitors (demand eventFactor) by 1 + boost for `weeks` weeks.
// `gap` = weeks after its end before the same kind can run again. Diminishing returns: each launch adds `fatigue` to the
// audience saturation (kept x FATIGUE_KEEP each week, max FATIGUE_MAX); a campaign launched at saturation f gets boost x (1 - f).
// Targeted campaigns (`targets`, TARGETS = weights by level): boost x fit, fit = min(1, offer of those levels / FIT_FULL)
// (a families campaign on a resort without easy pistes falls flat), and the extra visitors are of those levels.
// Tour operator: `boost` on normal weeks, `holidayBoost` on CALENDAR holiday weeks (plan it before the holidays).
// Ideal conditions (lifts not saturated, average snow) bring back ~1.2-1.4x the cost in revenue: a small edge plus
// visitors (stars, missions); queues, thin snow and saturation make it a loss (balance-sim --pace prints the ROI).
export const MARKETING = {
  REF_WEEKS: 5, REF_MIN: 6000, ROUND: 100,
  FATIGUE_KEEP: 0.6, FATIGUE_MAX: 0.8, FIT_FULL: 0.6,
  ORDER: ['posters', 'radio', 'social', 'tourOperator'],
  KINDS: {
    posters:      { cost: 0.15, min: 1500, weeks: 2, boost: 0.09, gap: 1, fatigue: 0.1 },
    radio:        { cost: 0.4,  min: 4000, weeks: 3, boost: 0.16, gap: 2, fatigue: 0.25 },
    social:       { cost: 0.3,  min: 2500, weeks: 2, boost: 0.2,  gap: 1, fatigue: 0.15, targets: ['families', 'experts'] },
    tourOperator: { cost: 0.6,  min: 6000, weeks: 3, boost: 0.06, holidayBoost: 0.28, gap: 3, fatigue: 0.2, stars: 1 },
  },
  TARGETS: { families: [0.6, 0.4, 0, 0], experts: [0, 0, 0.45, 0.55] },
};

// Building upgrades (src/entities/buildings.js upgrade(); info panel). One optional improvement per building type, bought
// per building, saved in `b.upgrades` (ids). Demolishing refunds 50 % of the building + its upgrades. Effects: capacity
// (+ simultaneous customers), price (+ € per sale), mood (+ per visit / arrival), sunMood (+ per meal on a sunny week),
// coldMood (+ per visit on a snowy / stormy week or below COLD_TEMP °C), arrivals (+ arrival weight of a parking).
// Payback on usage alone is 1-3 seasons (slower than a big lift); the mood is the point.
export const BUILDING_UPGRADES = {
  restaurant:       { terrace:     { cost: 9000,  upkeep: 30,  capacity: 12, sunMood: 3 } },
  summitRestaurant: { panorama:    { cost: 15000, upkeep: 50,  capacity: 14, sunMood: 4 } },
  cafe:             { heated:      { cost: 6000,  upkeep: 20,  capacity: 6,  coldMood: 3 } },
  rental:           { premium:     { cost: 12000, upkeep: 40,  price: 3, mood: 2 } },
  school:           { instructors: { cost: 14000, upkeep: 150, capacity: 10 } },
  parking:          { shuttle:     { cost: 8000,  upkeep: 100, arrivals: 0.4, mood: 3 } },
};
export const UPGRADE_COLD_TEMP = -5;
/** upgrade ids a building has (b.upgrades, saved) */
export function buildingUpgrades(b) { return b && Array.isArray(b.upgrades) ? b.upgrades : []; }
/** sum of one effect (`cost`, `upkeep`, `capacity`, `price`, `mood`...) over the upgrades of a building */
export function upgradeSum(b, key) {
  const defs = b && BUILDING_UPGRADES[b.type];
  if (!defs) return 0;
  let s = 0;
  for (const id of buildingUpgrades(b)) s += (defs[id] && defs[id][key]) || 0;
  return s;
}
/** weekly upkeep of the upgrades of a building (added to buildingUpkeep by the economy) */
export function upgradeUpkeep(b) { return upgradeSum(b, 'upkeep'); }
/** simultaneous customers of a building, upgrades included */
export function buildingCapacity(b) { const d = b && BUILDINGS[b.type]; return ((d && d.capacity) || 0) + upgradeSum(b, 'capacity'); }

// Piste extras (src/entities/pistes.js update({snowFences}), src/sim/weather.js night, info panel): snow fences along a
// piste, paid once per metre (part of the piste's cost: demolition refunds half), small upkeep booked with grooming. They
// hold the snow: FENCE_SAVE of the week's melt at the piste bottom is kept (like packing) and FENCE_CATCH of the fresh
// snowfall is caught on top; the layer is the piste's resort-made snow (snowExtra). For thin, low or sunny pistes.
export const PISTE_EXTRAS = {
  FENCE_COST_PER_M: 6, FENCE_UPKEEP_PER_M: 0.05, FENCE_SAVE: 0.25, FENCE_CATCH: 0.1,
};
