// Peakside — the fixed maps. Terrain shape is produced deterministically by
// src/world/heightgen.js (hand-designed landforms per `terrain.shape` + seeded detail), same map every time.
// Preview / stats: node tools/terrain-preview.mjs [id], node tools/terrain-stats.mjs [id].
// World coords: x,z in [0, size] meters, y up, y=0 = village floor (displayed as WEATHER.VILLAGE_ALTITUDE; the real-terrain
// maps display their real altitudes: map.altBase, src/world/altitude.js).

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

// Land of the real-terrain maps, see src/sim/zones.js and docs/GDD.md "Terrains". Building on land not owned yet buys
// the tiles under the construction; the price of a tile depends only on the place, never on the land already owned.
const REAL_ZONES = {
  grid: 20,                        // 20 x 20 tiles of 320 m (480 m real)
  start: { left: 1, right: 1, up: 2, down: 1 }, // owned at start: 3 x 4 tiles around the start village (resolveMap
                                   // turns the long side uphill)
  basePrice: 8000,                 // price = basePrice x interest x snow factor, rounded to 1 k (~5-15 k a tile; was 12 k: land cost more than the first piste)
  vertRef: 260,                    // interest = clamp(0.6 + skiable vertical drop of the tile / vertRef, 0.6, 1.9)
  snowMargin: 120,                 // "skiable": only the part above snowDatum - snowMargin counts (low valley = cheap)
  interestMin: 0.6,
  interestMax: 1.9,
  starGate: [0, 0, 1, 2, 2, 3],    // stars needed by ring distance (tiles) from the start area; last = beyond
  glacierStars: 4,                 // tiles mostly covered by a glacier (>= glacierShare of the tile) need at least this
  glacierShare: 0.3,
};

