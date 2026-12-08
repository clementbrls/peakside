// The local player's multiplayer identity (nickname + colour) and the room limits. Kept apart from the network
// code so the menu can show them without loading it (src/net/index.js loads the rest on demand).
export const MAX_PLAYERS = 4;
export const PLAYER_COLORS = ['#e0605e', '#4a86e8', '#5cb85c', '#f0a030', '#a66cf0', '#2bb5b0', '#e86fb0', '#7a6a58'];

const PROFILE_KEY = 'peakside.mp.profile';
/** @returns {{name:string, color:string}} the local player's saved nickname + colour */
export function loadProfile() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null'); } catch (e) { p = null; }
  return {
    name: p && typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 16) : '',
    color: p && PLAYER_COLORS.includes(p.color) ? p.color : PLAYER_COLORS[(Math.random() * 4) | 0],
  };
}
export function saveProfile(p) {
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify({ name: String(p.name || '').trim().slice(0, 16), color: p.color })); } catch (e) { /* ignore */ }
}
