// Game clock: time of day, speed, day/night phases. Drives state.time (state.time.day = week of the season).
import * as balance from '../config/balance.js';
import { periodAt, calendarFactor, weekDates } from '../sim/demand.js';

const { TIME } = balance;

export const MINUTES_PER_SECOND = (TIME.DAY_END_MIN - TIME.DAY_START_MIN) / TIME.DAY_SECONDS; // 2.625

export class Clock {
  constructor(game) {
    this.game = game;
    this._lastHour = -1;
    this._lastMinutes = game.state.time.minutes;
    this._prevSpeed = 1; // speed index to restore on unpause
    this.hold = false; // set true by UI modals etc. to freeze time without changing the speed
    this.netHold = false; // multiplayer guest: the host's clock is held (src/net/sync.js)
  }

  get time() { return this.game.state.time; }
  get minutes() { return this.time.minutes; }
  get hour() { return Math.floor(this.time.minutes / 60); }
  /** speed multiplier (0 when paused) */
  get speed() { return TIME.SPEEDS[this.time.speed] ?? 1; }
  get speedIndex() { return this.time.speed; }
  get paused() { return this.time.speed === 0 || this.hold || this.netHold; }
  get phase() { return this.time.phase; }
  set phase(p) { this.time.phase = p; }

  /** @param {number} i index into TIME.SPEEDS (0 pause, 1 x1, 2 x2, 3 x4) */
  setSpeed(i) {
    const net = this.game.net;
    if (net && net.isGuest && !net.applying) { net.speedRefused?.(); return; } // multiplayer: the host decides
    i = Math.max(0, Math.min(TIME.SPEEDS.length - 1, i | 0));
    if (this.time.speed > 0) this._prevSpeed = this.time.speed;
    this.time.speed = i;
    this.game.events.emit('speed:changed', { speed: i });
  }

  togglePause() {
    const net = this.game.net;
    if (net && net.isGuest && !net.applying) { net.speedRefused?.(); return; }
    if (this.time.speed === 0) this.setSpeed(this._prevSpeed || 1);
    else this.setSpeed(0);
  }

  formatTime() {
    const m = Math.floor(this.time.minutes);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }

  /** calendar period id of the current week, or null */
  period() { return periodAt(this.time.day, balance); }

  /** attendance factor of the current week (holidays...) */
  calendarFactor() { return calendarFactor(this.time.day, balance); }

  /** dates of the current week {d1, m1, d2, m2} (months 0-based) */
  weekDates() { return weekDates(this.time.day, balance); }

  liftsOpen() {
    const t = this.time;
    return t.phase === 'day' && t.minutes >= TIME.LIFTS_OPEN_MIN && t.minutes < TIME.DAY_END_MIN;
  }

  /** riding down for the way home: while the lifts are open, then until the night starts (the clock waits at 18:00) */
  descentAllowed() {
    const t = this.time;
    return t.phase === 'day' && t.minutes >= TIME.LIFTS_OPEN_MIN;
  }

  boardingAllowed() {
    return this.liftsOpen() && this.time.minutes < TIME.LAST_RIDE_MIN;
  }

  /** 0 (night) .. 1 (full day) — used by scenery & window lights */
  daylight() {
    const t = this.time;
    if (t.phase === 'night') return 0;
    if (t.phase === 'offseason') return 1;
    // the time of day the scenery shows (the first morning of a game looks like ~10:00: world/scenery.js lookMinutes)
    const h = (this.game.scenery?.lookMinutes ?? t.minutes) / 60;
    const sm = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
    // 07:30 sunrise (0.15) -> 09:00 full; fades from 15:30 to 18:00
    return 0.15 + 0.85 * sm(7.5, 9, h) - 0.9 * sm(15.5, 18, h);
  }

  /** Begin a fresh day: called by simulation.startNextDay(). */
  beginDay() {
    this.time.minutes = TIME.DAY_START_MIN;
    this.time.phase = 'day';
    this._lastMinutes = this.time.minutes;
    this._lastHour = this.hour;
  }

  /** @param {number} dt real seconds (clamped) */
  update(dt) {
    const t = this.time;
    if (t.phase !== 'day' || this.paused) return;
    const prev = t.minutes;
    t.minutes = Math.min(TIME.DAY_END_MIN, prev + dt * this.speed * MINUTES_PER_SECOND);
    const ev = this.game.events;
    // detect resets by other modules (minutes jumping backwards)
    if (prev < this._lastMinutes) this._lastHour = Math.floor(prev / 60);
    this._lastMinutes = t.minutes;
    const h = Math.floor(t.minutes / 60);
    if (h !== this._lastHour) {
      this._lastHour = h;
      ev.emit('time:hour', { hour: h });
    }
    if (prev < TIME.LAST_RIDE_MIN && t.minutes >= TIME.LAST_RIDE_MIN) ev.emit('lifts:closing');
    // the night waits for every skier to be home or stuck, and for the rescue helicopter (skiers.nightReady)
    if (this.game.net?.isGuest) return; // multiplayer guest: the night starts when the host says so
    if (t.minutes >= TIME.DAY_END_MIN && (this.game.skiers?.nightReady?.() ?? true)) {
      t.phase = 'night';
      ev.emit('day:end');
    }
  }
}
