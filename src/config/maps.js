// Peakside — the fixed maps. Terrain shape is produced deterministically by
// src/world/heightgen.js (hand-designed landforms per `terrain.shape` + seeded detail), same map every time.
// Preview / stats: node tools/terrain-preview.mjs [id], node tools/terrain-stats.mjs [id].
// World coords: x,z in [0, size] meters, y up, y=0 = village floor (displayed as WEATHER.VILLAGE_ALTITUDE).

// Les Trois Hameaux: three base areas — Saint-Ours (main valley, primary), Le Villard (east valley floor),
// Les Arolles (high hamlet on the north-west shelf). Each gets a flat, tree-free village terrace.
const HAMEAUX_HOMES = [
  { x: 620, z: 1760, rot: 0, nameKey: 'map.troishameaux.village.1' },
  { x: 1680, z: 1230, rot: 0, nameKey: 'map.troishameaux.village.2' },
  { x: 380, z: 475, rot: 0, nameKey: 'map.troishameaux.village.3' },
];

export const MAPS = [
  {
    id: 'petitbois',
    nameKey: 'map.petitbois.name', descKey: 'map.petitbois.desc',
    difficulty: 1,
    size: 960, cell: 4,            // heightmap spacing in meters
    seed: 1337,
    terrain: {
      // Designed landforms (src/world/heightgen.js): an amphitheatre of rolling wooded hills (~205 m relief)
      // around the Tête du Bois dome; broad green meadows above the village, blue combes, a red/black summit.
      relief: 205,                 // informative: actual max height above the village floor
      shape: 'hill',
      roughness: 0.35,             // detail noise (scaled by local slope)
      cliffs: 0,                   // craggy noise on very steep ground
      valleyFloor: 0.25,           // informative (legacy)
    },
    home: { x: 470, z: 860, rot: 0 }, // village / ticket office (south side, flat)
    treeDensity: 0.5,
    treeSpacing: 4.8,              // candidate grid of the firs (m); coarser on big maps (instance budget)
    forestCover: 0.12,             // forest-mass threshold offset (higher = fewer forests); budget ~7k firs
    startMoney: 120000,
    market: 240,
    refLen: 850,                   // offer saturation length per level (m)
    rewardScale: 1,
    missionVisitors: [60, 180],
    // star thresholds: reputation, km of connected pistes, best-day visitors
    stars: [
      { rep: 35, km: 0.6, visitors: 40 },
      { rep: 48, km: 1.5, visitors: 100 },
      { rep: 60, km: 2.5, visitors: 170 },
      { rep: 72, km: 3.7, visitors: 240 },
      { rep: 84, km: 5.0, visitors: 320 },
    ],
    unlock: null,                  // always available
  },
  {
    id: 'valmeleze',
    nameKey: 'map.valmeleze.name', descKey: 'map.valmeleze.desc',
    difficulty: 2,
    size: 1400, cell: 5,
    seed: 4242,
    terrain: {
      // A north-south valley (~440 m relief): sunny gentle east flank with shoulders and the hanging Combe d'Or
      // (second sector), shady steep west face, cirque under the Pointe de Mélèze at the valley head.
      relief: 440,
      shape: 'valley',
      roughness: 0.5,
      cliffs: 0.15,
      valleyFloor: 0.18,
    },
    home: { x: 540, z: 1300, rot: 0 },
    treeDensity: 0.5,
    treeSpacing: 5.4,
    forestCover: 0.14,             // budget ~11k firs
    startMoney: 200000,
    market: 540,
    refLen: 1900,
    rewardScale: 1.5,
    missionVisitors: [150, 450],
    stars: [
      { rep: 35, km: 1.4, visitors: 100 },
      { rep: 48, km: 3.3, visitors: 250 },
      { rep: 60, km: 5.5, visitors: 420 },
      { rep: 72, km: 8.0, visitors: 600 },
      { rep: 84, km: 11.0, visitors: 800 },
    ],
    unlock: { map: 'petitbois', stars: 2 },
  },
  {
    id: 'aiguille',
    nameKey: 'map.aiguille.name', descKey: 'map.aiguille.desc',
    difficulty: 3,
    size: 1920, cell: 6,
    seed: 9001,
    terrain: {
      // Alpine massif (~700 m relief): summit crest and the Aiguille needle (couloirs, rock), three arêtes framing
      // the Grande Combe (falls to the village) and the Vallon (east sector, glacier shelf at its head);
      // mid-mountain plateau on the central spur for a gondola; village on the valley floor at the south-west.
      relief: 695,
      shape: 'massif',
      roughness: 0.65,
      cliffs: 0.35,
      valleyFloor: 0.12,
    },
    home: { x: 560, z: 1770, rot: 0 },
    treeDensity: 0.5,
    treeSpacing: 6.2,
    forestCover: 0.18,             // budget <= 15k firs
    treeScale: 1.15,               // slightly larger firs to keep forests dense with the coarser grid
    startMoney: 350000,
    market: 1100,
    refLen: 3600,
    rewardScale: 2.5,
    missionVisitors: [250, 800],
    stars: [
      { rep: 35, km: 2.5, visitors: 180 },
      { rep: 48, km: 6.0, visitors: 450 },
      { rep: 60, km: 10.0, visitors: 750 },
      { rep: 72, km: 15.0, visitors: 1050 },
      { rep: 84, km: 20.0, visitors: 1400 },
    ],
    unlock: { map: 'valmeleze', stars: 3 },
  },
  {
    id: 'troishameaux',
    nameKey: 'map.troishameaux.name', descKey: 'map.troishameaux.desc',
    difficulty: 3,
    size: 1920, cell: 6,
    seed: 7303,
    terrain: {
      // Three valleys around the Roc des Trois (~570 m relief), one village each (several "pieds de pistes"):
      // Saint-Ours (main valley, south, y 0), Le Villard (east valley, ~150 m), Les Arolles (high hamlet on the
      // north-west shelf, ~280 m). Col du Villard (~250 m) and the Balcon des Arolles link the valleys; the
      // Plan du Roc high bowl (~415 m, summit restaurant) is the hub with blue descents into all three valleys.
      relief: 570,
      shape: 'hameaux',
      roughness: 0.6,
      cliffs: 0.3,
      valleyFloor: 0.12,
    },
    home: HAMEAUX_HOMES[0],        // primary village (camera start); same object as homes[0]
    homes: HAMEAUX_HOMES,
    treeDensity: 0.5,
    treeSpacing: 6.2,
    forestCover: 0.18,             // budget <= 15k firs
    treeScale: 1.15,
    startMoney: 400000,
    market: 1300,
    refLen: 3800,
    rewardScale: 2.5,
    missionVisitors: [300, 950],
    stars: [
      { rep: 35, km: 3.0, visitors: 200 },
      { rep: 48, km: 7.0, visitors: 500 },
      { rep: 60, km: 12.0, visitors: 850 },
      { rep: 72, km: 17.0, visitors: 1200 },
      { rep: 84, km: 22.0, visitors: 1650 },
    ],
    unlock: { map: 'valmeleze', stars: 2 },
  },
];

export const SANDBOX = { startMoney: 5000000, allUnlocked: true };

export function getMap(id) {
  return MAPS.find((m) => m.id === id);
}

/**
 * Base areas (villages / ticket offices) of a map. Maps may define `homes: [{x, z, rot, nameKey}]`
 * for several "pieds de pistes"; otherwise the single `home` is used. `home` always stays the primary one.
 * @returns {{x:number, z:number, rot?:number, nameKey?:string}[]}
 */
export function getHomes(map) {
  return Array.isArray(map.homes) && map.homes.length ? map.homes : [map.home];
}
