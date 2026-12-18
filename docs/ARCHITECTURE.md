# Peakside — Technical Architecture & Module Contracts

Read `docs/GDD.md` first (game rules, in French). All gameplay numbers live in `src/config/balance.js` and `src/config/maps.js` — import them, never hard-code gameplay numbers.

## Stack & conventions

- **Vite** + **vanilla JavaScript ES modules** (no TypeScript, no framework). JSDoc on public functions.
- **three** (npm, latest r17x) for rendering. `@fontsource/nunito` for the UI font. No other runtime dependencies.
- `vite.config.js` uses `base: './'` so `dist/` works from any folder.
- World units = meters. x,z ∈ [0, map.size], y up, y = 0 is the village floor.
- One shared runtime context object `game` (see below) passed to every system constructor.
- Files are **owned by one module/agent**. Never edit a file you don't own; if you need something from another module, use its documented API or the event bus. If an API you need is missing, add a clearly marked `// TODO(contract):` and work around it.
- **Performance rules**: no allocations in per-frame hot loops (reuse `Vector3`/`Matrix4` scratch objects); use `InstancedMesh` for anything repeated (trees, skiers, chairs, pylons, piste poles, decorations); `MeshLambertMaterial` with `flatShading: true` and vertex colors for the low-poly look; dispose geometries/materials when removing objects; target 60 fps on a mid laptop with 800 skiers.
- Low-poly pastel palette (use these CSS vars / hex values):
  snow `#f4f7fb`, snow shade `#dfe7f3`, rock `#8f90a6`, fir dark `#3f6e5a`, fir light `#5b8c6e`, trunk `#7a5a48`,
  piste green `#5cb85c`, blue `#4a86e8`, red `#e05a5a`, black `#2b2b33`, wood `#b07a52`, roof `#c4574f`, UI accent `#6c8cff`, UI bg `rgba(255,255,255,0.82)`.
- UI text always through `t(key, params)` from `src/core/i18n.js`. Each module ships its own strings in `src/locales/fr/<module>.js` and `src/locales/en/<module>.js` (default export = flat object of `key: string`); `i18n.js` merges them with `import.meta.glob('../locales/*/*.js', { eager: true })`. Keys are namespaced: `piste.*`, `lift.*`, `building.*`, `ui.*`, `skier.*`, `econ.*`, `weather.*`, `mission.*`, `map.*`, `audio.*`.

## Folder layout & ownership

```
index.html, package.json, vite.config.js                  [foundation]
src/main.js                                               [foundation]  bootstrap, menu -> game, main loop
src/config/balance.js, maps.js                            [lead — read only for agents]
src/core/events.js     tiny event bus                     [foundation]
src/core/rng.js        mulberry32 + simplex2D noise       [foundation]
src/core/i18n.js                                          [foundation]
src/core/state.js      createState(mapId, opts)           [foundation]
src/core/clock.js      time of day, speed, day/night      [foundation]
src/core/save.js       slots, autosave, export/import     [ui]
src/core/game.js       createGame(): builds the context   [foundation] (systems registered here)
src/world/terrain.js   heightmap, mesh, sampling, raycast [foundation]
src/world/trees.js     instanced firs, removal            [foundation]
src/world/scenery.js   sky, lights, fog, snowfall, daynight [foundation]
src/input/camera.js    RTS camera mouse+touch+keys        [foundation]
src/input/tools.js     ToolManager (register/activate)    [foundation]
src/input/tools/pisteTool.js                              [pistes]
src/input/tools/liftTool.js                               [lifts]
src/input/tools/buildTool.js   (buildings+lodging+decor)  [buildings]
src/input/tools/selectTool.js, demolishTool.js            [foundation] (delegate to systems via pick())
src/entities/meshes.js shared low-poly geometry factories [buildings] (skier mesh: [sim])
src/entities/pistes.js                                    [pistes]
src/entities/lifts.js                                     [lifts]
src/entities/buildings.js, decorations.js                 [buildings]
src/sim/economy.js, weather.js, objectives.js, demand.js  [economy] (demand.js = pure functions, Node-compatible)
src/sim/graph.js, skiers.js, simulation.js                [sim]
src/audio/audio.js, music.js, sfx.js                      [audio]
src/ui/*.js, src/ui/style.css                             [foundation creates hud/toolbar shell; ui agent owns the rest]
src/locales/{fr,en}/<module>.js                           [each module its own]
tools/balance-sim.mjs                                     [economy]
tools/autoplay.js        end-to-end check in the browser: a scripted player (objective card + "Montre-moi" suggestions, then growth) plays the real simulation week by week through game.dev.startTurbo
```

## The `game` context

```js
game = {
  state,            // serializable GameState (below) — the ONLY thing saved
  map,              // map definition from maps.js
  events,           // EventBus
  renderer, scene, camera, cameraCtl,
  quality,          // QUALITY_PRESETS entry
  clock,            // Clock
  terrain, trees, scenery,
  pistes, lifts, buildings, decorations,   // entity systems
  graph, skiers, simulation,               // sim
  economy, weather, objectives,            // management
  audio, ui, tools,
  rng,              // seeded RNG for gameplay randomness
}
```

Every system is a class `new XSystem(game)` with optional methods, called by `game.js` / `main.js`:
- `init()` — create meshes etc. (after terrain exists)
- `rebuildFromState()` — rebuild everything from `game.state` (on load)
- `update(dt, simDt)` — per frame. `dt` = real seconds (clamped to 0.1), `simDt` = dt × speed (0 when paused). Animations that should freeze in pause use simDt.
- `dispose()`

Order in the main loop: clock → weather → simulation (spawns) → lifts → skiers → buildings → scenery → cameraCtl → tools → ui → audio → render.

## GameState (serializable, plain JSON)

```js
{
  version: 1,
  mapId: 'petitbois', sandbox: false,
  money: 120000,
  time: { season: 1, day: 1, minutes: 450, speed: 1, phase: 'day' /* 'day'|'night'|'offseason' */ },
  prices: { ticket: 25, foodMult: 1, lodgingMult: 1 },
  reputation: 40, stars: 0,
  weather: { today: 'sunny', forecast: ['cloudy','snow','sunny'], tempBase: -1, tempAnom: 0, freshSnowCm: 0, villageDepthCm: 40, snowBands: [40, 45.5, 51, ...] },
  pistes: [ { id, name, points: [{x,z}], width, groom: true, snowmaking: false, open: true, quality: 1, snowExtra: 0, snowDepth: 40, snowTop: 62 } ],
  lifts: [ { id, name, type, a: {x,z}, b: {x,z}, open: true } ],
  buildings: [ { id, type, x, z, rot, open: true } ],          // includes the pre-placed 'home'
  decorations: [ { id, type, x, z, rot } ],
  terrainEdits: [ { x, z, w, d, rot, h } ],                    // flatten ops, replayed in order on load
  removedTrees: [ /* tree indices */ ],
  loans: [ { id, principal, remaining, dailyPayment, daysLeft } ],
  missions: { /* id: true */ },
  stats: {
    today: { visitors: 0, revenue: {ticket,food,rental,school,lodging,grant}, expenses: {build,liftUpkeep,buildingUpkeep,grooming,snowmaking,loan,interest}, moodSum: 0, moodCount: 0, complaints: {}, compliments: {} },
    history: [ { season, day, visitors, revenue, expenses, net, mood } ],
    seasonNet: 0, bestDayVisitors: 0,
  },
  nextId: 1,
  options: { nightReport: true },
}
```
`createState(mapId, {sandbox})` in `core/state.js` builds it (money from map or SANDBOX, home building from `map.home`, 3-day forecast).
Runtime-only data (meshes, graph, agents, queues, per-piste polylines) is never stored in state.
Ids: `state.nextId++`. Names: auto-generated from name lists in the module's locale (e.g. "Piste des Mélèzes", "Téléski du Col"), editable.

## Event bus (`core/events.js`)

`events.on(name, fn) → off()`, `events.emit(name, payload)`. Standard events:

| event | payload | emitted by |
|---|---|---|
| `pistes:changed`, `lifts:changed`, `buildings:changed`, `decorations:changed` | `{id}` | entity systems after add/edit/remove |
| `network:rebuilt` | — | graph |
| `money:changed` | `{money, delta, category}` | economy |
| `time:hour` | `{hour}` | clock |
| `day:start` | `{season, day}` | simulation (after demand computed) |
| `lifts:closing` | — | clock at LAST_RIDE |
| `day:end` | — | clock at DAY_END → simulation runs night |
| `night:report` | report object | economy |
| `season:end` | season summary | simulation |
| `select` | `{kind: 'piste'|'lift'|'building'|'decoration'|'skier', id}` or `null` | tools/selectTool |
| `toast` | `{text, kind: 'info'|'good'|'bad'|'money', action?: {label, event, ...}, ttl?}` | anyone |
| `mission:done` | `{id, reward}` | objectives |
| `stars:changed` | `{stars}` | objectives |
| `tool:changed` | `{id}` | ToolManager |
| `sfx` | `{name}` (`click`,`build`,`cash`,`error`,`bell`,`demolish`) | anyone (audio listens) |
| `game:loaded` | — | main after rebuildFromState |

## Core APIs

### Terrain (`world/terrain.js`) — `game.terrain`
- `heightAt(x, z)` bilinear on the heightmap (fast, used a lot).
- `normalAt(x, z, outVec3)`, `slopeAt(x, z)` → rise/run (≥0).
- `raycast(raycaster)` → `{x,y,z}` or `null` — heightfield ray-march + bisection (do NOT raycast the mesh).
- `flatten({x,z,w,d,rot,h})` — set heights under the rotated rectangle (with 3 m smooth falloff) to `h`, update mesh + colors, push nothing to state (caller does).
- `averageHeight(x,z,w,d,rot)`, `heightRange(x,z,w,d,rot)` → `{min,max}`.
- `size`, `cell`, `maxHeight`, `isInside(x,z, margin)`.
- `setOverlay('none'|'slope'|'snow')` — vertex-color overlay.
- Mesh: single indexed BufferGeometry, Lambert flatShading, vertex colors (snow, rock on slopes > 45°, slight blue in shade). Receives shadows.

### Trees (`world/trees.js`) — `game.trees`
- Deterministic placement from map seed + density (skips village area, steep rock, map edge). Up to ~12k instances, 2 variants (fir tall/short).
- `removeInPolyline(points[{x,z}], halfWidth)` → count removed; `removeInRect(x,z,w,d,rot)`; `removeInSegment(ax,az,bx,bz,halfWidth)`; `countIn…` versions (no removal, for cost previews). Removal appends to `state.removedTrees` and compacts the InstancedMesh.
- `rebuildFromState()` re-applies `state.removedTrees`.

### Clock (`core/clock.js`) — `game.clock`
- `minutes`, `hour`, `speed`, `paused`, `phase`, `formatTime()`, `period()` (calendar period id or null), `calendarFactor()`, `weekDates()`. `state.time.day` is the WEEK of the season (1..`TIME.SEASON_WEEKS` = 20; one round = one week, the day on screen is its typical day; old 30-day saves are mapped by `migrateWeeks` in save.js).
- `setSpeed(i)`, `togglePause()`. Drives `state.time`. Emits `time:hour`, `lifts:closing`, `day:end`. During `night` the clock waits for `simulation.startNextDay()`.
- `liftsOpen()`, `boardingAllowed()`, `daylight()` 0..1 for scenery.

