// Peakside — day / night orchestration (owner: sim agent). Contract: docs/ARCHITECTURE.md "Simulation".
//
// Morning: economy.computeDayDemand() -> arrival schedule (~70 % of arrivals before 11:00) -> skiers.arrive().
// day:end (18:00): everybody is sent away, then weather.night() THEN economy.night() (which runs the objectives and
// emits night:report). The UI report modal calls startNextDay(); with the report disabled we advance by ourselves
// after TIME.NIGHT_SECONDS. After the last day of the season: phase 'offseason' + `season:end`; the season modal
// calls startNextSeason().
import { TIME } from '../config/balance.js';
import { computeAdvice } from './advice.js';
import { DailyEvents } from './events.js';
import { t } from '../core/i18n.js';

export class Simulation {
  constructor(game) {
    this.game = game;
    this._offs = [];
    this._times = new Float32Array(0);
    this._lodge = new Int32Array(0);
    this._ptr = 0;
    this._auto = -1;          // real seconds until the next day starts by itself (-1 = wait for the UI)
    this._replaySeason = false;
    this.demand = null;
    this._locked = false;
    this._lateAt = 0;         // game minute of the next "did the player just build something?" re-check
    this._scheduled = 0;      // visitors scheduled by the last demand computation
    // F4 daily events (src/sim/events.js). Debug: __peakside.dailyEvents.force('slalom') (alias game.events_)
    this.dailyEvents = new DailyEvents(game, { t });
    game.dailyEvents = this.dailyEvents;
    game.events_ = this.dailyEvents;
  }

  init() {
    this._offs.push(this.game.events.on('day:end', () => this._startNight()));
    this._resume(true);
  }

  rebuildFromState() { this.dailyEvents.rebuild(); this._resume(false); }

  dispose() { for (const off of this._offs) off(); this._offs.length = 0; }

  // ------------------------------------------------------------------ day cycle
  _resume(emit) {
    const g = this.game, t = g.state.time;
    this._auto = -1; this._replaySeason = false;
    this._times = new Float32Array(0); this._lodge = new Int32Array(0); this._ptr = 0;
    if (t.phase === 'day') {
      if (!this._guest()) this.dailyEvents.onDayStart();
      this._beginDay(emit, true, this._guest() || t.minutes >= TIME.ARRIVAL_START_MIN);
      if (!emit) this._restoreSkiers();   // loaded game: the visitors already there are back on the slopes
    }
    else if (t.phase === 'night' && t.day >= TIME.SEASON_WEEKS) {
      // the autosave (night:report) of the last day is written before _startNight switches to 'offseason': there is
      // no next day to carry on to, so finish the season (the season modal then calls startNextSeason())
      t.phase = 'offseason';
      this._replaySeason = true;
    } else if (t.phase === 'night') this._auto = 1.5;       // loaded during the night: just carry on
    else if (t.phase === 'offseason') this._replaySeason = true;
  }

