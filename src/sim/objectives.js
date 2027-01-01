// Peakside — missions, stars & unlock progress (GDD §7). Owned by the economy agent.
import { MISSIONS, BUILDINGS, LIFTS, TIME, PATROL } from '../config/balance.js';
import { computeStars } from './demand.js';
import { t } from '../core/i18n.js';

const STORAGE_KEY = 'peakside.progress';
const CHECK_INTERVAL = 0.5;       // seconds (real) between dirty-triggered checks
const HAPPY_MOOD = 70;            // 'happyDay' mission: average satisfaction of a day
const FOOD = { cafe: 1, restaurant: 1, summitRestaurant: 1 };
const CHAIRS = { chair2: 1, chair4: 1, chair6: 1, gondola: 1 };
// stars that unlock what a mission asks to build: until then it cannot be acted on
const MISSION_STARS = { school: BUILDINGS.school.stars, chairlift: LIFTS.chair2.stars, patrolPost: BUILDINGS.patrolPost.stars };
const WATCHED_EVENTS = ['pistes:changed', 'lifts:changed', 'buildings:changed', 'network:rebuilt', 'game:loaded'];

/**
 * Best stars per map persisted across games ({ mapId: bestStars }). Safe without localStorage.
 * @returns {Object<string, number>}
 */
export function loadProgress() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    const o = raw ? JSON.parse(raw) : {};
    return o && typeof o === 'object' ? o : {};
  } catch (e) { return {}; }
}

/**
 * Records `stars` for a map if better than the stored best.
 * @param {string} mapId
 * @param {number} stars
 */
export function saveBestStars(mapId, stars) {
  try {
    if (typeof localStorage === 'undefined') return;
    const o = loadProgress();
    if ((o[mapId] || 0) >= stars) return;
    o[mapId] = stars;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(o));
  } catch (e) { /* storage full / blocked: progress is a nice-to-have */ }
}

/**
 * Is a map unlocked given the stored progress? (maps.js `unlock` rule; sandbox ignores it)
 * @param {object} map entry of MAPS
 * @param {Object<string, number>} [progress]
 * @returns {boolean}
 */
export function isMapUnlocked(map, progress = loadProgress()) {
  if (!map.unlock) return true;
  return (progress[map.unlock.map] || 0) >= map.unlock.stars;
}

export class ObjectivesSystem {
  /** @param {object} game shared runtime context */
  constructor(game) {
    this.game = game;
    this._dirty = true;
    this._timer = 0;
    this._done = [];            // ids completed since the last drainDone()
    this._offs = [];
    this._ctx = { conn: [0, 0, 0, 0], working: 0, pistes: 0, lifts: 0, food: 0, rental: 0, school: 0, lodging: 0, chair: 0, snowmaking: 0, colors: 0, bestDay: 0, bestMood: 0, seasonDays: 0,
      patrolPost: 0, patrolCenter: false, healed: 0, noLimpDays: 0 };
  }

  init() {
    const ev = this.game.events;
    if (!ev || !ev.on) return;
    const mark = () => { this._dirty = true; };
    for (const e of WATCHED_EVENTS) this._offs.push(ev.on(e, mark));
    this._dirty = true;
  }
  rebuildFromState() { this._dirty = true; }
  dispose() { for (const off of this._offs) if (typeof off === 'function') off(); this._offs.length = 0; }

  /** Throttled re-check after construction events (cheap; no allocation unless something completes). */
  update(dt) {
    // tutorial: "first skiers" completes as soon as the first visitor arrives (not at night)
    if (!this._dirty) {
      const s = this.game.state;
      if (!s.missions.firstSkiers && s.stats.today.visitors > 0) this._dirty = true;
      else return;
    }
    this._timer += dt;
    if (this._timer < CHECK_INTERVAL) return;
    this._timer = 0;
    this._dirty = false;
    this.check();
  }

