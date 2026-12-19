// Peakside playtest — balance overrides for "what if" runs. The game files are untouched: the values are replaced in
// memory, in the worker, before the game is created. `npm run playtest -- --override proposal.json` (a file or a JSON
// string). Keys are dotted paths into the exports of src/config/balance.js, or `maps.<mapId>.<field>` into the map
// definitions (src/config/maps.js):
//   { "LIFTS.chair2.cost": 40000, "MISSIONS.6.reward": 8000, "maps.petitbois.startMoney": 100000 }
// Two scale keys: "missions.rewardScale" multiplies every mission reward (balance.js MISSIONS), and
// "maps.*.rewardScale" ... is an ordinary map field (it multiplies them per map in the game itself).
import fs from 'node:fs';
import * as balance from '../../src/config/balance.js';
import { MAPS } from '../../src/config/maps.js';

/** --override value: a JSON file path or a JSON string -> object (null when empty) */
export function parseOverrides(arg) {
  if (!arg || arg === true) return null;
  const s = String(arg).trim();
  return JSON.parse(s.startsWith('{') ? s : fs.readFileSync(s, 'utf8'));
}

function setPath(root, parts, value, label) {
  let o = root;
  for (let i = 0; i < parts.length - 1; i++) {
    o = o?.[parts[i]];
    if (o == null || typeof o !== 'object') throw new Error(`override ${label}: no such path`);
  }
  const k = parts[parts.length - 1];
  if (!(k in o)) throw new Error(`override ${label}: no such key "${k}"`);
  o[k] = value;
}

export function applyOverrides(ov) {
  if (!ov) return;
  for (const [key, value] of Object.entries(ov)) {
    const parts = key.split('.');
    if (key === 'missions.rewardScale') {
      for (const m of balance.MISSIONS) { m._baseReward ??= m.reward; m.reward = Math.round(m._baseReward * value); }
      continue;
    }
    if (parts[0] === 'maps') {
      const m = MAPS.find((x) => x.id === parts[1]);
      if (!m) throw new Error(`override ${key}: unknown map`);
      setPath(m, parts.slice(2), value, key);
      continue;
    }
    const top = balance[parts[0]];
    if (top == null || typeof top !== 'object') throw new Error(`override ${key}: balance.js has no object export "${parts[0]}"`);
    setPath(top, parts.slice(1), value, key);
  }
}