### ToolManager (`input/tools.js`) — `game.tools`
- `register(id, toolInstance)`; tool interface: `{ activate(opts), deactivate(), onPointerMove(hit, ev), onPointerDown(hit, ev), onPointerUp(hit, ev), onKey(ev), update(dt) }` where `hit = {x,y,z}|null` terrain hit.
- `activate(id, opts)`, `active`. Handles pointer events on the canvas, distinguishes camera drags from clicks (move < 6 px = click), right-click = cancel/finish per tool. Esc → select tool. Keys: see "Amendment: keyboard, mouse & trackpad".
- `pick(ev)` → `{kind, id}` | null by asking each system: `system.pick(raycaster)` returns `{id, distance}`|null (pistes, lifts, buildings, decorations, skiers).
- Tool ids: `select`, `piste`, `lift`, `building`, `lodging`, `decoration`, `demolish`.

## Entity system contracts

### Pistes (`entities/pistes.js`) — `game.pistes`
- `preview(points, width)` → `{ valid, reason, length, difficulty (0..3), segmentDifficulties[], wall: {slope, i0, i1}, cost, trees, polyline }` (no state change). Difficulty = `classify(wall.slope)`: the steepest mean slope over `PISTE.WALL_LEN` m of centerline (`analyzePolyline` → `wall`, `sustained[]` = slope of the window centred on each sample, so `max(segmentDifficulties) === difficulty`). `wall.i0..i1` = polyline sample range (striped by the piste tool).
- `create(points, width)` → id (spends via economy, removes trees, emits `pistes:changed`, `sfx build`).
- `update(id, patch)` (points/width/name/groom/snowmaking/open; snowmaking toggle on first time charges install cost), `remove(id)` (refund 50 % of build cost).
- Runtime per piste: `getRuntime(id)` → `{ polyline: Float32Array xyz (sampled every 2 m), cumLen: Float32Array, length, difficulty, wallSlope, legacyDifficulty, area }` (`legacyDifficulty` = the pre-2026-12 rule, only for the one-off "grading changed" toast of old saves: `state.pisteGrade`).
- `sampleAt(id, s, outPos, outDir)` — position at distance s along the centerline (y from polyline), direction tangent.
- `nearestPoint(x, z, maxDist)` → `{pisteId, s, x, z, dist}` | null (for snapping & junctions).
- `difficultyColor(d)`; ribbon mesh slightly above terrain (`polygonOffset`), colored border poles (instanced), start sign.
- Quality/snow are updated by weather (state fields) and by `recordPass(id)` (skiers call it at end of run).

### Lifts (`entities/lifts.js`) — `game.lifts`
- `preview(type, a, b)` → `{ valid, reason, length, rise, slope, cost, trees }`; `create(type, a, b)` → id; `update(id, patch)`; `remove(id)`.
- Runtime: `getRuntime(id)` → `{ type, def, ax,ay,az, bx,by,bz, length, rideTime, queue: [] }` where ay/by are station heights.
- Queue API (owned by lifts): `enqueue(liftId, skier)`, `queueLength(liftId)`, `estimatedWait(liftId)`. Every `def.interval` sim-seconds while `clock.boardingAllowed()` and lift open (and not wind-closed), up to `def.seats` skiers are shifted from the queue and `game.skiers.onBoard(skier, liftId)` is called.
- `positionAt(liftId, d, out)` → point on cable at distance d from bottom minus seat drop (for riders); `queueSpot(liftId, index, out)` → where the i-th queued skier stands (zig-zag line behind the bottom station).
- Visuals: stations (bottom/top), pylons every ~40–60 m following terrain + clearance, cable lines, carriers moving continuously (InstancedMesh per carrier style), T-bars for tbar, belt for carpet. Each type reads apart (`GEO[type].station` + `_pylon` + `carrierGeometry`): tbar = gable shed, square post; chair2 = no building (horizontal bullwheel on a mast under a lift-coloured cap, small hut), slim light tube towers, thin open bench; chair4 / chair6 = long low lift-coloured hood on posts (chair6 longer, wider, white roof spine), dark braced towers, padded chair with safety bar + footrest (chair6: blue glass bubble); gondola = enclosed timber hall under a big gable roof, heavy tapered towers, tall enclosed cabin. Carriers are sized for the 2x-scale riders (seat surface at -drop) and use their own material: a `tint` vertex attribute says where the per-lift colour applies (seats, cabin body, rims; frames / glass keep fixed colours). Visual only: GEO.sep / drop, seat offsets and stats are unchanged.
- Stats per lift (runtime): `ridesToday`, `waitSum`, `waitCount`.

