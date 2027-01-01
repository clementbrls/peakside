// Multiplayer game sync (`game.net`). See docs/MULTIPLAYER.md.
//
// - Local actions (build / edit / demolish / undo / land / ticket price) run at once on the player's screen; the
//   change they made to the replicated state is captured as a delta and sent to the host, which applies it and relays
//   it to the others (entity systems: netAdd / netChange / netRemove).
// - Host-only actions (loans, event choices, marketing campaigns) are sent to the host as calls; the host runs them, the delta comes back.
// - The host owns the simulation: 1 Hz snapshots (money, time, weather, reputation, stars, stats, missions, loans,
//   events, live piste / lift fields), night / season / day messages, and a construction fingerprint every 5 s
//   (a guest that drifted asks for a full resync).
import { setIdSlot } from '../core/state.js';
import { ensureUndo } from '../core/undo.js';
import { t } from '../core/i18n.js';
import { fmtMoney } from '../ui/dom.js';
import { Presence } from './presence.js';

const KINDS = ['pistes', 'lifts', 'buildings', 'decorations'];
/** replicated top-level blocks sent whole by a delta (merge: objects merged key by key / owned tiles united, minus the
 *  tiles the sender gave back with an undo) */
const WHOLE = ['zones', 'prices', 'loans', 'missions', 'events', 'marketing', 'idSlots'];
const MERGE = new Set(['missions', 'idSlots']);
/** what a guest's delta may change outside the entity lists (loans / events are host calls) */
const GUEST_WHOLE = new Set(['zones', 'prices', 'missions', 'idSlots']);
/** never sent by snapshots (constructions, identity of the map) */
const NOT_SNAP = new Set(['pistes', 'lifts', 'buildings', 'decorations', 'terrainEdits', 'removedTrees', 'zones', 'nextId', 'idSlots',
  'version', 'mapId', 'terrainVersion', 'sandbox', 'mapSeed', 'mapSite', 'mapLakes', 'options', 'stats', 'time', 'money', 'prices', 'goal']);   // goal: personal
/** live fields of the entities, owned by the host's simulation */
const LIVE = {
  pistes: ['quality', 'snowDepth', 'snowTop', 'snowExtra', 'autoClosed', 'open'],
  lifts: ['open'],
};
const LOCAL_ACTIONS = [
  ['pistes', ['create', 'update', 'remove']],
  ['lifts', ['create', 'update', 'remove', 'upgrade', 'relocate']],
  ['buildings', ['create', 'update', 'remove', 'upgrade']],
  ['decorations', ['create', 'update', 'remove']],
  ['zones', ['withLand']], // a lift + the land under it (pistes / buildings buy theirs inside their own create)
  ['undo', ['undo']],
  ['economy', ['setTicketPrice', 'setFollowAdvised']],
];
const HOST_CALLS = [
  ['economy', ['takeLoan', 'repayLoan', 'acceptInvestorOffer', 'declineInvestorOffer', 'launchCampaign']],
  ['dailyEvents', ['choose']],
];
const SNAP_EVERY = 1;     // s
const HASH_EVERY = 5;     // s
const BIG_SPEND = 50000;  // feed: "X spent ..." from this amount

export class NetSync {
  /**
   * @param {import('./session.js').Session} session
   * @param {{demand?: object}} [opts] guest: the host's demand of the day (welcome payload)
   */
  constructor(session, opts = {}) {
    this.session = session;
    this.game = null;
    this.applying = false;   // applying something that came from the network
    this.local = false;      // inside one of this player's own actions
    this.depth = 0;
    this.seq = 0;
    this.pending = [];       // guest: own deltas not yet acknowledged by the host {seq, dMoney}
    this.acks = {};          // host: last delta seq applied per slot
    this.demand = opts.demand || null;
    this._hashT = 0;
    this._hashMiss = 0;
    this._restore = [];
    this._offs = [];
    this._feedT = new Map();
    this.presence = null;
    this.hostPause = null;   // guest: why the host's time stands still {hold, away} (src/ui/hud.js status pill)
    this._hpKey = '';
  }

