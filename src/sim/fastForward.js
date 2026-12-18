// "Go to tonight": plays the rest of the day at the fastest stable step (a real, time-sliced simulation: skiers, queues,
// weather and money behave as if the day had been played, nothing is skipped). Runtime only (not saved).
// Stops when the night begins, when the player touches the speed or pauses, or when the game is disposed.
//
// "Advance to the goal" (mode 'goal', only while a savings goal is pinned: economy.setGoal): the same simulation chained
// across nights (the night runs as usual, then the next week starts at once, without the night card). Stops when the
// goal becomes affordable, on an event card that asks for a choice, an investor offer, a NEW problem (a lift that
// saturates, a piste closed for lack of snow, the overdraft: `problem:new`), a star gained, the end of the season, any
// speed / pause input of the player, or after MAX_WEEKS nights. On stop: `fastforward:digest` {reason, params, weeks[],
// last} (src/ui/goal.js shows it: one line per week played).
// Multiplayer: the host only (it owns the clock: Clock.setSpeed is refused for guests).
import * as balance from '../config/balance.js';

const { TIME } = balance;
const STEP = 0.1;       // real seconds per update (clamped value of the main loop), at the top speed
const BUDGET_MS = 24;   // sim time per slice: the page keeps drawing and answering
const MAX_WEEKS = 10;   // "advance to the goal": hard cap of nights in one go
const KNOWN_WEEKS = 6;  // a problem alerted within this many weeks before the advance does not stop it

export class FastForward {
  constructor(game) {
    this.game = game;
    this.active = false;
    this.mode = null;        // 'tonight' | 'goal'
    this._timer = 0;
    this._prevSpeed = 1;
    this._self = false;
    this._seen = new Map();  // problem key -> absolute week of its last alert (a problem already known never stops the advance)
    this._offs = [
      game.events.on('speed:changed', () => { if (this.active && !this._self) this._halt('player', true); }),
      game.events.on('problem:new', (p) => this._problem(p)),
      game.events.on('night:report', (r) => this._night(r)),
      game.events.on('stars:changed', () => this._flag('star')),
      game.events.on('investor:offer', () => this._flag('investor')),
      game.events.on('event:announce', () => this._checkEvent()),
      game.events.on('event:start', () => this._checkEvent()),
      game.events.on('season:end', () => this._flag('season')),
    ];
  }

  /** is a multi-week advance running? (the night card stays away meanwhile: src/ui/reportModal.js) */
  get chaining() { return this.active && this.mode === 'goal'; }

  _host() { const net = this.game.net; return !(net && net.isGuest); }

  /** can the "go to tonight" button be offered now? (daytime, host or solo) */
  available() {
    return this.game.state.time.phase === 'day' && this._host();
  }

  /** can "advance to the goal" start now? (a goal pinned and not affordable yet, day or night, host or solo) */
  availableGoal() {
    const g = this.game, s = g.state;
    if (!s.goal || !this._host() || s.sandbox) return false;
    if (s.time.phase !== 'day' && s.time.phase !== 'night') return false;
    if (s.time.phase === 'night' && s.time.day >= TIME.SEASON_WEEKS) return false;
    return !g.economy?.canAfford?.(s.goal.cost);
  }

  start() {
    if (this.active || !this.available()) return false;
    this._begin('tonight');
    return true;
  }

  /** "advance to the goal" (see the header) */
  startGoal() {
    if (this.active || !this.availableGoal()) return false;
    const g = this.game, s = g.state;
    this._weeks = [];
    this._last = null;
    this._stop = null;
    this._eventKey = this._pendingChoice();      // an event already on screen does not stop the advance
    // problems alerted over the last weeks are known to the player (a lift that saturates every week is old news)
    const now = this._absWeek();
    this._known = new Set();
    for (const [k, w] of this._seen) if (w >= now - KNOWN_WEEKS) this._known.add(k);
    if (s.money < 0) this._known.add('overdraft');
    this._begin('goal');
    if (s.time.phase === 'night') g.simulation?.startNextDay?.();   // the night card waits: go on at once
    return true;
  }

  _begin(mode) {
    const g = this.game;
    this._prevSpeed = g.state.time.speed > 0 ? g.state.time.speed : 1;
    this.mode = mode;
    this._setSpeed(TIME.SPEEDS.length - 1);
    this.active = true;
    g.events.emit('fastforward:changed', { active: true, mode });
    this._timer = setTimeout(() => this._step(), 0);
  }

