// Multiplayer room: roles, players, handshake, relay, heartbeat and host migration. See docs/MULTIPLAYER.md.
// A Session outlives the menu -> game switch; the game layer (src/net/sync.js) plugs in through
// `session.onMessage`, `session.hostPayload` and the 'role' / 'roster' / 'lost' events.
import { EventBus } from '../core/events.js';
import { MAX_PLAYERS, PLAYER_COLORS } from './profile.js';
import { openPeer, connectTo, findHost, hostPeerId, randomCode, sendMsg, readMsg } from './transport.js';

export const PROTOCOL = 2;
/** this build of the game: the file name of this module (hashed by the production build, so it changes with any
 *  release); host and guests must run the same one, or their states would drift apart (dev server: same name for all) */
export const BUILD = String(import.meta.url || '').replace(/[?#].*$/, '').split('/').pop();
const HEARTBEAT_MS = 2000;
const TIMEOUT_MS = 10000;
const RECONNECT_MS = 25000;

export { MAX_PLAYERS, PLAYER_COLORS };

export class Session extends EventBus {
  constructor(profile) {
    super();
    this.profile = { name: profile.name || 'Joueur', color: profile.color || PLAYER_COLORS[0] };
    this.role = 'host';      // 'host' | 'guest'
    this.code = '';
    this.gen = 0;
    this.slot = 0;           // local player's slot (0..3)
    this.hostSlot = 0;
    /** @type {{slot:number, name:string, color:string}[]} */
    this.players = [];
    this.peer = null;
    this.hostConn = null;    // guest: the connection to the host
    this.conns = new Map();  // host: slot -> connection
    this.closed = false;
    this.migrating = false;
    /** game layer: (msg, fromSlot) => void */
    this.onMessage = null;
    /** game layer (host): () => object, the welcome payload of a new player (full state...) */
    this.hostPayload = null;
    this._seen = new Map();  // connection -> last message time
    this._hb = setInterval(() => this._heartbeat(), HEARTBEAT_MS);
  }

  get isHost() { return this.role === 'host'; }
  get me() { return this.players.find((p) => p.slot === this.slot) || { slot: this.slot, ...this.profile }; }
  player(slot) { return this.players.find((p) => p.slot === slot) || null; }

  // ------------------------------------------------------------------ host
  /**
   * Open a room. @param {{name, color}} profile @param {{code?:string, gen?:number, slot?:number, players?:object[]}} [o]
   * @returns {Promise<Session>}
   */
  static async host(profile, o = {}) {
    const s = new Session(profile);
    s.slot = o.slot ?? 0;
    s.hostSlot = s.slot;
    s.players = o.players ? o.players.map((p) => ({ ...p })) : [{ slot: s.slot, ...s.profile }];
    if (!s.player(s.slot)) s.players.push({ slot: s.slot, ...s.profile });
    let code = o.code || randomCode(), gen = o.gen || 0, tries = 0;
    for (;;) {
      try {
        s.peer = await openPeer(hostPeerId(code, gen));
        break;
      } catch (e) {
        if (e && e.type === 'unavailable-id' && tries++ < 6) { if (o.code) gen++; else code = randomCode(); continue; }
        s.close();
        throw e;
      }
    }
    s.code = code; s.gen = gen; s.role = 'host';
    s._listenHost();
    return s;
  }

  _listenHost() {
    this.peer.on('connection', (conn) => {
      conn.on('open', () => this._seen.set(conn, Date.now()));
      conn.on('data', (raw) => {
        this._seen.set(conn, Date.now());
        const m = readMsg(raw);
        if (!m) return;
        const slot = this._slotOf(conn);
        if (slot < 0) { if (m.t === 'hello') this._onHello(conn, m); return; }
        if (m.t === 'hb') return;
        if (m.t === 'bye') { this._drop(slot, 'left'); return; }
        this.onMessage?.(m, slot);
      });
      conn.on('close', () => { const sl = this._slotOf(conn); if (sl >= 0) this._drop(sl, 'lost'); });
      conn.on('error', () => { /* close follows */ });
    });
    this.peer.on('disconnected', () => { if (!this.closed) { try { this.peer.reconnect(); } catch (e) { /* ignore */ } } });
    this.peer.on('error', (e) => { if (e && e.type !== 'peer-unavailable') console.warn('[net] host peer', e.type || e); });
  }

  _slotOf(conn) { for (const [sl, c] of this.conns) if (c === conn) return sl; return -1; }

  _onHello(conn, m) {
    if (m.v !== PROTOCOL || (m.b || '') !== BUILD) { sendMsg(conn, { t: 'reject', reason: 'version' }); setTimeout(() => conn.close(), 500); return; }
    const used = new Set(this.players.map((p) => p.slot));
    let slot = -1;
    // a returning player (host migration, reconnect) keeps its slot when it is free
    if (Number.isInteger(m.slot) && m.slot >= 0 && m.slot < MAX_PLAYERS && (!used.has(m.slot) || (m.rejoin && !this.conns.has(m.slot) && m.slot !== this.slot))) slot = m.slot;
    if (slot < 0) for (let k = 0; k < MAX_PLAYERS; k++) if (!used.has(k)) { slot = k; break; }
    if (slot < 0) { sendMsg(conn, { t: 'reject', reason: 'full' }); setTimeout(() => conn.close(), 500); return; }
    const prof = { slot, name: String(m.name || '').trim().slice(0, 16) || `Joueur ${slot + 1}`, color: typeof m.color === 'string' ? m.color : PLAYER_COLORS[slot] };
    this.players = this.players.filter((p) => p.slot !== slot).concat(prof).sort((a, b) => a.slot - b.slot);
    this.conns.set(slot, conn);
    const base = { slot, players: this.players, hostSlot: this.slot, gen: this.gen, code: this.code };
    if (m.rejoin && m.hasState) sendMsg(conn, { t: 'rewelcome', ...base });
    else sendMsg(conn, { t: 'welcome', ...base, payload: this.hostPayload ? this.hostPayload() : null });
    this._roster();
    this.emit('join', { player: prof, rejoin: !!m.rejoin });
  }

  _drop(slot, why) {
    const c = this.conns.get(slot);
    this.conns.delete(slot);
    if (c) { this._seen.delete(c); try { c.close(); } catch (e) { /* ignore */ } }
    const p = this.player(slot);
    if (!p) return;
    this.players = this.players.filter((x) => x.slot !== slot);
    this._roster();
    this.emit('leave', { player: p, why });
  }

  _roster() {
    this.broadcast({ t: 'roster', players: this.players, hostSlot: this.slot, gen: this.gen });
    this.emit('roster', this.players);
  }

  // ------------------------------------------------------------------ guest
  /**
   * Join room `code`. Resolves once the host has sent the welcome (with the full state in `payload`).
   * @returns {Promise<{session: Session, payload: object}>} rejects with Error('not-found'|'full'|'version'|'network')
   */
  static async join(code, profile) {
    const s = new Session(profile);
    s.role = 'guest';
    s.code = code;
    try {
      s.peer = await openPeer();
      const { conn, gen } = await findHost(s.peer, code);
      s.gen = gen;
      const welcome = await s._handshake(conn, { rejoin: false });
      return { session: s, payload: welcome.payload };
    } catch (e) {
      s.close();
      throw e;
    }
  }

  /** hello -> welcome / rewelcome / reject */
  _handshake(conn, { rejoin }) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(Object.assign(new Error('timeout'), { type: 'network' })); }, 30000);
      const onData = (raw) => {
        const m = readMsg(raw);
        if (!m) return;
        if (m.t === 'reject') { off(); reject(Object.assign(new Error(m.reason), { type: m.reason })); return; }
        if (m.t !== 'welcome' && m.t !== 'rewelcome') return;
        off();
        this.slot = m.slot; this.players = m.players; this.hostSlot = m.hostSlot; this.gen = m.gen;
        this._attachHostConn(conn);
        resolve(m);
      };
      const off = () => { clearTimeout(timer); conn.off('data', onData); };
      conn.on('data', onData);
      sendMsg(conn, { t: 'hello', v: PROTOCOL, b: BUILD, name: this.profile.name, color: this.profile.color, slot: rejoin ? this.slot : undefined, rejoin, hasState: rejoin });
    });
  }

  _attachHostConn(conn) {
    this.hostConn = conn;
    this._seen.set(conn, Date.now());
    conn.on('data', (raw) => {
      this._seen.set(conn, Date.now());
      const m = readMsg(raw);
      if (!m || m.t === 'hb') return;
      if (m.t === 'bye') { if (this.hostConn === conn) { this.hostConn = null; try { conn.close(); } catch (e) { /* ignore */ } this._hostLost(); } return; }
      if (m.t === 'roster') { this.players = m.players; this.hostSlot = m.hostSlot; this.gen = m.gen; this.emit('roster', this.players); return; }
      this.onMessage?.(m, this.hostSlot);
    });
    conn.on('close', () => { if (this.hostConn === conn) this._hostLost(); });
  }

  // ------------------------------------------------------------------ host migration
  _hostLost() {
    if (this.closed || this.migrating) return;
    this.hostConn = null;
    this.migrating = true;
    const oldHost = this.player(this.hostSlot);
    const rest = this.players.filter((p) => p.slot !== this.hostSlot).sort((a, b) => a.slot - b.slot);
    this.emit('migrating', { oldHost });
    const gen = this.gen + 1;
    if (rest.length && rest[0].slot === this.slot) this._becomeHost(gen, rest);
    else this._reconnect(gen, rest);
  }

  async _becomeHost(gen, rest) {
    const old = this.peer;
    try {
      let peer = null, err = null;
      for (let i = 0; i < 5 && !peer; i++) {
        try { peer = await openPeer(hostPeerId(this.code, gen + i)); gen += i; } catch (e) { err = e; if (e.type !== 'unavailable-id') break; }
      }
      if (!peer) throw err || new Error('network');
      try { old?.destroy(); } catch (e) { /* ignore */ }
      this.peer = peer;
      this.gen = gen;
      this.role = 'host';
      this.hostSlot = this.slot;
      // the others come back through hello {rejoin}; until then only this player is listed
      this.players = rest.filter((p) => p.slot === this.slot);
      this._listenHost();
      this.migrating = false;
      this.emit('role', { role: 'host' });
      this._roster();
    } catch (e) {
      this.migrating = false;
      this.emit('lost', { error: e });
    }
  }

  async _reconnect(gen, rest) {
    const until = Date.now() + RECONNECT_MS;
    while (!this.closed && Date.now() < until) {
      try {
        // the successor may have had to skip a generation: look for the highest live one
        const { conn, gen: g } = await findHost(this.peer, this.code);
        if (g < gen) { try { conn.close(); } catch (e) { /* ignore */ } throw new Error('old'); }
        await this._handshake(conn, { rejoin: true });
        this.migrating = false;
        this.emit('role', { role: 'guest' });
        this.emit('roster', this.players);
        return;
      } catch (e) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    this.migrating = false;
    void rest;
    if (!this.closed) this.emit('lost', { error: new Error('host-gone') });
  }

  // ------------------------------------------------------------------ messaging
  /** guest -> host, or host -> everybody */
  send(msg) {
    if (this.isHost) this.broadcast(msg);
    else sendMsg(this.hostConn, msg);
  }

  /** host: to every guest except `exceptSlot` */
  broadcast(msg, exceptSlot = -1) {
    if (!this.isHost) return;
    const txt = JSON.stringify(msg);
    for (const [sl, c] of this.conns) {
      if (sl === exceptSlot || !c.open) continue;
      try { c.send(txt); } catch (e) { /* ignore */ }
    }
  }

  sendTo(slot, msg) { if (this.isHost) sendMsg(this.conns.get(slot), msg); }

  _heartbeat() {
    if (this.closed) return;
    const now = Date.now();
    const conns = this.isHost ? [...this.conns.values()] : (this.hostConn ? [this.hostConn] : []);
    for (const c of conns) {
      sendMsg(c, { t: 'hb' });
      const seen = this._seen.get(c) || now;
      if (now - seen > TIMEOUT_MS) {
        // silent for too long (tab killed, network gone): treat as closed
        if (this.isHost) { const sl = this._slotOf(c); if (sl >= 0) this._drop(sl, 'lost'); } else if (c === this.hostConn) { try { c.close(); } catch (e) { /* ignore */ } this._hostLost(); }
      }
    }
  }

  /** leave the room (tells the others) */
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this._hb);
    try {
      if (this.isHost) this.broadcast({ t: 'bye' }); else sendMsg(this.hostConn, { t: 'bye' });
    } catch (e) { /* ignore */ }
    setTimeout(() => { try { this.peer?.destroy(); } catch (e) { /* ignore */ } }, 300);
    this.emit('closed', {});
  }
}