  // ------------------------------------------------------------------ evaluation
  _gather() {
    const g = this.game, s = g.state, c = this._ctx;
    c.pistes = s.pistes.length; c.lifts = s.lifts.length;
    c.food = c.rental = c.school = c.lodging = 0;
    for (let i = 0; i < s.buildings.length; i++) {
      const ty = s.buildings[i].type, def = BUILDINGS[ty];
      if (FOOD[ty]) c.food++;
      else if (ty === 'rental') c.rental++;
      else if (ty === 'school') c.school++;
      if (def && def.beds) c.lodging++;
    }
    c.chair = 0;
    for (let i = 0; i < s.lifts.length; i++) if (CHAIRS[s.lifts[i].type]) c.chair++;
    // ski patrol: linked posts, an open + linked main patrol station, all-time healed, days in a row without limping
    const gr0 = g.graph;
    const linked = (b) => b.open !== false && (!gr0 || typeof gr0.isConnected !== 'function' || gr0.isConnected('building', b.id) !== false);
    c.patrolPost = 0; c.patrolCenter = false;
    for (const b of s.buildings) {
      if (b.type === 'patrolPost' && linked(b)) c.patrolPost++;
      else if (b.type === 'patrolCenter' && linked(b)) c.patrolCenter = true;
    }
    c.healed = (s.stats.patrolHealed || 0) + ((s.stats.today.patrol && s.stats.today.patrol.healed) || 0);
    c.noLimpDays = 0;
    for (let i = s.stats.history.length - 1; i >= 0; i--) {
      const h = s.stats.history[i];
      if (h.injuries === undefined || h.limped > 0 || h.heli > 0) break;   // a helicopter flight is a failure too
      if (h.injuries > 0) c.noLimpDays++;
    }
    c.snowmaking = 0;
    for (let i = 0; i < s.pistes.length; i++) if (s.pistes[i].snowmaking) c.snowmaking++;

    // colors: distinct difficulties among connected pistes
    const conn = this._connected();
    c.colors = 0;
    for (let d = 0; d < 4; d++) {
      c.conn[d] = conn[d];
      if (conn[d] > 0) c.colors++;
    }
    // pistes that work (start reachable from a village, end leading back to one): the tutorial's first piste
    c.working = 0;
    const gr = g.graph;
    if (s.missions.firstPiste) c.working = 1;      // only the first-piste mission needs it
    else if (gr && typeof gr.pisteStatus === 'function') {
      for (let i = 0; i < s.pistes.length; i++) { const st = gr.pisteStatus(s.pistes[i].id); if (st && st.ok) c.working++; }
    } else c.working = conn[0] + conn[1] + conn[2] + conn[3] > 0 ? 1 : 0;

    const st = s.stats, hist = st.history;
    c.bestDay = Math.max(st.bestDayVisitors || 0, st.today ? st.today.visitors : 0);
    c.bestMood = 0; c.seasonDays = 0;
    for (let i = 0; i < hist.length; i++) {
      if (hist[i].mood > c.bestMood) c.bestMood = hist[i].mood;
      if (hist[i].season === s.time.season) c.seasonDays++;
    }
    return c;
  }

  /** Connected piste meters per difficulty (graph first, runtime fallback). */
  _connected() {
    const g = this.game;
    if (g.graph && typeof g.graph.connectedPisteLength === 'function') {
      const c = g.graph.connectedPisteLength();
      if (c && c.length >= 4) return c;
    }
    const out = this._connBuf || (this._connBuf = [0, 0, 0, 0]);
    out[0] = out[1] = out[2] = out[3] = 0;
    const ps = g.state.pistes;
    for (let i = 0; i < ps.length; i++) {
      const rt = g.pistes && g.pistes.getRuntime ? g.pistes.getRuntime(ps[i].id) : null;
      if (rt && ps[i].open !== false) out[Math.max(0, Math.min(3, rt.difficulty | 0))] += rt.length || 0;
    }
    return out;
  }

  /** Progress 0..1 of one mission from a gathered context. */
  _progress(id, c) {
    const s = this.game.state, map = this.game.map;
    const one = (v) => (v > 0 ? 1 : 0);
    switch (id) {
      case 'firstPiste': return c.working > 0 ? 1 : c.pistes > 0 ? 0.5 : 0; // half-way: drawn but not linked
      case 'firstLift': return one(c.lifts);
      case 'firstSkiers': return one(c.bestDay);
      case 'firstDay': return one(s.stats.history.length);   // legacy id (no longer in MISSIONS)
      case 'bluePiste': return one(c.conn[1]);
      case 'firstFood': return one(c.food);
      case 'threeColors': return Math.min(1, c.colors / 3);
      case 'rental': return one(c.rental);
      case 'visitors1': return Math.min(1, c.bestDay / map.missionVisitors[0]);
      case 'school': return one(c.school);
      case 'chairlift': return one(c.chair);
      case 'profitableSeason': return (s.stats.seasonNet || 0) > 0 ? Math.min(1, c.seasonDays / TIME.SEASON_WEEKS) : 0;
      case 'happyDay': return Math.min(1, c.bestMood / HAPPY_MOOD);
      case 'snowmaking': return one(c.snowmaking);
      case 'firstInvestor': return one(c.lodging);
      case 'visitors2': return Math.min(1, c.bestDay / map.missionVisitors[1]);
      case 'repayLoan': return s.missions.flag_loanRepaid ? 1 : 0;
      case 'patrolPost': return one(c.patrolPost);
      case 'healed20': return Math.min(1, c.healed / 20);
      case 'noLimp5': return Math.min(1, c.noLimpDays / 5);
      case 'stars2': return Math.min(1, s.stars / 2);
      case 'stars3': return Math.min(1, s.stars / 3);
      case 'stars4': return Math.min(1, s.stars / 4);
      case 'stars5': return Math.min(1, s.stars / 5);
      default: return 0;
    }
  }