// `terrainVersion`: bump it whenever the terrain of a map changes (design, size, cell, seed, villages): saves made
// on another terrain version cannot be loaded (src/core/save.js shows them as "old map version").
// Budgets: (size / cell + 1)^2 <= ~130k terrain vertices; ~11k / 13.5k / 17.5k / 19k trees (treeSpacing + forestCover;
// real-terrain maps: ~25k-400k at the real density of a forest, drawn with levels of detail, src/world/trees.js).
// Model scale: every map is played as a 2/3 scale model and the UI shows "real" metres (x MODEL_DISPLAY: altitudes,
// vertical drops, lengths; slopes unchanged, src/world/altitude.js). Real-terrain maps: 9.6 km of real terrain in a
// 6.4 km map; hand-made maps: the same lie, so a vertical drop reads like a real resort's.
const MODEL_DISPLAY = 3 / 2;
export const MAPS = [
  {
    id: 'petitbois',
    nameKey: 'map.petitbois.name', descKey: 'map.petitbois.desc',
    difficulty: 1,
    size: 1500, cell: 4.4,         // heightmap spacing in meters (341^2 = 117k vertices)
    displayScale: MODEL_DISPLAY,   // displayed (real) metres per game metre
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
    treeSpacing: 5.6,              // tree spacing in a full forest (m), src/world/forest.js; coarser on big maps
    forestCover: 0.2,              // forest-mass threshold offset (higher = fewer forests); ~11k trees
    treeScale: 1.1,
    startMoney: 130000,
    market: 250,
    refLen: 1000,                  // offer saturation length per level (m)
    rewardScale: 1,
    missionVisitors: [60, 180],
    // star thresholds: reputation, km of connected pistes, best-day visitors
    stars: [
      { rep: 35, km: 0.7, visitors: 40 },
      { rep: 48, km: 2, visitors: 130 },
      { rep: 62, km: 4, visitors: 270 },
      { rep: 74, km: 7, visitors: 430 },
      { rep: 84, km: 10, visitors: 650 },
    ],
    unlock: null,                  // always available
  },
  {
    id: 'valmeleze',
    nameKey: 'map.valmeleze.name', descKey: 'map.valmeleze.desc',
    difficulty: 2,
    pace: 1.3,                     // longer lifts and pistes than Le Petit Bois: travel and boarding x1.3 (balance.js "Map pace")
    size: 2100, cell: 6,           // 351^2 = 123k vertices
    displayScale: MODEL_DISPLAY,   // displayed (real) metres per game metre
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
    treeSpacing: 6.6,
    forestCover: 0.2,              // ~13.5k trees
    treeScale: 1.15,
    startMoney: 230000,
    market: 550,
    refLen: 2600,
    rewardScale: 1.5,
    missionVisitors: [160, 480],
    stars: [
      { rep: 35, km: 1.7, visitors: 110 },
      { rep: 48, km: 4.4, visitors: 350 },
      { rep: 62, km: 9, visitors: 700 },
      { rep: 74, km: 15, visitors: 1150 },
      { rep: 84, km: 21, visitors: 1750 },
    ],
    unlock: { map: 'petitbois', stars: 2 },
  },
  {
    id: 'aiguille',
    nameKey: 'map.aiguille.name', descKey: 'map.aiguille.desc',
    difficulty: 3,
    size: 2900, cell: 8.5,         // 342^2 = 117k vertices
    displayScale: MODEL_DISPLAY,   // displayed (real) metres per game metre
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
    treeSpacing: 6.9,
    forestCover: 0.22,             // ~17.5k trees
    treeScale: 1.25,               // larger firs keep forests dense with the coarser grid
    startMoney: 420000,
    market: 1300,
    refLen: 4400,
    pace: 1.4,                     // big map: travel and lifts boarding x1.4 against Le Petit Bois (balance.js "Map pace")
    rewardScale: 2.2,
    missionVisitors: [280, 900],
    stars: [
      { rep: 35, km: 2, visitors: 150 },
      { rep: 48, km: 8.3, visitors: 650 },
      { rep: 62, km: 17, visitors: 1350 },
      { rep: 74, km: 28, visitors: 2100 },
      { rep: 84, km: 40, visitors: 3100 },
    ],
    unlock: { map: 'valmeleze', stars: 3 },
  },
  {
    id: 'troishameaux',
    nameKey: 'map.troishameaux.name', descKey: 'map.troishameaux.desc',
    difficulty: 3,
    size: 2900, cell: 8.5,         // 342^2 = 117k vertices
    displayScale: MODEL_DISPLAY,   // displayed (real) metres per game metre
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
    treeSpacing: 7.2,
    forestCover: 0.22,             // ~19k trees
    treeScale: 1.25,
    startMoney: 480000,
    market: 1500,
    refLen: 4600,
    pace: 1.6,                     // big map: travel and lifts boarding x1.6 against Le Petit Bois (balance.js "Map pace")
    rewardScale: 2.2,
    missionVisitors: [330, 1050],
    stars: [
      { rep: 35, km: 2.2, visitors: 160 },
      { rep: 48, km: 9.4, visitors: 750 },
      { rep: 62, km: 19, visitors: 1500 },
      { rep: 74, km: 32, visitors: 2400 },
      { rep: 84, km: 45, visitors: 3600 },
    ],
    unlock: { map: 'valmeleze', stars: 2 },
  },
  {
    // Vallée inconnue: REAL alpine relief (Copernicus DEM GLO-30, src/world/dem.js + procgen.js). The seed picks one of
    // the pre-selected 9.6 km windows of the Alps (src/config/demZones.js, built by tools/dem/build.mjs: playable
    // windows with a valley entering from one edge and gentle base sites) and one of 8 orientations, played as a 2/3
    // scale model (6.4 km map, displayScale 3/2: the UI shows real metres, src/world/altitude.js). The valley road enters
    // from the lowest edge; 2-3 bases are placed on the gentlest real shelves / valley floors (ridges or valleys
    // between them) and an access road climbs in hairpins to the start one. The player starts owning the land around
    // the start village and buys the rest tile by tile (src/sim/zones.js); a parking on the valley road + an access
    // lift make a second entrance. Altitudes shown are the real ones (map.altBase).
    id: 'procedural',
    nameKey: 'map.procedural.name', descKey: 'map.procedural.desc',
    difficulty: 2,
    sectorBonus: true,             // real terrain: linked sectors draw more skiers (DEMAND.SECTOR_*)
    procedural: true,              // the seed (state.mapSeed) picks the zone + orientation: resolveMap(map, {seed})
    dem: 'zones',                  // real terrain: one of DEM_ZONES
    size: 6400, cell: 16,          // cell = DEM sample spacing (24 m real, 2/3 scale): the whole placement runs on this grid
    meshDetail: 4,                 // the mesh is 4x finer than the DEM samples (any integer): 1601^2 vertices, 4 m triangles
    displayScale: MODEL_DISPLAY,   // real metres per game metre (displayed units; resolveMap sets it from the window)
    terrainVersion: 9,             // bump when the generator changes: an old seed would give another terrain
                                   // 2: massif with several valleys / bases, gentle low valley side, road, glaciers
                                   // 3: eroded landscape (uplift + stream power + glacial + droplets), 4.8 km
                                   // 4: broad skiable relief (apron + step, small edge valley), relief detail,
                                   //    least-cost road with tunnels, rock outcrop props
                                   // 5: stepped relief (benches + risers / rock bars, combes, bosses)
                                   // 6: real relief (Copernicus DEM zones, 8 orientations)
                                   // 7: 9.6 km windows at 2/3 scale, start village low, real-altitude climate
                                   // 8: 3/4 scale (7.2 km map)
                                   // 9: back to 2/3 scale (6.4 km map), 4x finer mesh; bump again whenever tools/dem/build.mjs is re-run
                                   //    with other zones
    seed: 2026,                    // default seed (dev tools); every game stores its own in state.mapSeed
    terrain: {
      // informative only (dev tools, camera pitch): the relief comes from the DEM
      relief: 1400,
      shape: 'real',
      roughness: 0.6,
      cliffs: 0.3,
      valleyFloor: 0.12,
    },
    home: { x: 3200, z: 6000, rot: 0 }, // placeholder: the datum / villages of a seed are computed by resolveMap()
    treeDensity: 0.5,
    // forest (src/world/forest.js): by the REAL altitude (map.treeAlt from resolveMap) and the landform; the candidate
    // spacing of a closed forest (m): a real Alpine stand at the 2/3 model scale (widened only past 400k trees)
    treeSpacing: 6.5,
    treeline: 0.66,                // placeholder: resolveMap derives it from the REAL altitude (tree limit ~2200 m)
    treeScale: 1.4,                // spruces ~15 m in the low forest (~23 m displayed), ~9 m at the tree limit
    // glaciers: above the real equilibrium line (~2950 m), gentle and hollow (src/world/glaciers.js via procgen.js)
    glaciers: { generated: true },
    startMoney: 170000,
    market: 1100,
    refLen: 3800,
    pace: 1.4,                     // big map: travel and lifts boarding x1.4 against Le Petit Bois (balance.js "Map pace")
    rewardScale: 1.6,
    missionVisitors: [120, 600],
    stars: [
      { rep: 35, km: 1.2, visitors: 90 },
      { rep: 48, km: 3.7, visitors: 340 },
      { rep: 62, km: 9, visitors: 750 },
      { rep: 74, km: 17, visitors: 1350 },
      { rep: 84, km: 26, visitors: 2150 },
    ],
    unlock: null,                  // always available
    // Land purchase (Cities: Skylines style), see src/sim/zones.js and docs/GDD.md "Terrains à acheter".
    zones: REAL_ZONES,
  },
  {
    // Stations réelles: the bare real terrain (Copernicus DEM, north up) of a famous ski area picked in the menu
    // (state.mapSite: Tignes, Val Thorens, Méribel, Courchevel, Val d'Isère, Les Arcs, La Plagne, Alpe d'Huez, Verbier,
    // Zermatt, Ax 3 Domaines, Grandvalira; src/config/demZones.js DEM_RESORTS). The start village sits at the resort's real main base, 1-2 other
    // bases are placed like on "Vallée inconnue"; the player builds the whole resort. Same economy as "Vallée inconnue".
    id: 'stations',
    nameKey: 'map.stations.name', descKey: 'map.stations.desc',
    difficulty: 2,
    sectorBonus: true,             // real terrain: linked sectors draw more skiers (DEMAND.SECTOR_*)
    dem: 'resorts',                // real terrain: one of DEM_RESORTS, picked by state.mapSite
    site: 'tignes',                // default resort (dev tools); every game stores its own in state.mapSite
    size: 6400, cell: 16,          // 9.6 km of real terrain at 2/3 scale (see procedural)
    meshDetail: 4,                 // 4x finer mesh than the DEM samples: 1601^2 vertices, 4 m triangles
    displayScale: MODEL_DISPLAY,
    terrainVersion: 5,             // bump whenever tools/dem/build.mjs or roads.mjs changes a resort (2: 9.6 km windows, 3: OSM roads, 4: 3/4 scale, 5: 2/3 scale again)
    seed: 1,                       // replaced per resort by resolveMap
    terrain: { relief: 1400, shape: 'real', roughness: 0.6, cliffs: 0.3, valleyFloor: 0.12 },
    home: { x: 3200, z: 6000, rot: 0 }, // placeholder (resolveMap)
    treeDensity: 0.5,
    treeSpacing: 6.5,              // see procedural
    treeline: 0.66,                // placeholder (resolveMap: real tree limit)
    treeScale: 1.4,
    glaciers: { generated: true },
    startMoney: 170000,
    market: 1100,
    refLen: 3800,
    pace: 1.4,                     // big map: travel and lifts boarding x1.4 against Le Petit Bois (balance.js "Map pace")
    rewardScale: 1.6,
    missionVisitors: [120, 600],
    stars: [
      { rep: 35, km: 1.2, visitors: 90 },
      { rep: 48, km: 3.7, visitors: 340 },
      { rep: 62, km: 9, visitors: 750 },
      { rep: 74, km: 17, visitors: 1350 },
      { rep: 84, km: 26, visitors: 2150 },
    ],
    unlock: null,                  // always available
    zones: REAL_ZONES,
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