  get isHost() { return this.session.isHost; }
  get isGuest() { return !this.session.isHost; }
  get slot() { return this.session.slot; }

  // ------------------------------------------------------------------ install / dispose
  /** @param {object} game called by createGame once every system exists */
  install(game) {
    this.game = game;
    game.net = this;
    setIdSlot(this.slot);
    ensureUndo(game);
    for (const [sys, names] of LOCAL_ACTIONS) for (const n of names) this._wrap(sys, n, false);
    for (const [sys, names] of HOST_CALLS) for (const n of names) this._wrap(sys, n, true);
    const s = this.session;
    s.onMessage = (m, from) => this._onMessage(m, from);
    s.hostPayload = () => this._welcomePayload();
    const ev = game.events;
    this._offs.push(
      ev.on('night:report', (r) => { if (this.isHost) this._sendNight(r); }),
      ev.on('season:end', (r) => { if (this.isHost && !this.applying) this.session.broadcast({ t: 'season', summary: r }); }),
      ev.on('day:start', () => { if (this.isHost && !this.applying) this._sendDay(); }),
      s.on('join', ({ player, rejoin }) => {
        this._toast(rejoin ? 'net.toast.back' : 'net.toast.joined', { name: player.name }, 'info', undefined, { tier: 'news', important: true });
        if (rejoin) this._sendFull(player.slot); // a migration: make sure that player has everything
      }),
      s.on('leave', ({ player }) => { this._toast('net.toast.left', { name: player.name }, 'info', undefined, { tier: 'news', important: true }); this.presence?.forget(player.slot); }),
      s.on('migrating', ({ oldHost }) => this._toast('net.toast.hostGone', { name: oldHost ? oldHost.name : '?' }, 'bad', undefined, { tier: 'news', important: true })),
      s.on('role', ({ role }) => this._onRole(role)),
      s.on('lost', () => this._onLost()),
      s.on('roster', () => game.events.emit('net:roster', this.session.players)),
    );
    this.presence = new Presence(game, this);
    this._snapTimer = setInterval(() => { try { this._tickSnap(); } catch (e) { console.error('[net] snapshot', e); } }, SNAP_EVERY * 1000);
    // host: its tab goes to the background / comes back (main.js pauses / resumes it): tell the guests at once
    this._onVis = () => setTimeout(() => this._sendPause(true), 0);
    document.addEventListener('visibilitychange', this._onVis);
    game.events.emit('net:roster', this.session.players);
    game.events.emit('net:status', { role: this.session.role });
  }

  dispose() {
    clearInterval(this._snapTimer);
    document.removeEventListener('visibilitychange', this._onVis);
    if (this.game?.clock) this.game.clock.netHold = false;
    this.hostPause = null;
    for (const off of this._offs) off?.();
    this._offs.length = 0;
    for (const r of this._restore) r();
    this._restore.length = 0;
    this.presence?.dispose();
    this.presence = null;
    if (this.session.onMessage) this.session.onMessage = null;
    this.session.hostPayload = null;
    setIdSlot(0);
  }

  /** leave the room (the game goes on solo) */
  leave() {
    this.session.close();
    const g = this.game;
    this.dispose();
    if (g) { g.net = null; g.events.emit('net:status', { role: null }); g.events.emit('net:roster', []); }
  }

  _wrap(sysName, name, hostCall) {
    const g = this.game, obj = g[sysName];
    if (!obj || typeof obj[name] !== 'function') return;
    const orig = obj[name];
    const path = `${sysName}.${name}`;
    const self = this;
    obj[name] = function wrapped(...args) {
      if (self.applying || self.depth > 0) return orig.apply(obj, args);
      if (hostCall && self.isGuest) { self.session.send({ t: 'call', path, args }); return null; }
      return self._action(path, () => orig.apply(obj, args));
    };
    this._restore.push(() => { obj[name] = orig; });
  }

