// createGame(): builds the shared `game` context, instantiates every system in the documented
// order, calls init() / rebuildFromState(), and exposes the main-loop update.
import * as THREE from 'three';
import { getMap } from '../config/maps.js';
import { QUALITY_PRESETS, TRAVEL, setMapPace } from '../config/balance.js';
import { EventBus } from './events.js';
import { createRng } from './rng.js';
import { createState } from './state.js';
import { Clock } from './clock.js';

import { Terrain } from '../world/terrain.js';
import { Trees } from '../world/trees.js';
import { Scenery } from '../world/scenery.js';
import { CameraController } from '../input/camera.js';
import { ToolManager } from '../input/tools.js';
import { SelectTool } from '../input/tools/selectTool.js';
import { DemolishTool } from '../input/tools/demolishTool.js';
import { PisteTool } from '../input/tools/pisteTool.js';
import { LiftTool } from '../input/tools/liftTool.js';
import { BuildTool } from '../input/tools/buildTool.js';
import { resolveMap } from '../world/procgen.js';
import { ZoneSystem } from '../sim/zones.js';
import { ZoneOverlay } from '../entities/zoneOverlay.js';
import { RoadSystem } from '../entities/road.js';
import { RockSystem } from '../entities/rocks.js';

import { PisteSystem } from '../entities/pistes.js';
import { LiftSystem } from '../entities/lifts.js';
import { BuildingSystem } from '../entities/buildings.js';
import { DecorationSystem } from '../entities/decorations.js';
import { SnowGuns } from '../entities/snowGuns.js';
import { SnowFences } from '../entities/snowFences.js';
import { Graph } from '../sim/graph.js';
import { SkierSystem } from '../sim/skiers.js';
import { PatrolSystem } from '../sim/patrol.js';
import { HelicopterSystem } from '../sim/helicopter.js';
import { Simulation } from '../sim/simulation.js';
import { EconomySystem } from '../sim/economy.js';
import { WeatherSystem } from '../sim/weather.js';
import { ObjectivesSystem } from '../sim/objectives.js';
import { AudioSystem } from '../audio/audio.js';
import { UISystem } from '../ui/ui.js';
import { liftReport, flowReport } from '../sim/liftReport.js';
import { setSnowClimate } from '../sim/snow.js';
import { setDisplay } from '../world/altitude.js';

/**
 * @param {string|object} mapIdOrState  a map id (new game) or a saved GameState (load)
 * @param {{renderer: THREE.WebGLRenderer, quality?: 'low'|'medium'|'high', sandbox?: boolean, seed?: number, site?: string, uiRoot?: HTMLElement}} opts
 *   seed: "Uncharted Valley" seed of a new game; site: resort of a new "Real Resorts" game (src/world/procgen.js).
 *   headless: simulation only (Node playtests, tools/playtest): no renderer, UI, audio, input tools or camera; the
 *   per-frame work that only draws (scenery, trees, decor, smoke, cars, skier meshes...) is skipped. The gameplay
 *   systems and their update order are the same as in the real game. rngSeed: seed of the gameplay RNG (game.rng),
 *   default the map seed mixed with the clock.
 *   built: the state is a NEW game that starts with a network (a real ski area, src/world/domain.js applyDomain).
 *   Real-terrain maps: the terrain asset must be preloaded (procgen.preloadMapTerrain, see main.js).
 */
