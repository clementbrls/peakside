// Peakside — skier agents (owner: sim agent). Contract: docs/ARCHITECTURE.md "Skiers".
//
// Pooled agents driven by a small state machine:
//   ticket -> (rental) -> (lesson) -> choose -> walk | queue -> ride | ski -> ... -> leaving -> gone   (+ stuck)
// Movement follows the navigation graph (src/sim/graph.js). Rendering = two InstancedMeshes (upright / seated).
import * as THREE from 'three';
import {
  SKIER, FIT, CHOICE_WEIGHT, LEVEL_MIX, BUILDINGS, TIME, PISTE, QUEUE, CHOICE, TRAVEL, PATROL, CROWD, waitMinutes,
  upgradeSum, UPGRADE_COLD_TEMP,
} from '../config/balance.js';
import { t, getLang } from '../core/i18n.js';
import { dayLiftStats, dayPatrolStats } from '../core/state.js';
import { recordMood, causeAnnoys, MOOD_SCALE_PTS } from './moodCauses.js';
import { INF, BOARD_SKI_K } from './graph.js';
import { easeOutBack } from '../entities/celebrations.js'; // F2 juice

const MIN_PER_S = (TIME.DAY_END_MIN - TIME.DAY_START_MIN) / TIME.DAY_SECONDS; // game minutes per sim second
const INF_HALF = INF * 0.5;
const TAU = Math.PI * 2;

// states
const ST_ARRIVING = 0, ST_TICKET = 1, ST_RENTAL = 2, ST_LESSON = 3, ST_CHOOSE = 4, ST_WALK = 5, ST_QUEUE = 6,
  ST_RIDE = 7, ST_SKI = 8, ST_EAT = 9, ST_LEAVING = 10, ST_GONE = 11, ST_STUCK = 12,
  // ski patrol: lying on the piste / towed on a patroller's sled / limping down alone / in care (main station, welcome center)
  ST_INJURED = 13, ST_CARRIED = 14, ST_LIMPING = 15, ST_CARE = 16,
  // ski patrol: a lost skier on the patroller's snowmobile, driven back to the village
  ST_ESCORT = 17,
  // ski patrol: cannot limp down, waits for (then is winched into) the rescue helicopter (src/sim/helicopter.js)
  ST_HELI = 18;
const STATE_NAMES = ['arriving', 'ticket', 'rental', 'lesson', 'choose', 'walk', 'queue', 'ride', 'ski', 'eat', 'leaving', 'gone', 'stuck',
  'injured', 'carried', 'limping', 'care', 'escort', 'heli'];
export const SKIER_STATE = { INJURED: ST_INJURED, CARRIED: ST_CARRIED, LIMPING: ST_LIMPING, CARE: ST_CARE, STUCK: ST_STUCK, ESCORT: ST_ESCORT, HELI: ST_HELI };
// goals
const G_NONE = 0, G_HOME = 1, G_FOOD = 2, G_CAFE = 3, G_RENTAL = 4, G_SCHOOL = 5;
const GOAL_KIND = ['', 'home', 'food', 'cafe', 'rental', 'school'];
// edge kinds held by an agent
const E_NONE = 0, E_PISTE = 1, E_LIFT = 2, E_WALK = 3;

const WAVELENGTH = [34, 26, 20, 15];     // S-turn wavelength (m) by level
const SCALE = 2.0;                        // skiers are drawn ~1.8x oversized to read from the RTS camera (builder-game style)
const SEAT_DY = 0;                        // seated model origin = seat point returned by lifts.positionAt
const QUEUE_SPEED = QUEUE.SHUFFLE_SPEED;   // queue shuffle speed (m/s); patience & thresholds: QUEUE (config/balance.js)
const MAX_STEP = 0.5;
const RISK_PERIOD = 2;                     // s-sim between two refreshes of the per-piste injury risk

// bright, saturated-pastel jackets: they must pop against white snow and dark firs
const PALETTE = [
  '#ff6b6b', '#ff9248', '#ffd23f', '#6fdc6f', '#2ec4b6', '#4cc9f0', '#5b86ff', '#a46bff', '#ff6fb5', '#ff7f6e',
  '#b8e336', '#00c2a8', '#ff4d8d', '#35a7ff', '#f7b32b', '#8ac926', '#e8505b', '#7a6bff', '#ff9ec4', '#3dd6a3',
].map((h) => new THREE.Color(h));
// 'mood' overlay: jacket colour by mood (0..100), red <= 30 -> yellow 55 -> green >= 80 (ui/toolbar.js legend);
// most skiers sit between 60 and 85, so the scale is spread there to show who is a bit less happy. Drawn x MOOD_SCALE.
export const MOOD_STOPS = [[30, '#e8453c'], [55, '#f2c14e'], [80, '#3fbf6f']];
const MOOD_LUT = Array.from({ length: 101 }, (_, m) => {
  const S = MOOD_STOPS;
  if (m <= S[0][0]) return new THREE.Color(S[0][1]);
  for (let i = 1; i < S.length; i++) {
    if (m <= S[i][0]) return new THREE.Color(S[i - 1][1]).lerp(new THREE.Color(S[i][1]), (m - S[i - 1][0]) / (S[i][0] - S[i - 1][0]));
  }
  return new THREE.Color(S[S.length - 1][1]);
});
const MOOD_SCALE = 1.6;
const BUBBLE_MAX = 64;