  // ------------------------------------------------------------------ local actions -> delta
  _action(path, fn) {
    const before = this._capture();
    this.depth++;
    this.local = true;
    let res;
    try { res = fn(); } finally { this.depth--; this.local = this.depth > 0; }
    const d = this._diff(before);
    if (d) this._emitDelta(d, path);
    return res;
  }

  _emitDelta(d, path) {
    const s = this.session;
    if (this.isHost) {
      // a host call run for a guest (_onCall) is credited to that guest
      s.broadcast({ t: 'act', by: this._callBy ?? this.slot, d, money: this.game.state.money, path });
    } else {
      const seq = ++this.seq;
      if (d.dMoney) this.pending.push({ seq, dMoney: d.dMoney });
      s.send({ t: 'act', seq, d, path });
    }
  }

  _capture() {
    const s = this.game.state, ents = {}, whole = {};
    for (const k of KINDS) { const m = new Map(); for (const e of s[k] || []) m.set(e.id, JSON.stringify(e)); ents[k] = m; }
    for (const k of WHOLE) whole[k] = JSON.stringify(s[k] ?? null);
    return {
      ents, whole, te: (s.terrainEdits || []).length, rt: (s.removedTrees || []).length, nextId: s.nextId, money: s.money,
      ex: { ...s.stats.today.expenses }, rev: { ...s.stats.today.revenue },
    };
  }

  /** @returns {object|null} what changed since `b` (null: nothing) */
  _diff(b) {
    const s = this.game.state, d = {};
    let any = false;
    for (const k of KINDS) {
      const add = [], chg = [], rem = [], seen = new Set(), prev = b.ents[k];
      for (const e of s[k] || []) {
        const j = JSON.stringify(e), o = prev.get(e.id);
        seen.add(e.id);
        if (o === undefined) add.push(JSON.parse(j));
        else if (o !== j) chg.push(JSON.parse(j));
      }
      for (const id of prev.keys()) if (!seen.has(id)) rem.push(id);
      if (add.length || chg.length || rem.length) { d[k] = { add, chg, rem }; any = true; }
    }
    if ((s.terrainEdits || []).length > b.te) { d.te = s.terrainEdits.slice(b.te); any = true; }
    if ((s.removedTrees || []).length > b.rt) { d.rt = s.removedTrees.slice(b.rt); any = true; }
    for (const k of WHOLE) {
      const j = JSON.stringify(s[k] ?? null);
      if (j !== b.whole[k]) { (d.whole || (d.whole = {}))[k] = JSON.parse(j); any = true; }
    }
    if (s.nextId !== b.nextId) { d.nextId = s.nextId; any = true; }
    const dm = s.money - b.money;
    if (Math.abs(dm) > 1e-6) { d.dMoney = dm; any = true; }
    const dEx = numDiff(b.ex, s.stats.today.expenses), dRev = numDiff(b.rev, s.stats.today.revenue);
    if (dEx) { d.dEx = dEx; any = true; }
    if (dRev) { d.dRev = dRev; any = true; }
    return any ? d : null;
  }

