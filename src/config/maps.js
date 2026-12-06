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

// Named places (lift model, LIFT_MODEL §5 step 2): labels for the base areas ("sectors") that hold no village; the
// nearest unused one within 0.3 x map size names a sector. Labels only: no terrainVersion bump.
const AREAS = {
  petitbois: [
    { x: 750, z: 250, nameKey: 'map.petitbois.area.1' }, // Combe de l'Envers
    { x: 750, z: 640, nameKey: 'map.petitbois.area.2' }, // Tête du Bois
    { x: 380, z: 1000, nameKey: 'map.petitbois.area.3' }, // Combe de l'Ouest
    { x: 1120, z: 1000, nameKey: 'map.petitbois.area.4' }, // Combe de l'Est
  ],
  valmeleze: [
    { x: 820, z: 600, nameKey: 'map.valmeleze.area.1' }, // Pointe de Mélèze
    { x: 1550, z: 620, nameKey: 'map.valmeleze.area.2' }, // Col d'Or
    { x: 1440, z: 1350, nameKey: 'map.valmeleze.area.3' }, // Crête d'Or
    { x: 1740, z: 1000, nameKey: 'map.valmeleze.area.4' }, // Combe d'Or
    { x: 450, z: 1150, nameKey: 'map.valmeleze.area.5' }, // L'Ubac
    { x: 1250, z: 1000, nameKey: 'map.valmeleze.area.6' }, // L'Épaule
  ],
  aiguille: [
    { x: 1050, z: 1750, nameKey: 'map.aiguille.area.1' }, // Grande Combe
    { x: 1950, z: 1700, nameKey: 'map.aiguille.area.2' }, // Le Vallon
    { x: 1500, z: 520, nameKey: 'map.aiguille.area.3' }, // Glacier de l'Envers
    { x: 1525, z: 1500, nameKey: 'map.aiguille.area.4' }, // Le Plateau
    { x: 720, z: 770, nameKey: 'map.aiguille.area.5' }, // Col de l'Envers
    { x: 1500, z: 900, nameKey: 'map.aiguille.area.6' }, // L'Aiguille
  ],
  troishameaux: [
    { x: 1446, z: 638, nameKey: 'map.troishameaux.area.1' }, // Roc des Trois
    { x: 1480, z: 936, nameKey: 'map.troishameaux.area.2' }, // Plan du Roc
    { x: 1918, z: 1707, nameKey: 'map.troishameaux.area.3' }, // Col du Villard
    { x: 680, z: 1208, nameKey: 'map.troishameaux.area.4' }, // Balcon des Arolles
    { x: 1586, z: 302, nameKey: 'map.troishameaux.area.5' }, // Plateau de la Lauze
    { x: 1250, z: 1630, nameKey: 'map.troishameaux.area.6' }, // Combe de Saint-Ours
  ],
};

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
    areas: AREAS.petitbois,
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
    areas: AREAS.valmeleze,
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
    areas: AREAS.aiguille,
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
    areas: AREAS.troishameaux,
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
  {
    // Vallée inconnue: terrain generated from a seed (src/world/procgen.js), a different alpine valley every game.
    // A big map: a low valley (village "en bas", below the snowline) along the south edge, a steep forested step and a
    // snowy plateau village where the game starts, the skiable mountain above. The player starts owning only the land
    // around the plateau village and buys the rest tile by tile (src/sim/zones.js); the valley village is linked
    // later with an access lift.
    id: 'procedural',
    nameKey: 'map.procedural.name', descKey: 'map.procedural.desc',
    difficulty: 2,
    procedural: true,              // resolveMap(map, state.mapSeed) gives the seeded copy (seed, homes, snowDatum) played
    size: 3600, cell: 10.5,        // 344^2 = 118k vertices
    terrainVersion: 1,             // bump when the generator changes: an old seed would give another terrain
    seed: 2026,                    // default seed (dev tools); every game stores its own in state.mapSeed
    terrain: {
      // seeded: low valley, step (~470-570 m), plateau, main valley + combes, side valley, summit crest with peaks,
      // back valley (~1250-1500 m relief in all)
      relief: 1400,
      shape: 'procedural',
      roughness: 0.6,
      cliffs: 0.3,
      valleyFloor: 0.12,
    },
    home: { x: 1500, z: 3330, rot: 0 }, // placeholder: the villages of a seed are computed by resolveMap()
    treeDensity: 0.5,
    treeSpacing: 11.4,             // big map: coarser candidate grid (same fir budget as the 2900 m maps)
    treeline: 0.66,                // share of the relief (src/world/trees.js): forest in the valley and on the step
    forestCover: 0.22,             // budget ~14k firs
    treeScale: 1.25,
    startMoney: 170000,
    market: 1100,
    refLen: 3800,
    rewardScale: 1.8,
    missionVisitors: [120, 600],
    stars: [
      { rep: 35, km: 1.2, visitors: 90 },
      { rep: 48, km: 3.4, visitors: 260 },
      { rep: 60, km: 7.0, visitors: 480 },
      { rep: 72, km: 12.0, visitors: 760 },
      { rep: 84, km: 18.0, visitors: 1080 },
    ],
    unlock: null,                  // always available
    // Land purchase (Cities: Skylines style), see src/sim/zones.js and docs/GDD.md "Terrains à acheter".
    zones: {
      grid: 12,                    // 12 x 12 tiles of 300 m
      start: { left: 1, right: 1, up: 2, down: 1 }, // owned at start: tiles around the plateau village (3 x 4)
      basePrice: 18000,            // price = basePrice x (1 + growth x tiles already bought) x interest, rounded to 1 k
      growth: 0.2,
      vertRef: 260,                // interest = clamp(0.6 + skiable vertical drop of the tile / vertRef, 0.6, 1.9)
      snowMargin: 120,             // "skiable": only the part above snowDatum - snowMargin counts (low valley = cheap)
      interestMin: 0.6,
      interestMax: 1.9,
      starGate: [0, 0, 1, 2, 2, 3], // stars needed by ring distance (tiles) from the start area; last = beyond (valley village: ring 4)
    },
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