  /** @param {boolean} [keepSpeed] the player changed the speed himself: leave it alone */
  stop(keepSpeed = false) { this._halt('player', keepSpeed); }

  _halt(reason, keepSpeed = false, params) {
    if (!this.active) return;
    const mode = this.mode;
    this.active = false;
    this.mode = null;
    clearTimeout(this._timer);
    if (!keepSpeed) this._setSpeed(this._prevSpeed);
    const g = this.game;
    g.events.emit('fastforward:changed', { active: false, mode });
    if (mode === 'goal') {
      // the player stopped it before the first night: nothing to sum up (any other stop says why, even mid-week)
      if (reason !== 'player' || this._weeks.length || g.state.time.phase === 'night') {
        g.events.emit('fastforward:digest', { reason, params: params || {}, weeks: this._weeks.slice(), last: this._last });
      }
      this._weeks = [];
    }
  }

  toggle() { return this.active ? (this.stop(), false) : this.start(); }

  _setSpeed(i) {
    this._self = true;
    try { this.game.clock.setSpeed(i); } finally { this._self = false; }
  }

  _absWeek() { const t = this.game.state.time; return t.season * 100 + t.day; }

  // ------------------------------------------------------------------ stop triggers (mode 'goal')
  _flag(reason, params) { if (this.chaining && !this._stop) this._stop = { reason, params }; }

  _problem(p) {
    if (!p || !p.key) return;
    this._seen.set(p.key, this._absWeek());
    if (!this.chaining || this._known.has(p.key)) return;
    this._known.add(p.key);
    const s = this.game.state;
    let name = '';
    if (p.kind === 'saturated') name = s.lifts.find((l) => l.id === p.id)?.name || '';
    else if (p.kind === 'snowClosed') name = s.pistes.find((q) => q.id === p.id)?.name || '';
    this._flag(p.kind, { name });
  }

  /** key of the event whose card asks for a choice now, or '' */
  _pendingChoice() {
    const sys = this.game.dailyEvents;
    let v = null;
    try { v = sys && sys.describe ? sys.describe() : null; } catch (e) { v = null; }
    return v && v.choices && v.choices.length ? `${v.id}:${v.season}:${v.day}` : '';
  }

  _checkEvent() {
    if (!this.chaining) return;
    const k = this._pendingChoice();
    if (k && k !== this._eventKey) { this._eventKey = k; this._flag('event'); }
  }

  _night(r) {
    if (!this.chaining || !r) return;
    const last = this._weeks[this._weeks.length - 1];
    if (last && last.season === r.season && last.day === r.day) return;   // emitted twice (economy + simulation)
    const c = (r.complaintsTop3 || [])[0];
    this._weeks.push({ season: r.season, day: r.day, net: r.net || 0, visitors: r.visitors || 0, complaint: c ? c.text : '' });
    this._last = r;
  }

  _goalReached() {
    const g = this.game, goal = g.state.goal;
    return !goal || g.economy?.canAfford?.(goal.cost);
  }

  // ------------------------------------------------------------------ loop
  _step() {
    if (!this.active) return;
    const g = this.game;
    const goal = this.mode === 'goal';
    if (goal && this._check()) return;
    if (!goal && g.state.time.phase !== 'day') { this._halt('night'); return; }
    if (g.clock.hold) { this._timer = setTimeout(() => this._step(), 150); return; }   // a modal froze the clock: wait
    const start = performance.now();
    while (this.active && performance.now() - start < BUDGET_MS) {
      g.update(STEP);
      if (goal) { if (this._check()) return; }
      else if (g.state.time.phase !== 'day') { this._halt('night'); return; }
    }
    if (this.active) this._timer = setTimeout(() => this._step(), 0);
  }

  /** mode 'goal': stops or carries on through the night. @returns {boolean} true when stopped */
  _check() {
    const g = this.game, t = g.state.time;
    if (!g.state.goal) { this._halt('player'); return true; }          // the goal was dropped meanwhile
    if (this._goalReached()) { this._halt('goal'); return true; }
    if (this._stop) { const s = this._stop; this._stop = null; this._halt(s.reason, false, s.params); return true; }
    if (t.phase === 'offseason') { this._halt('season'); return true; }
    if (t.phase === 'night') {
      if (this._weeks.length >= MAX_WEEKS) { this._halt('cap'); return true; }
      if (!g.simulation?.startNextDay?.()) { this._halt('season'); return true; }
    }
    return false;
  }

  dispose() { this.stop(true); for (const off of this._offs) off?.(); this._offs.length = 0; }
}
