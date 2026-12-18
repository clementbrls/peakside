// Multiplayer transport: PeerJS (WebRTC data channels, public matchmaking server). See docs/MULTIPLAYER.md.
// The host of room CODE registers as `peakside-v1-CODE-<gen>`; gen goes up by one at each host migration.
// PeerJS is loaded on demand (first room opened / joined): solo players never download it
let peerLib = null;
const loadPeer = () => peerLib || (peerLib = import('peerjs').then((m) => m.Peer));

const PREFIX = 'peakside-v1-';
export const MAX_GEN = 8;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I / O (read as 1 / 0)

/** @returns {string} 6 random letters */
export function randomCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += LETTERS[(Math.random() * LETTERS.length) | 0];
  return s;
}

/** normalise what a player typed ("abc def" -> "ABCDEF"); null when it is not a code */
export function cleanCode(s) {
  const c = String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
  return c.length === 6 ? c : null;
}

export function hostPeerId(code, gen) { return `${PREFIX}${code}-${gen}`; }

/** Messages travel as JSON text (PeerJS 'binary' serialization chunks big ones, e.g. the full state on join). */
export function sendMsg(conn, msg) {
  if (!conn || !conn.open) return false;
  try { conn.send(JSON.stringify(msg)); return true; } catch (e) { console.warn('[net] send failed', e); return false; }
}

/** @returns {object|null} */
export function readMsg(data) {
  if (typeof data !== 'string') return null;
  try { const m = JSON.parse(data); return m && typeof m === 'object' && typeof m.t === 'string' ? m : null; } catch (e) { return null; }
}

/**
 * Open a PeerJS peer (registered on the public server).
 * @param {string} [id] wanted id (host); random when omitted
 * @returns {Promise<import('peerjs').Peer>} rejects with an Error whose `type` is PeerJS's ('unavailable-id', 'network', ...)
 */
export async function openPeer(id) {
  const Peer = await loadPeer();
  return new Promise((resolve, reject) => {
    // debug 0: a guest probes every host generation of the room at once, the ones that do not answer are expected
    // failures (PeerJS would log each as a console error); real errors still come through the 'error' events
    const peer = id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 });
    let done = false;
    const timer = setTimeout(() => fail(Object.assign(new Error('timeout'), { type: 'network' })), 12000);
    function fail(e) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { peer.destroy(); } catch (x) { /* ignore */ }
      reject(e);
    }
    peer.once('open', () => { if (done) return; done = true; clearTimeout(timer); resolve(peer); });
    peer.once('error', (e) => fail(e));
  });
}

/**
 * Connect to another peer. Resolves when the data channel is open.
 * @param {import('peerjs').Peer} peer @param {string} id @param {number} [timeoutMs]
 * @returns {Promise<import('peerjs').DataConnection>}
 */
export function connectTo(peer, id, timeoutMs = 7000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const conn = peer.connect(id, { reliable: true, serialization: 'binary' });
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      peer.off('error', onErr);
      if (err) { try { conn.close(); } catch (x) { /* ignore */ } reject(err); } else resolve(conn);
    };
    const onErr = (e) => { if (e && String(e.message || '').includes(id)) finish(e); };
    const timer = setTimeout(() => finish(Object.assign(new Error('timeout'), { type: 'peer-unavailable' })), timeoutMs);
    peer.on('error', onErr);
    conn.once('open', () => finish(null));
    conn.once('error', (e) => finish(e || new Error('conn')));
  });
}

/**
 * Find the live host of a room: try every generation at once, keep the highest that answers.
 * @returns {Promise<{conn, gen:number}>} rejects with type 'not-found'
 */
export async function findHost(peer, code) {
  const tries = [];
  for (let gen = 0; gen < MAX_GEN; gen++) tries.push(connectTo(peer, hostPeerId(code, gen), 6000).then((conn) => ({ conn, gen }), () => null));
  const found = (await Promise.all(tries)).filter(Boolean);
  if (!found.length) throw Object.assign(new Error('not-found'), { type: 'not-found' });
  found.sort((a, b) => b.gen - a.gen);
  for (const f of found.slice(1)) { try { f.conn.close(); } catch (e) { /* ignore */ } }
  return found[0];
}