export function createGame(mapIdOrState, opts = {}) {
  const loaded = typeof mapIdOrState === 'object' && mapIdOrState !== null;
  const built = loaded && !!opts.built; // new game whose state comes with a network (src/world/domain.js)
  const state = loaded ? mapIdOrState : createState(mapIdOrState, { sandbox: !!opts.sandbox, seed: opts.seed, site: opts.site });
  const base = getMap(state.mapId);
  if (!base) throw new Error(`Unknown map "${state.mapId}"`);
  // real-terrain maps are resolved with the game's seed / resort (state.mapSeed / state.mapSite): zone, villages, road
  const map = resolveMap(base, { seed: state.mapSeed, site: state.mapSite, lakes: state.mapLakes });
  setMapPace(map.pace); // big maps: faster travel and lifts that board more (balance.js "Map pace"); resets the dev travel knob
  setSnowClimate(map);  // climate on the real altitude (real-terrain maps: map.climate); relative to the village elsewhere
  setDisplay(map);      // displayed units: real altitudes and real metres (x map.displayScale on the real-terrain maps)
  const qid = QUALITY_PRESETS[opts.quality] ? opts.quality : 'high';
  const quality = { id: qid, ...QUALITY_PRESETS[qid] };
  const headless = !!opts.headless;
  const renderer = opts.renderer || null;
  const dom = renderer ? renderer.domElement : { clientWidth: 1280, clientHeight: 720 };

  const scene = new THREE.Scene();
  // far plane: the whole map must stay visible at max zoom-out (camera distance up to 1.25 x size + the map diagonal)
  const camera = new THREE.PerspectiveCamera(45, (dom.clientWidth || 16) / (dom.clientHeight || 9), 2, Math.max(7000, map.size * 3));

  /** @type {any} */
  const game = {
    state, map, quality, renderer, scene, camera,
    events: new EventBus(),
    headless,
    rng: createRng(Number.isFinite(opts.rngSeed) ? opts.rngSeed : (map.seed * 2654435761) ^ (Date.now() & 0xfffff)),
    // multiplayer guest: the NetSync is known from the start (the systems check game.net.isGuest while they init);
    // a host gets it later through net.install(game) (src/net/sync.js)
    net: opts.net || null,
    uiRoot: headless ? null : opts.uiRoot || document.getElementById('ui'),
    time: 0, // real seconds since start (animations)
  };

  // ---- systems, in documented order
  game.clock = new Clock(game);
  game.terrain = new Terrain(game);
  game.zones = new ZoneSystem(game); // land ownership (maps with zones); installs the terrain tint hook
  game.trees = new Trees(game);
  game.road = map.proc ? new RoadSystem(game) : null; // real-terrain maps: road + cars (src/entities/road.js)
  game.rocks = map.rockSites ? new RockSystem(game) : null; // real-terrain maps: rock outcrop props (src/entities/rocks.js)
  game.scenery = new Scenery(game);
  game.cameraCtl = headless ? null : new CameraController(game);
  game.economy = new EconomySystem(game);
  game.weather = new WeatherSystem(game);
  game.objectives = new ObjectivesSystem(game);
  game.pistes = new PisteSystem(game);
  game.lifts = new LiftSystem(game);
  game.buildings = new BuildingSystem(game);
  game.decorations = new DecorationSystem(game);
  game.snowGuns = new SnowGuns(game);
  game.snowFences = new SnowFences(game);
  game.graph = new Graph(game);
  game.skiers = new SkierSystem(game);
  game.patrol = new PatrolSystem(game);
  game.helicopter = new HelicopterSystem(game);
  game.simulation = new Simulation(game);
  // presentation and input: not built headless (nothing in the simulation needs them)
  game.audio = headless ? null : new AudioSystem(game);
  game.ui = headless ? null : new UISystem(game);
  game.tools = headless ? null : new ToolManager(game);

  if (!headless) {
    game.tools.register('select', new SelectTool(game));
    game.tools.register('demolish', new DemolishTool(game));
    game.tools.register('piste', new PisteTool(game));
    game.tools.register('lift', new LiftTool(game));
    game.tools.register('building', new BuildTool(game, 'building'));
    game.tools.register('lodging', new BuildTool(game, 'lodging'));
    game.tools.register('decoration', new BuildTool(game, 'decoration'));
  }
  // land ownership outline (maps with zones in play); the land itself is bought by the constructions (src/sim/zones.js)
  if (game.zones.enabled && !headless) game.zoneOverlay = new ZoneOverlay(game);

  // init order matters: terrain first (everything samples it), then entities, sim, then input/UI
  const initOrder = [
    game.terrain, game.trees, game.cameraCtl, game.scenery, game.economy, game.weather, game.objectives,
    game.pistes, game.lifts, game.buildings, game.decorations, game.snowGuns, game.snowFences, game.graph, game.skiers, game.patrol, game.helicopter, game.simulation,
    game.audio, game.ui, game.tools,
  ];
  if (game.road) initOrder.splice(initOrder.indexOf(game.decorations) + 1, 0, game.road);
  if (game.rocks) initOrder.splice(initOrder.indexOf(game.decorations) + 1, 0, game.rocks);
  for (const s of initOrder) s?.init?.();
  game.zones.init();
  game.zoneOverlay?.init();
  if (loaded) {
    // terrain & trees already replay state in init()
    for (const s of [game.pistes, game.lifts, game.buildings, game.decorations, game.snowGuns, game.snowFences, game.economy, game.weather,
      game.objectives, game.graph, game.skiers, game.patrol, game.helicopter, game.simulation, game.scenery, game.ui, game.road, game.rocks]) s?.rebuildFromState?.();
  }
  if (built) {
    for (const l of state.lifts) if (!l.name) game.lifts.update(l.id, { name: game.lifts._genName(l.type) });
    for (const p of state.pistes) {
      if (!p.name) game.pistes.update(p.id, { name: game.pistes._genName() });
      game.pistes._refreshSnow(p); // the real snow at its altitude, as for a piste just drawn
    }
    game.trees._regenClearings(); // cuts the forest along the pistes, the lift lines and around the buildings
    game.objectives.skipDone();
  }

  if (opts.net) opts.net.install(game);

  // ---- per-frame update. Entity systems expose tick() because update(id, patch) is their edit API.
  /**
   * @param {number} dt real seconds, already clamped to 0.1
   */
  game.update = (dt) => {
    game.time += dt;
    const clock = game.clock;
    clock.update(dt);
    const simDt = clock.paused ? 0 : dt * clock.speed;
    game.weather.update?.(dt, simDt);
    game.economy.update?.(dt, simDt);
    game.objectives.update?.(dt, simDt);
    game.graph.update?.(dt, simDt);
    game.simulation.update?.(dt, simDt);
    game.lifts.tick?.(dt, simDt);
    game.skiers.update?.(dt, simDt);
    game.patrol.update?.(dt, simDt);
    game.helicopter.update(dt, simDt);
    if (headless) return; // headless: the rest only draws, animates or listens to the player
    game.pistes.tick?.(dt, simDt);
    game.buildings.tick?.(dt, simDt);
    game.decorations.tick?.(dt, simDt);
    game.zoneOverlay?.tick(dt);
    game.road?.tick(dt);
    game.rocks?.tick();
    game.snowGuns.tick(dt, simDt);
    game.snowFences.tick(dt);
    game.scenery.update(dt, simDt);
    game.cameraCtl.update(dt);
    game.trees.update?.(); // tree levels of detail follow the camera
    game.tools.update(dt);
    game.ui.update?.(dt, simDt);
    game.audio.update?.(dt, simDt);
    game.net?.update(dt);
  };

  // lift model telemetry (console): __peakside.liftReport() / __peakside.flowReport()
  game.liftReport = (opts) => liftReport(game, opts);
  game.flowReport = (opts) => flowReport(game, opts);

  /**
   * Travel time scale (balance.js TRAVEL; dev panel knob, runtime only, not saved): multiplies lift cable speed,
   * ski speed and walk speed. Omitted keys keep their value; each is clamped to [0.25, 8]. Re-times the lifts (riders
   * keep their place), then recomputes graph edge costs, base areas, route tables and lift values in place (no world
   * rebuild). Emits 'travel:changed' {lift, ski, walk}. @returns {{lift:number, ski:number, walk:number}} the values now
   */
  game.setTravelScale = (opts = {}) => {
    const v = (x, cur) => (Number.isFinite(+x) && x !== null && x !== '' ? Math.max(0.25, Math.min(8, +x)) : cur);
    TRAVEL.LIFT_SPEED_SCALE = v(opts.lift, TRAVEL.LIFT_SPEED_SCALE);
    TRAVEL.SKI_SPEED_SCALE = v(opts.ski, TRAVEL.SKI_SPEED_SCALE);
    TRAVEL.WALK_SPEED_SCALE = v(opts.walk, TRAVEL.WALK_SPEED_SCALE);
    game.lifts.applyTravelScale();
    game.graph.applyTravelScale();
    const now = game.travelScale();
    game.events.emit('travel:changed', now);
    return now;
  };
  game.travelScale = () => ({ lift: TRAVEL.LIFT_SPEED_SCALE, ski: TRAVEL.SKI_SPEED_SCALE, walk: TRAVEL.WALK_SPEED_SCALE });

  game.render = () => renderer?.render(scene, camera);

  /** call on window resize */
  game.resize = (w, h) => {
    renderer?.setSize(w, h);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  };

  game.dispose = () => {
    try { game.net?.dispose(); } catch (e) { console.error('[game] net dispose failed', e); }
    const order = [game.tools, game.ui, game.audio, game.simulation, game.helicopter, game.patrol, game.skiers, game.graph, game.snowFences, game.snowGuns, game.decorations,
      game.buildings, game.lifts, game.pistes, game.objectives, game.weather, game.economy, game.scenery,
      game.cameraCtl, ...(game.zoneOverlay ? [game.zoneOverlay] : []), ...(game.road ? [game.road] : []), ...(game.rocks ? [game.rocks] : []), game.zones, game.trees, game.terrain];
    for (const s of order) {
      try { s?.dispose?.(); } catch (e) { console.error('[game] dispose failed', e); }
    }
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    });
    scene.clear();
    game.events.clear();
  };

  if (!headless) game.resize(dom.clientWidth || window.innerWidth, dom.clientHeight || window.innerHeight);
  return game;
}