  // ------------------------------------------------------------------ delta -> local state
  _apply(d, opts = {}) {
    const g = this.game, s = g.state;
    const sys = { pistes: g.pistes, lifts: g.lifts, buildings: g.buildings, decorations: g.decorations };
    const fromGuest = !!opts.fromGuest;
    this.applying = true;
    try {
      for (const k of KINDS) for (const id of d[k]?.rem || []) { try { sys[k].netRemove(id); } catch (e) { console.error('[net] remove', k, id, e); } }
      if (Array.isArray(d.te)) for (const e of d.te) { g.terrain.flatten(e); s.terrainEdits.push(e); }
      if (Array.isArray(d.rt) && d.rt.length) g.trees?.removeIndices?.(d.rt);
      for (const k of KINDS) {
        for (const e of d[k]?.add || []) { try { sys[k].netAdd(e); } catch (x) { console.error('[net] add', k, e.id, x); } }
        for (const e of d[k]?.chg || []) { try { sys[k].netChange(e); } catch (x) { console.error('[net] change', k, e.id, x); } }
      }
      if (d.whole) {
        for (const k of Object.keys(d.whole)) {
          if (!WHOLE.includes(k) || (fromGuest && !GUEST_WHOLE.has(k))) continue;
          const v = d.whole[k];
          if (k === 'zones') this._mergeZones(v);
          else if (MERGE.has(k)) s[k] = Object.assign(s[k] || {}, v || {});
          else s[k] = v;
          if (k === 'events') g.events.emit('event:choice', { remote: true });
        }
      }
      if (Number.isFinite(d.nextId) && d.nextId > s.nextId) s.nextId = d.nextId;
      if (this.isHost) {
        // the host books the money and today's figures of the other players' actions
        if (d.dMoney) s.money += d.dMoney;
        addNum(s.stats.today.expenses, d.dEx);
        addNum(s.stats.today.revenue, d.dRev);
        if (d.dMoney) g.events.emit('money:changed', { money: s.money, delta: d.dMoney, category: 'net' });
      }
    } finally {
      this.applying = false;
    }
  }

  _mergeZones(v) {
    const g = this.game, s = g.state;
    if (!v) return;
    if (!s.zones) s.zones = v;
    else {
      // union (two players may buy land at the same time), minus what the sender released (undo) and does not own
      const owned = new Set([...(s.zones.owned || []), ...(v.owned || [])]);
      const mine = new Set(v.owned || []);
      for (const i of v.released || []) if (!mine.has(i)) owned.delete(i);
      s.zones = { ...s.zones, ...v, owned: [...owned] };
      delete s.zones.released; // only meaningful in the delta of that undo
    }
    g.zones?.rebuildFromState?.();
    g.events.emit('zones:changed', { remote: true });
  }

  // ------------------------------------------------------------------ messages
  _onMessage(m, from) {
    const g = this.game;
    if (!g) return;
    try {
      switch (m.t) {
        case 'act': return this._onAct(m, from);
        case 'call': return this.isHost ? this._onCall(m, from) : undefined;
        case 'snap': return this.isGuest ? this._onSnap(m) : undefined;
        case 'hp': return this.isGuest ? this._setHostPause(m.hp) : undefined;
        case 'night': return this.isGuest ? this._onNight(m) : undefined;
        case 'season': return this.isGuest ? this._onSeason(m) : undefined;
        case 'day': return this.isGuest ? this._onDay(m) : undefined;
        case 'full': return this.isGuest ? this._onFull(m) : undefined;
        case 'resync': return this.isHost ? this._sendFull(from) : undefined;
        case 'fx': if (this.isGuest && Array.isArray(m.list)) for (const [n, p] of m.list) if (n === 'toast' || n === 'sfx') g.events.emit(n, p); return undefined;
        default:
          // presence (cursors, previews, pings): the host relays them, tagged with the sender
          if (this.isHost && m.by === undefined) { m.by = from; this.session.broadcast(m, from); }
          return this.presence?.onMessage(m);
      }
    } catch (e) {
      console.error('[net] message', m.t, e);
    }
    return undefined;
  }

  _onAct(m, from) {
    const g = this.game;
    if (this.isHost) {
      const before = this._feedBefore();
      this._apply(m.d, { fromGuest: true });
      if (m.seq) this.acks[from] = Math.max(this.acks[from] || 0, m.seq);
      this.session.broadcast({ t: 'act', by: from, d: m.d, money: g.state.money, path: m.path }, from);
      this._feed(from, m, before);
    } else {
      const before = this._feedBefore();
      this._apply(m.d);
      if (Number.isFinite(m.money)) this._setMoney(m.money);
      if (m.by !== this.slot) this._feed(m.by, m, before);
    }
  }

