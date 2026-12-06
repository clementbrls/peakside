// Peakside — the fixed maps. Terrain shape is produced deterministically by
// src/world/heightgen.js (hand-designed landforms per `terrain.shape` + seeded detail), same map every time.
// Preview / stats: node tools/terrain-preview.mjs [id], node tools/terrain-stats.mjs [id].
// World coords: x,z in [0, size] meters, y up, y=0 = village floor (displayed as WEATHER.VILLAGE_ALTITUDE).

// Les Trois Hameaux: three base areas — Saint-Ours (main valley, primary), Le Villard (east valley floor),
// Les Arolles (high hamlet on the north-west shelf). Each gets a flat, tree-free village terrace.
const HAMEAUX_HOMES = [
  { x: 936, z: 2658, rot: 0, nameKey: 'map.troishameaux.village.1' },
  { x: 2538, z: 1858, rot: 0, nameKey: 'map.troishameaux.village.2' },
  { x: 574, z: 717, rot: 0, nameKey: 'map.troishameaux.village.3' },
];

// Val Mélèze: the village at the mouth of the main valley (primary) and the hamlet of Les Chalets d'Or at the
// foot of the Combe d'Or, the second valley beyond the Crête d'Or.
const VALMELEZE_HOMES = [
  { x: 820, z: 1950, rot: 0, nameKey: 'map.valmeleze.village.1' },
  { x: 1800, z: 1820, rot: 0, nameKey: 'map.valmeleze.village.2' },
];

// Aiguille Blanche: one village at the foot of each face — La Chapelle (Grande Combe, south-west, primary),
// Les Granges (mouth of the Vallon, south-east), L'Envers (high hamlet in the north valley, under the north face).
const AIGUILLE_HOMES = [
  { x: 900, z: 2650, rot: 0, nameKey: 'map.aiguille.village.1' },
  { x: 2160, z: 2450, rot: 0, nameKey: 'map.aiguille.village.2' },
  { x: 1050, z: 270, rot: 0, nameKey: 'map.aiguille.village.3' },
];