  /** compute the demand of the (already started) day and the arrival schedule */
  _beginDay(emit, resumed, lock, late = false) {
    this._locked = !!lock;
    const g = this.game, st = g.state, rng = g.rng;
    // multiplayer guest: the host computes the demand (src/net/sync.js); the arrivals are drawn here (approximate skiers)
    const d = this._guest() && g.net.demand ? g.net.demand : g.economy.computeDayDemand();
    this.demand = d;
    const total = Math.max(0, Math.round(d.visitors || 0));
    g.skiers.beginDay(total);   // sample weight of the day (SKIER.SIM_AGENTS): past the pool, an agent stands for several visitors
    this._scheduled = total;
    this._lateAt = (resumed ? st.time.minutes : TIME.DAY_START_MIN) + 6;
    const nLodge = Math.min(total, Math.max(0, Math.round(d.lodgingGuests || 0)));
    const lodges = nLodge > 0 ? g.buildings.lodgingBuildings() : [];
    let beds = 0;
    for (const l of lodges) beds += l.beds;
    const items = [];
    const t0 = TIME.ARRIVAL_START_MIN, t1 = TIME.ARRIVAL_END_MIN, tMid = 11 * 60;
    for (let i = 0; i < total; i++) {
      let when, lodge = 0;
      if (late) {
        // the resort became operational after the opening rush: everybody still comes, over the rest of the morning
        const from = st.time.minutes + 2;
        when = from + rng() * Math.max(10, t1 - 30 - from);
        if (i < nLodge && lodges.length) {
          let r = rng() * beds;
          lodge = lodges[0].id;
          for (const l of lodges) { r -= l.beds; if (r <= 0) { lodge = l.id; break; } }
        }
      } else if (i < nLodge && lodges.length) {
        let r = rng() * beds;
        lodge = lodges[0].id;
        for (const l of lodges) { r -= l.beds; if (r <= 0) { lodge = l.id; break; } }
        when = t0 + rng() * (tMid - t0 - 30);
      } else {
        when = rng() < 0.7 ? t0 + (tMid - t0) * Math.pow(rng(), 0.9) : tMid + (t1 - tMid) * rng();
      }
      items.push([when, lodge]);
    }
    items.sort((a, b) => a[0] - b[0]);
    const now = resumed ? st.time.minutes : -1;
    const keep = items.filter((x) => x[0] > now);
    this._times = Float32Array.from(keep, (x) => x[0]);
    this._lodge = Int32Array.from(keep, (x) => x[1]);
    this._ptr = 0;
    if (emit) g.events.emit('day:start', { season: st.time.season, day: st.time.day });
  }

  /** loaded game: the visitors of the day who had not left are put back on the resort (skiers.restoreDay) */
  _restoreSkiers() {
    const g = this.game, d = this.demand;
    const lodges = g.buildings.lodgingBuildings();
    const share = lodges.length && d && d.visitors > 0 ? Math.min(1, (d.lodgingGuests || 0) / d.visitors) : 0;
    let beds = 0;
    for (const l of lodges) beds += l.beds;
    g.skiers.restoreDay(share > 0 ? () => {
      if (g.rng() >= share) return 0;
      let r = g.rng() * beds;
      for (const l of lodges) { r -= l.beds; if (r <= 0) return l.id; }
      return lodges[0].id;
    } : null);
  }

  /** real seconds left before the next week starts by itself (-1: waiting for the player / not at night) */
  get autoLeft() { return this.game.state.time.phase === 'night' ? this._auto : -1; }

  /** multiplayer guest: the host runs the demand, the nights, the events and the season end */
  _guest() { const n = this.game.net; return !!(n && n.isGuest); }

  update(dt) {
    const g = this.game, t = g.state.time;
    if (this._guest()) {
      if (t.phase === 'day' && (!g.clock.paused || this._ptr < this._times.length)) {
        const m = t.minutes, times = this._times;
        let guard = 0;
        while (this._ptr < times.length && times[this._ptr] <= m && guard++ < 400) { g.skiers.arrive(this._lodge[this._ptr]); this._ptr++; }
      }
      return;
    }
    if (t.phase === 'day') {
      if (!this._locked && t.minutes >= TIME.ARRIVAL_START_MIN) this._beginDay(false, true, true); // final demand at 08:00
      else if (this._locked && this._scheduled === 0 && t.minutes >= this._lateAt && t.minutes < TIME.ARRIVAL_END_MIN - 40) {
        // nobody was coming at 08:00 (nothing open yet, e.g. a fresh game): re-check every few minutes so that a
        // station finished during the morning still gets its visitors on the same day
        this._beginDay(false, true, true, true);
      }
      if (!g.clock.paused || this._ptr < this._times.length) {
        const m = t.minutes, times = this._times;
        let guard = 0;
        while (this._ptr < times.length && times[this._ptr] <= m && guard++ < 400) {
          g.skiers.arrive(this._lodge[this._ptr]);
          this._ptr++;
        }
      }
      this.dailyEvents.update(dt);
    } else if (t.phase === 'night') {
      if (this._auto >= 0 && !g.clock.hold) {   // a modal (full report, menu...) freezes the countdown
        this._auto -= dt;
        if (this._auto < 0) { this._auto = -1; this.startNextDay(); }
      }
    } else if (t.phase === 'offseason' && this._replaySeason) {
      this._replaySeason = false;
      g.events.emit('season:end', this._seasonSummary());
    }
  }