  /** host: a guest asked for a host-only action (loan, event choice) — first come, first served */
  _onCall(m, from) {
    const [sysName, name] = String(m.path || '').split('.');
    const ok = HOST_CALLS.some(([s, ns]) => s === sysName && ns.includes(name));
    const obj = this.game[sysName];
    if (!ok || !obj || typeof obj[name] !== 'function') return;
    const before = this._feedBefore();
    const args = Array.isArray(m.args) ? m.args : [];
    this._callBy = from;
    // the toasts / sounds of that action belong to the player who asked: sent to it instead of shown here
    const ev = this.game.events, emit = ev.emit, out = [];
    ev.emit = function (n, p) { if (n === 'toast' || n === 'sfx') { out.push([n, p]); return undefined; } return emit.call(this, n, p); };
    try { obj[name](...args); } finally { this._callBy = undefined; ev.emit = emit; }
    if (out.length) this.session.sendTo(from, { t: 'fx', list: out });
    this._feed(from, { path: m.path, d: {} }, before);
  }

  _setMoney(hostMoney) {
    let pend = 0;
    for (const p of this.pending) pend += p.dMoney;
    this.game.state.money = hostMoney + pend;
  }

  // ------------------------------------------------------------------ host: snapshots, night, day
  /** per frame (game.update) */
  update(dt) {
    this.presence?.update(dt);
    if (this.isHost) this._sendPause(false);
  }

  /** host: why its time stands still — a window that holds the clock (pause menu, star, loan, report...) or its tab in
   *  the background (main.js sets the speed to 0 then). Guests show it under their clock (src/ui/hud.js). */
  _pauseState() {
    return { hold: !!this.game?.clock?.hold, away: typeof document !== 'undefined' && !!document.hidden };
  }

  /** host: sends the pause state when it changed (`snap`: with a whole snapshot, the speed may have changed too) */
  _sendPause(snap) {
    if (!this.game || !this.isHost || !this.session.conns.size) return;
    const hp = this._pauseState(), key = `${hp.hold}|${hp.away}`;
    if (key === this._hpKey && !snap) return;
    this._hpKey = key;
    if (snap) this.session.broadcast({ t: 'snap', ...this._snap(false), ack: this.acks });
    else this.session.broadcast({ t: 'hp', hp });
  }

  /** guest: the host's pause state; a held host clock holds ours too (its skiers and ours stop together) */
  _setHostPause(hp) {
    this.hostPause = hp && (hp.hold || hp.away) ? { hold: !!hp.hold, away: !!hp.away } : null;
    if (this.game?.clock) this.game.clock.netHold = !!this.hostPause?.hold;
  }

  /** host, every SNAP_EVERY s on a timer (keeps going while the host's tab is in the background: acks, money) */
  _tickSnap() {
    if (!this.game || !this.isHost || !this.session.conns.size) return;
    this._hashT += SNAP_EVERY;
    const withHash = this._hashT >= HASH_EVERY;
    if (withHash) this._hashT = 0;
    this.session.broadcast({ t: 'snap', ...this._snap(false), ack: this.acks, ...(withHash ? { hash: this._hash() } : {}) });
  }

  /** the host's simulation state (everything but the constructions) */
  _snap(history) {
    const g = this.game, s = g.state, out = {};
    for (const k of Object.keys(s)) if (!NOT_SNAP.has(k)) out[k] = s[k];
    const st = s.stats;
    const stats = { today: st.today, lastMood: st.lastMood || null, seasonNet: st.seasonNet, bestDayVisitors: st.bestDayVisitors, histLen: st.history.length };
    if (history) stats.history = st.history;
    const live = {};
    for (const k of Object.keys(LIVE)) {
      const m = {};
      for (const e of s[k]) { const o = {}; for (const f of LIVE[k]) if (f in e) o[f] = e[f]; m[e.id] = o; }
      live[k] = m;
    }
    return { s: out, money: s.money, prices: s.prices, time: { ...s.time }, stats, live, demand: g.simulation?.demand || null, hp: this._pauseState() };
  }

