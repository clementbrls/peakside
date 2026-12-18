// "Go to tonight": plays the rest of the day at the fastest stable step (a real, time-sliced simulation: skiers, queues,
// weather and money behave as if the day had been played, nothing is skipped). Runtime only (not saved).
// Stops when the night begins, when the player touches the speed or pauses, or when the game is disposed.
// Multiplayer: the host only (it owns the clock: Clock.setSpeed is refused for guests).
import * as balance from '../config/balance.js';

const { TIME } = balance;
const STEP = 0.1;       // real seconds per update (clamped value of the main loop), at the top speed
const BUDGET_MS = 24;   // sim time per slice: the page keeps drawing and answering

export class FastForward {
  constructor(game) {
    this.game = game;
    this.active = false;
    this._timer = 0;
    this._prevSpeed = 1;
    this._self = false;
    this._off = game.events.on('speed:changed', () => { if (this.active && !this._self) this.stop(true); });
  }

  /** can the button be offered now? (daytime, host or solo) */
  available() {
    const g = this.game, net = g.net;
    return g.state.time.phase === 'day' && !(net && net.isGuest);
  }

  start() {
    if (this.active || !this.available()) return false;
    const g = this.game;
    this._prevSpeed = g.state.time.speed > 0 ? g.state.time.speed : 1;
    this._setSpeed(TIME.SPEEDS.length - 1);
    this.active = true;
    g.events.emit('fastforward:changed', { active: true });
    this._timer = setTimeout(() => this._step(), 0);
    return true;
  }

  /** @param {boolean} [keepSpeed] the player changed the speed himself: leave it alone */
  stop(keepSpeed = false) {
    if (!this.active) return;
    this.active = false;
    clearTimeout(this._timer);
    if (!keepSpeed) this._setSpeed(this._prevSpeed);
    this.game.events.emit('fastforward:changed', { active: false });
  }

  toggle() { return this.active ? (this.stop(), false) : this.start(); }

  _setSpeed(i) {
    this._self = true;
    try { this.game.clock.setSpeed(i); } finally { this._self = false; }
  }

  _step() {
    if (!this.active) return;
    const g = this.game;
    if (g.state.time.phase !== 'day') { this.stop(); return; }
    if (g.clock.hold) { this._timer = setTimeout(() => this._step(), 150); return; }   // a modal froze the clock: wait
    const start = performance.now();
    while (this.active && performance.now() - start < BUDGET_MS) {
      g.update(STEP);
      if (g.state.time.phase !== 'day') { this.stop(); return; }
    }
    if (this.active) this._timer = setTimeout(() => this._step(), 0);
  }

  dispose() { this.stop(true); this._off?.(); }
}
