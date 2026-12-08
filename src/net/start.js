// Multiplayer start-up (loaded on demand by src/net/index.js). See docs/MULTIPLAYER.md.
import { Session } from './session.js';
import { NetSync } from './sync.js';
import { cleanCode } from './transport.js';
import { loadProfile } from './profile.js';

/**
 * Open the running game to friends (the local player hosts). Resolves with the room code.
 * @param {object} game
 */
export async function hostGame(game) {
  if (game.net) return game.net.session.code;
  const session = await Session.host(loadProfile());
  if (!game.state) { session.close(); throw new Error('closed'); }
  const net = new NetSync(session);
  net.install(game);
  game.events.emit('toast', { text: 'net.toast.hosting', params: { code: session.code }, kind: 'good' });
  return session.code;
}

/**
 * Join a room. Resolves with what createGame needs: the host's state and a NetSync to pass as `opts.net`.
 * @param {string} code
 * @returns {Promise<{state: object, net: NetSync}>} rejects with Error('bad-code'|'not-found'|'full'|'version'|...)
 */
export async function joinGame(code) {
  const c = cleanCode(code);
  if (!c) throw Object.assign(new Error('bad-code'), { type: 'bad-code' });
  const { session, payload } = await Session.join(c, loadProfile());
  let state = null;
  try { state = JSON.parse(payload && payload.state); } catch (e) { state = null; }
  if (!state || typeof state !== 'object') { session.close(); throw Object.assign(new Error('bad-state'), { type: 'bad-state' }); }
  return { state, net: new NetSync(session, { demand: payload.demand || null }) };
}