// `terrainVersion`: bump it whenever the terrain of a map changes (design, size, cell, seed, villages): saves made
// on another terrain version cannot be loaded (src/core/save.js shows them as "old map version").
// Budgets: (size / cell + 1)^2 <= ~130k terrain vertices; ~7k / 11k / 14k firs (treeSpacing + forestCover).
export const MAPS = [
  {
    id: 'petitbois',
    nameKey: 'map.petitbois.name', descKey: 'map.petitbois.desc',
    difficulty: 1,
    size: 1500, cell: 4.4,         // heightmap spacing in meters (341^2 = 117k vertices)
    terrainVersion: 2,
    seed: 1337,
    terrain: {
      // Designed landforms (src/world/heightgen.js): the Tête du Bois (~265 m), a rounded hill skiable on both
      // sides. Front: amphitheatre of three combes, broad green meadows above the village, blue combes, a
      // red/black summit. Back: the Combe de l'Envers, a shady bowl (~115 m bottom) reachable over the top.
      relief: 265,                 // informative: actual max height above the village floor
      shape: 'hill',
      warp: 24,                    // domain-warp amplitude (m), default 36
      roughness: 0.35,             // detail noise (scaled by local slope)
      cliffs: 0,                   // craggy noise on very steep ground
      valleyFloor: 0.25,           // informative (legacy)
    },
    home: { x: 750, z: 1340, rot: 0 }, // village / ticket office (south side, flat)
    treeDensity: 0.5,
    treeSpacing: 6.8,              // candidate grid of the firs (m); coarser on big maps (instance budget)
    forestCover: 0.2,              // forest-mass threshold offset (higher = fewer forests); budget ~7.5k firs
    treeScale: 1.1,
    startMoney: 130000,
    market: 250,
    refLen: 1000,                  // offer saturation length per level (m)
    rewardScale: 1,
    missionVisitors: [60, 180],
    // star thresholds: reputation, km of connected pistes, best-day visitors
    stars: [
      { rep: 35, km: 0.7, visitors: 40 },
      { rep: 48, km: 1.8, visitors: 100 },
      { rep: 60, km: 3.0, visitors: 170 },
      { rep: 72, km: 4.4, visitors: 240 },
      { rep: 84, km: 6.0, visitors: 320 },
    ],
    unlock: null,                  // always available
  },
  {
    id: 'valmeleze',
    nameKey: 'map.valmeleze.name', descKey: 'map.valmeleze.desc',
    difficulty: 2,
    size: 2100, cell: 6,           // 351^2 = 123k vertices
    terrainVersion: 2,
    seed: 4242,
    terrain: {
      // Two parallel valleys (~545 m relief). Main valley: sunny gentle east flank with shoulders, shady steep
      // west face (rock bands), cirque under the Pointe de Mélèze. Over the Col d'Or / Crête d'Or (~280-330 m):
      // the Combe d'Or, a second valley draining south to the hamlet of Les Chalets d'Or (~115 m).
      relief: 545,
      shape: 'valley',
      roughness: 0.5,
      cliffs: 0.15,
      valleyFloor: 0.18,
    },
    home: VALMELEZE_HOMES[0],      // primary village (camera start); same object as homes[0]
    homes: VALMELEZE_HOMES,
    treeDensity: 0.5,
    treeSpacing: 8.0,
    forestCover: 0.2,              // budget ~11.5k firs
    treeScale: 1.15,
    startMoney: 230000,
    market: 550,
    refLen: 2600,
    rewardScale: 1.6,
    missionVisitors: [160, 480],
    stars: [
      { rep: 35, km: 1.7, visitors: 110 },
      { rep: 48, km: 4.0, visitors: 270 },
      { rep: 60, km: 6.8, visitors: 450 },
      { rep: 72, km: 10.0, visitors: 650 },
      { rep: 84, km: 14.0, visitors: 870 },
    ],
    unlock: { map: 'petitbois', stars: 2 },
  },
  {
    id: 'aiguille',
    nameKey: 'map.aiguille.name', descKey: 'map.aiguille.desc',
    difficulty: 3,
    size: 2900, cell: 8.5,         // 342^2 = 117k vertices
    terrainVersion: 2,
    seed: 9001,
    terrain: {
      // Alpine massif (~940 m relief) skiable on three faces, one village each: the Grande Combe (south-west,
      // La Chapelle, y 0), the Vallon (south-east, Les Granges, ~145 m) and the north face with the Glacier de
      // l'Envers above the high hamlet of L'Envers (~480 m). Summit crest + Aiguille needle (couloirs, rock bands),
      // mid-mountain plateau (~550 m) on the central spur, Col de l'Envers at the west end of the crest.
      relief: 940,
      shape: 'massif',
      roughness: 0.65,
      cliffs: 0.35,
      valleyFloor: 0.12,
    },
    home: AIGUILLE_HOMES[0],       // primary village (camera start); same object as homes[0]
    homes: AIGUILLE_HOMES,
    treeDensity: 0.5,
    treeSpacing: 8.4,
    forestCover: 0.22,             // budget ~14k firs
    treeScale: 1.25,               // larger firs keep forests dense with the coarser grid
    startMoney: 420000,
    market: 1300,
    refLen: 4400,
    rewardScale: 2.8,
    missionVisitors: [280, 900],
    stars: [
      { rep: 35, km: 3.0, visitors: 200 },
      { rep: 48, km: 7.5, visitors: 500 },
      { rep: 60, km: 12.5, visitors: 830 },
      { rep: 72, km: 18.5, visitors: 1170 },
      { rep: 84, km: 25.0, visitors: 1550 },
    ],
    unlock: { map: 'valmeleze', stars: 3 },
  },
  {
    id: 'troishameaux',
    nameKey: 'map.troishameaux.name', descKey: 'map.troishameaux.desc',
    difficulty: 3,
    size: 2900, cell: 8.5,         // 342^2 = 117k vertices
    terrainVersion: 2,
    seed: 7303,
    terrain: {
      // Three valleys around the Roc des Trois (~800 m relief), one village each (several "pieds de pistes"):
      // Saint-Ours (main valley, south, y 0), Le Villard (east valley, ~210 m), Les Arolles (high hamlet on the
      // north-west shelf, ~395 m). Col du Villard (~350 m) and the Balcon des Arolles link the valleys; the
      // Plan du Roc high bowl (~580 m, summit restaurant) is the hub with blue descents into all three valleys.
      // The design is drawn at 1920 m and scaled x1.51 horizontally, x1.4 vertically (vscale).
      relief: 800,
      shape: 'hameaux',
      vscale: 1.4,
      roughness: 0.6,
      cliffs: 0.3,
      valleyFloor: 0.12,
    },
    home: HAMEAUX_HOMES[0],        // primary village (camera start); same object as homes[0]
    homes: HAMEAUX_HOMES,
    treeDensity: 0.5,
    treeSpacing: 8.8,
    forestCover: 0.22,             // budget ~14k firs
    treeScale: 1.25,
    startMoney: 480000,
    market: 1500,
    refLen: 4600,
    rewardScale: 2.8,
    missionVisitors: [330, 1050],
    stars: [
      { rep: 35, km: 3.5, visitors: 220 },
      { rep: 48, km: 8.5, visitors: 560 },
      { rep: 60, km: 14.0, visitors: 950 },
      { rep: 72, km: 20.5, visitors: 1330 },
      { rep: 84, km: 27.5, visitors: 1800 },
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