  _sendNight(r) {
    const g = this.game;
    this.session.broadcast({ t: 'night', report: r, advice: g.simulation?.nightAdvice || [], ...this._snap(true) });
  }

  _sendDay() {
    this.session.broadcast({ t: 'day', ...this._snap(true) });
  }

  _welcomePayload() {
    const g = this.game;
    return { state: JSON.stringify({ ...g.state, goal: null }), demand: g.simulation?.demand || null, acks: this.acks };
  }

  /** full replicated state, for a guest that drifted (or came back after a migration) */
  _sendFull(slot) {
    const s = this.game.state, rep = {};
    for (const k of [...KINDS, 'terrainEdits', 'removedTrees', ...WHOLE, 'nextId']) rep[k] = s[k];
    this.session.sendTo(slot, { t: 'full', rep, ...this._snap(true) });
  }

  // ------------------------------------------------------------------ guest: apply the host's state
  _onSnap(m) {
    this._applySnap(m);
    if (m.hash && !this.pending.length) {
      if (m.hash !== this._hash()) {
        if (++this._hashMiss >= 2) { this._hashMiss = 0; this.session.send({ t: 'resync' }); }
      } else this._hashMiss = 0;
    }
  }

  _applySnap(m, { phase = false } = {}) {
    const g = this.game, s = g.state;
    const ack = m.ack ? m.ack[this.slot] || 0 : 0;
    if (ack) this.pending = this.pending.filter((p) => p.seq > ack);
    const starsBefore = s.stars | 0, missionsBefore = { ...(s.missions || {}) };
    const weatherBefore = JSON.stringify(s.weather);
    this.applying = true;
    try {
      for (const k of Object.keys(m.s || {})) s[k] = m.s[k];
      if (m.prices) s.prices = m.prices;
      if (m.stats) {
        s.stats.today = m.stats.today;
        if (m.stats.lastMood) s.stats.lastMood = m.stats.lastMood; else delete s.stats.lastMood;
        s.stats.seasonNet = m.stats.seasonNet;
        s.stats.bestDayVisitors = m.stats.bestDayVisitors;
        if (Array.isArray(m.stats.history)) s.stats.history = m.stats.history;
      }
      if (Number.isFinite(m.money)) this._setMoney(m.money);
      if (m.time) this._syncTime(m.time, phase);
      if (m.live) this._applyLive(m.live);
      if (m.demand) this._syncDemand(m.demand);
      if ('hp' in m) this._setHostPause(m.hp);
    } finally {
      this.applying = false;
    }
    if (JSON.stringify(s.weather) !== weatherBefore) g.events.emit('weather:changed', { remote: true });
    const newly = Object.keys(s.missions || {}).filter((k) => s.missions[k] && !missionsBefore[k]);
    if (newly.length || (s.stars | 0) > starsBefore) g.objectives?.remoteProgress?.(newly, starsBefore);
  }

  _syncTime(ht, phase) {
    const g = this.game, t = g.state.time;
    if (t.speed !== ht.speed) { t.speed = ht.speed; g.events.emit('speed:changed', { speed: ht.speed }); }
    if (phase) { t.season = ht.season; t.day = ht.day; t.phase = ht.phase; t.minutes = ht.minutes; return; }
    if (t.season !== ht.season || t.day !== ht.day || t.phase !== ht.phase) return; // the night / day messages move these
    if (t.phase !== 'day') return;
    const diff = ht.minutes - t.minutes;
    if (Math.abs(diff) > 4) t.minutes = ht.minutes;
    else t.minutes += diff * 0.5;
  }

  _applyLive(live) {
    const g = this.game, s = g.state;
    for (const k of Object.keys(LIVE)) {
      const m = live[k];
      if (!m) continue;
      for (const e of s[k]) {
        const o = m[e.id];
        if (!o) continue;
        let vis = false;
        for (const f of LIVE[k]) if (f in o && e[f] !== o[f]) { if (f === 'open' || f === 'autoClosed') vis = true; e[f] = o[f]; }
        if (vis) {
          if (k === 'lifts') { const rt = g.lifts.rt?.get(e.id); if (rt) rt.open = e.open; }
          g.events.emit(`${k}:changed`, { id: e.id, remote: true });
        }
      }
    }
  }