  /** Label parameters of a mission (targets that depend on the map). */
  _labelParams(id) {
    const map = this.game.map;
    if (id === 'visitors1') return { n: map.missionVisitors[0] };
    if (id === 'visitors2') return { n: map.missionVisitors[1] };
    if (id === 'happyDay') return { n: HAPPY_MOOD };
    return undefined;
  }

  /** a new game that starts with a built resort: the missions it already meets are ticked, without reward or fanfare */
  skipDone() {
    const s = this.game.state, c = this._gather();
    for (const m of MISSIONS) if (!s.missions[m.id] && this._progress(m.id, c) >= 1) s.missions[m.id] = true;
  }

  /**
   * Re-evaluates stars and every mission; pays rewards for the ones newly completed.
   * Called by the simulation at night, after construction events (throttled) and by the economy.
   */
  check() {
    const g = this.game, s = g.state;
    if (g.net && g.net.isGuest) return; // multiplayer: the host awards stars and missions (snapshots)
    const c = this._gather();
    this._updateStars(c);
    const scale = g.map.rewardScale || 1;
    for (let i = 0; i < MISSIONS.length; i++) {
      const m = MISSIONS[i];
      if (s.missions[m.id]) continue;
      if (this._progress(m.id, c) < 1) continue;
      s.missions[m.id] = true;
      const reward = Math.round(m.reward * scale);
      if (reward > 0 && g.economy) g.economy.earn(reward, 'grant');
      this._done.push(m.id);
      const name = t(`mission.${m.id}`, this._labelParams(m.id));
      g.events.emit('mission:done', { id: m.id, reward });
      g.events.emit('toast', { text: reward > 0 ? t('mission.done', { name, reward: formatReward(reward) }) : t('mission.doneNoReward', { name }), kind: 'good', tier: 'log' });
      g.events.emit('sfx', { name: 'cash' });
    }
  }

  /**
   * Multiplayer guest: the host completed missions / earned stars (src/net/sync.js applied its snapshot). Same toasts
   * and events as check(), without paying anything (the reward is already in the host's money).
   * @param {string[]} ids newly done mission ids @param {number} starsBefore
   */
  remoteProgress(ids, starsBefore) {
    const g = this.game, s = g.state, scale = g.map.rewardScale || 1;
    for (const id of ids) {
      const m = MISSIONS.find((x) => x.id === id);
      if (!m) continue;
      const reward = Math.round(m.reward * scale);
      const name = t(`mission.${m.id}`, this._labelParams(m.id));
      this._done.push(m.id);
      g.events.emit('mission:done', { id: m.id, reward });
      g.events.emit('toast', { text: reward > 0 ? t('mission.done', { name, reward: formatReward(reward) }) : t('mission.doneNoReward', { name }), kind: 'good', tier: 'log' });
    }
    if (s.stars > starsBefore) {
      if (!s.sandbox) saveBestStars(s.mapId, s.stars);
      g.events.emit('stars:changed', { stars: s.stars });
      g.events.emit('toast', { text: t('mission.starUp', { stars: s.stars }), kind: 'good', tier: 'log' });
      g.events.emit('sfx', { name: 'cash' });
    } else if (ids.length) g.events.emit('sfx', { name: 'cash' });
  }

  _updateStars(c) {
    const g = this.game, s = g.state;
    let km = 0;
    const conn = this._connected();
    for (let d = 0; d < 4; d++) km += conn[d];
    km /= 1000;
    const stars = computeStars({ reputation: s.reputation, km, bestDayVisitors: c.bestDay, patrolCenter: c.patrolCenter, centerFromStars: PATROL.CENTER_FROM_STARS }, g.map);
    // stars are never taken away once earned (demolishing a piste must not lock the buildings you own)
    if (stars > s.stars) {
      s.stars = stars;
      if (!s.sandbox) saveBestStars(s.mapId, stars);
      g.events.emit('stars:changed', { stars });
      g.events.emit('toast', { text: t('mission.starUp', { stars }), kind: 'good', tier: 'log' });
      g.events.emit('sfx', { name: 'cash' });
    }
  }