// ---- F2 juice: emote bubbles (atlas cells, see _initBubbles) -------------------------------------------------------
const EM_LOVE = 0, EM_HAPPY = 1, EM_ANGRY = 2, EM_COLD = 3, EM_HUNGRY = 4, EM_TIRED = 5, EM_WOW = 6, EM_LOST = 7;
const EMOTE_NAMES = { love: EM_LOVE, happy: EM_HAPPY, angry: EM_ANGRY, cold: EM_COLD, hungry: EM_HUNGRY, tired: EM_TIRED, wow: EM_WOW };
/** thought key -> emote */
const EMOTE_FOR = {
  greatView: EM_WOW, powder: EM_WOW, foundByPatrol: EM_HAPPY, lostAlone: EM_ANGRY, heliRescue: EM_ANGRY,
  cheapTicket: EM_HAPPY, greatRun: EM_HAPPY, goodFood: EM_HAPPY, lessonDone: EM_HAPPY, sunny: EM_HAPPY, fun: EM_HAPPY,
  goodCafe: EM_LOVE, cozy: EM_LOVE, comfyLift: EM_LOVE, leavingHappy: EM_LOVE,
  longQueue: EM_ANGRY, tooHard: EM_ANGRY, noRental: EM_ANGRY, noSchool: EM_ANGRY, expensiveTicket: EM_ANGRY, expensiveFood: EM_ANGRY,
  fullHouse: EM_ANGRY, nothingForMe: EM_ANGRY, liftClosed: EM_ANGRY, leavingSad: EM_ANGRY, broke: EM_ANGRY, liftRemoved: EM_ANGRY, impatient: EM_ANGRY,
  noFood: EM_HUNGRY, noCafe: EM_COLD, badSnow: EM_COLD, storm: EM_COLD,
  tired: EM_TIRED, tooEasy: EM_TIRED, tbarHard: EM_TIRED,
  // lift model (LIFT_MODEL §5 step 7); wentElsewhere / switchedQueue: no bubble (neutral)
  newSector: EM_WOW, fastQueue: EM_WOW, lapping: EM_HAPPY, carpetPractice: EM_HAPPY,
  trapTop: EM_ANGRY, missedReturn: EM_ANGRY, homeRush: EM_TIRED,
  // ski patrol
  noPatrol: EM_ANGRY, limpedDown: EM_ANGRY, rescued: EM_HAPPY, patrolFast: EM_HAPPY, healed: EM_HAPPY,
  // riding a lift down: no bubble (neutral, positive line in the feed)
};
const NOISE_SPAN = CHOICE.NOISE[1] - CHOICE.NOISE[0];
const PLAN_PATH_MAX = 48;   // edges of a day-plan path (longer ways: that target is skipped)
/** clock minutes by which a way home must be done: last ride up (16:30), or the last descent when it only rides down */
function homeDeadline(hr) { return hr.up ? TIME.LAST_RIDE_MIN : TIME.LAST_RIDE_MIN + QUEUE.DOWN_GRACE_MIN; }
function popcount(v) { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
const EMOTE_LIFE = 2.5;   // s on screen
const EMOTE_GAP = 20;     // s between two bubbles of the same skier
const EMOTE_MAX = 14;     // bubbles on screen at once (excluding "lost" ones)
const _frustum = new THREE.Frustum();
const _pv = new THREE.Matrix4();

const _tmp = { x: 0, y: 0, z: 0, yaw: 0 };
const _dir = { x: 0, y: 0, z: 0 };
const _home = { time: 0, lift: false, up: false, board: 0 };   // graph.homeRoute() result (way home: real time, rides a lift, time to board its last lift)
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();

function lerpAngle(a, b, k) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
  return a + d * k;
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

class Agent {
  constructor(slot) {
    this.slot = slot;
    this.active = false;
    this.id = 0;
    this.thoughts = [];
    this.said = new Set();
    this.view = { id: 0, name: '', level: 0, levelName: '', mood: 0, hunger: 0, cold: 0, fatigue: 0, budget: 0, activity: '', thoughts: [], x: 0, y: 0, z: 0, pos: { x: 0, y: 0, z: 0 } };
    this.x = 0; this.y = 0; this.z = 0; this.yaw = 0; this.pitch = 0; this.roll = 0;
    this.vis = false; this.sit = false;
    this.w = 1;        // people this agent stands for (sample weight, SKIER.SIM_AGENTS)
    this.du = 0;       // draw rank in [0,1): drawn while du < share of the skiers the quality shows
    this.drawn = false;
    this.recentPistes = new Int32Array(8);
    this.path = new Int32Array(PLAN_PATH_MAX); // day plan: edges to the target lift (walks, pistes, lifts), target last
    this.reset();
  }

  reset() {
    this.name = ''; this.level = 0; this.color = 0; this.sz = 1;
    this.mood = 0; this.hunger = 0; this.cold = 0; this.fatigue = 0; this.budget = 0;
    this.needsGear = false; this.hasGear = true; this.wantsLesson = false; this.lodgeId = 0; this.lodgeMood = 0;
    this.state = ST_GONE; this.goal = G_NONE; this.leaving = false; this.inside = false; this.bid = 0; this.retries = 0;
    this.node = -1; this.toKey = ''; this.toNode = -1; this.plan = -1;
    this.timer = 0; this.eKind = E_NONE; this.ePiste = 0; this.eLift = 0; this.eDiff = 0; this.es0 = 0; this.es1 = 0;
    this.s = 0; this.v = 0; this.lat0 = 0; this.amp = 0; this.phase = 0; this.wl = 20; this.cx = 0; this.cz = 0;
    this.wx = 0; this.wz = 0; this.wspeed = 0; this.tx = 0; this.tz = 0; this.stuckMode = 0; this.stuckNode = -1; this.stuckTries = 0; this.lostCounted = false;
    this.lastPiste = 0; this.lastLift = 0; this.runs = 0; this.lastDecor = -1; this.noSeekUntil = 0; this.noMoney = false;
    this.starving = false; this.chilled = false; this.leaveNoted = false; this.anim = 0; this.checkT = 0; this.thinkT = 0;
    this.rideLiftId = null; this.rideStart = 0; this.rideTime = 0; this.rideUntil = 0; this.rideSeat = 0; this.waitTime = 0;
    this.queueLiftId = null; this.queueEnterTime = 0;
    this.thoughts.length = 0; this.said.clear();
    this.emote = -1; this.emoteStart = 0; this.emoteUntil = 0; this.emoteNext = 0;
    // lift model (LIFT_MODEL §3.2): own village, explorer taste, beginner confidence, sectors seen (bits), favourite
    // lift, queue behaviour (abandons / ban / balks / patience / perceived wait), end-of-day return
    this.home = -1; this.explore = 0.5; this.conf = 1; this.visited = 0; this.favLift = 0; this.favGain = 0;
    this.abandons = 0; this.snowSum = 0; this.banLift = 0; this.banUntil = 0; this.balkN = 0; this.balkFrom = 0; this.hasOther = false;
    this.returning = false; this.missed = false; this.recentPistes.fill(0); this.rpI = 0;
    this.patience = 0; this.switchT = 0; this.perceived = 0; this.lapMood0 = 0; this.runLift = 0; this.rides = 0;
    this.qDown = false; this.downloads = 0; // in the line / on the ride DOWN of eLift (graph 'down' edge)
    this.crowdX = 0; this.crowdT = 0;       // piste crowding met on the current piste segment: sum of excess x dt, time
    // day plan (first choice of the day, _planDay): target lift, path to it (this.path[pathI..pathN-1]), graph version
    this.planned = false; this.dest = 0; this.pathI = 0; this.pathN = 0; this.destVer = -1;
    // ski patrol: piste + position of the injury, time waited, patroller on the way (-1), reachability by a post
    // (0 unknown / 1 yes / -1 no, set by PatrolSystem), care building, bystander scan timer
    this.injPiste = 0; this.injS = 0; this.injT = 0; this.rescuer = -1; this.lostT = 0; this.reach = 0; this.careBid = 0; this.scanT = 0;
  }
}

export class SkierSystem {
  constructor(game) {
    this.game = game;
    /** @type {Agent[]} */
    this.agents = [];
    this.free = [];
    this.byId = new Map();
    this.nextId = 1;
    this.active = 0;
    // sample weight (SKIER.SIM_AGENTS): people one agent of today stands for, arrivals waiting for their agent,
    // people on the resort (sum of the active agents' weights), people nobody could stand for (pool full: never in
    // practice), integer dither of the weighted counters
    this.w = 1; this._acc = 0; this.people = 0; this.unseen = 0; this._nf = 0;
    this._drawShare = 1; this._selId = 0; this._followId = 0;
    this.simClock = 0;
    this.meshStand = null;
    this.meshSit = null;
    this.meshBubble = null;
    this._bubbles = [];      // one InstancedMesh per emote (shared atlas texture)
    this._bn = new Int32Array(8);
    this._emoteN = 0;
    this._offs = [];
    this._names = null; this._namesLang = '';
    this._ce = new Int32Array(96); this._cw = new Int32Array(96); this._cc = new Float32Array(96); this._cwt = new Float32Array(96);
    this._stamp = null; this._stampN = 0;
    this._followPos = { x: 0, y: 0, z: 0 };
    this.stats = { spawned: 0, virtual: 0, runs: 0, rides: 0, meals: 0, stuck: 0, gone: 0 };
    // per-day flow telemetry (flowReport): real agents gone today, their rides, sectors seen, explorers
    this.flow = { gone: 0, rides: 0, seen2: 0, explorers: 0, explorersSeen2: 0, balks: 0, switches: 0, abandons: 0, homeRush: 0, missed: 0, shuttle: 0, downloads: 0, plans: 0, planFar: 0, planSki: 0,
      // where the skiers' day goes (agent-seconds by activity, flowReport / tools/autoplay.js) and pistes skied
      runs: 0, tired: 0, lvFedUp: 0, lvBlocked: 0, lvNothing: 0, lvNoExit: 0, lvSad: 0, lvRush: 0, tSki: 0, tRide: 0, tQueue: 0, tWalk: 0, tIn: 0, tOther: 0,
      // piste crowding (CROWD): agent-seconds of skiing on a crowded section, and the excess summed over them
      tCrowd: 0, tCrowdX: 0 };
    this._waitOf = (id, down) => { const r = this.game.lifts.getRuntime(id); return r ? (down ? r.downEma : r.waitEma) : 0; };
    this._hungerK = 1;
    this.dayPlan = true;      // day plan at the first choice of the day (_planDay); false = local choice only (A/B checks)
    this._plan = 1; this._noWay = false; this._tooFar = false; this._u = 0; // plan factor of the last scored candidate (_scorePiste / _scoreLift), no way back
    // ski patrol: skiers lying on a piste, waiting for a patroller (read by PatrolSystem); per-piste risk cache
    this.injured = [];
    this.injuryMul = 1;      // dev panel multiplier
    this._risk = new Map();  // pisteId -> risk factor (snow, grooming, nets, storm, crowding), refreshed every RISK_PERIOD
    this._riskT = 0;
    // piste crowding (CROWD): per piste, skiers counted by section (time-averaged over CROWD.PERIOD), refreshed in update
    this._crowd2 = new Map();  // pisteId -> {n, len, width, acc: Float32Array, x: Float32Array (excess 0..1), level, ema, dayMax, people}
    this._crowdT = 0; this._crowdAcc = 0;
    this._duskT = 0; this._duskScan = 0; this._duskLeft = -1;   // end of day wait (nightReady)
  }

  // ------------------------------------------------------------------ lifecycle
  init() {
    const g = this.game;
    const cap = Math.max(50, SKIER.SIM_AGENTS | 0);   // the same simulation at every graphics quality
    for (let i = 0; i < cap; i++) { this.agents.push(new Agent(i)); }
    for (let i = cap - 1; i >= 0; i--) this.free.push(i);
    this._initMeshes(cap);
    const ev = g.events;
    this._offs.push(ev.on('network:rebuilt', () => this._onNetwork()));
    this._offs.push(ev.on('lifts:closing', () => this._onClosing()));
    this._offs.push(ev.on('select', (x) => { this._selId = x && x.kind === 'skier' ? x.id : 0; }));   // the selected skier is always drawn
  }

  rebuildFromState() { this.clearAll(); }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    for (const m of [this.meshStand, this.meshSit, ...this._bubbles]) {
      if (!m) continue;
      m.removeFromParent(); m.geometry.dispose();
    }
    if (this._mat) this._mat.dispose();
    if (this._bubbles.length) { this._bubbles[0].material.map?.dispose(); this._bubbles[0].material.dispose(); }
    this._bubbles.length = 0;
    this.meshStand = this.meshSit = this.meshBubble = null;
  }

  // ------------------------------------------------------------------ public API
  /** skiers currently on the resort (HUD): the people the active agents stand for */
  presentCount() { return this.active ? Math.max(this.active, Math.round(this.people)) : 0; }

  /** integer head count of an agent for the day's counters: a.w on average (1 while every visitor has his agent) */
  _n(a) {
    if (a.w === 1) return 1;
    this._nf += a.w;
    const n = Math.floor(this._nf);
    this._nf -= n;
    return n;
  }

  /** real agents within r meters (horizontal) of (x,z) */
  countNear(x, z, r) {
    const r2 = r * r;
    let n = 0;
    for (const a of this.agents) {
      if (!a.active || !a.vis) continue;
      const dx = a.x - x, dz = a.z - z;
      if (dx * dx + dz * dz <= r2) n++;
    }
    return n;
  }

  /** view object for the info panel (reused per skier; do not keep it) */
  get(id) {
    const a = this.byId.get(id);
    if (!a || !a.active) return null;
    const v = a.view;
    v.id = a.id; v.name = a.name; v.level = a.level; v.levelName = t(`skier.level.${a.level}`);
    v.mood = a.mood; v.hunger = clamp(a.hunger, 0, 1); v.cold = clamp(a.cold, 0, 1); v.fatigue = clamp(a.fatigue, 0, 1);
    v.budget = Math.max(0, Math.round(a.budget));
    v.activity = t(`skier.activity.${this._activityKey(a)}`, { min: waitMinutes(a.injT) });
    v.injured = a.state === ST_INJURED; v.waitMin = a.state === ST_INJURED ? waitMinutes(a.injT) : 0;
    v.x = a.x; v.y = a.y; v.z = a.z; v.pos.x = a.x; v.pos.y = a.y; v.pos.z = a.z;
    const out = [];
    for (const th of a.thoughts) out.push({ key: th.key, params: th.params, positive: th.positive, text: t(`skier.thought.${th.key}`, th.params) });
    v.thoughts = out;
    return v;
  }

  follow(id) {
    const cam = this.game.cameraCtl;
    const a = this.byId.get(id);
    if (!cam || !a) return;
    const out = this._followPos;
    this._followId = id;
    cam.follow(() => {
      const b = this.byId.get(id);
      if (!b || !b.active) { if (this._followId === id) this._followId = 0; return null; }
      out.x = b.x; out.y = b.y; out.z = b.z;
      return out;
    });
  }

  /** ray picking: closest skier to the ray (tolerance grows with distance ~ a few screen pixels) */
  pick(raycaster) {
    if (!this.active) return null;
    const o = raycaster.ray.origin, d = raycaster.ray.direction;
    let best = null, bs = 1;
    for (const a of this.agents) {
      if (!a.active || !a.vis || !a.drawn) continue;
      const px = a.x - o.x, py = a.y + 1.8 - o.y, pz = a.z - o.z;
      const tt = px * d.x + py * d.y + pz * d.z;
      if (tt < 0) continue;
      const cx = px - d.x * tt, cy = py - d.y * tt, cz = pz - d.z * tt;
      const dist = Math.sqrt(cx * cx + cy * cy + cz * cz);
      const tol = Math.max(2.2, tt * 0.014);
      const sc = dist / tol;
      if (sc < bs) { bs = sc; best = { id: a.id, distance: tt }; }
    }
    return best;
  }

  /**
   * Create a real skier (low level; use arrive() to count a visitor).
   * @param {{buildingId?:number, node?:number, x?:number, z?:number}} origin where to appear
   * @param {{level?:number, lodgeId?:number, moodBonus?:number, w?:number}} [opts] w = people he stands for
   * @returns {Agent|null}
   */
  spawn(origin = {}, opts = {}) {
    if (!this.free.length) return null;
    const g = this.game, gr = g.graph;
    let node = origin.node ?? -1;
    if (node < 0 && origin.buildingId) node = gr.buildingNode(origin.buildingId);
    const level = opts.level ?? this._rollLevel();
    if (node < 0) {
      // arrive at one of the villages, weighted by the served piste length reachable from it (pistes of his level)
      const hw = gr.homeWeights(level);
      let tot = 0;
      for (const h of hw) tot += h.w;
      let r = g.rng() * tot;
      node = gr.homeNode;
      for (const h of hw) { r -= h.w; if (r <= 0) { node = h.node; break; } }
    }
    if (node < 0) return null;
    const idx = this.free.pop();
    const a = this.agents[idx];
    a.reset();
    const rng = g.rng;
    a.id = this.nextId++;
    a.active = true;
    this.active++;
    a.w = opts.w > 1 ? opts.w : 1;
    this.people += a.w;
    a.du = ((Math.imul(a.id, 0x9e3779b1) >>> 0) + 0.5) / 4294967296;   // not the gameplay RNG: the draw is display only
    this.byId.set(a.id, a);
    a.name = this._pickName();
    a.level = level;
    a.color = (rng() * PALETTE.length) | 0;
    a.sz = 0.94 + rng() * 0.14;
    a.mood = SKIER.START_MOOD;
    if (opts.moodBonus) this._feel(a, 'welcome', opts.moodBonus);
    // parking with a shuttle (BUILDING_UPGRADES.parking): a better start for the skiers arriving there
    if (!opts.lodgeId && node !== gr.homeNode) {
      const hb = gr.nodes[node] && gr.nodes[node].ref ? g.state.buildings.find((x) => x.id === gr.nodes[node].ref) : null;
      if (hb && hb.upgrades) this._feel(a, 'welcome', upgradeSum(hb, 'mood'));
    }
    a.hunger = SKIER.HUNGER_START[0] + rng() * (SKIER.HUNGER_START[1] - SKIER.HUNGER_START[0]);
    a.cold = SKIER.COLD_START[0] + rng() * (SKIER.COLD_START[1] - SKIER.COLD_START[0]);
    a.fatigue = 0;
    const sigma = SKIER.BUDGET_SPREAD;
    a.budget = SKIER.BUDGET_MEAN * (1 + 0.1 * (g.state.stars || 0)) * Math.exp(sigma * rng.gaussian(0, 1) - sigma * sigma / 2);
    a.needsGear = rng() < SKIER.NEEDS_GEAR[a.level];
    a.hasGear = !a.needsGear;
    a.wantsLesson = a.level === 0 && rng() < SKIER.TAKES_LESSON;
    a.lodgeId = opts.lodgeId || 0;
    a.node = node;
    const n = gr.nodes[node];
    const ang = rng() * TAU, rr = 1 + rng() * 3;
    a.x = n.x + Math.cos(ang) * rr; a.z = n.z + Math.sin(ang) * rr;
    a.y = g.pistes.surfaceAt(a.x, a.z);
    a.yaw = rng() * TAU;
    a.state = ST_TICKET;
    a.timer = 0.5 + rng() * 1.5;
    // lift model profile (rng draws appended after the historical ones, fixed order: explore, then conf for beginners)
    a.explore = rng();
    a.conf = a.level === 0 && rng() < CHOICE.FIRST_TIMERS ? 0 : 1;
    a.home = gr.homeIndexOf(node);
    const sec = gr.sectorOf(node);
    if (sec >= 0) a.visited = 1 << (sec & 31);
    a.vis = true;
    this.stats.spawned++;
    return a;
  }

  /**
   * One visitor arrives (counted in today's visitors). While the day has more visitors than the pool can hold, only
   * one arrival in `w` gets an agent, who stands for the w of them (SKIER.SIM_AGENTS): everybody is simulated, queues
   * and pays through the agents, at every graphics quality.
   * @param {number} [lodgeId] lodging building the guest wakes up in
   * @param {{level?:number}} [opts] forced level (event guests)
   * @returns {Agent|null} the agent, or null when this visitor is carried by another agent
   */
  arrive(lodgeId = 0, opts = null) {
    const g = this.game, st = g.state;
    st.stats.today.visitors++;
    this._acc += 1;
    if (this._acc < this.w - 1e-9) return null;
    let moodBonus = 0;
    if (lodgeId) {
      const b = st.buildings.find((x) => x.id === lodgeId);
      const inv = g.economy?.investors;
      moodBonus = inv ? inv.guestMood(b) : (b && BUILDINGS[b.type] && BUILDINGS[b.type].guestMood) || 0;
    }
    // pool full (should not happen, SIM_FILL keeps room): the waiting arrivals stay in _acc and ride with the next agent
    const w = this._acc >= 2 * this.w ? this._acc : this.w;
    const o = { lodgeId, moodBonus, w };
    if (opts && opts.level >= 0) o.level = opts.level;
    const a = this.spawn(lodgeId ? { buildingId: lodgeId } : {}, o);
    if (a) this._acc -= w;
    return a;
  }

  /**
   * day start: reset per-day counters and set the sample weight from the visitors expected today
   * @param {number} [visitors] arrivals scheduled for the whole day
   */
  beginDay(visitors = 0) {
    const room = Math.max(1, SKIER.SIM_AGENTS * SKIER.SIM_FILL);
    this.w = visitors > room ? visitors / room : 1;
    if (this.active === 0) { this._acc = 0; this.unseen = 0; this.people = 0; }
    const f = this.flow;
    for (const k in f) f[k] = 0;
    for (const c of this._crowd2.values()) { c.dayMax = 0; c.ema = 0; c.level = 0; c.people = 0; c.acc.fill(0); c.x.fill(0); }
    this._crowdAcc = 0;
  }

  /** day end: everybody leaves (the mood of the day is the weighted mood of the agents: nobody is credited for free) */
  endDay() {
    for (const a of this.agents) if (a.active) this._despawn(a, true);
    this.unseen = this._acc; this._acc = 0; this.people = 0;
  }

  /** remove everybody without touching stats (load / reset) */
  clearAll() {
    for (const a of this.agents) if (a.active) this._despawn(a, false);
    this._acc = 0; this.people = 0;
    this._updateMeshes();
  }

  /**
   * Game loaded during the day: the skiers are not in the save, only the day's counters are. The visitors who came and
   * have not left yet (visitors - moodCount: everyone leaving is counted there) are put back on the pistes and at the
   * lifts of their village, as tired and hungry as the time of day makes them. They already paid and are already
   * counted: no ticket, no new visitor. Works with any older save.
   * @param {()=>number} [lodgeOf] lodging building of the next guest (0: a day visitor)
   * @returns {number} people back on the resort
   */
  restoreDay(lodgeOf = null) {
    const g = this.game, gr = g.graph, rng = g.rng, tm = g.state.time, today = g.state.stats.today;
    const people = Math.round((today.visitors || 0) - (today.moodCount || 0));
    if (!(people > 0) || gr.homeNode < 0) return 0;
    this.w = Math.max(this.w, people / (SKIER.SIM_AGENTS * SKIER.SIM_FILL));
    const m = tm.minutes, liftsOn = m >= TIME.LIFTS_OPEN_MIN && m < TIME.LAST_RIDE_MIN;
    // average needs at this time of a normal day (measured on the built resorts)
    const tired = clamp((m - 540) / 620, 0, 0.85), hungry = clamp(0.3 + (m - 600) / 600, 0.2, 0.6), cold = clamp(0.22 + (m - 600) * 0.0007, 0.15, 0.55);
    const mood = today.presentMood || g.state.stats.history.at(-1)?.mood || SKIER.START_MOOD + 15;   // older saves: last week's
    const spots = new Map();   // village x level -> places to put them
    let back = 0;
    while (back < people - 1e-6) {
      const w = Math.min(this.w, people - back), lodgeId = lodgeOf ? lodgeOf() : 0;
      const a = this.spawn(lodgeId ? { buildingId: lodgeId } : {}, { lodgeId, w });
      if (!a) break;
      a.w = w; if (w < 1) this.people += w - 1;
      back += w;
      a.hasGear = true; a.wantsLesson = false; a.planned = true;
      a.mood = clamp(mood + rng.gaussian(0, 8), 5, 100);
      a.fatigue = Math.min(0.98, tired * (0.3 + 1.4 * rng()));
      a.hunger = Math.min(SKIER.HUNGER_SEEK, hungry * (0.5 + rng()));
      a.cold = Math.min(SKIER.COLD_SEEK, cold * (0.5 + rng()));
      a.rides = a.runs = Math.round(a.fatigue / SKIER.FATIGUE_PER_RUN[a.level]);
      a.state = ST_CHOOSE; a.timer = rng() * 2;
      const k = a.home * 4 + a.level;
      let sp = spots.get(k);
      if (!sp) spots.set(k, sp = this._daySpots(a.home, a.level));
      const list = liftsOn && sp.lifts.total > 0 && (rng() < 0.3 || !(sp.pistes.total > 0)) ? sp.lifts : sp.pistes;
      if (m < TIME.LIFTS_OPEN_MIN || !(list.total > 0)) continue;   // stays at the village
      let r = rng() * list.total, i = 0;
      while (i < list.e.length - 1 && (r -= list.w[i]) > 0) i++;
      const e = gr.edges[list.e[i]], n = gr.nodes[e.from];
      a.node = e.from;
      if (list === sp.lifts) {
        a.x = n.x + (rng() - 0.5) * 6; a.z = n.z + (rng() - 0.5) * 6;
      } else {
        this._takeEdge(a, list.e[i]);
        a.s = e.s0 + rng() * (e.s1 - e.s0) * 0.95;
        a.cx = a.cz = 0;
        g.pistes.sampleAt(e.pisteId, a.s, _tmp, _dir);
        a.x = _tmp.x; a.z = _tmp.z; a.yaw = Math.atan2(_dir.x, _dir.z);
      }
      a.y = g.terrain.heightAt(a.x, a.z);
      const sec = gr.sectorOf(e.from);
      if (sec >= 0) a.visited |= 1 << (sec & 31);
    }
    return back;
  }

  /** restoreDay: pistes (by length) and lift bottoms (by capacity) for a level-L skier of village h, with a way home that still fits in the day */
  _daySpots(h, L) {
    const gr = this.game.graph, seen = gr.reachableFrom(h, L);
    const left = (TIME.LAST_RIDE_MIN - this.game.state.time.minutes) / MIN_PER_S;
    const out = { pistes: { e: [], w: [], total: 0 }, lifts: { e: [], w: [], total: 0 } };
    for (let i = 0; i < gr.edges.length; i++) {
      const e = gr.edges[i];
      if (!seen[e.from] || !e.usable || (e.kind !== 'piste' && e.kind !== 'lift')) continue;
      if (e.kind === 'piste' ? FIT[L][e.difficulty] < 0 : !e.val || e.val.trap[L]) continue;
      const hr = gr.homeRoute(h, e.to, L, _home);
      if (!(hr.time < INF_HALF) || (hr.up && (e.cost + hr.board) * (1 + CHOICE.RETURN_MARGIN_PCT) + CHOICE.RETURN_MARGIN > left)) continue;
      const l = e.kind === 'piste' ? out.pistes : out.lifts;
      const w = e.kind === 'piste' ? e.len * (CHOICE.FIT_W[FIT[L][e.difficulty]] || 0) : this.game.lifts.getRuntime(e.liftId)?.throughput || 0;
      l.e.push(i); l.w.push(w); l.total += w;
    }
    return out;
  }

  /** average mood of the skiers on the resort, kept in the day's stats for a game saved and loaded before the night (restoreDay) */
  _notePresentMood() {
    let m = 0, w = 0;
    for (const a of this.agents) if (a.active) { m += a.mood * a.w; w += a.w; }
    if (w > 0) this.game.state.stats.today.presentMood = Math.round(m / w * 10) / 10;
  }

  /** called by the lift system when a lift is demolished: queued + riding skiers are released */
  onLiftRemoved(id, skiers) {
    for (const a of skiers) {
      if (!a || !a.active) continue;
      a.eKind = E_NONE; a.plan = -1; a.qDown = false; this._dropDest(a);
      if (a.state === ST_QUEUE || a.state === ST_RIDE) {
        a.state = ST_CHOOSE; a.timer = 0.3; a.node = -1; a.sit = false;
        a.y = this.game.pistes.surfaceAt(a.x, a.z);
        this._feel(a, 'comfort', -3, 0, true);
        this._think(a, 'liftRemoved', false);
      }
    }
  }

  /** lifts.tick -> a queued skier boards (fields rideStart/rideTime/waitTime/rideSeat set by the lift) */
  onBoard(a, liftId) {
    const g = this.game;
    if (!a || !a.active) return;
    const rt = g.lifts.getRuntime(liftId);
    const prevLift = a.lastLift;
    a.state = ST_RIDE; a.eKind = E_LIFT; a.eLift = liftId; a.lastLift = liftId;
    a.sit = !!(rt && !rt.def.ground);
    a.vis = true;
    a.balkN = 0;
    this.stats.rides++;
    a.rides++;
    const M = SKIER.MOOD;
    const wait = a.waitTime || 0;
    // tolerated wait grows with the ride (LIFT_MODEL §3.4): free = 8 + 0.12 x rideTime (~15 s for a 60 s ride);
    // the unscaled ride (rideBase): patience does not change with TRAVEL.LIFT_SPEED_SCALE
    const free = QUEUE.FREE_BASE + QUEUE.FREE_RIDE * (rt ? rt.rideBase : 60);
    const over = wait - free;
    if (over > 0) {
      this._feel(a, 'queue', M.queuePerSecond * over, liftId);
      if (over > 1.2 && wait >= QUEUE.GREEN) {   // a line whose sign is still green is not "too long"
        this._think(a, 'longQueue', false, { name: this._liftName(liftId), minutes: Math.max(1, waitMinutes(wait)) });
        this._note(a, 'complaints', 'queue:' + liftId);
      }
    } else if (a.perceived > 4 && wait < 0.5 * a.perceived && g.rng() < 0.3) {
      this._think(a, 'fastQueue', true, { name: this._liftName(liftId) });
    }
    a.perceived = 0;
    if (rt) {
      const def = rt.def;
      if (rt.type === 'carpet' && a.level === 0 && a.conf < 1) {
        a.conf = Math.min(1, a.conf + CHOICE.CONF_CARPET);
        if (a.conf < 1 && g.rng() < 0.25) this._think(a, 'carpetPractice', true);
      } else if (liftId === prevLift && liftId === a.favLift && g.rng() < 0.25) {
        this._think(a, 'lapping', true, { name: this._liftName(liftId) });
      }
      this._feel(a, 'comfort', M.liftComfort * def.comfort);
      if (a.level === 0 && rt.type === 'tbar') {
        this._feel(a, 'comfort', M.beginnerOnTbar, liftId);
        if (g.rng() < 0.5) this._think(a, 'tbarHard', false);
      }
      if (def.comfort >= 2 && g.rng() < 0.12) this._think(a, 'comfyLift', true);
      else if (!def.ground && g.state.weather.today !== 'storm' && g.rng() < 0.15) this._think(a, 'greatView', true);
      if (def.comfort >= 3 && g.rng() < 0.2) this._note(a, 'compliments', 'greatLift:' + liftId);
    }
    a.mood = clamp(a.mood, 0, 100);
    a.lapMood0 = a.mood; a.runLift = liftId; // favourite lift: mood gained from boarding to the end of the run
  }

  /**
   * lifts.tick -> a skier of the top line boards a descending carrier (riding down on his way home). Not a lap: no
   * ride count, no comfort / queue mood (he is going home), no favourite-lift bookkeeping.
   */
  onBoardDown(a, liftId) {
    if (!a || !a.active) return;
    const g = this.game, rt = g.lifts.getRuntime(liftId);
    a.state = ST_RIDE; a.eKind = E_LIFT; a.eLift = liftId; a.qDown = true;
    a.sit = !!(rt && !rt.def.ground);
    a.vis = true;
    a.perceived = 0;
    a.downloads++;
    this.flow.downloads++;
    if (rt && g.rng() < 0.3) this._think(a, rt.type === 'gondola' ? 'rideDownGondola' : 'rideDownChair', true);
  }

  // ------------------------------------------------------------------ per-frame
  update(dt, simDt) {
    // dusk: the night waits for everybody to be home or stuck (nightReady, core/clock.js)
    const tm = this.game.state.time;
    if (tm.phase === 'day' && tm.minutes >= PATROL.HELI_FROM_MIN) {   // from 17:00: stuck skiers -> helicopter
      if (tm.minutes >= TIME.DAY_END_MIN) this._duskT += simDt;
      this._duskScan -= simDt;
      if (this._duskScan <= 0 || this._duskLeft < 0) { this._duskScan = 0.5; this._duskSweep(); }
    } else if (this._duskLeft !== -1) { this._duskT = 0; this._duskScan = 0; this._duskLeft = -1; }
    if (simDt > 0 && this.active > 0) {
      const sdt = Math.min(simDt, MAX_STEP);
      this.simClock += simDt;
      const st = this.game.state;
      dayLiftStats(st).presenceSum += simDt * this.people;
      const mn = st.time.minutes, L = CHOICE.LUNCH;
      this._hungerK = mn >= L.from && mn < L.to ? L.hunger : 1; // lunch dip in the lines (LIFT_MODEL §3.2)
      this._riskT -= simDt;
      if (this._riskT <= 0) { this._riskT = RISK_PERIOD; this._refreshRisk(); this._notePresentMood(); }
      this._crowdT -= simDt; this._crowdAcc += sdt;
      if (this._crowdT <= 0) { this._crowdT = CROWD.PERIOD; this._refreshCrowd(); }
      for (const a of this.agents) if (a.active) this._step(a, sdt, simDt > MAX_STEP ? simDt : sdt);
    } else if (simDt > 0) this.simClock += simDt;
    if (!this.game.headless) this._updateMeshes();
  }

  // ------------------------------------------------------------------ agent step
  _step(a, dt) {
    const g = this.game;
    const f = this.flow;   // telemetry: the skier's day by activity
    switch (a.state) {
      case ST_SKI: f.tSki += dt; break;
      case ST_RIDE: f.tRide += dt; break;
      case ST_QUEUE: f.tQueue += dt; break;
      case ST_WALK: f.tWalk += dt; break;
      case ST_RENTAL: case ST_LESSON: case ST_EAT: f.tIn += dt; break;
      default: f.tOther += dt; break;
    }
    // needs
    if (!a.inside) {
      a.hunger += SKIER.HUNGER_RATE * this._hungerK * dt;
      const w = g.state.weather;
      let cold = SKIER.COLD_RATE * dt;
      const temp = g.map.climate ? g.weather.temperature(a.y) : w.tempBase - 0.006 * a.y; // real-altitude climate on real-terrain maps
      if (temp <= -5) cold *= 1.5;
      if (w.today === 'sunny') cold *= 0.6;
      a.cold += cold;
      if (a.starving) this._feel(a, 'food', SKIER.MOOD.starvingPerSecond * dt, 0, true);
    }
    switch (a.state) {
      case ST_TICKET:
        a.timer -= dt;
        if (a.timer <= 0) this._afterTicket(a);
        break;
      case ST_CHOOSE:
        a.timer -= dt;
        if (a.timer <= 0) this._decide(a);
        break;
      case ST_WALK: this._stepWalk(a, dt); break;
      case ST_QUEUE: this._stepQueue(a, dt); break;
      case ST_RIDE: this._stepRide(a, dt); break;
      case ST_SKI: this._stepSki(a, dt); break;
      case ST_STUCK: this._stepStuck(a, dt); break;
      case ST_INJURED: this._stepInjured(a, dt); break;
      case ST_LIMPING: this._stepLimping(a, dt); break;
      case ST_HELI: break;   // lying until the helicopter winches him up (src/sim/helicopter.js moves him)
      case ST_CARE:
        a.timer -= dt;
        if (a.timer <= 0) this._healed(a);
        break;
      case ST_RENTAL: case ST_LESSON: case ST_EAT:
        a.timer -= dt;
        if (a.timer <= 0) {
          if (a.inside) this._finishService(a);
          else {
            const bn = this.game.graph.buildingNode(a.bid);
            if (bn >= 0) this._enterBuilding(a, this.game.graph.nodes[bn]);
            else { a.goal = G_NONE; a.state = ST_CHOOSE; a.timer = 0.2; }
          }
        }
        break;
      default: break;
    }
  }

  _stepWalk(a, dt) {
    const dx = a.wx - a.x, dz = a.wz - a.z;
    const d = Math.hypot(dx, dz);
    const step = a.wspeed * TRAVEL.WALK_SPEED_SCALE * dt;
    a.anim += dt * 9;
    if (d <= step + 0.05) {
      a.x = a.wx; a.z = a.wz;
      a.y = this.game.pistes.surfaceAt(a.x, a.z);
      this._resolveArrival(a);
      return;
    }
    a.x += dx / d * step; a.z += dz / d * step;
    a.y = this.game.pistes.surfaceAt(a.x, a.z) + Math.abs(Math.sin(a.anim)) * 0.05;
    a.yaw = lerpAngle(a.yaw, Math.atan2(dx, dz), Math.min(1, dt * 7));
    a.roll = Math.sin(a.anim) * 0.07; a.pitch = 0.04;
  }

  _stepStuck(a, dt) {
    if (a.stuckMode === 4) {   // lost off-piste (or a patroller is coming): waits on the spot, "?" bubble
      a.lostT += dt;
      a.anim += dt * 2; a.pitch = 0; a.roll = Math.sin(a.anim) * 0.05;
      if (a.rescuer < 0 && a.lostT >= PATROL.LOST_WAIT) {   // nobody came: walks back to the village alone
        const gr = this.game.graph, hn = gr.nodes[gr.nearestHome(a.x, a.z)];
        a.tx = hn ? hn.x : a.x; a.tz = hn ? hn.z : a.z;
        a.stuckMode = 3;
        this._think(a, 'lostAlone', false);
        this._note(a, 'complaints', 'lostAlone');
      }
      return;
    }
    const dx = a.tx - a.x, dz = a.tz - a.z;
    const d = Math.hypot(dx, dz);
    const step = (a.stuckMode === 2 ? SKIER.WALK_SPEED : SKIER.STUCK_WALK_SPEED) * TRAVEL.WALK_SPEED_SCALE * dt;
    a.anim += dt * 7;
    if (d <= Math.max(step, 4)) {
      if (a.stuckMode === 1) { this._recover(a); return; }
      this._despawn(a, true);
      return;
    }
    a.x += dx / d * step; a.z += dz / d * step;
    a.y = this.game.pistes.surfaceAt(a.x, a.z) + Math.abs(Math.sin(a.anim)) * 0.05;
    a.yaw = lerpAngle(a.yaw, Math.atan2(dx, dz), Math.min(1, dt * 5));
    a.roll = Math.sin(a.anim) * 0.09; a.pitch = 0.1;
  }

  /** a lost skier reached the node it was walking to: pick the way home up again */
  _recover(a) {
    const gr = this.game.graph;
    a.pitch = 0; a.roll = 0; a.eKind = E_NONE; a.plan = -1;
    let n = a.stuckNode;
    if (n < 0 || n >= gr.nodes.length || gr.nodes[n].dead) n = gr.nearestNode(a.x, a.z, 120);
    if (n < 0) { this._despawn(a, true); return; }
    a.node = n; a.stuckNode = -1; a.goal = G_HOME;
    a.state = ST_CHOOSE; a.timer = 0.1;
    this._followRoute(a);
  }

  _stepQueue(a, dt) {
    const g = this.game, lifts = g.lifts;
    const rt = lifts.getRuntime(a.eLift);
    if (!rt) { a.state = ST_CHOOSE; a.timer = 0.3; a.node = -1; a.qDown = false; return; }
    if (a.qDown) { this._stepDownQueue(a, dt, rt); return; }
    a.checkT -= dt;
    if (a.checkT <= 0) {
      a.checkT = QUEUE.CHECK_EVERY;
      if (!this._liftUsable(rt)) {
        lifts.dequeue(a.eLift, a);
        this._think(a, 'liftClosed', false, { name: this._liftName(a.eLift) });
        this._note(a, 'complaints', 'closed');
        this._backToNode(a);
        return;
      }
      const waited = lifts.simTime - a.queueEnterTime;
      if (waited > a.patience) { this._abandonQueue(a, rt, waited); return; }
      if (a.goal === G_NONE && !a.leaving && (a.switchT -= 1) <= 0) {
        a.switchT = QUEUE.SWITCH_EVERY;
        if (this._trySwitch(a, rt)) return;
      }
    }
    const idx = lifts.queueIndex(a.eLift, a);
    if (idx < 0) { // released without boarding (should not happen): pick again
      this._backToNode(a);
      return;
    }
    lifts.queueSpot(a.eLift, idx, _tmp);
    const dx = _tmp.x - a.x, dz = _tmp.z - a.z;
    const d = Math.hypot(dx, dz);
    const step = QUEUE_SPEED * dt;
    if (d > 0.05) {
      const k = d <= step ? 1 : step / d;
      a.x += dx * k; a.z += dz * k;
      a.yaw = lerpAngle(a.yaw, Math.atan2(dx, dz), Math.min(1, dt * 6));
      a.anim += dt * 8;
      a.roll = Math.sin(a.anim) * 0.05;
    } else {
      a.yaw = lerpAngle(a.yaw, _tmp.yaw, Math.min(1, dt * 4));
      a.roll = 0;
    }
    a.pitch = 0;
    a.y = g.pistes.surfaceAt(a.x, a.z);
  }

  /** in the line at the top for riding down: no patience / switching (going home); leaves if the lift closes (wind, player) */
  _stepDownQueue(a, dt, rt) {
    const g = this.game, lifts = g.lifts;
    a.checkT -= dt;
    if (a.checkT <= 0) {
      a.checkT = QUEUE.CHECK_EVERY;
      if (!lifts.downloadAllowed(a.eLift)) {
        lifts.dequeueDown(a.eLift, a);
        a.qDown = false;
        this._think(a, 'liftClosed', false, { name: this._liftName(a.eLift) });
        this._backToNode(a);
        return;
      }
    }
    const idx = lifts.downQueueIndex(a.eLift, a);
    if (idx < 0) { a.qDown = false; this._backToNode(a); return; }
    lifts.downQueueSpot(a.eLift, idx, _tmp);
    const dx = _tmp.x - a.x, dz = _tmp.z - a.z;
    const d = Math.hypot(dx, dz);
    const step = QUEUE_SPEED * dt;
    if (d > 0.05) {
      const k = d <= step ? 1 : step / d;
      a.x += dx * k; a.z += dz * k;
      a.yaw = lerpAngle(a.yaw, Math.atan2(dx, dz), Math.min(1, dt * 6));
      a.anim += dt * 8;
      a.roll = Math.sin(a.anim) * 0.05;
    } else {
      a.yaw = lerpAngle(a.yaw, _tmp.yaw, Math.min(1, dt * 4));
      a.roll = 0;
    }
    a.pitch = 0;
    a.y = g.pistes.surfaceAt(a.x, a.z);
    void rt;
  }

  /**
   * Waited longer than the personal patience (LIFT_MODEL §3.4): mood cost of the time spent + 3, "impatient", then a
   * NEW choice from the lift bottom with this lift banned for a while (no more leaving the resort at once). The second
   * abandon of the day sends the skier home with FEDUP_CHANCE.
   */
  _abandonQueue(a, rt, waited) {
    const g = this.game, lifts = g.lifts, id = a.eLift;
    lifts.dequeue(id, a);
    lifts.noteAbandon(id, this._n(a));
    this.flow.abandons++;
    const free = QUEUE.FREE_BASE + QUEUE.FREE_RIDE * rt.rideBase;
    this._feel(a, 'queue', SKIER.MOOD.queuePerSecond * Math.max(0, waited - free) + SKIER.MOOD.abandon, id, true);
    this._think(a, 'impatient', false);
    this._note(a, 'complaints', 'queue:' + id);
    a.abandons++;
    a.banLift = id; a.banUntil = this.simClock + QUEUE.BAN_SECONDS;
    a.perceived = 0;
    if (a.abandons >= QUEUE.FEDUP_ABANDONS && g.rng() < QUEUE.FEDUP_CHANCE) { a.leaving = true; this.flow.lvFedUp++; }
    this._toLiftBottom(a, id);
  }

  /** leave a queue / a balked lift: back at the bottom station node, choosing again shortly */
  _toLiftBottom(a, liftId) {
    const gr = this.game.graph;
    const ei = gr.liftEdgeOf(liftId);
    a.eKind = E_NONE; a.plan = -1; a.pitch = 0; a.roll = 0;
    a.node = ei >= 0 ? gr.edges[ei].from : gr.nearestNode(a.x, a.z, 120);
    a.state = ST_CHOOSE; a.timer = 0.2 + this.game.rng() * 0.3;
  }

  /**
   * Queue switching (LIFT_MODEL §3.4): with more than SWITCH_MIN_LEFT s still to wait, move to a parallel lift of
   * `val.alts` whose expected wait x SWITCH_RATIO is shorter. Reads at most 3 alternatives; no allocation.
   */
  _trySwitch(a, rt) {
    const g = this.game, gr = g.graph, lifts = g.lifts;
    const ei = gr.liftEdgeOf(a.eLift);
    const val = ei >= 0 ? gr.edges[ei].val : null;
    if (!val || !val.alts.length) return false;
    const left = lifts.remainingWait(a.eLift, a);
    if (left <= QUEUE.SWITCH_MIN_LEFT) return false;
    const L = a.level, minutes = g.state.time.minutes;
    const plan0 = this._planFactor(a, gr.edges[ei].to, minutes);
    let best = 0, bw = left;
    for (let i = 0; i < val.alts.length; i++) {
      const id = val.alts[i];
      if (id === a.banLift && this.simClock < a.banUntil) continue;
      const r2 = lifts.getRuntime(id);
      if (!r2 || !this._liftUsable(r2)) continue;
      // only a real alternative FOR THIS SKIER: a way down at his level, similar value, no worse way home
      const ek = gr.liftEdgeOf(id), e2 = ek >= 0 ? gr.edges[ek] : null, v2 = e2 ? e2.val : null;
      if (!v2 || v2.trap[L] || v2.vSki[L] < 0.5 * val.vSki[L]) continue;
      if (this._planFactor(a, e2.to, minutes) < 0.9 * plan0) continue;
      const w2 = lifts.estimatedWait(id) * QUEUE.SWITCH_RATIO;
      if (w2 < bw) { bw = w2; best = id; }
    }
    if (!best) return false;
    const ej = gr.liftEdgeOf(best);
    if (ej < 0) return false;
    const from = a.eLift;
    lifts.dequeue(from, a);
    lifts.noteSwitch(from, this._n(a));
    this.flow.switches++;
    this._think(a, 'switchedQueue', false, { alt: this._liftName(best) });
    // walk (straight, alternatives are <= 150 m apart) to the other bottom station, then queue there
    const e = gr.edges[ej], to = gr.nodes[e.from];
    a.node = gr.edges[ei].from;
    a.plan = ej; a.eKind = E_WALK; a.state = ST_WALK;
    a.toKey = to.key; a.toNode = e.from;
    a.wx = to.x + (g.rng() - 0.5) * 2; a.wz = to.z + (g.rng() - 0.5) * 2;
    a.wspeed = SKIER.WALK_SPEED;
    return true;
  }

  _stepRide(a, dt) {
    const g = this.game, lifts = g.lifts;
    const rt = lifts.getRuntime(a.eLift);
    if (!rt) { a.sit = false; a.state = ST_CHOOSE; a.timer = 0.3; a.node = -1; a.qDown = false; return; }
    const d = (lifts.simTime - a.rideStart) * rt.speed;
    if (a.qDown) { // riding down: the up ride played backwards on the down track, lands beside the bottom station
      if (d >= rt.length) {
        lifts.downExitSpot(a.eLift, _tmp);
        a.x = _tmp.x; a.y = _tmp.y; a.z = _tmp.z; a.yaw = _tmp.yaw;
        a.sit = false; a.pitch = 0; a.roll = 0; a.qDown = false;
        const gr = g.graph;
        let n = gr.nodeByKey('lb:' + a.eLift);
        if (n < 0) n = gr.nearestNode(a.x, a.z, 60);
        a.eKind = E_NONE;
        a.node = n;
        a.state = ST_CHOOSE; a.timer = 0.1 + g.rng() * 0.3;
        return;
      }
      lifts.positionAt(a.eLift, rt.length - d, _tmp, a.rideSeat, true);
      a.x = _tmp.x; a.y = _tmp.y + (a.sit ? SEAT_DY : 0); a.z = _tmp.z; a.yaw = _tmp.yaw;
      a.pitch = 0; a.roll = a.sit ? Math.sin(a.anim += dt * 2) * 0.03 : 0;
      return;
    }
    if (d >= rt.length) {
      lifts.exitSpot(a.eLift, _tmp);
      a.x = _tmp.x; a.y = _tmp.y; a.z = _tmp.z; a.yaw = _tmp.yaw;
      a.sit = false; a.pitch = 0; a.roll = 0;
      const gr = g.graph;
      let n = gr.nodeByKey('lt:' + a.eLift);
      if (n < 0) n = gr.nearestNode(a.x, a.z, 60);
      a.eKind = E_NONE;
      a.node = n;
      const sec = gr.sectorOf(n);
      if (sec >= 0) a.visited |= 1 << (sec & 31);
      a.state = ST_CHOOSE; a.timer = 0.1 + g.rng() * 0.3;
      return;
    }
    lifts.positionAt(a.eLift, d, _tmp, a.rideSeat);
    a.x = _tmp.x; a.y = _tmp.y + (a.sit ? SEAT_DY : 0); a.z = _tmp.z; a.yaw = _tmp.yaw;
    a.pitch = 0; a.roll = a.sit ? Math.sin(a.anim += dt * 2) * 0.03 : 0;
  }

  _stepSki(a, dt) {
    const g = this.game, pistes = g.pistes;
    const rt = pistes.getRuntime(a.ePiste);
    if (!rt) { this._backToNode(a); return; }
    // speed from local slope
    pistes.sampleAt(a.ePiste, a.s, _tmp, _dir);
    const h = Math.hypot(_dir.x, _dir.z) || 1;
    const slope = -_dir.y / h;
    const fit = FIT[a.level][a.eDiff];
    const factor = clamp(0.45 + slope * 2, 0.35, 1.25) * (fit < 0 ? 0.75 : 1);
    // crowding of the section (CROWD): the skier counts in it, and slows down when it is crowded
    let cx = 0;
    const cr = this._crowd2.get(a.ePiste);
    if (cr) {
      const i = Math.max(0, Math.min(cr.n - 1, (a.s / CROWD.BIN) | 0));
      cr.acc[i] += a.w * dt;
      cx = cr.x[i];
      if (cx > 0) { a.crowdX += cx * dt; this.flow.tCrowd += dt; this.flow.tCrowdX += cx * dt; }
    }
    a.crowdT += dt;
    const vt = PISTE.SKI_SPEED[a.level] * TRAVEL.SKI_SPEED_SCALE * factor * (1 - CROWD.SLOW * cx);
    a.v += (vt - a.v) * Math.min(1, dt * 1.4);
    const ds = a.v * dt;
    a.s += ds;
    const risk = this._risk.get(a.ePiste);
    if (risk !== undefined && g.rng() < this._injuryChance(a, risk) * dt) {
      a.s = Math.min(a.s, a.es1 - 0.5);
      this.injure(a);
      return;
    }
    a.phase += TAU * ds / a.wl;
    if (a.s >= a.es1) { this._finishRun(a); return; }
    pistes.sampleAt(a.ePiste, a.s, _tmp, _dir);
    const hh = Math.hypot(_dir.x, _dir.z) || 1;
    const lat = a.lat0 + a.amp * Math.sin(a.phase);
    const k = Math.exp(-dt * 2.2);
    a.cx *= k; a.cz *= k;
    const px = -_dir.z / hh, pz = _dir.x / hh;
    const nx = _tmp.x + px * lat + a.cx, nz = _tmp.z + pz * lat + a.cz;
    const mx = nx - a.x, mz = nz - a.z;
    const ml = Math.hypot(mx, mz);
    if (ml > 0.02) a.yaw = lerpAngle(a.yaw, Math.atan2(mx, mz), Math.min(1, dt * 9));
    a.x = nx; a.z = nz;
    a.y = g.pistes.surfaceAt(nx, nz) + 0.1;
    a.pitch = 0.3;
    a.roll = clamp(-Math.cos(a.phase) * a.amp * TAU / a.wl * 0.9, -0.5, 0.5);
  }

  // ------------------------------------------------------------------ flow: ticket / services
  _afterTicket(a) {
    const g = this.game, st = g.state, M = SKIER.MOOD;
    const price = st.prices.ticket;
    g.economy.earn(price * a.w, 'ticket');
    this._fxTicket(price);
    // ticket price vs fair price
    const fair = Math.max(1, g.economy.fairTicketPrice());
    const dm = clamp((fair - price) / fair * 20, M.ticketMin, M.ticketMax);
    this._feel(a, 'ticket', dm);
    if (dm <= -6) { this._think(a, 'expensiveTicket', false); this._note(a, 'complaints', 'expensiveTicket'); }
    else if (dm >= 4) { this._think(a, 'cheapTicket', true); this._note(a, 'compliments', 'cheapTicket'); }
    // weather
    const wk = st.weather.today;
    this._feel(a, 'weather', M.weather[wk] || 0);
    if (wk === 'storm') this._think(a, 'storm', false);
    else if (wk === 'sunny' && g.rng() < 0.4) this._think(a, 'sunny', true);
    if (g.weather && g.weather.isPowderDay && g.weather.isPowderDay()) {
      this._feel(a, 'snow', 5);
      this._think(a, 'powder', true);
      this._note(a, 'compliments', 'powder');
    }
    a.mood = clamp(a.mood, 0, 100);
    this._nextStep(a);
  }

  /** after ticket / rental / lesson: go rent, take a lesson or start skiing */
  _nextStep(a) {
    const g = this.game;
    if (a.needsGear && !a.hasGear) {
      const def = BUILDINGS.rental;
      if (!this._hasRoute(a, 'rental')) {
        a.hasGear = true; // skis anyway (rented elsewhere / own old pair), but unhappy
        this._feel(a, 'service', SKIER.MOOD.noRental, 0, true);
        this._think(a, 'noRental', false);
        this._note(a, 'complaints', 'noRental');
      } else if (a.budget < def.price) {
        a.hasGear = true; // lead: short on budget -> brings their own old pair; not a "no rental shop" complaint
      } else if (this._startGoal(a, G_RENTAL)) return;
    }
    if (a.wantsLesson) {
      a.wantsLesson = false;
      if (this._hasRoute(a, 'school') && a.budget >= BUILDINGS.school.price) { if (this._startGoal(a, G_SCHOOL)) return; }
      else if (g.state.buildings.every((b) => b.type !== 'school')) {
        this._think(a, 'noSchool', false);
        this._note(a, 'complaints', 'noSchool');
        this._feel(a, 'service', -3, 0, true);
      }
    }
    a.state = ST_CHOOSE; a.timer = 0.2 + g.rng() * 0.6;
  }

  _hasRoute(a, kind) {
    const r = this.game.graph.routeTo(kind);
    return a.node >= 0 && a.node < r.dist.length && r.dist[a.node] < INF_HALF;
  }

  _startGoal(a, goal) {
    a.goal = goal; a.balkFrom = 0;
    a.plan = -1; this._dropDest(a);
    return this._followRoute(a);
  }

  _matches(btype, goal) {
    switch (goal) {
      case G_FOOD: return btype === 'restaurant' || btype === 'summitRestaurant';
      case G_CAFE: return btype === 'cafe';
      case G_RENTAL: return btype === 'rental';
      case G_SCHOOL: return btype === 'school';
      default: return false;
    }
  }

  /** at a node with a goal: arrive, or take the next edge of the route table. returns false when no route */
  _followRoute(a) {
    const gr = this.game.graph;
    const node = gr.nodes[a.node];
    if (!node) return false;
    let r;
    if (a.goal === G_HOME) {
      // LIFT_MODEL §3.5: back to the OWN village (passing through others); multi-source only as a fallback
      const own = a.home >= 0 && !a.missed;
      if (own) {
        r = gr.routeHome(a.home, a.level, a.node);
        if (!(a.node < r.dist.length && r.dist[a.node] < INF_HALF)) { this._missReturn(a); r = gr.routeTo('home'); }
      } else r = gr.routeTo('home');
      if (node.kind === 'home' && (!own || a.missed || gr.homeIdxOfNode(a.node) === a.home)) {
        if (a.returning && !a.leaving && !a.missed && this.game.state.time.minutes < TIME.LAST_RIDE_MIN) {
          // back home in time (morning / midday return): go on skiing on this side
          a.returning = false; a.goal = G_NONE; a.state = ST_CHOOSE; a.timer = 0.3;
          return true;
        }
        this._finishHome(a); return true;
      }
    } else if (node.kind === 'building' && this._matches(node.btype, a.goal)) {
      this._enterBuilding(a, node);
      return true;
    } else r = gr.routeTo(GOAL_KIND[a.goal]);
    const e = a.node < r.next.length ? r.next[a.node] : -1;
    if (e < 0 || r.dist[a.node] > INF_HALF) {
      if (a.goal === G_HOME) this._goStuck(a);
      else { a.goal = G_NONE; a.noSeekUntil = this.simClock + 30; a.state = ST_CHOOSE; a.timer = 0.2; }
      return false;
    }
    this._takeEdge(a, e);
    return true;
  }

  /**
   * No way back to the own village any more (its lifts stopped, or the line was too long): if that way existed with
   * the lifts running, it is a "missed return": the skier goes to the nearest village and takes the shuttle (mood,
   * named thought, complaint on the bottleneck lift = largest average wait of the way back, day stats). Otherwise
   * (network changed, never had a way back) he simply goes to any village.
   */
  _missReturn(a) {
    const g = this.game, gr = g.graph;
    a.missed = true;
    const liftId = gr.homeBottleneck(a.home, a.node, this._waitOf);
    if (!liftId) return;
    this._feel(a, 'return', CHOICE.SHUTTLE_MOOD, liftId, true);   // its own cause: there may have been no line at all
    this._think(a, 'missedReturn', false, { village: gr.homeName(a.home) });
    this._note(a, 'complaints', 'missedReturn:' + liftId);
    const day = dayLiftStats(g.state);
    const n = this._n(a);
    day.missedReturns += n;
    day.missedBy[liftId] = (day.missedBy[liftId] || 0) + n;
    day.missedVillage[a.home] = (day.missedVillage[a.home] || 0) + n;
    g.lifts.noteMissedReturn(liftId, n);
    this.flow.missed++;
  }

  _enterBuilding(a, node) {
    const g = this.game;
    const def = BUILDINGS[node.btype];
    if (!def) { a.goal = G_NONE; a.state = ST_CHOOSE; a.timer = 0.2; return; }
    a.bid = node.ref;
    a.state = a.goal === G_RENTAL ? ST_RENTAL : a.goal === G_SCHOOL ? ST_LESSON : ST_EAT;
    a.eKind = E_NONE;
    if (g.buildings.tryEnter(node.ref, a.w)) {
      a.inside = true; a.vis = false; a.timer = def.service; a.retries = 0;
    } else {
      a.retries++;
      if (a.retries > 4) {
        this._feel(a, a.goal === G_FOOD || a.goal === G_CAFE ? 'food' : 'service', -2, node.ref, true);
        this._think(a, 'fullHouse', false);
        a.retries = 0;
        const wasGoal = a.goal;
        a.goal = G_NONE; a.noSeekUntil = this.simClock + 40;
        if (wasGoal === G_RENTAL) { a.hasGear = true; this._feel(a, 'service', SKIER.MOOD.noRental, 0, true); }
        a.state = ST_CHOOSE; a.timer = 0.3;
      } else {
        a.inside = false; a.timer = 2 + g.rng() * 2; // wait outside, then retry
      }
    }
  }

  _finishService(a) {
    const g = this.game, M = SKIER.MOOD;
    const b = g.state.buildings.find((x) => x.id === a.bid);
    g.buildings.leave(a.bid, a.w);
    a.inside = false; a.vis = true;
    const def = b && BUILDINGS[b.type];
    const goal = a.goal;
    a.goal = G_NONE;
    if (def) {
      if (goal === G_RENTAL) {
        // premium skis (BUILDING_UPGRADES.rental): dearer and nicer, for the renters who can afford them
        const extra = upgradeSum(b, 'price');
        const price = extra > 0 && a.budget >= def.price + extra ? def.price + extra : def.price;
        if (a.budget >= price) {
          a.budget -= price; g.economy.earn(price * a.w, 'rental'); g.buildings.recordSale(a.bid, price * a.w);
          a.hasGear = true;
          if (price > def.price) this._feel(a, 'service', upgradeSum(b, 'mood'));
        } else { a.hasGear = true; this._feel(a, 'service', M.noRental); this._think(a, 'noRental', false); this._note(a, 'complaints', 'noRental'); }
      } else if (goal === G_SCHOOL) {
        const price = def.price;
        if (a.budget >= price) {
          a.budget -= price; g.economy.earn(price * a.w, 'school'); g.buildings.recordSale(a.bid, price * a.w);
          this._feel(a, 'service', def.mood);
          if (a.level === 0) a.conf = Math.min(1, a.conf + CHOICE.CONF_LESSON);
          this._think(a, 'lessonDone', true);
          this._note(a, 'compliments', 'lesson');
        }
      } else if (goal === G_FOOD || goal === G_CAFE) {
        const fm = g.state.prices.foodMult;
        const price = Math.round(def.price * fm * 100) / 100;
        if (a.budget >= price) {
          a.budget -= price; g.economy.earn(price * a.w, 'food'); g.buildings.recordSale(a.bid, price * a.w);
          this.stats.meals++;
          if (b.type === 'cafe') { a.cold = 0; a.hunger = Math.max(0, a.hunger - 0.35); }
          else { a.hunger = 0; a.cold = Math.max(0, a.cold - 0.3); }
          this._feel(a, 'food', def.mood + M.foodPriceFactor * (fm - 1) + this._upgradeMood(b), a.bid);
          if (def.mood >= 5 || g.rng() < 0.4) { this._think(a, b.type === 'cafe' ? 'goodCafe' : 'goodFood', true); }
          if (def.mood >= 5 && g.rng() < 0.5) this._note(a, 'compliments', 'goodFood');
          if (fm > 1.25) { this._think(a, 'expensiveFood', false); this._note(a, 'complaints', 'expensiveFood'); }
          a.starving = false;
        } else {
          a.noMoney = true;
          this._feel(a, 'food', -3, a.bid);
          this._think(a, 'broke', false);
          this._note(a, 'complaints', 'expensiveFood');
        }
      }
    }
    a.mood = clamp(a.mood, 0, 100);
    if (goal === G_RENTAL) this._nextStep(a);
    else { a.state = ST_CHOOSE; a.timer = 0.3; }
  }

  // ------------------------------------------------------------------ flow: decisions at nodes
  _resolveArrival(a) {
    const gr = this.game.graph;
    let n = a.toKey ? gr.nodeByKey(a.toKey) : -1;
    if (n < 0) n = gr.nearestNode(a.x, a.z, 80);
    a.node = n; a.eKind = E_NONE;
    if (n < 0) { this._goStuck(a); return; }
    this._arriveNode(a);
  }

  _arriveNode(a) {
    const gr = this.game.graph;
    if (a.goal !== G_NONE) { this._followRoute(a); return; }
    if (a.plan >= 0) {
      const pe = gr.edges[a.plan];
      if (pe && pe.usable) {
        if (pe.from === a.node) { const p = a.plan; a.plan = -1; this._takeEdge(a, p); return; }
        const w = this._walkToward(a.node, pe.from);
        if (w >= 0) { this._takeEdge(a, w); return; }
      }
      a.plan = -1;
    }
    a.pitch = 0; a.roll = 0;
    if (gr.nodes[a.node].kind === 'junction') { a.state = ST_CHOOSE; this._decide(a); return; }
    a.state = ST_CHOOSE;
    a.timer = 0.05 + this.game.rng() * 0.2;
  }

  _backToNode(a) {
    const gr = this.game.graph;
    a.eKind = E_NONE; a.plan = -1;
    a.node = gr.nearestNode(a.x, a.z, 120);
    a.state = ST_CHOOSE; a.timer = 0.2; a.pitch = 0; a.roll = 0;
  }

  _walkToward(from, target) {
    const gr = this.game.graph, E = gr.edges;
    const o1 = gr.out[from];
    for (const ei of o1) { const e = E[ei]; if (e.kind === 'walk' && e.to === target) return ei; }
    for (const ei of o1) {
      const e = E[ei]; if (e.kind !== 'walk') continue;
      for (const e2i of gr.out[e.to]) { const e2 = E[e2i]; if (e2.kind === 'walk' && e2.to === target) return ei; }
    }
    for (const ei of o1) {
      const e = E[ei]; if (e.kind !== 'walk') continue;
      for (const e2i of gr.out[e.to]) {
        const e2 = E[e2i]; if (e2.kind !== 'walk') continue;
        for (const e3i of gr.out[e2.to]) { const e3 = E[e3i]; if (e3.kind === 'walk' && e3.to === target) return ei; }
      }
    }
    return -1;
  }

  _decide(a) {
    const g = this.game, gr = g.graph, rng = g.rng, st = g.state;
    if (a.node < 0 || a.node >= gr.nodes.length) {
      a.node = gr.nearestNode(a.x, a.z, 120);
      if (a.node < 0) { this._goStuck(a); return; }
    }
    const node = gr.nodes[a.node];
    // decorations around this node
    if (a.lastDecor !== a.node && g.decorations) {
      a.lastDecor = a.node;
      const bonus = g.decorations.moodBonusAt(node.x, node.z);
      if (bonus > 0) {
        this._feel(a, 'welcome', bonus * SKIER.MOOD.decor, 0, true);
        if (bonus >= 2.5 && rng() < 0.3) { this._think(a, 'cozy', true); this._note(a, 'compliments', 'cozy'); }
      }
    }
    // leave?
    if (!a.leaving) {
      if (a.fatigue >= 1) { a.leaving = true; this.flow.tired++; this._think(a, 'tired', false); }
      else if (st.time.minutes >= TIME.LAST_RIDE_MIN) a.leaving = true;
      else if (a.mood <= 10) { a.leaving = true; this.flow.lvSad++; this._think(a, 'leavingSad', false); }
    }
    // way back to the own village (LIFT_MODEL §3.5): when it needs a lift and reaching the line of its last lift (with
    // the lines) takes about the time left before 16:30, head back now (the ride and the runs after it may end later). Checked at every decision (a cross-valley round trip can exceed a whole
    // day at this time scale, so waiting for RETURN_FROM would strand them); from RETURN_FROM on the day ends at the
    // village, before that the skier goes on skiing on his own side.
    if (!a.leaving && a.home >= 0) {
      if (a.returning && a.goal === G_HOME) { this._followRoute(a); return; }
      const hr = gr.homeRoute(a.home, a.node, a.level, _home);
      const tLeft = (homeDeadline(hr) - st.time.minutes) / MIN_PER_S;
      const tBack = hr.time;
      if (tBack > 0 && tBack < INF_HALF && hr.board * (1 + CHOICE.RETURN_MARGIN_PCT) + CHOICE.RETURN_MARGIN >= tLeft && hr.lift) {
        a.returning = true;
        if (st.time.minutes >= CHOICE.RETURN_FROM) { a.leaving = true; this.flow.lvRush++; }
        this.flow.homeRush++;
        this._think(a, 'homeRush', false, { village: gr.homeName(a.home) });
        if (!a.leaving) { a.goal = G_HOME; a.plan = -1; a.balkFrom = 0; this._dropDest(a); this._followRoute(a); return; }
      }
    }
    if (a.leaving) { this._startLeaving(a); return; }

    // needs
    if (this.simClock >= a.noSeekUntil) {
      if (a.hunger >= SKIER.HUNGER_SEEK && !a.noMoney) {
        const food = gr.routeTo('food'), cafe = gr.routeTo('cafe');
        const df = food.dist[a.node], dc = cafe.dist[a.node];
        if (df < INF_HALF || dc < INF_HALF) {
          this._startGoal(a, df < INF_HALF ? G_FOOD : G_CAFE);
          return;
        }
        if (!a.starving && a.hunger >= 0.9) {
          a.starving = true;
          this._think(a, 'noFood', false);
          this._note(a, 'complaints', 'hungry');
        }
      }
      if (a.cold >= SKIER.COLD_SEEK && !a.noMoney) {
        const food = gr.routeTo('food'), cafe = gr.routeTo('cafe');
        const df = food.dist[a.node], dc = cafe.dist[a.node];
        if (dc < INF_HALF || df < INF_HALF) {
          this._startGoal(a, dc < INF_HALF ? G_CAFE : G_FOOD);
          return;
        }
        if (!a.chilled && a.cold >= 0.9) {
          a.chilled = true;
          this._think(a, 'noCafe', false);
          this._note(a, 'complaints', 'cold');
        }
      }
    }

    // day plan: on the way to the lift picked at arrival, or (first choice of the day) pick it over the whole domain
    if (a.dest) { if (this._followDest(a)) return; }
    else if (!a.planned && a.rides === 0 && a.conf >= 1 && this.dayPlan) {
      a.planned = true;
      if (this._planDay(a)) return;
    }

    // pick the next piste / lift (LIFT_MODEL §3.3: pleasure per minute for lifts, fit x anticipation for pistes)
    const n = this._gather(a, node);
    if (n === 0) { a.leaving = true; this.flow.lvNoExit++; this._startLeaving(a, true); return; }
    const L = a.level, lifts = g.lifts, E = gr.edges;
    const minutes = st.time.minutes;
    // pass 1: is there a compatible piste here (mixed node), a carpet (first-timers)?
    let hasPiste = false, hasCarpet = false;
    for (let i = 0; i < n; i++) {
      const e = E[this._ce[i]];
      if (e.kind === 'piste') { if (FIT[L][e.difficulty] >= 0 && gr.exitAt(e.to, L)) hasPiste = true; }
      else if (a.conf < 1) { const rt = lifts.getRuntime(e.liftId); if (rt && rt.type === 'carpet') hasCarpet = true; }
    }
    let total = 0, useful = 0, trapSeen = 0, blocked = 0, noWay = 0, tooFar = 0;
    for (let i = 0; i < n; i++) {
      const e = E[this._ce[i]];
      let w;
      if (e.kind === 'piste') {
        w = this._scorePiste(a, e, L);
        if (FIT[L][e.difficulty] >= 0) useful++;
        // joining a piste on foot is only worth the skiing it gives (CHOICE.WALK_JOIN_V): never a walk to the flat
        // tail of a piste that ends at the lift next door, nor a walk back up to ski the same 30 m again
        if (this._cw[i] >= 0) w *= clamp((Math.max(0, -e.dy) + gr.vDownAt(e.to, L)) / CHOICE.WALK_JOIN_V, CHOICE.WALK_JOIN_MIN, 1);
      } else {
        w = this._scoreLift(a, e, L, this._cc[i], hasPiste, hasCarpet, minutes);
        const val = e.val;
        if (val && val.trap[L]) { if (val.vW > 0) trapSeen = e.liftId; } else if (!val || val.vSki[L] > 0 || val.vLink[L] > 0) useful++;
      }
      if (this._plan <= CHOICE.PLAN_NO_WAY_BACK) { blocked++; if (this._noWay) noWay++; else if (this._tooFar) tooFar++; }
      w /= 1 + this._cc[i] / CHOICE.WALK_COST;
      w *= CHOICE.NOISE[0] + NOISE_SPAN * rng();
      this._cwt[i] = w;
      total += w;
    }
    // "another option" (balking allowed, normal patience) = at least 2 candidates within 15 % of the best weight
    let wMax = 0, nGood = 0;
    for (let i = 0; i < n; i++) if (this._cwt[i] > wMax) wMax = this._cwt[i];
    for (let i = 0; i < n; i++) if (this._cwt[i] >= 0.15 * wMax) nGood++;
    a.hasOther = useful >= 2 && nGood >= 2;
    // every option leads somewhere the way home no longer fits in the day (a 13:00 arrival in a valley village whose
    // gondola takes hours): go home now
    if (blocked === n) {
      a.leaving = true; this.flow.lvBlocked++;
      // no way back at all from up there (valley run closed, lift that cannot be ridden down) / not enough time left
      // (or never: the trip up there and back, with one run, does not fit in a whole ski day)
      if (noWay && a.home >= 0) this._think(a, 'noWayBack', false, { village: gr.homeName(a.home) });
      else if (tooFar === n && a.home >= 0) this._think(a, 'tooFar', false, { village: gr.homeName(a.home) });
      else this._think(a, 'tooLate', false);
      this._startLeaving(a);
      return;
    }
    // nothing at my level here (no compatible piste, every lift a trap / useless): sometimes give up for the day
    if (useful === 0 && a.runs >= 0) {
      if (rng() < 0.4) {
        a.leaving = true; this.flow.lvNothing++;
        if (trapSeen) this._think(a, 'trapTop', false);
        else this._think(a, 'nothingForMe', false);
        this._note(a, 'complaints', 'tooHard');
        this._startLeaving(a);
        return;
      }
    }
    if (!(total > 0)) { a.leaving = true; this.flow.lvNoExit++; this._startLeaving(a, true); return; }
    let r = rng() * total, pick = 0;
    for (let i = 0; i < n; i++) { r -= this._cwt[i]; if (r <= 0) { pick = i; break; } pick = i; }
    const ei = this._ce[pick], wi = this._cw[pick];
    const pe = E[ei];
    // thoughts about the choice (named, so the player knows where to act)
    if (a.balkFrom) {
      const alt = pe.kind === 'lift' ? this._liftName(pe.liftId) : this._pisteName(pe.pisteId);
      if (pe.kind !== 'lift' || pe.liftId !== a.balkFrom) this._think(a, 'wentElsewhere', false, { name: this._liftName(a.balkFrom), alt });
      a.balkFrom = 0;
    }
    if (pe.kind === 'lift') {
      const val = pe.val;
      if (val && val.baseTop >= 0 && !(a.visited & (1 << (val.baseTop & 31))) && a.explore > 0.5 && rng() < 0.3) {
        this._think(a, 'newSector', true, { sector: gr.sectorName(val.baseTop) });
      }
    } else if (trapSeen && L === 0 && rng() < 0.15) this._think(a, 'trapTop', false);
    if (pe.kind !== 'lift') a.balkN = 0;
    if (wi >= 0) { a.plan = ei; this._takeEdge(a, wi); } else { a.plan = -1; this._takeEdge(a, ei); }
  }

  /**
   * Day plan (first choice of the day, from the village / lodging / rental shop): every lift of the domain this skier
   * can reach is a candidate, not only those a few steps away. The way there comes from graph.planTree (walks, pistes
   * of his level, lifts; felt time `c`, metres skied on the way `G`). Over a morning horizon H the skier expects
   *   U = (G + max(0, H - c) x u) / H        u = the lift's pleasure per second (_scoreLift, with its line and the
   *                                              skiers already heading there counted in it)
   * and picks with weight (U / RATE_REF)^SHARPNESS x noise, like any lift choice. So a lift next door wins when it is as
   * good, but a better or emptier lift reached by skiing down a piste (or after a short lift and a run) gets its share,
   * and the morning crowd spreads over the bases. Beginners still learning (conf < 1) keep the carpet logic.
   * @returns {boolean} true when the skier set off (a.dest / a.path), false = choose locally as usual
   */
  _planDay(a) {
    const g = this.game, gr = g.graph, lifts = g.lifts, rng = g.rng;
    const minutes = g.state.time.minutes;
    if (a.node < 0 || minutes >= TIME.LAST_RIDE_MIN) return false;
    const L = a.level;
    const H = Math.min(CHOICE.PLAN_HORIZON, TIME.LAST_RIDE_MIN - minutes) / MIN_PER_S;
    if (!(H > 1)) return false;
    // skiers already on their way through / to a lift count in its line (else the whole morning rush picks the same
    // lift, or the same short lift on the way to it)
    const head = this._headN || (this._headN = new Map());
    head.clear();
    const E = gr.edges;
    for (const o of this.agents) {
      if (!o.active || !o.dest) continue;
      for (let i = o.pathI; i < o.pathN; i++) {
        const pe = E[o.path[i]];
        if (pe && pe.kind === 'lift') head.set(pe.liftId, (head.get(pe.liftId) || 0) + 1);
      }
    }
    const tree = gr.planTree(a.node, L, this.simClock, this._lineWait || (this._lineWait = (id) => this._seenWait(id)));
    if (!tree) return false;
    const cost = tree.cost, gain = tree.gain;
    const cand = this._pc || (this._pc = []), cw = this._pw || (this._pw = []);
    cand.length = 0; cw.length = 0;
    let total = 0;
    for (const l of g.state.lifts) {
      const ei = gr.liftEdgeOf(l.id);
      if (ei < 0) continue;
      const e = E[ei];
      // a trap for this level (no way down for him from the top) only next door, x CHOICE.TRAP like on the spot
      if (!e.usable || !e.val || (e.val.trap[L] && !tree.foot[e.from])) continue;
      const c = cost[e.from];
      if (!(c < H)) continue;
      const rt = lifts.getRuntime(l.id);
      if (!rt || !this._liftUsable(rt)) continue;
      this._u = 0;
      const w0 = this._scoreLift(a, e, L, 0, false, false, minutes, head.get(l.id) || 0);
      if (!(w0 > 0) || this._plan <= CHOICE.PLAN_NO_WAY_BACK || !(this._u > 0)) continue;
      const U = (Math.max(0, gain[e.from]) + (H - c) * this._u) / H;
      // same weight as _scoreLift (its trap / ban factors kept) with U in place of u
      const w = w0 * Math.pow(U / this._u, CHOICE.SHARPNESS) * (CHOICE.NOISE[0] + NOISE_SPAN * rng());
      if (!(w > 0)) continue;
      cand.push(ei); cw.push(w); total += w;
    }
    if (!(total > 0)) return false;
    let r = rng() * total, pick = cand.length - 1;
    for (let i = 0; i < cand.length; i++) { r -= cw[i]; if (r <= 0) { pick = i; break; } }
    const ei = cand[pick], e = E[ei];
    // path: tree edges from the root to the lift bottom, then the lift itself
    let n = 0, v = e.from;
    const path = a.path;
    path[n++] = ei;
    while (v !== a.node) {
      const pe = tree.prev[v];
      if (pe < 0 || n >= PLAN_PATH_MAX) return false;
      path[n++] = pe; v = E[pe].from;
    }
    path.subarray(0, n).reverse();
    a.dest = e.liftId; a.pathI = 0; a.pathN = n; a.destVer = gr.version; a.plan = -1;
    // telemetry: plans whose way rides another lift or skis a piste first (planFar), skis a piste (planSki)
    this.flow.plans++;
    let far = false, ski = false;
    for (let i = 0; i < n - 1; i++) { const k = E[path[i]].kind; if (k !== 'walk') far = true; if (k === 'piste') ski = true; }
    if (far) this.flow.planFar++;
    if (ski) this.flow.planSki++;
    return this._followDest(a);
  }

  /** next edge of the day plan; false (plan dropped) when the skier is no longer on it or the network changed */
  _followDest(a) {
    const gr = this.game.graph;
    if (!a.dest) return false;
    if (a.destVer !== gr.version || a.pathI >= a.pathN) { this._dropDest(a); return false; }
    const ei = a.path[a.pathI];
    const e = gr.edges[ei];
    if (!e || e.from !== a.node || !e.usable) { this._dropDest(a); return false; }
    if (e.kind === 'lift') {
      const rt = this.game.lifts.getRuntime(e.liftId);
      if (!rt || !this._liftUsable(rt)) { this._dropDest(a); return false; }
    }
    a.pathI++;
    if (a.pathI >= a.pathN) this._dropDest(a);   // the target itself: from its line on, a skier like any other
    a.plan = -1;
    this._takeEdge(a, ei);
    return true;
  }

  _dropDest(a) { a.dest = 0; a.pathI = 0; a.pathN = 0; a.destVer = -1; }

  /** wait (s-sim) a skier expects at a lift on his way: the line he would see (+ skiers heading there) or its average */
  _seenWait(liftId) {
    const rt = this.game.lifts.getRuntime(liftId);
    if (!rt) return 0;
    const N = rt.queue.length + ((this._headN && this._headN.get(liftId)) || 0);
    return Math.max(rt.waitEma || 0, N * ((1 - QUEUE.PERCEIVE_LEN_W) / rt.throughput + QUEUE.PERCEIVE_LEN_W));
  }

  /**
   * "Plan" factor of a lift top (LIFT_MODEL §3.3/3.5): a top from which the way home needs a lift loses its appeal
   * when the way to its last lift (with the lines) no longer fits before that lift stops boarding, with the margins of
   * the return trigger (the ride and the runs down after it do not need to fit before 16:30). Skiing
   * down to the village is always possible, so tops with a lift-free way home keep 1.
   */
  _planFactor(a, top, minutes, extra = 0) {   // extra: s-sim spent before `top` is reached / after it, before heading back
    this._noWay = false; this._tooFar = false;
    if (a.home < 0) return 1;
    const gr = this.game.graph;
    const hr = gr.homeRoute(a.home, top, a.level, _home);
    const back = hr.time;
    if (back >= INF_HALF) { this._noWay = true; return CHOICE.PLAN_NO_WAY_BACK; }
    if (!(back > 0) || !hr.lift) return 1;
    const need = hr.board * (1 + CHOICE.RETURN_MARGIN_PCT) + CHOICE.RETURN_MARGIN + extra;
    const slack = (homeDeadline(hr) - minutes) / MIN_PER_S - need;
    if (slack <= 0 && (homeDeadline(hr) - TIME.LIFTS_OPEN_MIN) / MIN_PER_S <= need) this._tooFar = true; // not even in a whole day
    const S = CHOICE.PLAN_SLACK;
    return slack >= S ? 1 : slack > 0 ? Math.max(0.05, slack / S) : CHOICE.PLAN_NO_WAY_BACK;
  }

  /** piste weight: CHOICE_WEIGHT[fit] x snow, x anticipation of what follows, x dead end, x novelty, x plan (§3.3) */
  _scorePiste(a, e, L) {
    const gr = this.game.graph;
    const fit = FIT[L][e.difficulty];
    let w = CHOICE_WEIGHT[fit];
    if (e.pisteId === a.lastPiste && !(e.s0 > 0 && Math.abs(e.s0 - a.es1) < 1)) w *= 0.35;
    w *= 0.7 + 0.3 * this._pisteQuality(e.pisteId);
    const cr = this._crowd2.get(e.pisteId);   // a crowded piste: another one when there is a choice (CROWD.AVOID)
    if (cr && cr.ema > 1) w *= 1 - CROWD.AVOID * Math.min(1, (cr.ema - 1) / (CROWD.FULL - 1));
    w *= 0.6 + 0.4 * Math.min(1, (Math.max(0, -e.dy) + gr.vDownAt(e.to, L)) / 150);
    if (!gr.exitAt(e.to, L)) w *= 0.05;
    const rp = a.recentPistes;
    let seen = false;
    for (let k = 0; k < 8; k++) if (rp[k] === e.pisteId) { seen = true; break; }
    if (!seen) w *= 1 + 0.3 * a.explore;
    // a piste down into a valley from which the way home needs a lift: same "Plan" as a lift top (this run counted)
    const pf = this._planFactor(a, e.to, this.game.state.time.minutes, e.cost * (BOARD_SKI_K[L] || 1));
    this._plan = pf;
    return w * pf;
  }

  /**
   * lift weight = (pleasure per second / RATE_REF)^SHARPNESS x trap x mixed node (LIFT_MODEL §3.3). The wait is the one
   * the skier SEES (line length, not throughput), without the per-skier noise of §3.4 (that one is drawn at the line).
   */
  _scoreLift(a, e, L, walk, hasPiste, hasCarpet, minutes, extraQ = 0) {
    const g = this.game, gr = g.graph, lifts = g.lifts;
    const rt = lifts.getRuntime(e.liftId);
    const val = e.val;
    this._plan = 1; this._noWay = false; this._tooFar = false; this._u = 0;
    if (!rt || !val) { // no value card yet (should not happen): historical fit weight
      return CHOICE_WEIGHT[gr.liftFitness(e, L)] / (1 + lifts.estimatedWait(e.liftId) / (2 * QUEUE.GREEN));
    }
    // a trap (no way down at my level from the top) is scored like the lift looks to everybody (vW) x CHOICE.TRAP,
    // so it stays ~50x less attractive than a real option at any time of the day
    const trap = val.trap[L];
    // no run of its own (gondola up to a village / mid station): worth the best lift up there (transport value)
    const link = !trap && !(val.vSki[L] > 0) && val.vLink[L] > 0;
    // a link is taken for a few laps up there (LINK_LAPS), not for one: its ride is spread over them
    const laps = link ? Math.max(1, CHOICE.LINK_LAPS || 1) : 1;
    const V = trap ? val.vW : link ? val.vLink[L] * CHOICE.LINK_V * laps : val.vSki[L];
    let w;
    if (!(V > 0)) w = 0.001;
    else {
      const def = rt.def;
      const N = rt.queue.length + extraQ;   // extraQ: skiers already heading there (day plan)
      const tSeen = N * ((1 - QUEUE.PERCEIVE_LEN_W) / rt.throughput + QUEUE.PERCEIVE_LEN_W);
      const T = CHOICE.WALK_AV * walk + CHOICE.WAIT_AV * tSeen + rt.rideTime * (1 - CHOICE.COMFORT_RIDE * def.comfort) + (link ? val.tLink[L] * laps : val.tDown[L]);
      let u = V / Math.max(1, T);
      const vis = a.visited, ex = a.explore;
      u *= 1 + ex * ((val.baseTop >= 0 && !(vis & (1 << (val.baseTop & 31))) ? CHOICE.NOVEL_TOP : 0)
        + CHOICE.NEW_BASES * Math.min(1, popcount(val.basesAhead[L] & ~vis) / 3));
      if (minutes < CHOICE.MORNING_END) { const vm = gr.vSkiMax[L]; if (vm > 0) u *= 1 + CHOICE.MORNING_UP * V / vm; }
      // a transport lift is worth it only if there is time for one lap up there (tLink) before heading home; the line
      // and the ride up come first
      const pf = this._planFactor(a, e.to, minutes, (link ? val.tLink[L] : 0) + tSeen + rt.rideTime);
      this._plan = pf;
      u *= pf;
      u *= 1 + 0.06 * def.comfort;
      if (L === 0 && !def.beginnerFriendly) u *= 0.3;
      if (hasCarpet) u *= rt.type === 'carpet' ? CHOICE.CARPET_BOOST : Math.max(0.1, a.conf);
      if (e.liftId === a.favLift) u *= 1 + CHOICE.FAV * (1 - ex);
      else if (e.liftId === a.lastLift) u *= 1 - CHOICE.REPEAT_EXPLORER * ex;
      this._u = u;
      w = Math.pow(u / CHOICE.RATE_REF, CHOICE.SHARPNESS);
      if (hasPiste) w *= CHOICE.MIXED_LIFT;
      if (trap) w *= CHOICE.TRAP;
    }
    if (e.liftId === a.banLift && this.simClock < a.banUntil) w *= 0.001;
    return w;
  }

  _startLeaving(a, noExit) {
    const g = this.game;
    if (!a.leaveNoted) {
      a.leaveNoted = true;
      if (a.mood >= 70 && g.rng() < 0.4) this._think(a, 'leavingHappy', true);
      else if (a.mood < 35 && g.rng() < 0.5) this._think(a, 'leavingSad', false);
    }
    a.goal = G_HOME; a.plan = -1; a.balkFrom = 0; this._dropDest(a);
    void noExit;
    this._followRoute(a);
  }

  _finishHome(a) {
    const g = this.game;
    if (a.missed) this.flow.shuttle++;
    else if (a.lodgeId) {
      const d = g.buildings.doorPosition(a.lodgeId, _tmp);
      if (d) {
        const dist = Math.hypot(d.x - a.x, d.z - a.z);
        if (dist > 5 && dist < 250) {
          a.tx = d.x; a.tz = d.z; a.stuckMode = 2; a.state = ST_STUCK; a.eKind = E_NONE; a.goal = G_HOME;
          return;
        }
      }
    }
    this._despawn(a, true);
  }

  /**
   * No way home from here: the skier is "lost" (a "?" bubble floats over his head), walks to the nearest network node
   * that does lead home and re-routes. Falls back to walking all the way to the village and leaving.
   */
  _goStuck(a) {
    const g = this.game, gr = g.graph;
    if (a.state === ST_STUCK) return;
    if (!a.lostCounted) {
      a.lostCounted = true;
      this.stats.stuck++;
      const today = g.state.stats.today;
      today.lostSkiers = (today.lostSkiers || 0) + 1;
      this._feel(a, 'rescue', SKIER.MOOD.stuckWalking, a.lastPiste, true);
      this._think(a, 'stuck', false);
      this._note(a, 'complaints', 'stuck');
    }
    a.goal = G_HOME; a.eKind = E_NONE; a.plan = -1; a.sit = false; a.vis = true; a.inside = false; a.injPiste = 0;
    a.stuckTries++;
    let rn = a.stuckTries <= 2 ? this._recoveryNode(a) : -1;
    a.stuckMode = 1; a.stuckNode = rn; a.rescuer = -1;
    if (rn >= 0) { const n = gr.nodes[rn]; a.tx = n.x; a.tz = n.z; }
    else {
      const hn = gr.nodes[gr.nearestHome(a.x, a.z)];
      a.tx = hn ? hn.x : a.x; a.tz = hn ? hn.z : a.z;
      a.stuckMode = 3; // nothing leads home: walk to the village (a "?" is still shown) and leave
    }
    a.state = ST_STUCK;
  }

  /** nearest live node (<= 450 m) from which the route home exists, excluding the node we are lost at */
  _recoveryNode(a) {
    const gr = this.game.graph;
    const r = gr.routeTo('home');
    let best = -1, bd = 450 * 450;
    for (const n of gr.nodes) {
      if (n.dead || n.id === a.node || n.id >= r.dist.length || r.dist[n.id] >= INF_HALF) continue;
      if (n.kind === 'building') continue;
      const d = (n.x - a.x) * (n.x - a.x) + (n.z - a.z) * (n.z - a.z);
      if (d < bd) { bd = d; best = n.id; }
    }
    return best;
  }

  // ------------------------------------------------------------------ candidates
  /** gather candidate piste/lift edges reachable from `node` directly or after <= 2 short walks */
  _gather(a, node) {
    const g = this.game, gr = g.graph, E = gr.edges, O = gr.out;
    if (!this._stamp || this._stamp.length < E.length) this._stamp = new Int32Array(E.length + 64);
    const stamp = this._stamp;
    const mark = ++this._stampN;
    let n = 0;
    const ce = this._ce, cw = this._cw, cc = this._cc;
    const add = (ei, first, cost) => {
      if (n >= 96) return;
      const e = E[ei];
      if (e.kind === 'walk' || e.kind === 'down' || !e.usable || stamp[ei] === mark) return; // riding down: never for fun
      if (e.kind === 'lift') {
        const rt = g.lifts.getRuntime(e.liftId);
        if (!rt || !this._liftUsable(rt)) return;
      }
      stamp[ei] = mark;
      ce[n] = ei; cw[n] = first; cc[n] = cost; n++;
    };
    const o0 = O[node.id];
    for (const ei of o0) add(ei, -1, 0);
    for (const wi of o0) {
      const w = E[wi]; if (w.kind !== 'walk') continue;
      for (const ei of O[w.to]) add(ei, wi, w.cost);
    }
    for (const wi of o0) {
      const w = E[wi]; if (w.kind !== 'walk') continue;
      for (const w2i of O[w.to]) {
        const w2 = E[w2i];
        if (w2.kind !== 'walk' || w2.to === node.id) continue;
        for (const ei of O[w2.to]) add(ei, wi, w.cost + w2.cost);
      }
    }
    return n;
  }

  _liftUsable(rt) {
    const g = this.game;
    return rt.rec.open !== false && !(g.weather && g.weather.windClosed(rt.type)) && g.state.time.minutes < TIME.LAST_RIDE_MIN;
  }

  _pisteQuality(id) {
    for (const p of this.game.state.pistes) if (p.id === id) return p.quality == null ? 1 : p.quality;
    return 1;
  }

  // ------------------------------------------------------------------ edge traversal
  _takeEdge(a, ei) {
    const g = this.game, gr = g.graph;
    const e = gr.edges[ei];
    if (!e) { this._backToNode(a); return; }
    const to = gr.nodes[e.to];
    a.toKey = to.key; a.toNode = e.to;
    if (e.kind === 'walk') {
      a.eKind = E_WALK; a.state = ST_WALK;
      a.wx = to.x + (g.rng() - 0.5) * 2; a.wz = to.z + (g.rng() - 0.5) * 2;
      a.wspeed = SKIER.WALK_SPEED;
    } else if (e.kind === 'piste') {
      const rt = g.pistes.getRuntime(e.pisteId);
      if (!rt) { this._backToNode(a); return; }
      a.eKind = E_PISTE; a.state = ST_SKI;
      a.ePiste = e.pisteId; a.es0 = e.s0; a.es1 = e.s1; a.eDiff = e.difficulty; a.s = e.s0;
      a.crowdX = 0; a.crowdT = 0;
      a.v = 1.5;
      const hw = rt.width / 2;
      a.lat0 = (g.rng() * 2 - 1) * hw * 0.3;
      a.amp = Math.min(rt.width * 0.17 * (1.25 - 0.18 * a.level), hw * 0.55);
      a.wl = WAVELENGTH[a.level] * (0.85 + g.rng() * 0.3);
      a.phase = g.rng() * TAU;
      g.pistes.sampleAt(e.pisteId, e.s0, _tmp);
      let cx = a.x - _tmp.x, cz = a.z - _tmp.z;
      const cl = Math.hypot(cx, cz);
      if (cl > 25) { cx *= 25 / cl; cz *= 25 / cl; }
      a.cx = cx; a.cz = cz;
      a.vis = true;
    } else if (e.kind === 'down') {
      // riding down on the way home (route tables only): line at the top station, never balks / gives up
      if (g.lifts.enqueueDown(e.liftId, a) < 0) { this._backToNode(a); return; }
      a.eKind = E_LIFT; a.state = ST_QUEUE; a.qDown = true;
      a.eLift = e.liftId; a.checkT = QUEUE.CHECK_EVERY; a.patience = Infinity; a.perceived = 0;
    } else {
      if (!this._joinLine(a, e)) return;
      a.eKind = E_LIFT; a.state = ST_QUEUE; a.qDown = false;
      a.eLift = e.liftId; a.checkT = QUEUE.CHECK_EVERY; a.switchT = QUEUE.SWITCH_EVERY;
      g.lifts.enqueue(e.liftId, a);
    }
  }

  /**
   * At the bottom station (LIFT_MODEL §3.4): perceived wait Tp = N x (0.7/thr + 0.3) x lognormal(0.25) against the
   * personal patience Pmax. Tp > Pmax -> the skier balks (rt.balks), bans the lift for BAN_SECONDS and chooses again
   * (at most 2 balks in a row, and only with another option). Skiers heading somewhere (home, food...) never balk nor
   * give up. Returns false when the skier balked.
   */
  _joinLine(a, e) {
    const g = this.game, lifts = g.lifts;
    const rt = lifts.getRuntime(e.liftId);
    a.perceived = 0;
    if (!rt || a.goal !== G_NONE || a.leaving) { a.patience = Infinity; return true; }
    const L = a.level, val = e.val;
    const tp = lifts.queueLength(e.liftId) * ((1 - QUEUE.PERCEIVE_LEN_W) / rt.throughput + QUEUE.PERCEIVE_LEN_W)
      * Math.exp(QUEUE.PERCEIVE_SIGMA * g.rng.gaussian(0, 1));
    const V = val ? val.vSki[L] : 120;
    const noAlt = !a.hasOther;
    let p = QUEUE.PATIENCE_BASE * clamp(Math.pow(Math.max(0, V) / 120, 0.4), 0.6, 1.8) * QUEUE.PATIENCE_LEVEL[L]
      * (noAlt ? QUEUE.PATIENCE_NO_ALT : 1) * (a.returning ? QUEUE.PATIENCE_RETURN : 1) * (0.75 + 0.5 * clamp(a.mood, 0, 100) / 100);
    p = clamp(p, QUEUE.PATIENCE_MIN, QUEUE.PATIENCE_MAX);
    if (tp > p && !noAlt && a.balkN < 2) {
      a.balkN++;
      lifts.noteBalk(e.liftId, this._n(a));
      this._feel(a, 'queue', SKIER.MOOD.balk, e.liftId, true);   // a line too long to join: the lifts are what the day is made of
      this.flow.balks++;
      a.banLift = e.liftId; a.banUntil = this.simClock + QUEUE.BAN_SECONDS;
      a.balkFrom = e.liftId;
      a.node = e.from; a.eKind = E_NONE; a.plan = -1; this._dropDest(a);
      a.state = ST_CHOOSE; a.timer = 0.2;
      return false;
    }
    a.balkN = 0;
    a.patience = p; a.perceived = tp;
    return true;
  }

  _finishRun(a) {
    const g = this.game, M = SKIER.MOOD;
    const fit = FIT[a.level][a.eDiff];
    const id = a.ePiste;
    this.stats.runs++;
    a.runs++;
    if (a.lastPiste !== id) { a.recentPistes[a.rpI] = id; a.rpI = (a.rpI + 1) & 7; }
    a.lastPiste = id;
    const sec = g.graph.sectorOf(a.toNode);
    if (sec >= 0) a.visited |= 1 << (sec & 31);
    if (a.level === 0 && a.eDiff === 0 && a.conf < 1) a.conf = Math.min(1, a.conf + CHOICE.CONF_GREEN);
    g.pistes.recordPass(id, a.w);
    const prt = g.pistes.getRuntime(id);
    const frac = prt ? clamp((a.es1 - a.es0) / Math.max(1, prt.length), 0.1, 1) : 1;
    a.fatigue += SKIER.FATIGUE_PER_RUN[a.level] * frac;
    const q = this._pisteQuality(id);
    const pname = this._pisteName(id);
    // only whole-piste endings count as a "run" for mood (junction segments still count once per segment)
    switch (fit) {
      case 2: this._feel(a, 'level', M.runGoodFit * frac, id); break;
      case 1: this._feel(a, 'level', M.runOkFit * frac, id); break;
      case 0: this._feel(a, 'level', M.runTooEasy * frac, id); break;
      case -1: this._feel(a, 'level', M.runTooHard * frac, id); break;
      default: this._feel(a, 'level', M.runWayTooHard * frac, id); break;
    }
    this._feel(a, 'snow', M.qualityFactor * (q - 0.5) * frac, id);
    // crowding met on the way down (CROWD): less fun, and they say where
    const crowd = a.crowdT > 0 ? a.crowdX / a.crowdT : 0;
    a.crowdX = 0; a.crowdT = 0;
    if (crowd > 0) {
      this._feel(a, 'crowd', CROWD.MOOD * crowd * frac, id);
      if (crowd >= CROWD.COMPLAIN && frac >= 0.25) {
        this._note(a, 'complaints', 'crowded:' + id);
        if (g.rng() < 0.5) this._think(a, 'crowded', false, { name: pname });
      }
    }
    if (frac < 0.4) { /* short segment of a longer run: no commentary */ } else if (fit <= -1) {
      this._think(a, 'tooHard', false, { diff: t(`skier.diff.${a.eDiff}`) });
      this._note(a, 'complaints', 'tooHard');
    } else if (fit === 0 && a.level >= 2 && g.rng() < 0.5) {
      this._think(a, 'tooEasy', false);
      if (g.rng() < 0.3) this._note(a, 'complaints', 'tooEasy');
    } else if (fit >= 1 && q >= 0.75 && g.rng() < 0.45) {
      this._think(a, 'greatRun', true, { name: pname });
      if (fit === 2) this._note(a, 'compliments', 'greatPiste:' + id);
    }
    if (q < 0.35 && frac >= 0.4) {
      // said only when the skier's own snow total and the resort's are bad: never next to "Good snow" in Visitors
      if (a.snowSum <= -MOOD_SCALE_PTS.MIN && causeAnnoys(g.state, 'snow')) {
        this._think(a, 'badSnow', false);
        this._note(a, 'complaints', 'badSnow');
      }
    } else if (q > 0.92 && fit >= 1 && g.rng() < 0.15) this._note(a, 'compliments', 'greatSnow');
    a.mood = clamp(a.mood, 0, 100);
    if (a.runLift && a.mood - a.lapMood0 > a.favGain) { a.favGain = a.mood - a.lapMood0; a.favLift = a.runLift; }
    // arrive at the node at the bottom of the segment
    a.eKind = E_NONE;
    this._resolveArrival(a);
  }

  // ------------------------------------------------------------------ ski patrol (injuries; rescue by src/sim/patrol.js)
  /** the ski patrol is unlocked (PATROL.UNLOCK_STARS, or sandbox): skiers can get injured from then on */
  /**
   * Live casualties for the station panel, most urgent first: injured with nobody coming (longest wait first), then
   * with a patroller (coming / first aid), on the sled, limping down alone.
   * @returns {Array<{id:number, name:string, piste:string, status:'waiting'|'coming'|'firstAid'|'towing'|'limping', min:number, x:number, z:number}>}
   */
  casualties() {
    const out = [];
    const pat = this.game.patrol;
    for (const a of this.agents) {
      if (!a.active) continue;
      let status = '', min = 0;
      if (a.state === ST_INJURED) {
        if (a.rescuer < 0) { status = 'waiting'; min = waitMinutes(a.injT); }
        else {
          const pi = pat?.patrollerInfo?.(a.rescuer);
          if (pi && pi.task === 'firstAid') status = 'firstAid';
          else { status = 'coming'; min = Math.max(1, waitMinutes(pi ? pi.etaS : 0)); }
        }
      } else if (a.state === ST_STUCK && (a.stuckMode === 4 || a.rescuer >= 0)) {
        if (a.rescuer < 0) { status = 'lost'; min = waitMinutes(a.lostT); }
        else { const pi = pat?.patrollerInfo?.(a.rescuer); status = 'lostComing'; min = Math.max(1, waitMinutes(pi ? pi.etaS : 0)); }
      } else if (a.state === ST_ESCORT) status = 'escort';
      else if (a.state === ST_CARRIED) status = 'towing';
      else if (a.state === ST_LIMPING) status = 'limping';
      else if (a.state === ST_HELI) { if (!a.vis) continue; status = 'heli'; min = Math.max(1, waitMinutes(this.game.helicopter?.etaOf?.(a.id) || 0)); }
      else continue;
      out.push({ id: a.id, name: a.name, piste: this._pisteName(a.injPiste), status, min, x: a.x, z: a.z, w: a.state === ST_STUCK ? a.lostT : a.injT });
    }
    const rank = { waiting: 0, lost: 1, heli: 2, coming: 3, lostComing: 4, firstAid: 5, towing: 6, escort: 7, limping: 8 };
    out.sort((p, q) => rank[p.status] - rank[q.status] || q.w - p.w);
    return out;
  }

  /**
   * Ski patrol event: a skiing skier gets lost off-piste (30-45 m to the side of where he is), waits there with a "?"
   * for a patroller (stuckMode 4); after PATROL.LOST_WAIT with nobody coming he walks back alone (stuckMode 3).
   * Picks a random skier on a piste when `a` is not given. @returns {number} the skier id, or 0
   */
  loseSkier(a) {
    const g = this.game;
    if (!a) {
      const pool = [];
      for (const b of this.agents) if (b.active && b.state === ST_SKI && b.vis) pool.push(b);
      if (!pool.length) return 0;
      a = pool[(g.rng() * pool.length) | 0];
    }
    if (!a.active || a.state !== ST_SKI) return 0;
    const side = g.rng() < 0.5 ? -1 : 1, d = 30 + g.rng() * 15;
    let x = a.x + Math.cos(a.yaw) * d * side, z = a.z - Math.sin(a.yaw) * d * side;
    if (!g.terrain.isInside(x, z, 20)) { x = a.x - Math.cos(a.yaw) * d * side; z = a.z + Math.sin(a.yaw) * d * side; }
    if (!g.terrain.isInside(x, z, 20)) return 0;
    a.injS = a.s;   // where on the piste he left it (the patrol comes along this piste)
    a.x = x; a.z = z; a.y = g.pistes.surfaceAt(x, z);
    a.goal = G_HOME; a.eKind = E_NONE; a.plan = -1; a.sit = false; a.vis = true; a.inside = false; a.v = 0;
    a.state = ST_STUCK; a.stuckMode = 4; a.lostT = 0; a.rescuer = -1; a.injPiste = a.ePiste;
    this._feel(a, 'rescue', PATROL.MOOD_LOST, a.injPiste, true);
    const st = dayPatrolStats(g.state);
    st.lost = (st.lost || 0) + 1;
    this._think(a, 'lostOffPiste', false, { name: this._pisteName(a.injPiste) });
    g.events.emit('patrol:lost', { id: a.id, x, z });
    return a.id;
  }

  /** PatrolSystem: the patroller reached a lost skier: onto the snowmobile (hidden, drawn by the patrol) */
  escortPickUp(a) {
    if (!a.active || a.state !== ST_STUCK) return false;
    a.state = ST_ESCORT; a.vis = false;
    return true;
  }

  /** PatrolSystem: the lost skier is back at the village: relieved, then goes home */
  escortDone(a) {
    if (!a.active || a.state !== ST_ESCORT) return;
    const st = dayPatrolStats(this.game.state);
    st.found = (st.found || 0) + 1;
    this._feel(a, 'rescue', PATROL.MOOD_FOUND, 0, true);
    a.vis = true;
    this._think(a, 'foundByPatrol', true);
    this._note(a, 'compliments', 'foundByPatrol');
    a.state = ST_LEAVING;   // _despawn must not call the patrol back
    this._despawn(a, true);
  }

  patrolUnlocked() {
    const s = this.game.state;
    return !!s.sandbox || (s.stars | 0) >= PATROL.UNLOCK_STARS;
  }

  /** jacket colour of a skier (THREE.Color, shared: do not modify) */
  colorOf(a) { return PALETTE[a.color] || PALETTE[0]; }

  /**
   * Piste crowding (CROWD), every CROWD.PERIOD: the people counted on each section over the period (accumulated by
   * _stepSki, O(1) per skier and step) -> crowding = people x COMFORT_M2 / (section length x width) -> excess per
   * section (0 under 1, 1 at FULL), read by the skiers until the next count. Per piste: `level` = crowding felt by
   * its skiers (people-weighted mean over the sections), `ema` (smoothed, panel / choice), `dayMax`, `people` now.
   */
  _refreshCrowd() {
    const g = this.game, C = CROWD, map = this._crowd2;
    const el = this._crowdAcc;
    this._crowdAcc = 0;
    if (!(el > 0)) return;
    const kEma = 1 - Math.exp(-el / C.EMA_TAU);
    const live = this._crowdLive || (this._crowdLive = new Set());
    live.clear();
    for (const p of g.state.pistes) {
      const rt = g.pistes.getRuntime(p.id);
      if (!rt || !(rt.length > 0)) continue;
      live.add(p.id);
      const len = rt.length, width = Math.max(PISTE.WIDTH_MIN, rt.width || p.width || PISTE.WIDTH_DEFAULT);
      const n = Math.max(1, Math.ceil(len / C.BIN));
      let c = map.get(p.id);
      if (!c || c.n !== n) {
        c = { n, len, width, acc: new Float32Array(n), x: new Float32Array(n), level: 0, ema: c ? c.ema : 0, dayMax: c ? c.dayMax : 0, people: 0 };
        map.set(p.id, c);
        continue;   // sections changed: count again from now
      }
      c.len = len; c.width = width;
      // people per section over the period, then the crowding of each section over it and its two neighbours (a
      // ~3 x BIN window: the slow first metres after a lift and the run-out to the next one do not read as a jam alone)
      const pp = c.acc;
      for (let i = 0; i < n; i++) pp[i] /= el;
      let sum = 0, sumC = 0;
      for (let i = 0; i < n; i++) {
        const people = pp[i];
        const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
        let pw = 0, lw = 0;
        for (let j = i0; j <= i1; j++) { pw += pp[j]; lw += Math.max(C.BIN * 0.5, Math.min(C.BIN, len - j * C.BIN)); }
        const k = pw > 0 ? pw * C.COMFORT_M2 / (lw * width) : 0;
        c.x[i] = k > 1 ? Math.min(1, (k - 1) / (C.FULL - 1)) : 0;
        if (people > 0) { sum += people; sumC += people * k; }
      }
      pp.fill(0);
      c.people = sum;
      c.level = sum > 0 ? sumC / sum : 0;
      c.ema += (c.level - c.ema) * kEma;
      if (c.ema > c.dayMax) c.dayMax = c.ema;
    }
    for (const id of map.keys()) if (!live.has(id)) map.delete(id);
  }

  /**
   * Crowding of a piste for the info panel / advice: `level` = smoothed crowding its skiers feel (1 = busy limit,
   * CROWD), `dayMax` = the highest of the day, `people` = skiers on it now (represented, not drawn). null = unknown.
   */
  pisteCrowd(id) {
    const c = this._crowd2.get(id);
    return c ? { level: c.ema, dayMax: c.dayMax, people: c.people } : null;
  }

  /** per-piste risk factor (snow quality, grooming, safety nets, storm, crowding), refreshed every RISK_PERIOD */
  _refreshRisk() {
    const g = this.game, P = PATROL, R = this._risk;
    R.clear();
    if (!this.patrolUnlocked()) return; // no injuries before the ski patrol is unlocked (empty map = no roll in _stepSki)
    const storm = g.weather?.isStorm?.() ? P.RISK_STORM : 1;
    const crowd = this._crowd || (this._crowd = new Map());
    crowd.clear();
    for (const a of this.agents) if (a.active && a.state === ST_SKI) crowd.set(a.ePiste, (crowd.get(a.ePiste) || 0) + a.w);
    for (const p of g.state.pistes) {
      const q = p.quality == null ? 1 : p.quality;
      let r = storm;
      if (q < 1) r *= 1 + (P.RISK_POOR_SNOW - 1) * clamp((1 - q) / 0.5, 0, 1);
      if (p.groom === false) r *= P.RISK_UNGROOMED;
      if (p.safetyNets) r *= P.NETS_FACTOR;
      const rt = g.pistes.getRuntime(p.id);
      const n = crowd.get(p.id) || 0;
      if (rt && n > 1) r *= 1 + Math.min(1, P.RISK_CROWD * n / Math.max(1, rt.length / 100) * PISTE.WIDTH_DEFAULT / Math.max(PISTE.WIDTH_MIN, rt.width || PISTE.WIDTH_DEFAULT));
      R.set(p.id, r);
    }
  }

  /** injury chance per second for a skier on its current piste (`pisteRisk` from _refreshRisk) */
  _injuryChance(a, pisteRisk) {
    const P = PATROL;
    let r = P.INJURY_RATE * this.injuryMul * pisteRisk * a.w;   // he stands for a.w skiers: as many falls as if each was simulated
    if (FIT[a.level][a.eDiff] < 0) r *= P.RISK_MISMATCH;
    if (a.fatigue > 0.5) r *= 1 + (P.RISK_TIRED - 1) * clamp((a.fatigue - 0.5) / 0.5, 0, 1);
    return r;
  }

  /** current risk factor of a piste (1 = baseline), for the info panel's safety line */
  pisteRisk(id) { return this._risk.get(id) ?? 1; }

  /** a skier falls and stays on the piste: waits for the patrol (or limps down alone) */
  injure(a) {
    const g = this.game;
    if (!a.active || a.state !== ST_SKI) return false;
    a.state = ST_INJURED;
    a.injPiste = a.ePiste; a.injS = a.s; a.injT = 0; a.rescuer = -1; a.reach = 0; a.scanT = 0;
    a.v = 0; a.vis = true; a.sit = false;
    a.pitch = 1.35; a.roll = 0.35; a.y = g.pistes.surfaceAt(a.x, a.z) + 0.25;
    this._feel(a, 'rescue', PATROL.MOOD_INJURED, a.injPiste, true);
    this.injured.push(a);
    const st = dayPatrolStats(g.state);
    st.injuries++;
    st.byPiste[a.injPiste] = (st.byPiste[a.injPiste] || 0) + 1;
    this._think(a, 'injured', false, { name: this._pisteName(a.injPiste) });
    g.events.emit('patrol:injury', { id: a.id, pisteId: a.injPiste, x: a.x, z: a.z });
    return true;
  }

  _unlistInjured(a) {
    const L = this.injured, i = L.indexOf(a);
    if (i >= 0) { L[i] = L[L.length - 1]; L.pop(); }
  }

  _stepInjured(a, dt) {
    a.injT += dt;
    a.scanT -= dt;
    if (a.scanT > 0) return;
    a.scanT = 1;
    const g = this.game;
    if (!g.pistes.getRuntime(a.injPiste)) { if (a.rescuer < 0) this.limpDown(a); return; }
    if (a.rescuer < 0) {
      const noPatrol = !g.patrol || a.reach < 0;
      if (a.injT >= PATROL.MAX_WAIT || (noPatrol && a.injT >= PATROL.UNREACHABLE_WAIT)) { this.limpDown(a); return; }
    }
    if (a.injT >= PATROL.SLOW_WAIT) this._bystanders(a);
  }

  /** skiers passing by a casualty left waiting (or limping down) complain about the lack of ski patrol */
  _bystanders(a) {
    const R2 = PATROL.BYSTANDER_R * PATROL.BYSTANDER_R;
    for (const b of this.agents) {
      if (!b.active || !b.vis || b === a || b.state >= ST_INJURED || b.said.has('noPatrolSeen')) continue;
      const dx = b.x - a.x, dz = b.z - a.z;
      if (dx * dx + dz * dz > R2) continue;
      this._feel(b, 'rescue', PATROL.MOOD_NO_PATROL, a.injPiste, true);
      b.said.add('noPatrolSeen'); // once per skier and day
      this._think(b, 'noPatrol', false, { name: this._pisteName(a.injPiste) });
      this._note(b, 'complaints', 'noPatrol:' + a.injPiste);
    }
  }

  /** nobody came (or nobody can come): the skier limps down to the nearest village and leaves */
  limpDown(a) {
    const g = this.game, gr = g.graph;
    if (a.state === ST_INJURED) this._unlistInjured(a);
    if (a.rescuer >= 0) g.patrol?.onCasualtyGone?.(a);
    a.rescuer = -1;
    a.state = ST_LIMPING; a.leaving = true; a.goal = G_HOME; a.eKind = E_NONE; a.vis = true; a.sit = false; a.inside = false;
    a.pitch = 0.15; a.roll = 0;
    const hn = gr.nodes[gr.nearestHome(a.x, a.z)];
    a.tx = hn ? hn.x : a.x; a.tz = hn ? hn.z : a.z;
    this._feel(a, 'rescue', PATROL.MOOD_LIMPED, a.injPiste, true);
    const st = dayPatrolStats(g.state);
    st.limped++;
    st.slowByPiste[a.injPiste] = (st.slowByPiste[a.injPiste] || 0) + 1;
    this._think(a, 'limpedDown', false, { name: this._pisteName(a.injPiste) });
    this._note(a, 'complaints', 'injuryWait:' + a.injPiste);
    this._bystanders(a);
    g.events.emit('patrol:limp', { id: a.id, pisteId: a.injPiste });
  }

  /**
   * End of the day (core/clock.js asks before the night, the clock stays at TIME.DAY_END_MIN): the night waits until
   * every skier has reached the village (or a care bed). From PATROL.HELI_FROM_MIN, the ones stuck on the mountain
   * (injured nobody is coming for, limping down, lost off-piste) are collected by the rescue helicopter
   * (src/sim/helicopter.js) while the others go home. After
   * PATROL.DUSK_MAX_WAIT s-sim the night comes anyway (the last skiers are cleared, as before).
   * @returns {boolean} true when the night can start
   */
  nightReady() {
    if (this._duskT >= PATROL.DUSK_MAX_WAIT) return true;
    return this._duskLeft === 0 && !this.game.helicopter?.busy?.();
  }

  /** end of the day (from PATROL.HELI_FROM_MIN): stuck skiers -> helicopter; counts the ones still on their way home */
  _duskSweep() {
    let left = 0;
    for (const a of this.agents) {
      if (!a.active || a.state === ST_CARE || a.state === ST_HELI) continue;
      const stuck = a.state === ST_LIMPING || (a.state === ST_INJURED && a.rescuer < 0) ||
        (a.state === ST_STUCK && a.stuckMode === 4 && a.rescuer < 0);
      if (stuck && this._callHeli(a)) continue;
      left++;
    }
    this._duskLeft = left;
  }

  /**
   * End of the day: a skier stuck on the mountain is evacuated by the evening rescue helicopter (src/sim/helicopter.js
   * is free, one helicopter collects every casualty in turn). He waits where he is
   * until it winches him up, then leaves the game.
   * @returns {boolean} false when no helicopter can come
   */
  _callHeli(a) {
    const g = this.game;
    if (!g.helicopter || !g.helicopter.call(a, this._pisteName(a.injPiste))) return false;
    const limping = a.state === ST_LIMPING, lost = a.state === ST_STUCK;
    if (a.state === ST_INJURED) this._unlistInjured(a);
    a.state = ST_HELI; a.leaving = true; a.goal = G_HOME; a.eKind = E_NONE; a.vis = true; a.sit = false; a.inside = false;
    if (!limping && !lost) { a.pitch = 1.35; a.roll = 0.35; a.y = g.pistes.surfaceAt(a.x, a.z) + 0.25; }   // lying
    a.heliUp = false;   // true once the winch has started (no hurt icon any more)
    if (!limping) this._feel(a, 'rescue', PATROL.MOOD_LIMPED, a.injPiste, true);   // limping skiers already lost it
    const st = dayPatrolStats(g.state);
    st.heli = (st.heli || 0) + 1;
    if (!limping) st.slowByPiste[a.injPiste] = (st.slowByPiste[a.injPiste] || 0) + 1;
    this._think(a, 'heliRescue', false, { name: this._pisteName(a.injPiste) });
    this._note(a, 'complaints', 'injuryWait:' + a.injPiste);
    this._bystanders(a);
    g.events.emit('patrol:heli', { id: a.id, pisteId: a.injPiste, x: a.x, z: a.z });
    return true;
  }

  /** helicopter: the casualty is inside (hidden) */
  heliAboard(a) { if (a.active && a.state === ST_HELI) a.vis = false; }

  /** helicopter: flown out to the valley hospital, he leaves the game */
  heliGone(a) { if (a.active && a.state === ST_HELI) this._despawn(a, true); }

  _stepLimping(a, dt) {
    const dx = a.tx - a.x, dz = a.tz - a.z;
    const d = Math.hypot(dx, dz);
    const step = PATROL.LIMP_SPEED * TRAVEL.WALK_SPEED_SCALE * dt;
    a.anim += dt * 4;
    if (d <= Math.max(step, 4)) { this._despawn(a, true); return; }
    a.x += dx / d * step; a.z += dz / d * step;
    a.y = this.game.pistes.surfaceAt(a.x, a.z) + Math.abs(Math.sin(a.anim)) * 0.08;
    a.yaw = lerpAngle(a.yaw, Math.atan2(dx, dz), Math.min(1, dt * 4));
    a.roll = Math.sin(a.anim) * 0.16; a.pitch = 0.15;
    a.scanT -= dt;
    if (a.scanT <= 0) { a.scanT = 2; this._bystanders(a); }
  }

  /** PatrolSystem: a patroller is on the way (pid) or gave up (-1) */
  assignRescuer(a, pid) { if (a.active && a.state === ST_INJURED) a.rescuer = pid; }

  /** PatrolSystem: first aid done, the skier goes onto the sled (hidden; the patrol draws it) */
  pickUp(a) {
    const g = this.game;
    if (!a.active || a.state !== ST_INJURED) return false;
    this._unlistInjured(a);
    const st = dayPatrolStats(g.state);
    st.rescued++; st.respSum += a.injT;
    if (a.injT >= PATROL.SLOW_WAIT) st.slowByPiste[a.injPiste] = (st.slowByPiste[a.injPiste] || 0) + 1;
    a.state = ST_CARRIED; a.vis = false;
    if (a.injT < PATROL.SLOW_WAIT * 0.5) {
      this._feel(a, 'rescue', PATROL.MOOD_FAST, 0, true);
      this._think(a, 'patrolFast', true, { name: this._pisteName(a.injPiste), min: Math.max(1, waitMinutes(a.injT)) });
      this._note(a, 'compliments', 'patrolFast');
    } else this._think(a, 'rescued', true, { name: this._pisteName(a.injPiste), min: Math.max(1, waitMinutes(a.injT)) });
    return true;
  }

  /** PatrolSystem: the casualty is handed over to a care building (bid) for `healMin` game minutes */
  deliver(a, bid, healMin) {
    if (!a.active || a.state !== ST_CARRIED) return false;
    a.state = ST_CARE; a.careBid = bid; a.vis = false; a.inside = false;
    a.timer = healMin / MIN_PER_S;
    return true;
  }

  /** care done: some go back skiing (light injury), most go home */
  _healed(a) {
    const g = this.game, gr = g.graph;
    const bid = a.careBid;
    g.patrol?.onHealed?.(a, bid);
    a.state = ST_LEAVING; // out of care: the bed is already freed (despawn must not free it again)
    dayPatrolStats(g.state).healed++;
    const main = g.buildings.get(bid)?.type !== 'home';
    if (main && g.rng() < PATROL.BACK_TO_SKI && !a.leaving) {
      let n = gr.buildingNode(bid);
      if (n < 0) n = gr.nearestNode(a.x, a.z, 200);
      if (n >= 0) {
        const nd = gr.nodes[n];
        a.node = n; a.x = nd.x; a.z = nd.z; a.y = g.pistes.surfaceAt(nd.x, nd.z);
        a.state = ST_CHOOSE; a.timer = 0.5; a.goal = G_NONE; a.vis = true; a.pitch = 0; a.roll = 0;
        a.fatigue = Math.max(a.fatigue, 0.6);
        this._feel(a, 'rescue', PATROL.MOOD_HEALED, 0, true);
        this._think(a, 'healed', true);
        return;
      }
    }
    this._feel(a, 'rescue', main ? PATROL.MOOD_HEALED : PATROL.MOOD_HEALED_HOME, 0, true);
    this._despawn(a, true);
  }

  // ------------------------------------------------------------------ misc
  _despawn(a, count) {
    const g = this.game;
    if (!a.active) return;
    if (a.state === ST_QUEUE && a.eLift) { if (a.qDown) g.lifts.dequeueDown(a.eLift, a); else g.lifts.dequeue(a.eLift, a); }
    if (a.inside) { g.buildings.leave(a.bid, a.w); a.inside = false; }
    if (a.state === ST_INJURED) this._unlistInjured(a);
    if (a.state === ST_CARRIED || a.state === ST_CARE || a.state === ST_ESCORT || ((a.state === ST_INJURED || a.state === ST_STUCK) && a.rescuer >= 0)) g.patrol?.onCasualtyGone?.(a);
    if (count) {
      const today = g.state.stats.today;
      today.moodSum += a.mood * a.w; today.moodCount += a.w;
      const f = this.flow, seen2 = popcount(a.visited) >= 2;
      f.gone++; f.rides += a.rides; f.runs += a.runs;
      if (seen2) f.seen2++;
      if (a.explore > 0.5) { f.explorers++; if (seen2) f.explorersSeen2++; }
    }
    this.stats.gone++;
    a.active = false; a.state = ST_GONE; a.vis = false; a.sit = false;
    this.byId.delete(a.id);
    this.active--;
    this.people = this.active > 0 ? Math.max(0, this.people - a.w) : 0;
    this.free.push(a.slot);
  }

  /** F2 juice: floating "+€" over a village (the ticket office) */
  _fxTicket(amount) {
    const g = this.game, bl = g.state.buildings;
    let n = 0;
    for (let i = 0; i < bl.length; i++) if (bl[i].type === 'home') n++;
    if (!n) return;
    let k = (Math.random() * n) | 0, h = null; // Math.random: do not disturb the seeded gameplay RNG
    for (let i = 0; i < bl.length; i++) if (bl[i].type === 'home' && k-- === 0) { h = bl[i]; break; }
    if (!h) return;
    g.events.emit('fx:sale', { x: h.x, y: g.terrain.heightAt(h.x, h.z) + 12, z: h.z, amount });
  }

  _onNetwork() {
    const gr = this.game.graph;
    for (const a of this.agents) {
      if (!a.active) continue;
      a.plan = -1;
      if (a.state === ST_CHOOSE || a.state === ST_TICKET || a.state === ST_RENTAL || a.state === ST_LESSON || a.state === ST_EAT) {
        a.node = gr.nearestNode(a.x, a.z, 120);
      }
    }
    this._stamp = null;
  }

  _onClosing() {
    const lifts = this.game.lifts;
    for (const a of this.agents) {
      if (!a.active) continue;
      a.leaving = true;
      if (a.state === ST_INJURED && a.rescuer < 0) { this.limpDown(a); continue; }
      if (a.state === ST_STUCK && a.stuckMode === 4 && a.rescuer < 0) a.lostT = PATROL.LOST_WAIT;   // walks back at closing
      if (a.state === ST_QUEUE && !a.qDown) { // the line for riding down keeps boarding (last descent)
        lifts.dequeue(a.eLift, a);
        this._backToNode(a);
      }
    }
  }

  _pisteName(id) { for (const p of this.game.state.pistes) if (p.id === id) return p.name; return ''; }
  _liftName(id) { for (const l of this.game.state.lifts) if (l.id === id) return l.name; return ''; }

  _pickName() {
    const lang = getLang();
    if (this._namesLang !== lang || !this._names) {
      this._names = t('skier.names').split('|').filter(Boolean);
      this._namesLang = lang;
    }
    return this._names[(this.game.rng() * this._names.length) | 0];
  }

  _rollLevel() {
    // targeted marketing campaigns tilt the mix of the arrivals (src/sim/marketing.js levelMix)
    const mix = this.game.economy?.marketing?.levelMix?.() || LEVEL_MIX;
    let r = this.game.rng();
    for (let i = 0; i < mix.length; i++) { r -= mix[i]; if (r <= 0) return i; }
    return mix.length - 1;
  }

  /** mood bonus of a meal from the building's upgrades: terrace in the sun, heated terrace in the cold */
  _upgradeMood(b) {
    if (!b || !b.upgrades) return 0;
    const w = this.game.state.weather || {};
    let m = 0;
    if (w.today === 'sunny') m += upgradeSum(b, 'sunMood');
    if (w.today === 'snow' || w.today === 'storm' || (w.tempBase != null && w.tempBase <= UPGRADE_COLD_TEMP)) m += upgradeSum(b, 'coldMood');
    return m;
  }

  _activityKey(a) {
    if (a.state >= ST_INJURED) return STATE_NAMES[a.state];
    if (a.state === ST_STUCK) return a.stuckMode === 2 ? 'leaving' : a.stuckMode === 4 ? (a.rescuer >= 0 ? 'lostComing' : 'lostWaiting') : 'stuck';
    if (a.state === ST_RENTAL) return 'rental';
    if (a.state === ST_LESSON) return 'lesson';
    if (a.state === ST_EAT) return 'eat';
    if (a.goal === G_HOME && a.state !== ST_QUEUE) return 'leaving';
    if (a.state === ST_WALK || a.state === ST_SKI || a.state === ST_RIDE) {
      if (a.state === ST_WALK) {
        if (a.goal === G_FOOD || a.goal === G_CAFE) return 'toFood';
        if (a.goal === G_RENTAL) return 'toRental';
        if (a.goal === G_SCHOOL) return 'toSchool';
      }
    }
    return STATE_NAMES[a.state] || 'walk';
  }

  _think(a, key, positive, params) {
    const th = a.thoughts;
    if (th.length && th[th.length - 1].key === key) return;
    th.push({ key, params, positive });
    if (th.length > 5) th.shift();
    this.game.events.emit('skier:thought', { id: a.id, key, positive, params, x: a.x, z: a.z });
    const em = EMOTE_FOR[key];
    if (em !== undefined) this._emote(a, em, false);
  }

  /** show an emote bubble over a skier (rate limited per skier + global cap unless `force`) */
  _emote(a, em, force) {
    const g = this.game, now = g.time;
    if (!a.active || !a.vis) return;
    if (!force && (now < a.emoteNext || this._emoteN >= EMOTE_MAX)) return;
    _p.set(a.x, a.y, a.z);
    if (!force && !_frustum.containsPoint(_p)) return;     // nobody sees it: don't burn the cooldown
    a.emote = em; a.emoteStart = now; a.emoteUntil = now + EMOTE_LIFE; a.emoteNext = now + EMOTE_GAP;
    this._emoteN++;
  }

  /**
   * Emote bubble over up to `max` visible skiers within r meters (e.g. hearts at a lift inauguration).
   * @param {string} name love|happy|angry|cold|hungry|tired|wow
   */
  emoteNear(x, z, r, name, max = 6) {
    const em = EMOTE_NAMES[name];
    if (em === undefined) return 0;
    const r2 = r * r;
    let n = 0;
    for (const a of this.agents) {
      if (n >= max) break;
      if (!a.active || !a.vis) continue;
      const dx = a.x - x, dz = a.z - z;
      if (dx * dx + dz * dz > r2) continue;
      this._emote(a, em, true);
      n++;
    }
    return n;
  }

  /**
   * Every mood change goes through here: the skier's mood, and the day's total of its cause (src/sim/moodCauses.js).
   * @param {Agent} a @param {string} cause MOOD_MAIN / MOOD_OTHER @param {number} delta mood points
   * @param {number} [placeId] lift / piste / building where it happened ("Show me" of the Visitors tab)
   * @param {boolean} [bound] keep the mood in 0..100 now (callers that add several changes bound it once themselves)
   */
  _feel(a, cause, delta, placeId = 0, bound = false) {
    a.mood += delta;
    if (cause === 'snow') a.snowSum += delta;
    if (bound) a.mood = clamp(a.mood, 0, 100);
    recordMood(this.game.state, cause, delta * a.w, placeId);
  }

  /** aggregate a complaint/compliment once per skier and key */
  _note(a, kind, key) {
    const tag = (kind === 'complaints' ? 'c:' : 'p:') + key;
    if (a.said.has(tag)) return;
    a.said.add(tag);
    const map = this.game.state.stats.today[kind];
    map[key] = (map[key] || 0) + this._n(a);
  }

  // ------------------------------------------------------------------ rendering
  _updateBubbles() {
    const bubs = this._bubbles;
    if (!bubs.length) return;
    const g = this.game;
    const cam = g.camera;
    // view frustum (previous render's matrices are fine): lets _emote() skip skiers nobody can see
    _pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pv);
    const dist = g.cameraCtl ? g.cameraCtl.distance : 200;
    const size0 = clamp(dist * 0.03, 3, 22);
    const now = g.time;
    const bn = this._bn;
    bn.fill(0);
    let active = 0;
    for (const a of this.agents) {
      if (!a.active || !a.vis || !a.drawn) continue;
      let e = -1, k = 1, bob;
      if (a.state === ST_STUCK && a.stuckMode !== 2) {
        e = EM_LOST;
        bob = Math.sin(now * 4 + a.id) * 0.25 * size0 * 0.3;
      } else if (a.state === ST_INJURED || a.state === ST_LIMPING) {
        continue;   // marked by the red-cross problem icon (entities/problemIcons.js) instead
      } else if (a.emote >= 0) {
        const left = a.emoteUntil - now;
        if (left <= 0) { a.emote = -1; continue; }
        const age = now - a.emoteStart;
        e = a.emote; active++;
        k = age < 0.3 ? easeOutBack(age / 0.3) : left < 0.35 ? left / 0.35 : 1;
        bob = Math.sin(now * 3 + a.id) * 0.1 * size0 + (1 - k) * -size0 * 0.3;
      } else continue;
      const i = bn[e];
      if (i >= BUBBLE_MAX) continue;
      const size = size0 * (k < 0.001 ? 0.001 : k);
      _p.set(a.x, a.y + 2.5 * SCALE * a.sz + size0 * 0.55 + bob, a.z);
      _s.set(size, size, 1);
      _m.compose(_p, cam.quaternion, _s);
      _m.toArray(bubs[e].instanceMatrix.array, i * 16);
      bn[e] = i + 1;
    }
    this._emoteN = active;
    for (let e = 0; e < bubs.length; e++) {
      const M = bubs[e];
      if (M.count !== bn[e] || bn[e] > 0) { M.count = bn[e]; M.instanceMatrix.needsUpdate = true; }
    }
  }

  _initMeshes(cap) {
    const g = this.game;
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute float aMask;\n' + shader.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          vColor.xyz = color.xyz * mix(vec3(1.0), instanceColor.xyz, aMask);
        #endif`,
      );
    };
    this._mat = mat;
    this.meshStand = this._makeMesh(buildSkierGeometry(false), mat, cap);
    this.meshSit = this._makeMesh(buildSkierGeometry(true), mat, cap);
    g.scene.add(this.meshStand, this.meshSit);
    this._initBubbles();
  }

  /**
   * Emote atlas (4x2 cells of 128 px, drawn procedurally so it never depends on emoji fonts) shown as instanced
   * billboards over skiers' heads: one InstancedMesh per emote sharing a single texture (always on top).
   * Cells: love, happy, angry, cold, hungry, tired, wow, lost("?").
   */
  _initBubbles() {
    const CELL = 128;
    const cv = document.createElement('canvas');
    cv.width = CELL * 4; cv.height = CELL * 2;
    const c = cv.getContext('2d');
    const draw = [drawLove, drawHappy, drawAngry, drawCold, drawHungry, drawTired, drawWow, drawLost];
    const border = ['#ff6f9c', '#f2b52c', '#e0504d', '#4aa8e8', '#e8892b', '#8e7cf0', '#f2b81e', '#e8892b'];
    for (let i = 0; i < 8; i++) {
      c.save();
      c.translate((i % 4) * CELL + 64, ((i / 4) | 0) * CELL + 60);
      c.fillStyle = '#ffffff'; c.strokeStyle = border[i]; c.lineWidth = 8;
      c.beginPath(); c.arc(0, 0, 50, 0, TAU); c.fill(); c.stroke();
      c.beginPath(); c.moveTo(-12, 44); c.lineTo(0, 66); c.lineTo(12, 44); c.closePath(); c.fillStyle = '#ffffff'; c.fill();
      c.fillStyle = border[i]; c.strokeStyle = border[i]; c.lineCap = 'round'; c.lineJoin = 'round';
      draw[i](c);
      c.restore();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, fog: false });
    for (let i = 0; i < 8; i++) {
      const geo = new THREE.PlaneGeometry(1, 1);
      const uv = geo.attributes.uv;
      const u0 = (i % 4) / 4, v1 = 1 - ((i / 4) | 0) / 2;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) / 4, v1 - 0.5 + uv.getY(k) / 2);
      const m = new THREE.InstancedMesh(geo, mat, BUBBLE_MAX);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; m.count = 0; m.renderOrder = 20; m.name = 'bubble-' + i;
      this._bubbles.push(m);
      this.game.scene.add(m);
    }
    this.meshBubble = this._bubbles[EM_LOST];
  }

  _makeMesh(geo, mat, cap) {
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    m.count = 0;
    m.name = 'skiers';
    return m;
  }

  _updateMeshes() {
    const A = this.meshStand, B = this.meshSit;
    if (!A) return;
    const am = A.instanceMatrix.array, ac = A.instanceColor.array;
    const bm = B.instanceMatrix.array, bc = B.instanceColor.array;
    let nA = 0, nB = 0;
    // 'mood' map overlay (toolbar "Humeur"): jackets take the mood colour, skiers drawn a bit bigger to be seen from afar
    const moodOv = this.game.terrain?.overlay === 'mood';
    const big = moodOv ? MOOD_SCALE : 1;
    // Graphics quality = how many skiers are DRAWN (quality.maxDrawn), never how many are simulated: a stable sample
    // (a.du, fixed per skier) of the visible ones; the share only moves by steps so that nobody flickers. Always
    // drawn: the casualties and lost skiers (the player has to find them) and the skier the camera follows.
    const maxDrawn = this.game.quality.maxDrawn || Infinity;
    let nVis = 0;
    for (const a of this.agents) if (a.active && a.vis) nVis++;
    const share = nVis > maxDrawn ? maxDrawn / nVis : 1;
    if (share >= 1 || share < this._drawShare * 0.94 || share > this._drawShare * 1.06) this._drawShare = share;
    const ds = this._drawShare, sel = this._selId;
    for (const a of this.agents) {
      if (!a.active || !a.vis) { a.drawn = false; continue; }
      a.drawn = a.du < ds || a.state === ST_STUCK || a.state === ST_INJURED || a.state === ST_LIMPING || a.state === ST_HELI
        || a.state === ST_CARRIED || a.state === ST_CARE || a.state === ST_ESCORT || a.id === sel || a.id === this._followId;
      if (!a.drawn) continue;
      _e.set(a.pitch, a.yaw, a.roll, 'YXZ');
      _q.setFromEuler(_e);
      const sc = SCALE * a.sz * big;
      _p.set(a.x, a.y, a.z);
      _s.set(sc, sc * (a.state === ST_SKI ? 0.93 : 1), sc);
      _m.compose(_p, _q, _s);
      const col = moodOv ? MOOD_LUT[Math.max(0, Math.min(100, Math.round(a.mood) || 0))] : PALETTE[a.color];
      if (a.sit) {
        _m.toArray(bm, nB * 16);
        bc[nB * 3] = col.r; bc[nB * 3 + 1] = col.g; bc[nB * 3 + 2] = col.b;
        nB++;
      } else {
        _m.toArray(am, nA * 16);
        ac[nA * 3] = col.r; ac[nA * 3 + 1] = col.g; ac[nA * 3 + 2] = col.b;
        nA++;
      }
    }
    this._updateBubbles();
    // only the drawn instances go to the GPU (the buffers are sized for the whole pool)
    if (A.count !== nA || nA > 0) { A.count = nA; uploadInstances(A, nA); }
    if (B.count !== nB || nB > 0) { B.count = nB; uploadInstances(B, nB); }
  }
}