  _syncDemand(dm) {
    const g = this.game, prev = this.demand;
    this.demand = dm;
    const t = g.state.time;
    // the host fixed its demand at 08:00 (or the station opened later): re-plan the arrivals still to come
    if (t.phase === 'day' && prev && (prev.visitors | 0) !== (dm.visitors | 0)) g.simulation?._beginDay?.(false, true, true);
  }

  _onNight(m) {
    const g = this.game, s = g.state;
    this._applySnap(m);
    this.applying = true;
    try {
      g.skiers?.endDay?.();
      s.time.phase = 'night';
      s.time.minutes = m.time?.minutes ?? s.time.minutes;
      if (m.time) { s.time.season = m.time.season; s.time.day = m.time.day; }
      g.events.emit('day:end');
      if (g.simulation) g.simulation.nightAdvice = m.advice || [];
    } finally {
      this.applying = false;
    }
    g.events.emit('night:report', m.report);
  }

  _onSeason(m) {
    const g = this.game;
    g.state.time.phase = 'offseason';
    g.events.emit('season:end', m.summary);
  }

  _onDay(m) {
    const g = this.game;
    g.ui?.report?.netClose?.(); // "the host closes for everybody"
    this._applySnap(m, { phase: true });
    this.applying = true;
    try {
      this.demand = m.demand || this.demand;
      g.clock.beginDay();
      g.state.time.minutes = m.time?.minutes ?? g.state.time.minutes;
      g.simulation?._beginDay?.(true, false, false);
    } finally {
      this.applying = false;
    }
    const ev = g.state.events && g.state.events.active;
    if (ev) g.events.emit('event:start', { id: ev.id, remote: true });
  }

  /** the host's full replicated state: apply the difference with ours */
  _onFull(m) {
    const g = this.game, s = g.state, rep = m.rep || {};
    const d = {};
    for (const k of KINDS) {
      const mine = new Map((s[k] || []).map((e) => [e.id, JSON.stringify(e)]));
      const add = [], chg = [], rem = [], seen = new Set();
      for (const e of rep[k] || []) {
        seen.add(e.id);
        const o = mine.get(e.id);
        if (o === undefined) add.push(e); else if (o !== JSON.stringify(e)) chg.push(e);
      }
      for (const id of mine.keys()) if (!seen.has(id)) rem.push(id);
      d[k] = { add, chg, rem };
    }
    if (Array.isArray(rep.terrainEdits) && rep.terrainEdits.length > s.terrainEdits.length) d.te = rep.terrainEdits.slice(s.terrainEdits.length);
    if (Array.isArray(rep.removedTrees)) { const have = new Set(s.removedTrees); d.rt = rep.removedTrees.filter((i) => !have.has(i)); }
    d.whole = {};
    for (const k of WHOLE) if (k in rep) d.whole[k] = rep[k];
    d.nextId = rep.nextId;
    this._apply(d);
    this._applySnap(m, { phase: true });
  }

