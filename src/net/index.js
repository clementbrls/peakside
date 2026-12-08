// Multiplayer entry points used by main.js and the UI. See docs/MULTIPLAYER.md.
// Only the profile helpers are in the main bundle: the network code (and PeerJS) loads the first time a room is
// opened or joined, so solo players never download it.
export { loadProfile, saveProfile, PLAYER_COLORS, MAX_PLAYERS } from './profile.js';
export { cleanCode } from './transport.js';

const load = () => import('./start.js');

/** Open the running game to friends (the local player hosts). Resolves with the room code. */
export async function hostGame(game) { return (await load()).hostGame(game); }

/**
 * Join a room. Resolves with what createGame needs: the host's state and a NetSync to pass as `opts.net`.
 * @returns {Promise<{state: object, net: object}>} rejects with Error('bad-code'|'not-found'|'full'|'version'|...)
 */
export async function joinGame(code) { return (await load()).joinGame(code); }