  /**
   * Stars the player would get right now (without applying them).
   * @returns {number}
   */
  computeStars() {
    const g = this.game, s = g.state;
    const c = this._gather();
    const conn = this._connected();
    const km = (conn[0] + conn[1] + conn[2] + conn[3]) / 1000;
    return Math.max(s.stars, computeStars({ reputation: s.reputation, km, bestDayVisitors: c.bestDay, patrolCenter: c.patrolCenter, centerFromStars: PATROL.CENTER_FROM_STARS }, g.map));
  }

  /**
   * Progress towards the next star: for the UI (which of the three criteria is missing).
   * @returns {{stars:number, next:object|null, reputation:number, km:number, bestDay:number}}
   */
  nextStarTarget() {
    const g = this.game, s = g.state;
    const c = this._gather();
    const conn = this._connected();
    const km = (conn[0] + conn[1] + conn[2] + conn[3]) / 1000;
    return { stars: s.stars, next: g.map.stars[s.stars] || null, reputation: s.reputation, km, bestDay: c.bestDay, patrolCenter: c.patrolCenter };
  }

  /**
   * The three next-star criteria as gauges (shared by the station panel and the objective card).
   * @returns {{stars:number, next:object|null, gauges:{id:'rep'|'km'|'visitors', value:number, target:number, ratio:number, ok:boolean}[]}}
   */
  starGauges() {
    const tgt = this.nextStarTarget();
    const next = tgt.next;
    const gauge = (id, value, target) => ({ id, value, target, ratio: target > 0 ? Math.max(0, Math.min(1, value / target)) : 1, ok: value >= target });
    return {
      stars: tgt.stars, next,
      gauges: next ? [gauge('rep', tgt.reputation, next.rep), gauge('km', tgt.km, next.km), gauge('visitors', tgt.bestDay, next.visitors),
        // ski patrol: from PATROL.CENTER_FROM_STARS on, a main patrol station is required (0/1 gauge)
        ...(tgt.stars + 1 >= PATROL.CENTER_FROM_STARS ? [gauge('patrol', tgt.patrolCenter ? 1 : 0, 1)] : [])] : [],
    };
  }

  /**
   * The mission to show: among those not done, the first one (MISSIONS order) the player can act on now; when nothing
   * is left to build, the first one reached by improving the resort; the ones that only need time come last.
   * `step` = its number for the player (missions done + 1). Null when all are done.
   * @returns {{mission:object, step:number, total:number, doneCount:number}|null}
   */
  currentMission() {
    const list = this.missions();
    let doneCount = 0;
    for (const m of list) if (m.done) doneCount++;
    let mission = null, best = Infinity;
    for (const m of list) {
      if (m.done) continue;
      const r = this._rank(m);
      if (r < best) { best = r; mission = m; }
    }
    return mission ? { mission, step: doneCount + 1, total: list.length, doneCount } : null;
  }

  /** 0 = can be done now, 1 = by improving the resort, 2 = needs more stars first, 3 = only needs time */
  _rank(m) {
    if (m.kind === 'wait') return 3;
    if (m.kind === 'grow') return 1;
    const s = this.game.state;
    return !s.sandbox && (MISSION_STARS[m.id] || 0) > s.stars ? 2 : 0;
  }

  /**
   * Missions for the UI.
   * @returns {{id:string, kind:(string|undefined), done:boolean, progress:number, reward:number, labelKey:string, hintKey:string, labelParams:(object|undefined)}[]}
   */
  missions() {
    const g = this.game, s = g.state;
    const c = this._gather();
    const scale = g.map.rewardScale || 1;
    const out = [];
    for (let i = 0; i < MISSIONS.length; i++) {
      const m = MISSIONS[i];
      const done = !!s.missions[m.id];
      out.push({
        id: m.id, kind: m.kind, done,
        progress: done ? 1 : this._progress(m.id, c),
        reward: Math.round(m.reward * scale),
        labelKey: `mission.${m.id}`, hintKey: `mission.${m.id}.hint`,
        labelParams: this._labelParams(m.id),
      });
    }
    return out;
  }

  /**
   * Ids of the missions completed since the previous call (used by the night report).
   * @returns {{id:string, reward:number, labelKey:string, labelParams:(object|undefined)}[]}
   */
  drainDone() {
    const scale = this.game.map.rewardScale || 1;
    const out = [];
    for (const id of this._done) {
      const m = MISSIONS.find((x) => x.id === id);
      out.push({ id, reward: m ? Math.round(m.reward * scale) : 0, labelKey: `mission.${id}`, labelParams: this._labelParams(id) });
    }
    this._done.length = 0;
    return out;
  }
}

function formatReward(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' €';
}