  /** fingerprint of the constructions (ids + geometry + counts) */
  _hash() {
    const s = this.game.state;
    let h = 2166136261;
    const mix = (str) => { for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } };
    const ids = (arr, f) => arr.map(f).sort().join('|');
    mix(ids(s.pistes, (p) => `${p.id}:${p.width}:${p.points.length}:${p.points[0]?.x}:${p.points[p.points.length - 1]?.z}`));
    mix(ids(s.lifts, (l) => `${l.id}:${l.type}:${l.a.x}:${l.b.z}`));
    mix(ids(s.buildings, (b) => `${b.id}:${b.type}:${b.x}:${b.z}`));
    mix(ids(s.decorations, (d) => `${d.id}:${d.type}:${d.x}`));
    mix(`${s.terrainEdits.length}:${s.removedTrees.length}`);
    return (h >>> 0).toString(36);
  }

  // ------------------------------------------------------------------ role changes
  _onRole(role) {
    const g = this.game;
    if (role === 'host') {
      // this player took over: its copy of the game becomes the reference
      this.pending.length = 0;
      this.acks = {};
      this._setHostPause(null);
      this._hpKey = '';
      setIdSlot(this.slot);
      this._toast('net.toast.youHost', {}, 'good', undefined, { tier: 'news', important: true });
      // a night was waiting for the old host: carry on from here
      const t = g.state.time;
      if (t.phase === 'night' && !g.ui?.report?.isOpen && !g.ui?.report?.card) g.simulation?.startNextDay?.();
      else if (t.phase === 'offseason' && !g.ui?.report?.isOpen) g.simulation?.startNextSeason?.();
    } else {
      const h = this.session.player(this.session.hostSlot);
      this._toast('net.toast.newHost', { name: h ? h.name : '?' }, 'info', undefined, { tier: 'news', important: true });
    }
    g.events.emit('net:status', { role });
    g.events.emit('net:roster', this.session.players);
  }

  _onLost() {
    const g = this.game;
    this._toast('net.toast.lost', {}, 'bad', undefined, { tier: 'news', important: true });
    this.leave();
    if (g) g.events.emit('net:lost', {});
  }

  speedRefused() { this._toast('net.toast.speedHost', {}, 'info', undefined, { tier: 'feedback' }); }

  // ------------------------------------------------------------------ feed ("big things only")
  _feedBefore() {
    const s = this.game.state, names = {};
    for (const k of KINDS) for (const e of s[k]) names[`${k}:${e.id}`] = e.name || (k === 'buildings' ? t(`building.name.${e.type}`) : '');
    return { names, loans: (s.loans || []).length, ticket: s.prices?.ticket, money: s.money };
  }

  _feed(slot, m, before) {
    const p = this.session.player(slot);
    if (!p || slot === this.slot) return;
    const g = this.game, s = g.state, d = m.d || {}, name = p.name;
    for (const k of KINDS) {
      for (const id of d[k]?.rem || []) {
        if (k === 'decorations') continue;
        const what = before.names[`${k}:${id}`];
        if (what) this._toast('net.feed.demolish', { name, what }, 'info', p.color);
      }
    }
    const loans = (s.loans || []).length;
    if (loans > before.loans) this._toast('net.feed.loan', { name, amount: fmtMoney(s.loans[s.loans.length - 1]?.principal || 0) }, 'money', p.color);
    else if (loans < before.loans) this._toast('net.feed.repay', { name }, 'money', p.color);
    if (s.prices?.ticket !== before.ticket) {
      const k = `price:${slot}`;
      clearTimeout(this._feedT.get(k));
      this._feedT.set(k, setTimeout(() => this._toast('net.feed.price', { name, price: fmtMoney(g.state.prices.ticket) }, 'info', p.color), 1500));
    }
    if (d.dMoney && d.dMoney <= -BIG_SPEND) this._toast('net.feed.spend', { name, amount: fmtMoney(-d.dMoney) }, 'money', p.color);
  }

  /** `extra`: toast payload fields; default = Journal news (the feed lines about other players' spending...) */
  _toast(key, params, kind = 'info', color, extra = { tier: 'news' }) {
    this.game?.events.emit('toast', { text: key, params, kind, ...extra, ...(color ? { color } : {}) });
  }
}

function numDiff(a, b) {
  let out = null;
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const dv = (b[k] || 0) - (a[k] || 0);
    if (Math.abs(dv) > 1e-6) (out || (out = {}))[k] = dv;
  }
  return out;
}
function addNum(dst, d) { if (d) for (const k of Object.keys(d)) dst[k] = (dst[k] || 0) + d[k]; }