  _startNight() {
    if (this._guest()) return; // the host's night comes over the network (src/net/sync.js)
    const g = this.game, st = g.state, t = st.time;
    const ev = this.dailyEvents;
    ev.beforeEndDay();
    g.skiers.endDay();
    try { this.nightAdvice = computeAdvice(g, { limit: 2 }); } catch (e) { this.nightAdvice = []; } // before stats.today is reset
    try { ev.resolve(); } catch (e) { console.error('[sim] event resolve failed', e); }     // results -> stats.today.events
    g.weather.night();
    try { ev.rollNext(); } catch (e) { console.error('[sim] event roll failed', e); }       // tomorrow's event (needs tomorrow's weather)
    const report = g.economy.night();
    void report;
    if (t.day >= TIME.SEASON_WEEKS) {
      t.phase = 'offseason';
      g.events.emit('season:end', this._seasonSummary());
    } else {
      // no report: a short night; report shown: the card's countdown, unless the player asked to pause at the report
      const o = st.options || {};
      this._auto = o.nightReport === false ? TIME.NIGHT_SECONDS : o.nightPause ? -1 : TIME.REPORT_SECONDS;
    }
  }

  _seasonSummary() {
    const st = this.game.state, season = st.time.season;
    const hist = st.stats.history.filter((h) => h.season === season);
    let visitors = 0, net = 0, best = 0, moodSum = 0, moodN = 0;
    for (const h of hist) {
      visitors += h.visitors || 0; net += h.net || 0;
      if ((h.visitors || 0) > best) best = h.visitors;
      if (h.mood > 0) { moodSum += h.mood; moodN++; }
    }
    return {
      season, days: hist.length || TIME.SEASON_WEEKS, visitors, net, seasonNet: st.stats.seasonNet || net,
      bestDayVisitors: best, mood: moodN ? moodSum / moodN : 0, stars: st.stars, reputation: st.reputation, money: st.money,
    };
  }

  /**
   * F4: one extra visitor brought by a daily event, optionally of a given level (0 beginner .. 3 expert, -1 = usual mix).
   * Counts as a visitor like arrive(); nothing happens while no piste is connected.
   * @returns {object|null} the agent, or null (visitor carried by another agent / nobody)
   */
  arriveExtra(level = -1) {
    const g = this.game, sk = g.skiers;
    const conn = g.graph && g.graph.connectedPisteLength ? g.graph.connectedPisteLength() : null;
    if (conn && conn[0] + conn[1] + conn[2] + conn[3] <= 0) return null;
    return sk.arrive(0, level >= 0 ? { level } : null);
  }

  /** @returns {boolean} true when a new day was started */
  startNextDay() {
    const g = this.game, t = g.state.time;
    if (t.phase !== 'night') return false;
    if (t.day >= TIME.SEASON_WEEKS) return false; // the season modal must call startNextSeason()
    if (this._guest()) return false;              // the host continues for everybody
    this._auto = -1;
    t.day += 1;
    g.clock.beginDay();
    this.dailyEvents.onDayStart();
    this._beginDay(true, false, false);
    return true;
  }

  startNextSeason() {
    const g = this.game, t = g.state.time;
    if (t.phase !== 'offseason') return false;
    if (this._guest()) return false;
    this._replaySeason = false;
    t.season += 1;
    t.day = 1;
    g.weather.syncSeason?.();
    g.clock.beginDay();
    this.dailyEvents.onDayStart();
    this._beginDay(true, false, false);
    return true;
  }
}