function uploadInstances(mesh, n) {
  const m = mesh.instanceMatrix, c = mesh.instanceColor;
  m.clearUpdateRanges(); c.clearUpdateRanges();
  if (n > 0) { m.addUpdateRange(0, n * 16); c.addUpdateRange(0, n * 3); }
  m.needsUpdate = true; c.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------------- emote glyphs (F2)
// each draws around (0,0) inside a 50px-radius bubble; fillStyle/strokeStyle already set to the emote color
function drawLove(c) {
  c.fillStyle = '#ff6f9c';
  c.beginPath(); c.moveTo(0, 24);
  c.bezierCurveTo(-38, -2, -26, -32, -10, -28); c.bezierCurveTo(-4, -26, 0, -20, 0, -15);
  c.bezierCurveTo(0, -20, 4, -26, 10, -28); c.bezierCurveTo(26, -32, 38, -2, 0, 24);
  c.fill();
}
function drawHappy(c) {
  c.fillStyle = '#ffd94d'; c.strokeStyle = '#f2a81c'; c.lineWidth = 5;
  c.beginPath(); c.arc(0, 0, 28, 0, TAU); c.fill(); c.stroke();
  c.fillStyle = '#6a4b2a';
  c.beginPath(); c.arc(-10, -7, 4.2, 0, TAU); c.arc(10, -7, 4.2, 0, TAU); c.fill();
  c.strokeStyle = '#6a4b2a'; c.lineWidth = 5;
  c.beginPath(); c.arc(0, 2, 15, 0.25, Math.PI - 0.25); c.stroke();
}
function drawAngry(c) {
  c.lineWidth = 9;
  for (let k = 0; k < 4; k++) {
    const sx = k & 1 ? 1 : -1, sy = k & 2 ? 1 : -1;
    const ang = Math.atan2(-sy, -sx);
    c.beginPath(); c.arc(sx * 21, sy * 21, 15, ang - 1.0, ang + 1.0); c.stroke();
  }
}
function drawCold(c) {
  c.lineWidth = 6;
  for (let k = 0; k < 3; k++) {
    const a = k * Math.PI / 3, x = Math.cos(a) * 30, y = Math.sin(a) * 30;
    c.beginPath(); c.moveTo(-x, -y); c.lineTo(x, y); c.stroke();
  }
  for (let k = 0; k < 6; k++) {
    const a = k * Math.PI / 3;
    c.beginPath(); c.arc(Math.cos(a) * 30, Math.sin(a) * 30, 4.5, 0, TAU); c.fill();
  }
}
function drawHungry(c) {
  c.lineWidth = 5;
  for (const x of [-20, -13, -6]) { c.beginPath(); c.moveTo(x, -28); c.lineTo(x, -8); c.stroke(); }
  c.beginPath(); c.moveTo(-20, -9); c.quadraticCurveTo(-13, 4, -6, -9); c.stroke();
  c.beginPath(); c.moveTo(-13, -1); c.lineTo(-13, 28); c.stroke();
  c.beginPath(); c.moveTo(9, -28); c.bezierCurveTo(26, -22, 26, -4, 9, 2); c.closePath(); c.fill();
  c.beginPath(); c.moveTo(11, 0); c.lineTo(11, 28); c.stroke();
}
function drawTired(c) {
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = '900 52px Nunito, system-ui, sans-serif'; c.fillText('Z', -6, 10);
  c.font = '900 32px Nunito, system-ui, sans-serif'; c.fillText('z', 20, -16);
}
function sparkle(c, x, y, r) {
  c.beginPath(); c.moveTo(x, y - r);
  c.quadraticCurveTo(x, y, x + r, y); c.quadraticCurveTo(x, y, x, y + r);
  c.quadraticCurveTo(x, y, x - r, y); c.quadraticCurveTo(x, y, x, y - r); c.fill();
}
function drawWow(c) {
  c.fillStyle = '#f7bd1e';
  sparkle(c, -7, 5, 29); sparkle(c, 21, -19, 13); sparkle(c, 23, 21, 9);
}
function drawLost(c) {
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = '800 78px Nunito, system-ui, sans-serif'; c.fillText('?', 0, 4);
}

// ---------------------------------------------------------------------------------------------- geometry
const C = {
  ski: '#33384f', pants: '#2c3558', skin: '#f5cba7', helmet: '#2b3252', goggle: '#bfe6ff', boot: '#262a3e', glove: '#2b3252',
};
const _cache = {};
function rgb(hex) {
  let v = _cache[hex];
  if (!v) { const c = new THREE.Color(hex); v = _cache[hex] = [c.r, c.g, c.b]; }
  return v;
}

/** chunky flat-colored low-poly skier (~110 tris). aMask = 1 for the parts tinted by the per-instance jacket color.
 *  Dark trousers/helmet/gloves contrast with the bright jacket so the figure reads against the snow. */
export function buildSkierGeometry(seated) {
  const pos = [], col = [], mask = [];
  const tri = (a, b, c, color, m) => {
    const k = rgb(color);
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let i = 0; i < 3; i++) { col.push(k[0], k[1], k[2]); mask.push(m); }
  };
  const quad = (a, b, c, d, color, m) => { tri(a, b, c, color, m); tri(a, c, d, color, m); };
  // faces: f=front(+z) b=back r=right l=left t=top d=bottom
  const box = (x0, y0, z0, x1, y1, z1, color, m, faces) => {
    if (faces.includes('f')) quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color, m);
    if (faces.includes('b')) quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], color, m);
    if (faces.includes('r')) quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], color, m);
    if (faces.includes('l')) quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], color, m);
    if (faces.includes('t')) quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], color, m);
    if (faces.includes('d')) quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color, m);
  };
  const head = (y0) => {
    box(-0.15, y0, -0.14, 0.15, y0 + 0.26, 0.14, C.skin, 0, 'fbrl');            // face
    box(-0.17, y0 + 0.14, -0.16, 0.17, y0 + 0.36, 0.16, C.helmet, 0, 'fbrlt');   // helmet
    box(-0.13, y0 + 0.1, 0.14, 0.13, y0 + 0.2, 0.17, C.goggle, 0, 'f');          // goggles strip
  };
  if (!seated) {
    // skis
    for (const sx of [-0.15, 0.15]) box(sx - 0.06, 0, -0.55, sx + 0.06, 0.06, 0.95, C.ski, 0, 'tfrl');
    // legs (dark trousers) + boots
    for (const sx of [-0.11, 0.11]) {
      box(sx - 0.09, 0.06, -0.09, sx + 0.09, 0.2, 0.11, C.boot, 0, 'fbrl');
      box(sx - 0.09, 0.2, -0.08, sx + 0.09, 0.78, 0.08, C.pants, 0, 'fbrl');
    }
    // jacket (bright, chunky) + arms with dark gloves
    box(-0.27, 0.74, -0.17, 0.27, 1.36, 0.17, '#ffffff', 1, 'fbrlt');
    for (const sx of [-1, 1]) {
      box(sx > 0 ? 0.27 : -0.37, 0.8, -0.08, sx > 0 ? 0.37 : -0.27, 1.3, 0.12, '#ffffff', 1, sx > 0 ? 'fbrt' : 'fblt');
      box(sx > 0 ? 0.27 : -0.37, 0.72, -0.06, sx > 0 ? 0.38 : -0.27, 0.82, 0.13, C.glove, 0, 'fbrl');
    }
    head(1.36);
  } else {
    // origin = seat point
    for (const sx of [-0.11, 0.11]) {
      box(sx - 0.09, 0, 0, sx + 0.09, 0.16, 0.5, C.pants, 0, 'tfrl');            // thighs
      box(sx - 0.09, -0.55, 0.4, sx + 0.09, 0, 0.58, C.pants, 0, 'fbrl');        // shins
      box(sx - 0.07, -0.62, 0.3, sx + 0.07, -0.56, 1.3, C.ski, 0, 'tfrl');       // skis dangling
    }
    box(-0.27, 0.08, -0.17, 0.27, 0.7, 0.17, '#ffffff', 1, 'fbrlt');
    for (const sx of [-1, 1]) {
      box(sx > 0 ? 0.27 : -0.37, 0.14, -0.08, sx > 0 ? 0.37 : -0.27, 0.64, 0.12, '#ffffff', 1, sx > 0 ? 'fbrt' : 'fblt');
      box(sx > 0 ? 0.27 : -0.37, 0.06, -0.06, sx > 0 ? 0.38 : -0.27, 0.16, 0.13, C.glove, 0, 'fbrl');
    }
    head(0.7);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aMask', new THREE.Float32BufferAttribute(mask, 1));
  geo.computeVertexNormals();
  return geo;
}