### Buildings (`entities/buildings.js`) — `game.buildings`
- `preview(type, x, z, rot)` → `{ valid, reason, cost, h }` (footprint height range, overlap with pistes/lifts/buildings, inside map, stars, unique home, summit altitude rule).
- `create(type, x, z, rot)` → id (flattens terrain + pushes `state.terrainEdits`, removes trees), `update`, `remove` (home can't be removed).
- `doorPosition(id, out)`; `tryEnter(id)` → boolean (capacity), `leave(id)`; `servicesSummary()` → `{food, cafe, rental, school}` counts of open & connected buildings.
- Runtime stats: `visitsToday`, `revenueToday`.
- Meshes: procedural low-poly (wood chalet walls, red/grey roofs with snow caps, windows warm-lit at night via emissive) built in `entities/meshes.js`.
### Decorations (`entities/decorations.js`) — `game.decorations`
- `create(type, x, z, rot)`, `remove(id)`, `moodBonusAt(x, z)` (sum within radius, capped).

## Sim contracts

### Graph (`sim/graph.js`) — `game.graph`
Rebuilt (debounced 100 ms) on any `*:changed` event. Nodes: home, lift bottoms/tops, piste starts/ends, junctions (piste start/end snapped onto another piste's middle splits that piste into segments), building access. Edges: `piste` (from start/junction down to next junction/end; `{pisteId, s0, s1, difficulty}`), `lift` (bottom→top), `walk` (nodes within `WALK_LINK_RADIUS`, home within `HOME_WALK_RADIUS`, buildings: network nodes within `WALK_LINK_RADIUS` of the footprint edge (`BUILDING_ACCESS_RADIUS` is an alias), home within `HOME_WALK_RADIUS` + its half-size; a building beside the middle of a piste cuts a junction there. `findBuildingLink` (graph.js) and `buildingLinkStatus` (networkMarkers.js) evaluate the same rule for the build tool and the info panel).
- Precomputed route tables (Dijkstra on reversed graph with time costs): `routeTo('home' | 'food' | 'cafe' | 'rental' | 'school')` → `{dist: Float32Array, next: Int32Array (edge index)}`.
- `outgoing(nodeId)` → edge indices; `liftFitness(liftEdge, level)` → best FIT reachable downhill from its top.
- `connectedPisteLength()` → `[green, blue, red, black]` meters reachable from home (used by demand + stars).
- `isConnected(kind, id)` for UI warnings ("piste non desservie").

### Skiers (`sim/skiers.js`) — `game.skiers`
- Pool of agent objects (reused). State machine: `arriving → ticket → rental → lesson → choose → walk → queue → ride → ski → eat → leaving → gone`, plus `stuck`.
- Rendering: one InstancedMesh (≈40–60 tris low-poly skier, per-instance jacket color) + simple sway animation; riders sit at `lifts.positionAt`. Max visible agents = `quality.maxAgents`; extra visitors are "virtual" (they pay + count with the average mood of real agents).
- `spawn(origin, opts)`, `onBoard(skier, liftId)`, `pick(raycaster)`, `get(id)` for the info panel (name, level, mood, needs, thoughts[]), `follow(id)`.
- Thoughts aggregate into `state.stats.today.complaints/compliments` (`key → count`), keys like `queue:<liftId>`, `hungry`, `noRental`, `tooHard`, `greatPiste:<id>`, `expensiveTicket`, `cheapTicket`, `stuck`, `badSnow`.

### Simulation (`sim/simulation.js`) — `game.simulation`
- Morning: `economy.computeDayDemand()` → visitors count + arrival schedule (per-minute rates); spawns at home and lodging buildings.
- At `day:end`: wait until skiers gone (force-despawn at 18:00), then night: `weather.night()`, `economy.night()`, `objectives.check()`, autosave (`ui/save`), emit `night:report`, then UI calls `simulation.startNextDay()`; day 30 → `season:end`, phase `offseason`, `simulation.startNextSeason()`.

### Economy (`sim/economy.js` + pure `sim/demand.js`) — `game.economy`
- `canAfford(cost)`, `spend(cost, category) → bool` (false + toast + sfx error if not affordable; sandbox never blocks; for category 'build' the toast carries `action: {label, event: 'bank:borrowAsk', amount}` = `loanFor(shortfall)`, the smallest `LOANS.AMOUNTS` entry covering it under the ceiling, which `ui/toast.js` turns into a button + `confirmModal` → `takeLoan`; else a sentence explains the refusal), `earn(amount, category)`.
- `computeDayDemand()` uses pure `computeDemand(input, balance, map, rng)` from `demand.js` (input = plain numbers: connected lengths, reputation, stars, services, prices, weather, avg snow depth, calendar factor, lodging beds) → `{ visitors, attract, offer, pref, priceFactor, lodgingGuests, occupancy }`.
- `fairTicketPrice()`, `setTicketPrice(p)` (switches `state.prices.followAdvised` off), `setFollowAdvised(on)` / `applyAdvisedPrice()` (when on, the ticket = `advisedTicketPrice()`: every 2 s in `update` and at each night; not run by multiplayer guests; both setters are shared actions in net/sync.js; new games start with it on, `save.js` sets `false` for older saves), `night()` (upkeep: lifts × `liftFleetFactor(lifts)` (balance.js `LIFT_FLEET`, also used by the finance and lift panels and the toolbar card), grooming, snowmaking, loans, overdraft, reputation, history), `takeLoan(amount)`, `repayLoan(id)`, `maxDebt()`.
### Weather (`sim/weather.js`) — `game.weather`
- `today`, `forecast`, `temperature(altitudeY)`, `isStorm()`, `windClosed(liftType)`, `night()` (advance Markov, snowfall, melt, snowmaking, grooming → piste depth/quality).
### Objectives (`sim/objectives.js`) — `game.objectives`
- `check()` after relevant events; `missions()` list with progress; `computeStars()`; global unlock progress in `localStorage['peakside.progress']` = `{ mapId: bestStars }`.

## UI (`src/ui/`)
- DOM overlay above the canvas (`#ui`), CSS in `src/ui/style.css`, rounded frosted panels, Nunito font, inline SVG icons.
- Foundation creates: `hud.js` (top bar), `toolbar.js` (bottom bar with tool buttons + submenus driven by `LIFT_ORDER`, `BUILDING_ORDER`, `LODGING_ORDER`, `DECORATIONS`), `toast.js`. Generic helpers in `ui/dom.js` (`el(tag, attrs, children)`, `panel(title)`, `fmtMoney`).
- UI agent adds: `infoPanel.js` (selected piste/lift/building/skier), `reportModal.js` (night + season), `financePanel.js` (prices sliders with fair price hint, 30-day chart on canvas), `bankPanel.js` (also opened by clicking the HUD cash chip), `stationPanel.js` (tabs Resort: numbers, ski patrol, advice / Objectives: stars, next-star gauges, current mission with the same tip and hint buttons as the objective card through `game.objectiveCard.actionState()` / `act(id)`, + the others / Visitors: reputation and its trend, attendance and the demand factors of `simulation.demand`, satisfaction & queues, complaints / Ski area: `domainStats.js`; only the visible tab refreshes). GUI scale (`ui/uiScale.js`, settings `uiScale` 0.7–1.3): `#ui { zoom: var(--ui-zoom) }`, viewport units in style.css are divided by `--ui-zoom`, and any code placing an element of #ui at screen coordinates (mouse, getBoundingClientRect, projected 3D points) converts them with `uiPx()`. Problem icons (`entities/problemIcons.js`) keep their screen size up to `ICON_NEAR` m from the camera, then shrink (down to `ICON_MIN`) in `onBeforeRender`., `menu.js` (main menu, map select w/ locks, load/save slots, settings: language, quality, volumes, night report toggle), `save.js`.
- Responsive: under 760 px width the toolbar becomes a scrollable row, panels become bottom sheets.

## Contract amendments (after phase 1 — these override anything above)

1. **Entity systems per-frame hook is `tick(dt, simDt)`**, not `update` (pistes, lifts, buildings, decorations use `update(id, patch)` for data edits). All other systems keep `update(dt, simDt)`.
2. **ToolManager**: `onPointerDown` then `onPointerUp` fire only on a confirmed click (< 6 px). `ev.button` 0 = left, 2 = right. Hover = `onPointerMove` (mouse only). `tools.active` is a string id. Esc goes to `tool.onKey(ev)` first; if the tool returns nothing truthy, falls back to select.
3. **BuildTool**: `new BuildTool(game, kind)` registered 3× as `building`, `lodging`, `decoration`; `activate({type})`.
4. **`game.rng`** is callable `rng()` with `.range(a,b) .int(a,b) .pick(arr) .gaussian() .lognormal(mu,sigma) .chance(p)`.
5. **Clock**: `setSpeed(i)` takes an index into `TIME.SPEEDS`; `state.time.speed` = index, `clock.speed` = multiplier. `clock.hold` (bool) freezes time for modals. "Go to tonight": `sim/fastForward.js` (`FastForward`, owned by the HUD, button `.speed-ff`) sets the top speed and runs `game.update(0.1)` in 24 ms slices (a real simulation, like DevTools turbo) until `phase !== 'day'`; stopped by any speed change, hidden at night and for multiplayer guests (the host owns the clock); event `fastforward:changed`. `clock.beginDay()` starts a day (simulation.startNextDay must call it). `clock.calendarFactor()`.
6. **Terrain**: `heightAt` interpolates on the mesh triangulation (exact surface). `terrain.version` increments on change; event `terrain:changed`. Rotation convention = three.js `rotation.y`.
7. **HUD** reads `game.skiers.presentCount()`. Toolbar emits `ui:open` with `{panel: 'station'|'finances'|'bank'|'menu'}`; `{panel, tab}` opens a dock panel on a tab (`ui.openDockTab`, `StationPanel.setTab`). HUD chips: cash → bank, visitors → Resort/Visitors, stars → Resort/Objectives; the clock chip holds the speed buttons. The objective card (`objectiveCard.js`) stays slim (title, progress, tip, hint buttons) with an "All objectives" link to the Objectives tab. `game.ui.registerPanel(id, fn)` exists in `ui/ui.js`.
8. Extra events: `speed:changed`, `overlay:changed`, `trees:changed`, `hover`, `game:quit`, `weather:changed`.
9. **Economy** (implemented): revenue is booked by whoever causes it: `economy.earn(amount, 'ticket'|'food'|'rental'|'school')` (skiers/buildings). `computeDayDemand()` returns `{visitors (total incl. lodging guests), lodgingGuests, homeVisitors, ...}`; nothing spawns if no piste is connected. Night order: `weather.night()` THEN `economy.night()`; `economy.night()` itself runs `objectives.check()`, emits `night:report` and resets `stats.today`. Extra APIs: `economy.todayNet() totalDebt() repayCost(id)`, `weather.isPowderDay() avgOpenDepth() lastNight`, `objectives.missions()` → `{id, done, progress, reward, labelKey, hintKey, labelParams}`, `objectives.nextStarTarget()`, exported `loadProgress, saveBestStars, isMapUnlocked`. Pistes get a state field `autoClosed`.
10. **Audio** (implemented): plays on `sfx` events; installs its own first-gesture unlock. `audio.setVolume/getVolume/setMuted/isMuted`.
11. **Investors** (`src/sim/investors.js`, `economy.investors`): lodging (chalet/hotel/palace) is built only by investors during `economy.night()` (after the reputation update); `buildings.create(type,x,z,rot,{investor:true})` skips stars/cost/payment and stores `owner:'investor'` (not demolishable, no upkeep); `buildings.preview(type,x,z,rot,{investor:true})` bypasses stars/cost. The `lodging` tool is no longer in the toolbar. `prices.lodgingMult` is obsolete (kept in state, unused); revenue key `lodging` = tourist tax. Night report has `investments: [{id,type,name,beds,guests}]`; event `investor:built`. `buildings.lodgingBuildings()` is unchanged.
12. Dev access: `window.__peakside` is the live `game` object (for debugging in the browser console).

## Amendment: several base areas ("pieds de pistes")
- A map may define `homes: [{x, z, rot, nameKey}]` (≥ 2 villages). `getHomes(map)` in maps.js returns `map.homes` or `[map.home]`; `map.home` stays the primary village (camera start, legacy code).
- `createState` creates one building of type `home` per entry (each may carry `nameKey`). **Never assume a single home**: iterate `state.buildings.filter(b => b.type === 'home')`.
- Graph: every home is a hub node; route table `'home'` is multi-source (nearest village). Skiers arrive at a connected home chosen with weight ∝ the served piste length reachable from it (fallback: equal) and go back to the nearest home in the evening (lodging guests to their lodging).
- Snapping (pistes/lifts/markers), investors (build near any village, preferring busy ones), camera start and building rules (home unique per position, not buildable) must handle several homes.

## Amendment: connection rule (pistes / lifts / village)
- **One rule, shown to the player**: skiers *walk* between any two network points (lift station, piste start/end, piste centerline) closer than `WALK_LINK_RADIUS` (30 m), and between a village door and any point within `HOME_WALK_RADIUS` (110 m), if the walk climbs at most `WALK_MAX_RISE` (12 m). A piste **works** when its start is reachable from a village and its end leads back to one; otherwise it is *inaccessible* (start) or a *dead end* (end: skiers get stuck). The cursor magnet `PISTE.SNAP_RADIUS` (24 m) stays inside the walk radius, so a snapped point is always connected and an unsnapped one is connected iff it lies inside a circle.
- Graph (`sim/graph.js`): piste end → piste-line junction now uses `WALK_LINK_RADIUS` (was SNAP_RADIUS); a lift station within `WALK_LINK_RADIUS` of the middle of a piste gets a junction on it (walk link). New queries: `pisteStatus(id)` / `liftStatus(id)` → `{reachable, returns, ok}` (topology, open flags ignored; `returns` = reverse reachability to a village), `nodeReached(n)`, `nodeReturns(n)`, `walkLinks()` (footpaths to draw). `isConnected` is unchanged (= reachable).
- `findLink(game, role, x, z, {y, ignorePiste, ignoreLift})` (exported from graph.js, role `pisteStart|pisteEnd|liftBottom|liftTop`) evaluates the same rule for a hypothetical point → `{link, near, candidates}` (link: kind, id, name, dist, rise, walk, live). UI wrappers in `entities/networkMarkers.js`: `linkStatus(game, 'start'|'end'|'bottom'|'top', x, z, opts)` → `{ok, level:'ok'|'warn'|'bad', text, link, near, path}`, `pisteConnection(game, id)`, `liftConnection(game, id)` (→ `{ok, reachable, returns, start|bottom, end|top, fixKey}`), legacy `pisteStartLink/pisteEndLink/liftBottomLink/liftTopLink/describeLink/pistesServedAt` now delegate to it.
- Visuals (`NetworkMarkers`): walk circles around every station / piste end / village while the piste or lift tool is active; dotted footprints for every graph walk link (always on); `setPreviewLinks([{ax,az,bx,bz,level}])` for tool previews; labelled warnings "Inaccessible" (piste start), "Sans issue" (piste end), "Gare non desservie" (lift bottom), "Aucune piste" (lift top).
- Undo: `game.undo.undo()` first calls `game.tools.activeTool.onUndo?.()`; if it returns true the tool consumed it (piste tool: remove the last placed point / revert the edit).

## Amendment: rock, lift profile, fun pass (lead)
- Terrain: `terrain.rockAt(x,z)` (0..1), `terrain.isRock(x,z)` (> 0.5), `terrain.rockFraction()`. Rock bands are defined per map in heightgen designs (`rocks`), cleared within `ROCK_HOME_CLEAR` of villages. Pistes may not cross rock (`piste.reason.rock`); lift stations may not sit on rock; ground lifts may not cross it; cable lifts fly over it.
- Lift profile: pure function in `src/entities/liftProfile.js` (adaptive towers, compression towers allowed). `preview()` also returns `maxLen`, `errAt`, `line`; `clampToMaxLen(type, from, to)`.
- Fun pass (docs/FUN.md): `src/ui/objectiveCard.js` + `src/entities/hints.js` (F1), `src/ui/fx.js`, `src/ui/unlockModal.js`, `src/entities/celebrations.js` and the `skier:thought` / `fx:sale` events (F2), `src/ui/thoughtFeed.js` + `src/entities/problemIcons.js` (F3), `src/sim/events.js` + `src/ui/eventCard.js` (`game.dailyEvents`, debug: `game.dailyEvents.force(id)`) (F4).

## Amendment: snow by altitude
Natural snow depends on altitude; each piste's snow is natural snow plus a layer the resort makes. Pure rules live in `src/sim/snow.js` (Node-compatible, also used by `tools/balance-sim.mjs`); constants in `WEATHER` / `PISTE` of `config/balance.js`.
- **State**
  - `weather.snowBands: number[]` is the natural depth (cm) every `WEATHER.SNOW_BAND_M` (25 m), from y = 0 (village floor) up to `terrain.maxHeight` plus one spare band. Values are linear between bands. `weather.villageDepthCm` always equals `snowBands[0]`.
  - `weather.tempAnom` is the persistent temperature anomaly that makes warm and cold spells.
  - Per piste:
    - `snowExtra`: resort-made layer (cm). Machine snow, packing and protective grooming are uniform along the piste.
    - `snowDepth`: depth at the piste's LOWEST point (natural + extra).
    - `snowTop`: depth at its highest point.
  - `save.js` migrate builds `snowBands` from `villageDepthCm` and the map relief. For snowmaking pistes it sets `snowExtra = max(0, snowDepth − village)`.
- **Model**, one step per night (`snow.stepNatural`, per band). `T(y)` = village temperature + `LAPSE_PER_100M` (−0.8 °C/100 m) × y/100.
  - Snowfall is rolled at the village (`SNOWFALL_CM`), then × (1 + 0.15 per 100 m) for orographic lift × the snow share × `FRESH_PACK_RATIO` 0.55. The snow share goes from 1 to 0 between +0.5 and +2.5 °C (above that it rains, and rain adds up to 3 cm of melt).
  - Melt = 2 cm/°C above 0, × the weather factor (sunny 1.3, cloudy 1, snow 0.6, storm 0.5).
  - Snow above 40 cm settles by 5 %/night. Depth is capped at 300 cm.
  - The start profile is 40 cm + 22 cm/100 m.
  - Village temperature = `tempBase(t)` (−1 → about −5.5 mid-season → +8 on day 30, spring thaw) + an AR(1) anomaly (keeps 0.6 of yesterday's, ±3.4 noise) + a weather offset (sunny +1, snow −1.5, storm −3).
- **Pistes** (`weather.night()`):
  - The resort layer melts only once the natural snow at the bottom is gone, at ×0.6 of the leftover melt.
  - Grooming saves 25 % of the natural melt into the layer.
  - Snowmaking adds 6 cm/night when the night temperature at the bottom (`T(low) − NIGHT_COOLING 5`) is ≤ −3 °C and the bottom depth is < 80 cm. The layer is capped at 150 cm.
  - Below 35 cm at the bottom the piste is "poor" (quality ≤ 0.5). Below 15 cm it auto-closes; it reopens at 20 cm.
  - Demand uses `avgOpenDepth()` = mean of (bottom + top) / 2 over the open pistes.
- **Weather API**
  - New calls: `snowAt(y)`, `pisteSnowAt(p, y)`, `summitDepth()`, `pisteRange(p)` → `{low, high}`, `refreshPiste(p)`, `refreshPistes()`, `addPisteExtra(p, cm)`, `ensureBands()`.
  - `snowVersion` is a runtime counter.
  - The thaw event's protective grooming calls `addPisteExtra`.
- **Event** `snow:changed {version, bands}` is emitted after every night, on load and on a new season (`bands: true`). It is also emitted when only a piste's layer changed (`bands: false`).
  - Terrain and trees recolour only on `bands !== false`.
  - Pistes re-tint by a signature that includes `snowVersion` and the overlay.
- **Visuals**
  - Thresholds: `snow.SNOW_FULL_CM` 50 and `SNOW_BARE_CM` 8.
  - Terrain (`_snowCover`):
    - Fully white at ≥ 86 cm.
    - Otherwise the effective depth = depth − 12 × sunny facing − 10 × steepness + 14 × simplex noise. It is smoothstepped over 8..50 cm, giving patches and a visible snowline.
    - Bare ground: meadow `#a4ad78` / straw `#c4b58a` by low-frequency noise, earth `#a68b6d` / `#8a7360` on steep slopes, and the plaza goes to `#cbbfae`.
  - Neige overlay (`terrain.snowOverlayColor`): red < 15 → yellow 35 → green 60 → blue 100.
  - Piste ribbons are painted per row from the depth at that row's altitude:
    - Machine snow tints toward `#e4eefb` where the natural snow is thin.
    - Below 35 cm: slush/earth patches. Below 15 cm: mud `#9c8670`.
    - Closed pistes stay greyed.
  - Tree instances lerp from a green tint (0.8, 0.93, 0.8) to white over 18..45 cm, with ±10 cm jitter per tree.
  - Cost: a full terrain recolour is about 25–35 ms (Node, about 117k vertices). It runs once per night, on load and on overlay change, never per frame.

## Amendment: bigger multi-face maps
- **Sizes** (`src/config/maps.js`; budget (size/cell)² ≤ ~130k vertices, `generateHeights` + trees ~0.2–0.3 s in Node):

  | map | size | cell | vertices | relief | villages (`homes`) |
  |---|---|---|---|---|---|
  | petitbois | 1500 | 4.4 | 117k | ~265 m | (750,1340) |
  | valmeleze | 2100 | 6.0 | 123k | ~545 m | (820,1950) Val Mélèze, (1800,1820) Les Chalets d'Or |
  | aiguille | 2900 | 8.5 | 117k | ~940 m | (900,2650) La Chapelle, (2160,2450) Les Granges, (1050,270) L'Envers |
  | troishameaux | 2900 | 8.5 | 117k | ~800 m | unchanged design, scaled (Saint-Ours, Le Villard, Les Arolles) |

  Tree counts are kept by `treeSpacing` / `forestCover` (7k–14.5k). Economy per map (`startMoney`, `market`, `refLen`, `rewardScale`, `missionVisitors`, `stars`) rescaled; `tools/balance-sim.mjs` PLANS/LEN/CAPS follow, and the sim throws if a planned lift length exceeds `LIFTS[type].maxLen`.
- **Heightgen**: designs are authored in their own `size`; `compile(design, scale, vz)` scales horizontally by `map.size / design.size` and vertically by `map.terrain.vscale ?? scale` (profiles' slopes are scaled by `vz/scale`; rock heights by `vz`). `designHill` / `designValley` / `designMassif` were redrawn for several skiable faces (back bowl, second valley, three faces + north glacier); `designHameaux` is only scaled (`vscale` 1.4). Descending ("outer") valley profiles go only on the outer side via `alt`, otherwise smooth-min lets them undercut neighbouring valleys. Dev-only export `_macroOf(map)` returns the raw macro height function (no warp/detail/calibration).
- **Real-terrain maps** ("Vallée inconnue" `procedural: true, dem: 'zones'`, terrainVersion 9; "Stations réelles" `dem: 'resorts'`, terrainVersion 5): the relief is a **9.6 km** window of the Alps (two resorts in the Pyrenees) from **Copernicus DEM GLO-30**, played as a **2/3 scale model** in a 6.4 km map (16 m DEM cells = 24 m real, mesh `meshDetail` x finer; a 3/4 trial was reverted; the hand-made maps display the same 3/2 `displayScale`, `MODEL_DISPLAY` in maps.js; horizontal AND vertical, so slopes / piste classes / balance are unchanged; `procgen.modelScale(map)` = map.size / DEM_GRID.size). Offline: `node tools/dem/build.mjs <raw tile dir> [--sheets dir] [--cache file]` (raw 1" COG tiles, never committed; `tools/dem/tiff.mjs` reads them) scans the tiles every 2 km (relief scored in game metres), scores crops for playability (relief 900–1900 m, piste-class shares, a low edge where the valley leaves the map with ≤ ~10 % low ground, ≥ 2 gentle base sites at different altitudes, few lakes / towns / cliffs / ice; alpine altitude band), keeps ~50 zones ≥ 6.5 km apart spread over tiles and altitude bands, cleans the DSM (forest / town bumps: opening + closing + light gaussian below ~2300 m on ground that is not steep at the large scale) and writes `public/terrain/<id>.bin` ("PKT2": 16-byte header + gzip of the planar-prediction residuals of 401² dm above the window minimum, 24 m spacing, ~110 KB; the browser inflates with `DecompressionStream`) + the generated index `src/config/demZones.js` (`DEM_ZONES`, `DEM_RESORTS` with real min / max altitude, lat / lon, region, resort village). `node tools/dem/sheet.mjs <dir>` renders the placed maps (contact sheets). Runtime: `world/dem.js` fetches ONE asset per game (`preloadDem`, awaited by `main.js` before `createGame`; tools use `tools/dem/node.mjs` to read from disk) and scales it by the model scale (no resampling: 401² → 16 m game cells) in one of 8 orientations. `procgen.demSource(map, {seed, site})`: seed → hash → zone + orientation; site → resort (north up). `procgen.place()` on the real heights: rock mask (slope > ~37°), glacier mask (`glaciers.js`, accumulation above ELA 2950 m real, gentle + hollow, tongues), valley road (least-cost field from the lowest border vertex; through valley to another edge if the path stays on a valley floor, else a dead end at the valley head: `proc.deadEnd`, cars turn around there; resorts: the REAL valley + access roads of `src/config/resortRoads.js` when built — `node tools/dem/roads.mjs <overpass.json...>` from an OpenStreetMap extract, ODbL — `proc.osm`, the access path in `proc.access.path`), base sites scored as before (lakes avoided), start base LOW in the domain (near the road, at the bottom of the big slopes, above ~1250 m real when possible; resorts: the real main base, nearest workable site within 450 m), 1–2 more bases, gentle local grading, priority-flood fill, rock props on steep faces. `resolveMap(map, {seed, site})` adds `altBase` (real altitude of y = 0), `displayScale` (1.5 real m per game m) / `modelScale`, `climate` (`{datum, k, ref}`, see below), `startYaw` (camera looks uphill), `snowDatum`, `treeline`, `proc`, `demSrc` / `demInfo`. Determinism: integer asset + exact IEEE ops only (`detmath.js`); same seed => same heights hash. ~0.5–1.5 s placement in Node.
- **Land** (`sim/zones.js` ZoneSystem + pure rules `sim/zoneRules.js`, maps with a `zones` block = the real-terrain maps, not in sandbox): `state.zones = {grid, owned[], released?}` (unchanged since the first zones; the start tiles are always owned). No purchase tool: the constructions buy the tiles they touch. `landForPolyline(poly, n, hw, segBad)` (pistes, marks the locked segments red), `landForSegment(a, b, hw)` (lifts, corridor `LIFT_TREE_CORRIDOR`), `landForRect` (buildings) → `quote {tiles, cost, locked}` (`locked.text` = "Glacier — il faut 4 ★", from `tileSector`: rings `starGate` + glacier tiles ≥ `glacierShare` → `glacierStars`). Previews carry `res.land` / `res.landCost` (cost apart: the tools show the total and a "dont terrain" line); a locked tile invalidates the preview. Paying: `reserve(quote, otherCost)` (refused with a toast when locked or when land + construction is not affordable; pays the land, marks the tiles) → construction → `settle(receipt, ok)` (failure: refund + tiles back; success: the land joins the construction's undo entry, whose undo `release()`s the tiles no other construction uses and refunds their price). `pistes.create / update` and `buildings.create` (not investors: they bring their own land) do it inside; lifts (`lifts.js` untouched) go through `zones.withLand(quote, cost, build)` from the lift tool, a multiplayer local action (`net/sync.js`; deltas merge `owned` by union minus the sender's `released`). Price `tilePrice(Z, vert, snow)` = basePrice × interest(skiable drop) × snow factor, never the land already owned. Terrain tint hook: locked tiles dimmed (refreshed on `stars:changed`), other unowned tiles barely muted; `entities/zoneOverlay.js` draws the owned-land outline (tile grid: dev panel only). Decorations stay on owned land (`decoLand`).
- **Displayed units** (`world/altitude.js`, single source): `realAlt(y) = altBase + y × displayScale`, `dispLen(m) = m × displayScale` (`dispM` rounded); `altBase = map.altBase ?? WEATHER.VILLAGE_ALTITUDE`, `displayScale = map.displayScale ?? 1` set once per game by game.js (`setDisplay(map)`); `fmtAlt` / `fmtAltRange` / `fmtMeters` / `fmtKm` (kit.js), the contour overlay (uniforms `altUniform` + `altScaleUniform`: lines every 25 / 100 m real), cursor chip, lift / piste tooltips and limits, domain stats, missions, zone / building tooltips and the dev overlays read it. Display only: simulation, objectives and balance stay in game metres. **Climate** (`sim/snow.js`): hand-made maps relative to `snowDatum` (start village − 15 m); real-terrain maps `setSnowClimate(map)` with `map.climate = {altBase, scale, ref: start village y, offset: Pyrenees -120 m}`: an Alpine climate on the real altitude with its own calibration `WEATHER.REAL` (day-1 depth 5 cm at 1000 m + 8.4 cm / 100 m, temperature given at 1500 m with its own season curve, lapse -0.6 °C / 100 m, orographic snowfall above 1500 m), same weather chain / melt rules, stronger exposure in real metres (`REAL.ASPECT_NORTH_M` 150, `ASPECT_SOUTH_M` 130 + `ASPECT_SOUTH_SPRING_M` 120 towards the end of the season: `setAspectSeason(day)` from weather.js, in tenths of the season; `aspectVersion()` keys the cached snow altitudes of piste points and trees); `map.snowDatum` (game y of 1300 m real) only drives land prices; the treeline of the real-terrain maps comes from the real altitude (`treeTop`: ~2200 m Western Alps, 2300 m Valais, 2050 m Tyrol), so a start village at 2100 m has few trees; `map.treeAlt {dense, full, top}` (game y) drives the forest there instead of the relative treeline (TREE_GEN 4), `forestNoise` / `forestCores` shape km-wide masses; `trees._forestMask()` splats the standing firs on the vertex grid into `terrain.forest` (forest-floor tint, rebuilt on load and around every clearing); at most `MAX_DRAWN` (50k) firs are drawn at high quality (`_budget` scales the quality rank).
- **Secondary villages**: flattened at the lowest ground of their disk (same `VILLAGE_FLAT`/`VILLAGE_BLEND`), rock-cleared by `ROCK_HOME_CLEAR`; each one has a T-bar line within 700 m / 220 m reaching useful terrain; the summits of the big maps need 2–3 chained lifts.
- **Terrain version / saves**: each map has `terrainVersion` (all bumped to 2); `createState` stores `state.terrainVersion`. `save.js`: `isOutdatedState(state)` (missing version = 1); `loadGame` returns null for an outdated slot, `listSlots()` entries carry `outdated`, `latestSlot()` skips them, `importFromFile` throws `Error('outdated')`. The menu shows such slots as `panel.slot.outdated` (« Ancienne version de la carte », hint `panel.slot.outdatedHint`), disabled in load mode (they can still be overwritten in save mode); import errors show `panel.import.outdated`. Bump `terrainVersion` whenever a map's relief or homes change.
- **Rendering**: camera far plane = `max(7000, size·3)` (game.js); shadow frustum half-size cap = `260 · clamp(size/REF_SIZE, 1, 3)` (scenery.js). Camera max distance / pan speed and fog already scale with size.
- **Previews**: `node tools/terrain-preview.mjs [mapId] [--north]`; `--north` adds `<id>-3d-north.png` (oblique view from the north) to check the back faces.

## Amendment: lift model (choice, queues, return home — `docs/LIFT_MODEL.md`)
- **Graph (`sim/graph.js`)**, recomputed in `_computeDynamic` (network / open / wind / day start / 16:30), `graph.version` bumps each time:
  - `liftValue(liftId)` → `null | {vSki[4], tDown[4], nVar[4], trap[4], unlock[4], unlockLen, unlockShare, returnFor (village bitmask), strand, baseBottom, baseTop, alts:[liftId], basesAhead:Uint32Array(4), role:'access'|'return'|'link'|'beginner'|'loop', roleTarget:sectorId|null, returnHome, isCarpet, vW, anyMask}` (also `edge.val`). Uses lifts that *run* today (ignores the 16:30 stop). `liftFitness` stays as a facade (−2 when `trap[L]`).
  - `sectors = [{id, name, homeIdx, x, z, …}]` (base areas: lift bottoms + villages within 2 walk links / 160 m; `homeIdx ≥ 0` = contains that village); `sectorOf(node)`, `sectorName(id)` (village name, `map.areas` place name `map.<id>.area.<n>`, else `map.area.sector`), `homeName(h)`, `homeIdxOfNode(n)`, `homeIndexOf(node)`.
  - Per node × level: `vDownAt(n, L)`, `exitAt(n, L)` (a compatible way down to an operating base exists).
  - Routes: `routeHome(h, L?, node?)` — live table to village h (lift cost = ride + `waitEma`), level-aware (pistes compatible with L) when such a way exists from `node`, else any level; `homeRouteUsesLift(h, node, L?)`; `homeBottleneck(h, node, getWait)` (lift with the largest wait on the way back, every running lift counted). `refreshLiftCosts(getWait)` re-runs the route tables in place (no `version` bump); called by `lifts.tick` every `QUEUE.ROUTE_REFRESH` s-sim.
  - Perf (synthetic 1023 nodes / 7150 edges / 60 lifts, Node): `_computeLiftValues` ≈ 8.4 ms, `_computeDynamic` ≈ 10.7 ms, `refreshLiftCosts` ≈ 1.7 ms.
- **Lifts (`entities/lifts.js`)**: runtime (not saved, reset on `day:start`): `waitEma` (τ `QUEUE.EMA_TAU`), `hourWait` Float32Array(9) average wait per clock hour (index 0 = 8:00 … 8 = 16:00) + `hourN`, `ridesByLevel` Int32Array(4), `balks`, `switches`, `abandons`, `peakQueue`, `missedReturns`. API: `remainingWait(liftId, skier)`, `noteBalk/noteSwitch/noteAbandon/noteMissedReturn(liftId)`, `comfortCapacity()`. Saturation warning uses `QUEUE.SAT_WAIT/SAT_TIME`; critical lifts (`unlockShare ≥ CHOICE.ACCESS_SHARE` or role `return`) use `lift.saturatedCritical` ({name}, {sector} = village name for a return lift).
- **Day stats**: `state.stats.today.lift = {waitSum, rides, presenceSum, balks, missedReturns, missedBy:{liftId:n}, missedVillage:{homeIdx:n}}`, created lazily by `dayLiftStats(state)` (core/state.js; default added by save migration). Night report gains `wait` (s-sim per boarding), `queueShare` (0..1), `balks`, `missedReturns`, `rides`, `prevWait`; history entries gain optional `wait`, `queueShare`, `missedReturns`. No `STATE_VERSION` / `terrainVersion` bump.
- **Skiers (`sim/skiers.js`)**: per-agent `home, explore, conf, visited, favLift, abandons, banLift/banUntil, balkN, returning, missed, recentPistes, patience, perceived…` (rng draws appended at spawn: `explore`, then `conf` for beginners). Complaint key `missedReturn:<liftId>`. New thoughts: `wentElsewhere {name, alt}`, `switchedQueue {alt}`, `newSector {sector}`, `lapping {name}`, `trapTop`, `homeRush {village}`, `missedReturn {village}`, `fastQueue {name}`, `carpetPractice`. `skiers.flow` = per-day telemetry counters.
- **Telemetry**: `__peakside.liftReport()` / `__peakside.flowReport()` (`sim/liftReport.js`, attached in game.js): console tables, return the rows.
- **Constants**: `QUEUE`, `CHOICE` (+ `CHOICE.PLAN_NO_WAY_BACK`) and `waitMinutes(s)` in balance.js.


## Amendment: riding down, base buildings, travel time scale
- **Riding down** (`LIFTS[type].download`: gondola + chair2/4/6, never carpet / T-bar): graph edge kind `'down'` (top → bottom, `liftId`; `up.down` / `down.up` link the pair), `graph.downEdgeOf(liftId)`. Cost = (ride + `downEma`) × `QUEUE.DOWN_COST_K` + `QUEUE.DOWN_PENALTY`, so an open suitable piste always wins. Used only by the ways home (`routeHome`, level tables, `_routesHomeDay`, `homeBottleneck`), never by food / rental / school routes, never counted as a lap (no vSki). Runs until the end of the day; a way home that only rides down is planned against last ride + `QUEUE.DOWN_GRACE_MIN`. `graph.homeRoute(h, node, L, out)` → `{time (real s-sim), lift, up}`. Lifts: `downQueue`, `ridersDown`, `ridesDown`, `downEma`, `enqueueDown/dequeueDown/downloadAllowed/downQueueSpot/downExitSpot`, `positionAt(…, down)`; skiers: `onBoardDown`. Day stat `lift.downloads`; `liftReport` columns `ridesDown` / `downWait`, `flowReport.downloads`.
- **Base buildings**: any building whose `BUILDINGS[type].base` is true (e.g. `parking`) is a home node like a village (`isBaseBuilding(b)` in graph.js): arrivals weighted like villages × `def.arrivals`, ways home end there, own base area, lifts from it can be role `access` (`unlockShareHome ≥ CHOICE.ACCESS_SHARE_HOME`). Villages keep the first home indices.
- **Travel time scale** (`TRAVEL` in balance.js, default 2/2/2 since the lap measurements: ~2 laps per visitor, matching `DEMAND.ESTIMATED_RIDES_PER_VISITOR`; 1/1/1 = the original speeds): `LIFT_SPEED_SCALE` × cable speed (`rt.speed`, `rt.rideTime = length / rt.speed`; boarding interval kept ≈ `LIFTS[type].interval`, so the hourly capacity is unchanged and the carriers are spaced further apart; `rt.rideBase` = unscaled ride, used for line patience), `SKI_SPEED_SCALE` × `PISTE.SKI_SPEED` (skier step + piste edge costs + lift values' descent times), `WALK_SPEED_SCALE` × walk speeds (skier step + walk edge costs). Graph edges keep `t0` (time at scale 1) and `cost = t0 / scale`.
  - **Runtime change**: `game.setTravelScale({lift, ski, walk})` (omitted keys unchanged, clamped 0.25–8) → `lifts.applyTravelScale()` (re-times riders in place, keeps the carrier phase) → `graph.applyTravelScale()` (edge costs, base areas, route tables, lift values in place: no graph rebuild, node / edge indices stay valid) → event `'travel:changed' {lift, ski, walk}`. `game.travelScale()` reads the values. Not saved (module state; a new game keeps the current values). `flowReport().travel` shows them.
  - **balance-sim**: `--travel l,s,w` (or `--set TRAVEL.X=v`) scales `DEMAND.ESTIMATED_RIDES_PER_VISITOR` by the lap-time ratio of the built lifts vs the scales written in balance.js (identity without the flag).

## Amendment: ski patrol (injuries, patrol posts, main patrol station)
- **Config** (`balance.js`): `PATROL` (injury rate and risk factors, patroller speeds, first aid / handover times, waits, moods, safety nets, `CENTER_FROM_STARS`, `COVER_BANDS_MIN`); `BUILDINGS.patrolPost {patrollers}`, `BUILDINGS.patrolCenter {patrollers, careBeds, healMin}` (a base for its own patrollers too); the welcome center (`home`) also has `careBeds` / `healMin` (slow fallback). `careBeds` is NOT `beds` (lodging).
- **Unlock**: `PATROL.UNLOCK_STARS` (2★: patrol posts have `stars: 2`; the main patrol station has `stars: 3`, the welcome center heals until then); `skiers.patrolUnlocked()` (stars ≥ it, or sandbox). Before that `pisteRisk` stays empty, so nobody gets injured (the dev panel's "Injure a skier" still works); the piste safety line / nets switch and the station panel's patrol section are hidden. The three patrol missions come right after `stars2`.
- **Injuries (`sim/skiers.js`)**: while skiing, chance per s-sim = `INJURY_RATE × injuryMul (dev) × pisteRisk(id)` × mismatch (`FIT < 0`) × fatigue. `pisteRisk` (snow quality, grooming, `p.safetyNets`, storm, crowding) is cached per piste every 2 s-sim. New states `ST_INJURED` (lying on the piste, `skiers.injured[]`; marked by a red-cross problem icon in `entities/problemIcons.js` while `rescuer < 0` (removed once a patroller is assigned); limping skiers get the cross too, clicking selects the skier), `ST_CARRIED` (hidden, drawn by the patrol), `ST_LIMPING` (walks to the nearest village, then leaves), `ST_CARE` (hidden, timer = `healMin` game minutes); `SKIER_STATE` export. Per agent: `injPiste, injS, injT, rescuer, reach (0/1/-1 set by the patrol), careBid`. API for the patrol: `injure(a)`, `assignRescuer(a, pid)`, `pickUp(a)`, `deliver(a, bid, healMin)`, `limpDown(a)`, `pisteRisk(id)`, `colorOf(a)`. Injured skiers limp down after `MAX_WAIT` (or `UNREACHABLE_WAIT` when `reach < 0` / no patrol); skiers within `BYSTANDER_R` of a casualty waiting more than `SLOW_WAIT` (or limping) complain once a day: `noPatrol:<pisteId>`; the casualty: `injuryWait:<pisteId>`; compliment `patrolFast`. `_onClosing`: unassigned casualties limp down. End of the day: at `TIME.DAY_END_MIN` the clock (`core/clock.js`) emits `day:end` only when `skiers.nightReady()`: no helicopter out and every active skier home, in care or evacuated (`_duskSweep` every 0.5 s-sim from `PATROL.HELI_FROM_MIN` (17:00) on; at most `PATROL.DUSK_MAX_WAIT` s-sim past 18:00 for the ones still on their way). The sweep hands the stuck ones (`ST_LIMPING`, `ST_INJURED` with `rescuer < 0`, lost `ST_STUCK` mode 4 with `rescuer < 0`) to the helicopter (`_callHeli`): state `ST_HELI` (lying, `a.heliUp` once the winch starts), mood `MOOD_LIMPED`, thought `heliRescue`, complaint `injuryWait:<pisteId>`, event `patrol:heli {id, pisteId, x, z}`; `heliAboard(a)` hides him, `heliGone(a)` despawns him (valley hospital).
- **HelicopterSystem (`sim/helicopter.js`) — `game.helicopter`**, updated after the patrol. One helicopter (`flight`, or null). `call(a, pisteName)` is free (no money, no reputation: the evacuation is spectacle; the pressure is the skiers' thoughts / complaints; the expense category `heli` only survives in old saves), toast + sfx `heli`, and adds him to the round (`queue`; a helicopter already leaving turns back); the flight spawns on the valley side (towards `graph.nearestHome`, map border + 120 m, at most `HELI_SPAWN_MAX`) and runs `IN` (cruise `HELI_CRUISE` above the ground, `HELI_SPEED`) → `DOWN` (hover `HELI_HOVER`, `HELI_CLIMB`) → `WINCH` (`HELI_WINCH` s, raises `a.y`, cable mesh) → `UP` → next stop (`IN`) or `OUT` (back to its spawn point); winched skiers (`aboard`) get `heliGone` when it leaves the map. A casualty gone meanwhile is skipped. `busy()`: part of `skiers.nightReady()`. `etaOf(id)` (s-sim until winched, following the round order; casualty list). Meshes from `buildHeliGeometry()` (meshes.js, scaled by `PATROL.HELI_SCALE`; the winch cable is outside the scaled model, rotor spun by simDt). Sound: `position()` feeds `AudioSystem._rotor` (audio.js), which drives the `Sfx.setRotor(level, near)` loop on the sfx channel (faint anywhere while the helicopter is out, loud within `ROTOR_RANGE` of the camera, silent when paused); the one-shot sfx `heli` plays when a skier is added to the round. Runtime only, cleared by `rebuildFromState`.
- **PatrolSystem (`sim/patrol.js`) — `game.patrol`**, updated after the skiers. Patrol network = graph piste edges both ways (down `SPEED_DOWN`, up `SPEED_UP`) + walk edges + patrol-only snowmobile links between any two live nodes closer than `PATROL.LINK_R` (120 m; `SPEED_FLAT`) + open lifts (graph `lift` / `down` edges with `served`, time = `LIFT_BOARD` + ride, no queue; legs `{lift, down}` placed with `lifts.positionAt`, seated on chairs / gondolas, standing on ground lifts). Care searches (`c.rev`, `_dijkstra(..., noLift)`) skip lift arcs: a casualty on a sled is never taken on a lift; `_retrace` of a path with a lift re-plans back to the post; rebuilt on `network:rebuilt` / `buildings:changed` (lazy `_sync`). Each open building with `patrollers` (posts AND the main station) is a post: forward + reverse Dijkstra; each care building: reverse Dijkstra. Dispatch every 0.5 s-sim, oldest casualty first, nearest free patroller. Patroller states `idle → toCasualty → firstAid → towing → handOver → back`; legs = piste arcs (`pid, sa → sb`, `up` when sb < sa) or straight walks; on `up` legs the patroller rides a snowmobile (seated body + `patrol-snowmobiles` InstancedMesh, sled further back), skis otherwise; re-planned from the nearest node after a network change; patrollers of a closed / demolished post finish their mission then vanish. Care choice (only buildings with `careBeds`: welcome center, main station): main station with a free bed < welcome center with a free bed < any (queue); a towing path always ends with a walk to the care building's door, and if that building closes on the way the patroller tows to another one (limp down only when none is left). Runtime only; reset on `day:start` / `day:end`. Queries: `buildingInfo(bid)` → `{post, care}` (either can be null), `summary()`, `responseTime(pisteId, s)` (s-sim, Infinity = unreachable), `coverVersion`. Callbacks from skiers: `onHealed(a, bid)`, `onCasualtyGone(a)`. Events: `patrol:injury {id, pisteId, x, z}`, `patrol:limp`, `patrol:dispatch {patrollerId, skierId, eta}`, `patrol:changed`; sfx `whistle`.
- **Day stats**: `state.stats.today.patrol = {injuries, rescued, respSum, limped, healed, heli, byPiste, slowByPiste}` (lazy, `dayPatrolStats(state)` in core/state.js); night report `patrol {injuries, rescued, limped, healed, resp, heli}`; history entries gain `injuries, limped, healed, heli` (`noLimp5` also breaks on `heli > 0`); expense category `heli`; `state.stats.patrolHealed` = all-time healed.
- **Prevention**: piste flag `safetyNets` (+ `safetyNetsPaid`) through `pistes.update(id, {safetyNets})`: install `NETS_COST_PER_M × length` once, upkeep `NETS_UPKEEP_PER_M × length` per night booked under `grooming`; injury risk × `NETS_FACTOR`; orange net panels (`pistes.nets` InstancedMesh) along the steep parts. Piste info panel: safety level + cause, injuries today.
- **Coverage overlay**: terrain overlay mode `'patrol'` (light ground); `pistes._paint` colours snow columns by `waitMinutes(patrol.responseTime)` (`patrolCoverColor`), signature includes `patrol.coverVersion`. Toolbar button + legend.
- **Objectives**: missions `patrolPost`, `healed20`, `noLimp5` (ids saved, never rename). `computeStars(metrics)` takes optional `patrolCenter` / `centerFromStars`: from `PATROL.CENTER_FROM_STARS` (4★, must stay above the station's own unlock) an open, linked main patrol station is required (earned stars are kept); `starGauges()` adds a `patrol` gauge. Advice: `patrolNone`, `patrolFar`, `patrolNoCenter`, `heliRescue`.
- **Patrollers in the UI**: `patrol.pick(raycaster)` (in `tools.pick` as kind `'patroller'`) and `patrol.patrollerInfo(id)` → `{name, post, task, casualtyId, care, piste, etaS, missions, ride}`; info panel `patrollerView` (task text `patrol.task.<task>`). `skiers.casualties()` feeds the live injured list of the station panel (click → `cameraCtl.focus` + select the skier).
- **Markers & feed**: problem icons `hurt` (injured with `rescuer < 0`, limping), `careFull` (care building with every bed taken and a queue). Feed lines `feed.injured / limpedDown / noPatrol / rescued / patrolFast` (thought params carry the piste `name`, and `min` for rescues; `rescued` / `patrolFast` are in `FEED_POSITIVE`: written as facts, not quotes). `_setUnreachable(a)` emits `patrol:unreachable` and sfx `alarm` (at most every 8 s).
- **Staffing**: `b.patrollers` (saved, 1..`PATROL.STAFF_MAX`, set with `buildings.update(id, {patrollers})`), read through `staffOf(b)`; `buildingUpkeep(b)` (balance.js) = `def.upkeep ± UPKEEP_PER_PATROLLER` per patroller vs the default team: used by the economy, the finance estimate and the info panel. Fewer patrollers: idle ones leave first, busy ones finish their mission.
- **Lift-top bases**: a post / main station within `PATROL.LIFT_TOP_R` of a lift top station (`liftTopNear(game, x, z)`, exported by sim/patrol.js, also used by the build tooltip) gets `post.k = LIFT_TOP_SPEED`: its patrollers move `k` times faster (`p.k` in `_move`), and dispatch / coverage divide its times by `k`. `buildingInfo().post.liftTop`.
- **Rescue celebration**: at a handover (and when a lost skier is back) `_celebrate`: `fx:text {x, y, z, text, kind: 'rescue'}` (ui/fx.js one-off label `.fx-rescue`), a small `lifts.celebrations.burst`, sfx `rescue`.
- **Lost skiers**: on `day:start` (patrol unlocked) `_planLost` rolls 0-2 times in `[LOST_FROM_MIN, LOST_TO_MIN]`; then `skiers.loseSkier()` moves a skiing skier 30-45 m off the side of his piste (`ST_STUCK`, `stuckMode 4`: waits with the "?", `lostT`; `injPiste / injS` = where he left the piste). `_dispatchLost` sends the nearest idle patroller (along that piste, then across the snow; skiers of `stuckMode 3`, walking back after a network problem, too: they stop and wait) → states `toLost` → `escort` (`skiers.escortPickUp`, new `ST_ESCORT`, hidden, drawn pillion on the snowmobile) → door of the nearest welcome center (`escortDone`: `MOOD_FOUND`, thought / compliment `foundByPatrol`, goes home). Nobody after `LOST_WAIT`: walks back alone (`stuckMode 3`, thought / complaint `lostAlone`). Problem icon `lost`; casualties list statuses `lost / lostComing / escort`; stats `today.patrol.lost / found`.


## Amendment: resort sign and resort name
- **Resort name** (`src/core/resort.js`): `resortName(state)` = `state.resortName` (optional, saved, ≤ `RESORT_NAME_MAX` chars) or `defaultResortName(state)`: `map.stations.site.<state.mapSite>` on the real-resorts map, else the map's `nameKey`, in the current language. `setResortName(game, name)` (empty or equal to the default = back to the default) emits `'resort:renamed' {name}`.
- **Resort sign** (`DECORATIONS.sign {stars: 5, sign: true}`, a decoration: mood bonus like the others, unlocked at 5★, listed in the star unlock popup): the resort name in red 3D block capitals on a metal plinth. `buildSignModel(name)` (meshes.js) draws the text with the game font on a canvas and merges the inked pixels into boxes (row runs stacked over identical rows); letters `SIGN_LETTER_H` tall, rows capped at `SIGN_MAX_W` (long names get smaller letters). The model depends on the name: `decorations.modelOf(type)` keeps one for the current name (rebuilt on `'resort:renamed'`, language change, load and when the web font is ready, `_refreshSign` swaps the instanced geometry); the build tool ghost uses it too. Placement checks both ends of the widest possible sign (`SIGN_MAX_FOOTPRINT`, so a rename never makes it overlap) against pistes, buildings, road and land; picking tests its oriented box. Decorations honour `stars` (preview reason `stars`). The info panel shows decorations only for the sign (`decorationView`: resort name field + demolish).

## Amendment: multiplayer coop (`src/net/`, details in `docs/MULTIPLAYER.md`)
- **Shape**: 2-4 players on one station, PeerJS (WebRTC) with the public PeerJS server for matchmaking, 6-letter room code. The host runs the simulation; every player's construction actions are optimistic and sent as state deltas. `game.net` (a `NetSync`, null in solo) is passed through `createGame(state, {net})` and installed before the update loop; `game.net.update(dt)` runs at the end of `game.update`; `game.net.isHost` / `isGuest` / `slot` / `session`.
- **Ids**: entity ids come from `allocId(state)` (core/state.js), never `state.nextId++`: slot 0 keeps `nextId`, slot k ≥ 1 uses `k·1e6 + state.idSlots[k]` (`setIdSlot(slot)`).
- **Entity systems** each expose `netAdd(rec)`, `netChange(rec)`, `netRemove(id)`: apply a remote record without cost, refund, checks or undo entry (pistes / lifts / buildings / decorations); `trees.removeIndices(list)`.
- **Guest guards** (`game.net?.isGuest`): simulation (no night, no demand computation: `net.demand`, no next day / season), clock (`setSpeed` / `togglePause` refused unless `net.applying`, no night transition), objectives (`check()` off; `remoteProgress(ids, starsBefore)` only toasts), daily events (`onDayStart` skipped), economy (`earn` / `_charge` only move money inside the player's own action, `_remoteOwned()`). `economy.setTicketPrice(p)` is the one way to change the ticket price (wrapped). `reportModal.netClose()` closes a guest's night report when the host moves on.
- **Saves**: slot `'mp'` (in `SLOTS`, autosave target while `game.net` exists); each player keeps the latest state locally.
- **Bundle**: only `net/index.js`, `net/profile.js` and `net/transport.js` (without PeerJS) are in the main chunk; `net/start.js` and PeerJS are dynamic imports.

## Amendment: finer mesh on real-terrain maps
- **`map.meshDetail`** (any integer; 4 on `procedural` and `resorts`): the game mesh is `meshDetail` x finer than the DEM samples. `map.cell` stays the DEM sample spacing (16 m), so the whole placement pipeline in `procgen.place()` (bases, road polylines, rock sites, glaciers, climate, cache key) is unchanged. `gridFor(map)` returns `n = round(size / cell) * (meshDetail || 1)` (1600, 4 m cells, 1601^2 vertices); `Terrain`, trees, overlays etc. read `terrain.n / cell` as before.
- **Render stride (phones)**: the `low` quality preset (default on touch screens / narrow windows) has `terrainStride: 2`: on grids of 800+ cells the DRAWN terrain mesh takes every 2nd heightmap vertex (8 m triangles, 1.28M instead of 5.1M on the real maps, ~90 MB of geometry instead of ~300 MB). `Terrain.rs` / `Terrain.m` (drawn quads per side); heights, `heightAt`, picking, slopes, placement, saves and multiplayer keep the full 4 m grid, only the triangles are coarser (median 7 cm off the true surface, p99 30 cm). Drawn vertices within one stride of a road are drawn no higher than that road (`_drawnH`), so cut banks don't cover the road between two coarse vertices.
- **Upsampling** (`generateProceduralHeights`): the cached coarse result is resampled BEFORE `buildRoads` (roads are carved at fine resolution): heights bicubic (Catmull-Rom, exact at the DEM samples), `rock` / `glacier` / `moraine` bilinear. A small deterministic micro-relief (hash of the vertex index, 0.04 x the fine cell size) is added to the new vertices only, scaled by the slope and faded to 0 within 60 m of every base area, so the facets read like the hand-made maps while villages and valley floors stay flat. `maxHeight` is computed after.
- **Saves** are unaffected (same seed / `terrainVersion`, same placement). `TREE_GEN` is 5: slopes changed, so old saves rebuild their tree clearings from their pistes / lifts / buildings.

## Amendment: landform-driven forest (`world/forest.js`) and tree levels of detail (TREE_GEN 7)
- **`world/forest.js`** (pure, Node-safe) holds the placement; `trees.js` keeps the meshes, levels of detail, removal, mask and snow tint. `forestFields(terrain, map)` computes on a ~16 m grid of the NATURAL ground: slope, southness (aspect), small / large ring TPI (hollows vs crests), D8 drainage (water accumulation, avalanche paths released on steep ground near / above the tree limit), low-frequency noises (tree-limit wander, meadows, clearings). Real-terrain maps: the tree limit is `treeAlt.top - 100 m real`, shifted by aspect (+110 m south, sunny steep), noise (±70 m) and relief (hollows lower, crests higher); closed forest up to ~250 m below it, thinning to it, scattered groups up to ~110 m above; gentle ground (valley floors, shelves, alpages) cleared by a meadow noise, sunny gentle slopes more open, avalanche couloirs and gullies cleared, steep rock bands and crests thinned, riparian strips along big streams, villages ringed by meadows. Hand-made maps keep their fbm masses / `forestCover` / `treeline`, plus crests, avalanche paths and slope clearings.
- **Density**: the real density of a forest, a jittered grid at `map.treeSpacing` (6.5 m on the real maps: a closed canopy at the 2/3 model scale; 5.6-7.2 m on the hand-made maps); a quantile-mapped simplex texture (45 m + 16 m) chooses which share of the ground holds trees (soft threshold in deep forest, crisp at the edges / tree limit: groups). Real maps hold ~25k-400k trees (Courchevel ~290k, Méribel ~240k, Tignes ~72k); past `TREE_CAP` (400k) the spacing widens for the whole map (Ax 3 Domaines: 430k -> 400k). Determinism: seeded noise + IEEE ops, rotation / quality rank hashed from the index; trees never stand on natural rock, roads or ice.
- **Natural heights**: `Terrain._generate` keeps `terrain.naturalHeights` (pre-flatten heights, only when `state.terrainEdits` is not empty) until `Trees.init` has placed the trees, so flattening under buildings never changes acceptance / indices of `state.removedTrees`.
- **Species / sizes** (`trees.variant`: `SPRUCE 0, FIR 1, PINE 2`): spruce / fir below, arolla pine in the upper forest and at the tree limit (larch left out: bare in winter, a leafless low-poly tree reads as a dead one), mountain pine dominant in the Pyrenees; scale ~1.1 x `treeScale` in the low forest down to ~0.6 at the tree limit (`treeScale` 1.4 on real maps: ~15 m game spruces).
- **Levels of detail** (`trees.js`): the trees shown at the quality setting (`rank < quality.treeDensity`) get a slot per kind, ordered by 256 m chunk (`slot`, `chunkStart`, chunk y range). FAR: one InstancedMesh per kind (`trees-far-<v>`) holding every slot, a 4-triangle open pyramid (crown outline and colours, no trunk), static matrices (T x Ry x S, written once; a removed tree gets a zero matrix, only the touched slot range is uploaded) and colours (snow tint, `_refreshColors` on `snow:changed`). NEAR: the detailed meshes (`trees-<v>`: tiered cones + trunk, ~20-26 triangles), refilled by `update()` (called by game.update after the camera) when the camera has moved `NEAR_MARGIN` (64 m) since the last fill or the trees changed: the chunks whose 3D box is within `NEAR_R + NEAR_MARGIN` (1200 + 64 m) of the camera, nearest first, copied as contiguous ranges of the far buffers, up to `NEAR_CAP` (60k / 40k / 24k instances at high / medium / low; the radius stops before the first chunk left out). Both vertex shaders (`lodShader`, `onBeforeCompile`, shared uniform `uLod` = camera xyz, R^2) run the same test on the instance origin: far collapses its instance when d <= R, near when d > R, so each tree is drawn exactly once (the margin guarantees the near buffers hold every tree within R until the next refill). Only the near level casts shadows (`customDepthMaterial` with the same test). `trees.lodStats()` (console: `__peakside.trees.lodStats()`): trees, far / near instances, near radius, triangles submitted, last refill time.
- **Forest floor**: `_forestMask` keeps a splat grid of the standing trees (~10 m, updated on removal), blurred twice (~30 m), as a share of a full forest's density: `sm(0.45, 0.85)`, so only near-closed stands tint the ground; `_recolorVertices` blends a light shaded-snow / forest-floor colour at 0.5 x the mask (the trees make the mass, no blotches).
- **Saves**: `TREE_GEN` 7: older saves rebuild their clearings from pistes / lifts / buildings (`_regenClearings`). Clearing costs are priced per area: `trees.costPerTree` = `PISTE.CLEAR_COST_PER_M2` (0.3 €) / trees per m² of closed forest on that map, and `countIn*` counts every standing tree whatever the quality preset shows (same price for every player and quality). `tools/balance-sim.mjs` models it as a forest share of the piste / lift corridor.

## Amendment: offline play / installable web app (`src/pwa/`)
- **Service worker** `src/pwa/sw.js` is NOT bundled: `tools/pwa-plugin.mjs` (Vite, build only) writes `dist/sw.js` from it with the build id and the precache list `[path, sha256 prefix]` of every file in the output folder (code, CSS, `.woff2` fonts, icons, manifest and all `terrain/*.bin`, ~9 MB; the old `.woff` fonts are skipped). One cache `peakside-precache`, keys `<scope><path>?__rev=<hash>`: an update downloads only the files whose hash changed; activate deletes keys no longer listed. Fetch: same-origin GETs of listed files come from the cache (network if missing), every navigation in scope gets the cached `index.html`; anything else (PeerJS server, WebRTC) goes to the network.
- **Updates**: the new worker waits (no automatic `skipWaiting`), so a running game never loses its lazy chunks (`net/start.js`, PeerJS, dev panel); it takes over on the next launch, or from the main menu's "Nouvelle version : mettre à jour" button (`applyUpdate()` posts `skipWaiting`, the page reloads on `controllerchange`). Open pages also check for a new version every hour.
- **Client** `src/pwa/pwa.js`: `initPwa()` (main.js; registers `./sw.js` in production builds only, so `npm run dev` has no worker), `pwaState()` `{offlineReady, updateReady, canInstall, online}`, `onPwaChange(fn)`, `promptInstall()` (Chromium `beforeinstallprompt`), `iosInstallHint()` (iPhone / iPad Safari: the menu explains Share → "Sur l'écran d'accueil"), `isStandalone()`. Installed apps ask for persistent storage (`navigator.storage.persist`) so saves and the cached game are not evicted.
- **Menu**: "Jouable hors ligne" / "Hors ligne" chip next to the language switch, update button on top, "Installer le jeu" when the browser offers it. Multiplayer screen offline: message `net.err.offline` and host / join buttons disabled; hosting errors while offline say so too.
- **Manifest** `public/manifest.webmanifest` (standalone, scope `./`, works under the GitHub Pages base path); icons `public/icons/*.png` rendered from the logo mark by `node tools/icons.mjs` (no dependency: small rasteriser + PNG encoder).

## Amendment: phones (compact layout, touch)
- **Compact layout** = `(max-width: 760px), (max-height: 500px)`, i.e. a phone in portrait or landscape: `ui/layout.js` (`COMPACT_MQ`, `isCompact()`, `onCompactChange()`) and the matching block at the end of `style.css`. Safe areas (`env(safe-area-inset-*)`) around the HUD, the toolbar and its sheets. `hud.js` publishes the (possibly wrapped) HUD height as `--hud-h` on the game overlay: the objective card, the skier feed and the toasts sit under it.
- **Toolbar**: on phones only the build tools stay in the bar (scrolling sideways with a fade hint when they do not fit) plus a "Plus / More" button; the overlays, undo, queue labels and the Station / Finances / Bank / Menu panels open from it as a sheet (`.tb-extra`, `display: contents` on wide screens so the desktop bar is unchanged). A dot on "More" while a map overlay is on. No `backdrop-filter` on the bar on phones: it would make it the containing block of its `position: fixed` sheets (drawer, "More").
- **Portrait**: HUD on two rows (week / season text hidden), objective card beside the folded skier feed (speech-bubble button), info panel / docks as bottom sheets. **Landscape**: one HUD row, toolbar centred at its own width, info panel and docks on the sides between the HUD and the bar, build drawer allowed over the HUD. Map legends drop their long description. The objective card folds to its title line while a build tool is active and reopens on "Select" (not saved); the skier feed starts folded on phones (the player's choice is kept).
- **Touch wording**: `t(key)` uses `<key>@touch` when it exists on a coarse pointer ("Touchez…" instead of "Cliquez…": lift / piste / mission hints).
- **Camera (touch)**: pinch zooms towards the fingers (`_zoomAt`, shared with the wheel), twist rotates, two fingers dragged up / down together tilt (gesture decided over its first ~14 px).

## Amendment: keyboard, mouse & trackpad (Google Earth navigation, Factorio-like actions)
- **Principle**: camera keys follow Google Earth, action keys follow Factorio where it is intuitive (else the usual city-builder habit). Movement keys are **physical** (`e.code`: WASD on QWERTY = ZQSD on AZERTY, digits work on AZERTY without Shift); mnemonic letters (R, N, U, P) use `e.key`. No key acts while typing in a field (`isTyping`) or while a modal / key layer is open (`modalCount() > 0`), except the modal's own Esc / Enter.
- **Camera** (`input/camera.js`, held keys eased in `update`): arrows / WASD pan; Shift+←/→ and Q/E rotate; Shift+↑/↓ tilt (↑ = towards the horizon); + / − / PageUp / PageDown (+ numpad, `Equal` / `Minus` positions) zoom smoothly at the screen centre. Discrete: **N** = north up (shortest turn), **U** = top-down on / off (back to the previous tilt), **R** = reset view (north + default tilt, position / zoom kept) — public `northUp()`, `toggleTopDown()`, `resetView()`, called by the ToolManager only when the active tool did not take the key (the build tool's R = rotate wins).
- **Mouse**: wheel zooms towards the cursor; Shift+wheel tilts, Alt+wheel rotates; right-drag or **Shift / Alt + left-drag** orbit (rotate + tilt); left / middle drag pans.
- **Trackpad** (`input/wheel.js`): `WheelClassifier` tells a trackpad from a wheel per gesture (events < 220 ms apart; momentum stays in the same mode): deltaMode ≠ 0 or |delta| ≥ 50 → wheel; both axes, a lone sideways delta without Shift, `wheelDelta` not a multiple of 120 (Windows precision touchpads) or `wheelDelta = −3·delta` (macOS) → trackpad; no `wheelDelta` (Firefox) → small / fractional = trackpad. Two-finger scroll **pans** (ground follows the fingers, max 160 px per event), pinch (`wheel` + ctrlKey; Safari `gesturestart/change/end`, ctrl-wheel ignored meanwhile) **zooms** towards the fingers (factor `exp(δ·0.012)`, Ctrl + mouse wheel keeps the wheel rate), Shift / Alt + two fingers orbit; Safari twist rotates past a 12° dead zone. Limits are `_zoomAt`'s. Settings "Molette / pavé tactile": Auto / Souris / Pavé tactile forces the kind (localStorage `peakside.wheel`). `WheelSteps` turns Shift+wheel into whole steps (mouse notch = 1; trackpad = 50–60 px per step) for step actions (piste width; the build tool's rotation should use it too).
- **Actions** (`input/tools.js` after the tool's `onKey`): Esc / right-click = cancel / leave the tool (unchanged); **Enter** = validate (piste: finish; lift: build to the candidate / hovered point, edit: apply; modals and the demolish popup: their single primary / danger button, `kit.js`); **P** = pipette (tool + type of the piste / lift / building / decoration under the mouse; piste → same width via `activate('piste', {width})`; locked or unbuildable types refused with a toast); **Delete / Backspace** = demolish the selection (select tool; the demolish confirmation `DemolishTool.request(p, x, y)`, a `kit.keyLayer`: Enter confirms, Esc cancels); **Ctrl+Z** = undo (`core/undo.js`); `[` `]` piste width, Backspace = last piste point, R / Shift+R building rotation (tools).
- **Toolbar / time**: digits **1–6** = toolbar tools in order (select, pistes, lifts drawer, buildings drawer, decor drawer, demolish; again = close the drawer; an active direct tool is kept), shown in the tooltips (`[n]`, fine pointers only). **Space** = pause / resume, **Shift+1…4** = pause / x1 / x2 / x4 (`ui/hud.js`; the plain digits went to the tools).
- **Help**: a folded "Commandes / Controls" list in the settings (`ui/controlsHelp.js`, physical keys labelled with `navigator.keyboard.getLayoutMap()` or the language's usual layout), FR / EN strings in `locales/*/input.js`.
- `kit.js` binds its key listener at import time so it runs before `ui.js` (an Esc opening the pause menu used to reach it afterwards and close the menu straight away).

## Amendment: reading the resort (display only, no sim change)
- `sim/demand.js` exports the pure `levelOffers(connected, map, balance)` (per-level `1 − exp(−L/ref)`, the same terms as `computeOffer`).
- `ui/demandView.js`: `levelNeeds(game)` (1 − offer per level), `levelGauge({big})` (the 4 coloured bars, HUD visitors chip and Visitors tab), `demandBreakdown(game)` (re-runs `computeDemand` with the morning's noise to split today's demand into factors, each `{id, mult, ratio, lever, bonus}`, plus `weakest` = the lowest-ratio lever under 0.9 and its sentence), `renownState(game)` (`sizeFactor` threshold), `fleetState(game)` (`liftFleetFactor` threshold).
- `ui/milestones.js` (`ui.milestones`): baseline at start / `game:loaded`, checks on `network:rebuilt` and `lifts:changed`; an upward crossing of the renown or fleet threshold → toast + `sfx('fanfare')`, once per session.
- Mood overlay: `terrain.setOverlay('mood')` (shader id 4 = paper lighten); `skiers.js` colours the instanced skiers with `MOOD_LUT` (from `MOOD_STOPS`) and scales them by `MOOD_SCALE` while `terrain.overlay === 'mood'`. Legend in `toolbar.js` (`_refreshMood`, 1 s).
- `kit.js`: `feedbackPlace(game, {key|name})` → `{kind, id}` of the lift / piste / building behind a complaint or advice, `showPlace(game, place)` → `cameraCtl.focus` + select. The night card's `card.stay` (set by "Show me") stops its countdown; `.night-card.aside` moves it out of the info panel's way.
- Strings: `locales/{fr,en}/insight.js`. `style.css`: `.kv[hidden], .kv-group[hidden], .prow[hidden] { display: none }` (the kit's `display: flex` used to beat `[hidden]`).

## Amendment: shareable piste map (`ui/pisteMap*.js`)
- `ui/pisteMapPano.js` (default, an illustrated panorama): a small scene built for the poster only and rendered once at poster size with the game's renderer (its canvas is resized for that frame, shadows off, then restored and `game.render()` called; the game's scene, camera and state are never touched): a smooth relief mesh from the heightmap (relief x1.3) with an "illustration" shader (white snow, painted hillshade in soft steps, blue-violet shade / warm light, rock, ice, a green tint under forests, faded out at the map edge), symbol trees (instanced cones at the game's tree positions), little houses (buildings + a cluster per village), a sky gradient. The map layer is drawn on top in 2D from projected points: piste ribbons, lift lines with station squares, names in rounded tags placed with an occupancy grid, summit altitudes, pictos, title, stats, legend, north arrow, paper grain and frame; what a ridge hides is found by a CPU ray march on the (exaggerated) heightmap. Auto viewpoint: from the valley (lowest quarter of stations / piste ends) towards the highest top station, like official maps, unless < 85 % of the pistes are seen from there; then the compass direction that shows the most.
- Insets (`pisteMapPano.js`): `survey()` (projection + ray march, no drawing) lists the pistes the main view leaves mostly hidden (> 25 % of their in-frame samples); `insetYaw()` picks the view that shows them (8 directions, near their own valley side, not the main side); the inset is framed on them (+ their villages), planned before drawing so the main view's names avoid its corner (the emptiest of 4, off the title, north arrow and footer); same `panel()` renderer at 0.78 scale and ~35 % of the poster width, sharing the relief mesh; at most 2 (a second one for pistes the first inset still hides). Title tag `pmap.face.*`; the window says `pmap.insetNote`.
- `ui/pisteMap.js`: the data (`collectPisteMap`), the shared drawing helpers (labels with an occupancy grid, lift styles, badges, header/footer) and the top-down plan ("Dessus": hillshade, contours, forest raster, chunked so the main thread never blocks more than ~15 ms).
- `ui/pisteMapModal.js` + `pisteMap.css`: the window (view switch, click-to-zoom and drag, PNG download, Web Share with a file / clipboard / download fallback). Read-only on the game; nothing is saved or synced.


## Amendment: power use (frame pacing, battery saver — `core/power.js`)
- **Frame pacing** (`main.js` loop + `FramePacer`): the loop no longer runs on every animation frame. `pacer.shouldRun(now, game)` skips frames on a deadline grid (so a 60 fps cap is 60 fps on 60 / 120 / 144 Hz displays alike): the frame-rate cap (setting 30 / 60 / Max, default **60**) while the clock runs or the player interacts (pointer, wheel, key in the last 2 s, or the camera moved last frame); **20 fps** paused with nothing moving; **8 fps** when a modal holds the clock; at most **30 fps** when the window is not focused. `game.update(dt)` still gets the real time since the last frame that ran (clamped to 0.1 s), so the sim speed is unchanged; the low rates only happen with `simDt = 0`. `game.frame` counts the frames that ran (`ui/fx.js` moves its money labels only on those). The hidden-tab pause is unchanged (no animation frames at all there). `tools/pacer-check.mjs` (node) checks the rates.
- **Shadow map on demand** (`Scenery._shadowPass`): `renderer.shadowMap.autoUpdate = false`; `needsUpdate` is set when the light frustum moved (target snapped to shadow texels, zoom), the camera moved > 0.5 m (tree levels of detail), the sun turned > 0.2°, moving casters are out (helicopter, road cars while the clock runs), the map was re-made (quality), or every 0.1 s (clock running) / 0.5 s (paused). The depth pass is ~1/4 of the triangles of a frame.
- **Pixel ratio**: the "high" preset caps it at 1.5 (was 2: a 2x Retina canvas is 78 % more pixels); `quality.applyPixelRatio(game)` applies `min(devicePixelRatio, preset, saver cap)`.
- **Battery saver** (setting Non / Auto / Oui, default Auto, localStorage `peakside.power` `{fps, saver}`): 30 fps cap, half idle rates, pixel ratio ≤ 1.25, no `backdrop-filter` (`html.power-saver`, `ui/power.css`, opaque panel background instead). Auto = on while `navigator.getBattery()` says the computer is not charging (Chromium only; Safari / Firefox: Auto stays off). `onPowerChange` re-applies the pixel ratio live.
- `tools/perfprobe.js` (browser console): `bench({frames})` = synchronous update + render steps with a GPU sync (works in a background tab), per-system CPU split, draw calls and triangles; `probe({seconds})` = live loop / render rates; `setup({dpr, state})` starts a bench game.
