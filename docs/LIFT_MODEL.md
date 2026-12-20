# Peakside — lift choice and queues (target model)

> Goal: a **realistic** model (skiers do what real skiers do) that is also **readable** (the player sees why a
> queue forms, understands what makes a lift important, and can act on it). Low compute cost, deterministic
> (`game.rng`), no blocking save change.

In one sentence: every time the network changes, each lift gets a **value card** (skiable vertical per level,
variety, access to other sectors or villages, return role). Each skier has a **day plan** (their village, their
taste for exploring, their confidence if a beginner). They pick the lift that gives the most **enjoyment per
minute**, while seeing the queues. They can give up, switch queue or head home in time. The player sees all of this
in the lift panel, in the skiers' thoughts and in the advice.

---

## 1. Diagnosis of the current model

### 1.1 The choice is local and short-sighted (`src/sim/skiers.js` `_decide`, l. ~801)
- A lift's weight is `CHOICE_WEIGHT[liftFitness]`, divided by `1 + wait/45`, multiplied by comfort, by ×0.25 for a
  beginner on a T-bar and by ×0.8 if it is the same as the last one.
  `liftFitness` (`graph.js`) only says one thing: "there is **at least one** run segment of this colour at the top".
  A lift that opens 150 m of green and another that opens 3 km of runs towards another village therefore have
  **exactly the same weight**. Vertical, length, variety, access to another sector or village, the role of sole
  way back and the time of day are all ignored.
- **Important realism bug.** The mask `e.mask` (`graph.js` `_computeDynamic`, "lift masks") descends through runs of
  **any difficulty**. Take a summit that only leads to a black run, which ends on a green: the mask contains the
  green, the lift gets fitness = 2 for a beginner, they ride up, then are stuck at the top. They then take the black
  (−18 mood, "too hard") or go home (`nothingForMe`). A summit with no suitable descent should be **useless** for
  that level, not ideal.
- Systematic anti-repetition (×0.8 on the same lift, ×0.35 on the same run): nobody does "their" favourite loop all
  morning, although that is the most common behaviour in real life.
- Randomness of ×0.6–1.4 on weights from 0.005 to 1: differences in value are crushed by the randomness or by the
  fitness filter.

### 1.2 Queues: inconsistent thresholds, no perception, patience that does not matter
- The same concept has **seven different thresholds**, all in simulation seconds (s-sim):
  `PATIENCE = 150` (skiers.js), `/45` (choice), `queueFreeSeconds = 15` (balance.js), `SAT_WAIT = 90` (lifts.js),
  `QUEUE_WAIT = 18` (advice.js), `QUEUE_ON/OFF = 18/11` (problemIcons.js), `QL_GREEN/ORANGE = 20/60`
  (networkMarkers.js).
- **Contradictory displayed units**: for a 45 s-sim queue, the panel shows "45 s" (`fmtSeconds`), the label says
  "45 s", but the skier thinks "**118 minutes** in line" (`onBoard`: `wait × MIN_PER_S`).
- `PATIENCE = 150` s-sim is 82 % of the opening window (183 s-sim): it almost never triggers. When it does,
  `a.leaving = true`: the skier **leaves the resort** over an abandoned queue.
- Nobody "looks at" the queue before joining it, nor switches queue to an empty parallel lift. The queue only weakly
  influences the weight (/1+w/45), so 90 s queues build up next to an empty lift.
- The route tables (food, way home) use a fixed queue cost `LIFT_QUEUE_COST = 20`: skiers go to eat or head home
  through a saturated lift even though an empty alternative exists.

### 1.3 End of day and villages
- `routeTo('home')` is multi-source: skiers go home to the **nearest** village, not the one where they parked or
  slept. So there is **no return flow**: links between valleys have no value in the afternoon, the "4 pm wave" on
  the chairlift that crosses back over the pass does not exist, and missing the last lift has no consequence. Yet
  this is one of the most striking dynamics of large linked ski areas.

### 1.4 Time scale (keep in mind for everything else)
- 1 s-sim = 2.625 clock minutes. Lifts run 183 s-sim per day (8:30–16:30).
- **"Ski day" model (Dec. 2026, GDD "Rhythm of a ski day")**: speeds are no longer realistic in m/s-sim. Cables
  × 6.5, ski × 5 (× `PISTE.SKI_SPEED` 8 / 10.5 / 13 / 14.5), walking × 9, all × the map's pace (`pace`: 1 at Le Petit
  Bois, 1.3 at Val Mélèze, 1.4 at Aiguille Blanche / Uncharted Valley / Real Resorts, 1.6 at Les Trois Hameaux). A
  490 m T-bar is ridden in ~12 s-sim, a full lap takes ~30 s-sim.
- A skier makes **4 to 6 rides per day** (balance.js: `ESTIMATED_RIDES_PER_VISITOR: 4.5`, measured 4.2–5.8 with
  `tools/laps-check.js`). Boarding intervals are ÷ 2.5 (throughput × 2.5) and all `QUEUE` queue times are ÷ 2.5
  (base patience 16 s-sim, tolerated wait 3.2 s + 0.048 × ride, green 8 s, orange 24 s); one perceived minute =
  1.6 s-sim. Fatigue 0.08–0.16 per run: rarely 1 before 16:30.
- **Throughputs** (`LIFTS[type].seats / interval`, at pace 1; × the map's pace, see `liftFlow`): magic carpet
  2.5 skiers/s (1 seat, 0.4 s) · T-bar 2.08 (2 seats, 0.96 s) · 2-seat chairlift 2.86 (2 seats, 0.7 s) · detachable
  4-seat chairlift 5.0 (4 seats, 0.8 s) · detachable 6-seat chairlift 6.67 (6 seats, 0.9 s) · gondola 8.0 (8 seats,
  1.0 s: recomputed, 6.67 with 1.2 s). Intervals tightened by the "balance2" package so that high throughput
  matters; the visual spacing of the seats follows (checked at ×1: no continuous chain; ×4 not checked).
- The s-sim numbers in the following sections (patience 40–60 s, thresholds 20 / 60 s, `PLAN_HORIZON` 480…) date
  from the first model: the values in force are those of `balance.js` (`QUEUE`, `CHOICE`: `PLAN_HORIZON` 180,
  `RETURN_MARGIN` 10, `PLAN_SLACK` 24, `WALK_COST` 12; `graph.js`: `BOARD_SKI_K` [2; 1.2; 1; 1]).
- A decision counts for less than before (a lap = 1/5 of the day, sometimes more than half), but the wait is still
  judged **against the lap it allows**, not in absolute terms.
- Boarding: `lifts.tick` boards once per vehicle that left during the step (up to 8 per step), since a carpet's
  interval (0.4 s ÷ pace) is shorter than a simulation step at ×4.

### 1.5 What the player sees, and the balancing tool
- A lift's panel shows length, vertical, throughput, queue, wait and rides. It does not say **what the lift is
  for**, **for whom**, or **why** it is empty or saturated. The `queue` advice is generic ("add a lift or replace
  it"), whether or not an alternative exists.
- `tools/balance-sim.mjs` adds up the capacity of all lifts (`liftRides`): a single bottleneck (the village's main
  access) is invisible, and doubling a main access has no more effect than an isolated lift at the back of a
  hollow.

---

## 2. Why one lift matters more than another (in real life) → what we compute

| Real factor | Computed quantity (on the graph) | In-game effect |
|---|---|---|
| Skiable vertical per ride ("the lap is worth it") | `vSki[L]`: vertical of the best descent **compatible** with level L, weighted by fit and snow quality | attracts according to enjoyment per minute |
| Variety at the top | `nVar[L]`: number of distinct compatible runs in the catchment | bonus up to +60 % |
| Suited to the level, **including for coming back down** | `trap[L]`: no compatible descent as far as a lift or a village | ×0.02: beginners do not ride it |
| Gateway to another sector or village | `unlock[L]`: metres of compatible runs unreachable from the villages **without** it | "importance", bottleneck alert |
| Sole way back | `strand` and `returnFor[h]`: zones that can no longer get back to village h without it | "Way back" role, end-of-day wave |
| Departure from the village (morning main access) | `baseBottom` contains a village and `unlockShare` ≥ 25 % | morning rush, "Main access" role |
| Ride time, comfort | `rideTime`, `comfort` | time cost, comfort bonus |
| Altitude and snow (end of season) | `vSki` uses the quality of the open runs | in April, the flow moves towards the high lifts |
| Restaurant at the top | route tables to `food` (already there) | lunchtime peak |
| Throughput × vertical (industry indicator: vertical transported per hour) | `thr × rise` | the resort's "comfortable capacity" |

---

## 3. Proposed model

### 3.1 Graph precomputation (`graph.js`, on every `_computeDynamic`)
These computations only happen after a construction, an opening change, a wind change, a lift shutdown or the start
of a day. They are free in the game loop. N = number of nodes, L = 4 levels.

**a) Compatible descent from each node**: arrays `vDown`, `tDown` (Float32Array N×4) and `exitOK` (Uint8Array N×4).
- Run edge e, level L: `f = FIT[L][e.difficulty]`.
  - f = −2: edge excluded.
  - f = −1: tolerated only if `e.len ≤ CHOICE.HARD_TOL` (60 m, "the little blue bit on the green").
  - Gain `g = max(0, −e.dy) × FIT_W[f] × (0.7 + 0.3·quality)`, with `FIT_W = {2: 1, 1: 0.7, 0: 0.25, −1: −0.6}`.
  - Time `t = e.len / (PISTE.SKI_SPEED[L] × 0.8)`.
- Walk edge: `g = 0`, `t = e.cost`. Lifts are ignored (we are talking about **descent**).
- A node is a **base** if it has an outgoing lift edge or if it is a village. For a base, `exitOK = 1`.
- DP over the nodes sorted by increasing altitude (`_yOrder`, computed in `_build`), in **2 passes** to absorb small
  uphill steps (≤ 12 m):
  `vDown[n] = max_e (g + vDown[to])`, `tDown` follows the chosen path, `exitOK[n] |= exitOK[to]`.

**b) Value card of each lift** (`e.val`, on the `lift` edge), with `top = e.to`:
- `vSki[L] = vDown[top][L] × (1 + 0.12 × min(5, nVar[L] − 1))`.
- `nVar[L]`: distinct compatible runs reachable from `top` by descent. Buffered DFS, without crossing any lift.
- `tDown[L]` = `tDown[top][L]` and `trap[L] = !exitOK[top][L]`.
- `unlock[L]`: run a BFS from the villages over usable, compatible edges, **excluding this lift**, then
  `unlock[L]` = (compatible metres reached with it) − (without it).
- `unlockShare = Σ_L LEVEL_MIX[L] × unlock[L] / domain[L]` (0..1). This is the "importance" shown to the player.
- `returnFor` (bit mask per village): redo the reverse BFS from each village h without the lift. If nodes reached
  from h can no longer return to h, bit h is set. `strand` = metres of runs concerned.
- `baseBottom` and `baseTop`: the **sectors** (see c), and `alts`: up to 3 "parallel" lifts. A lift is parallel if
  its bottom station is at most 1 walk away, it leads to the same `baseTop` or its `vSki ≥ 0.7×` that of this lift
  (used for queue switching).
- `basesAhead[L]` (Uint32): bits of the sectors reachable from the top in at most 2 lifts, with compatible descents
  (used for exploration).
- **Main role**, by priority, for the UI and the thoughts:
  1. `access` ("Main access"): `baseBottom` contains a village and `unlockShare ≥ 0.25`.
  2. `return` ("Way back → {village}"): `returnFor` non-zero for a village that is not in `baseBottom`.
  3. `link` ("Link → {sector}"): `baseTop ≠ baseBottom`.
  4. `beginner` ("Beginners"): carpet, or `!trap[0]` with no red or black at the top.
  5. `loop` ("Loop").

**c) Sectors**: a base is a group of bottom stations and villages linked on foot. Each node gets `sector[n]` = the
base it reaches by descending at least cost. This is **a single multi-source reverse Dijkstra with labels**, over
runs and walks. Name of a sector:
- the village if it contains one;
- otherwise the nearest named place (new optional field `areas: [{x, z, nameKey}]` in `maps.js`, for example
  "Combe d'Or", "Plan du Roc", "Col du Villard". These names already exist in the map descriptions);
- otherwise "{name of the biggest lift} sector".

**d) Routes per village**: `routeHome(h)`, one Dijkstra per village (3 at most), plus the multi-source
`routeTo('home')` kept as a fallback. **Live costs**: every `QUEUE.ROUTE_REFRESH` (8 s-sim), the cost of each lift
edge becomes `rideTime + waitEma`. Only the 5 + H Dijkstras are rerun (under 1 ms on ~2,000 nodes), not the value
cards.

Total cost: ~60 lifts × 4 levels × (V + E ≈ 3,000) ≈ 0.7 M operations, under 10 ms. If we exceed 16 ms on Aiguille
Blanche, we move `unlock` and `returnFor` into `_build` (topology only) and invalidate them lazily on opening or
closing.

### 3.2 The skier: profile and day plan (`Agent` fields, drawn at `spawn`)
| Field | Value | Role |
|---|---|---|
| `home` | index of the arrival village (for a lodged guest: village nearest to the lodging) | they must **go back** there |
| `explore` | `rng()` (0 = regular, 1 = explorer) | taste for new sectors or for "their" loop |
| `conf` | beginner: 0 if "complete beginner" (50 %), otherwise 1; other levels: 1 | carpet first, then greens |
| `visited` | bits of the sectors visited today (Uint32) | novelty |
| `favLift`, `favGain` | lift of the lap that raised mood the most | favourite loop |
| `abandons`, `banLift`, `banUntil` | queue abandons of the day | giving up, no immediate departure |
| `returning` | heading back to the village (end-of-day plan) | patience ×2, routes to the village |

**Phases of the day** (game clock):
- **Morning (< 10:30)**: "we go up". Bonus `1 + 0.3 × vSki/vSkiMax` (first tracks). Everyone starts from a village,
  hence the **morning rush on the main accesses**.
- **Midday**: loops and exploration. Between 11:45 and 13:15, hunger increases ×1.8, which gives the **midday dip**
  in the queues and the restaurant peak. This is an optional lever: per-skier meal consumption does not change.
- **After 14:00**: return plan (§3.5). Lifts that lead away from the village lose their appeal.

**Complete beginners**: while `conf < 1`, the carpet ×4 and the other lifts × `conf`.
`conf` increases by +0.25 per carpet lap, +0.15 per green and +0.5 after a lesson. Visible result: the carpet jams at
9 am, then the "graduated" beginners head off to the chairlift serving the greens. A **school** relieves the carpet:
a readable synergy.

### 3.3 Choosing a lift: enjoyment per minute
For each candidate lift edge ℓ (already provided by `_gather`, with the walking cost `cc`):

```
V      = vSki[ℓ][L]                                          // "enjoyment metres" of the lap
T      = WALK_AV·cc + WAIT_AV·Tperceived + rideTime·(1 − 0.08·comfort) + tDown[ℓ][L]
rate   = V / T                                               // enjoyable vertical per second
U      = rate × Access × Plan × Comfort × Habit × Noise
Access = 1 + explore·(0.6·[baseTop ∉ visited] + 0.3·min(1, popcount(basesAhead[L] & ~visited)/3))
Plan   = morning: 1 + 0.3·vSki/vSkiMax ;  after 14:00: clamp((tRemaining − tReturnFromTop)/60, 0.05, 1)
Comfort= (1 + 0.06·comfort) × (beginner on a T-bar ? 0.3 : 1) × (carpet and conf<1 ? 4 : conf or 1)
Habit  = ℓ == favLift ? 1 + 0.5·(1 − explore) : (ℓ == lastLift ? 1 − 0.3·explore : 1)
Noise  = 0.75 + 0.5·rng()
weight = (U / RATE_REF)^SHARPNESS × (trap[L] ? 0.02 : 1) × (node with a compatible run ? MIXED_LIFT : 1)
```
Starting constants: `WALK_AV = 1.5`, `WAIT_AV = 2.0`, `RATE_REF = 1.5`, `SHARPNESS = 1.5`, `MIXED_LIFT = 0.35`.
The walk cost `cc` (and every walk edge of the graph routes and of the day plan's `planTree`) is the link's length
plus `WALK_RISE_COST` (6, was 1.2) metres per metre it climbs: walking uphill in ski boots is costly, so a route that
climbs to join a run half-way no longer beats the short flat walk to a lift bottom.
`WAIT_AV` comes from a classic result of transport studies: waiting time is felt to be about twice as long as
travel time.

- **Runs**: we keep the current weight (`CHOICE_WEIGHT[fit] × quality`), with three additions.
  - Anticipation: `× (0.6 + 0.4·min(1, (−dy + vDown[to][L]) / 150))`.
  - Run ending in a dead end for this level (`!exitOK[to][L]`): `× 0.05`. Skiers no longer go down into a cul-de-sac.
  - Run not yet skied today (last 8 runs in memory): `× (1 + 0.3·explore)`.
  - Run reached **on foot** (Dec. 2026, a walk link or two before it in `_gather`):
    `× clamp((−dy + vDown[to][L]) / WALK_JOIN_V, WALK_JOIN_MIN, 1)` with `WALK_JOIN_V = 30` m, `WALK_JOIN_MIN = 0.03`.
    A run is worth walking to only for the skiing it gives. Before, the anticipation floor (0.6) made the flat tail of
    a run that ends at the lift next door look as good as the lift: at Val Mélèze (player save, season 1 week 13)
    a third of the skiers choosing on the spot at the Chalets d'Or walked 110 m to a junction of La Forêt to glide its last 64 m
    (+0.7 m) into the Téléski du Plan, 70 m from the village, and skiers at that lift bottom walked to the junction
    and skied back to it; on the automatic players' resorts, skiers looped "walk back up 25 m, ski the same 26 m"
    for hours (it counted as runs, gave mood and piled them up). Joining a run on foot from where you stand is still
    chosen when it leads to real skiing.
  - Crowded run (§ GDD "Crowded pistes", `CROWD`): `× (1 − AVOID·excess)` with the run's smoothed crowding.
- **Mixed node** (intermediate station): `MIXED_LIFT = 0.35` means that about 75 % of skiers keep descending and
  25 % redo the top. It is tuned with telemetry (§5, step 9).
- **Link** (lift with no run of its own at its top: `!trap && !(vSki > 0) && vLink > 0`): its trip is spread over
  `CHOICE.LINK_LAPS = 3` laps at the top (`_scoreLift`, `src/sim/skiers.js`), i.e. `vLink` is divided by 3: a skier
  who rides a gondola to a distant sector expects to make about three descents there before coming back. Without
  this, a link was worth a single lap and distant sectors were never chosen.
- `nothingForMe` ("nothing for me") is now computed on `!trap` and `vSki > 0`, no longer on the best fit.

Example, at a base with a T-bar (V = 200, ride 100 s, descent 60 s) and a detachable 4-seat chairlift (V = 200,
ride 50 s, descent 60 s). Empty queues: about 30 % / 70 %. If the chairlift has a 40 s wait (counted ×2), we go to
about 50 % / 50 %; at 60 s, to about 58 % / 42 %.
**Queues balance themselves**, and the player sees the T-bar come back into service.

### 3.4 Queues: perception, giving up, switching queue, patience
- **Perceived wait**. A skier sees the length of the queue, not the throughput:
  `Tperceived = N × (0.7/thr + 0.3/1) × lognormal(σ = 0.25)`.
  - For a distant lift (return plan, `basesAhead`), we use `waitEma`: the wait "that they know" from earlier laps.
  - Positive thought if the real wait is less than half the perceived wait ("The line at the detachable 6-seat
    chairlift moves fast after all!"): this rewards high throughput.
- **Personal patience**, computed when joining the queue:
  `Pmax = 40 s × clamp((V/120)^0.4, 0.6, 1.8) × [1.2 | 1 | 0.9 | 0.85]_level × (no alternative ? 1.5 : 1)
  × (returning ? 2 : 1) × (0.75 + 0.5·mood/100)`, bounded between 15 and 150 s-sim.
  Skiers wait longer for the gondola at the top than for a carpet, and longer still when it is the only way home.
- **Balking on arrival**: if `Tperceived > Pmax`, the skier does not join the queue. They redo their choice with that
  lift banned for 40 s. The counter `rt.balks` is incremented ("turned away"). Thought "Too busy at {name}, I'll
  take {alt}" if an alternative exists.
- **Queue switching**: every 2 s, if `remaining = index/thr > 15 s` and a lift in `alts` has
  `wait × 1.6 < remaining`, the skier leaves the queue and walks to the other lift. Counter `rt.switches`. Thought
  "This line isn't moving, off to {alt}!".
- **Abandoning** (wait > Pmax while in the queue): mood −3, thought `impatient`, then **a new choice** (no
  departure). Ban of 40 s. On the 2nd abandon of the day, 40 % chance of going home ("fed up").
- **Mood tied to waiting**: the tolerated wait grows with the ride.
  `free = 8 + 0.12 × rideTime`; mood `−0.15 × max(0, wait − free)` (same slope as today). For a typical 60 s ride,
  `free ≈ 15 s`, as today: the effect is **neutral** on balancing.
- **Per-lift statistics** (lifts.js, not saved):
  - `waitEma`, moving average with τ = 20 s;
  - `hourWait[9]` (average per hour, 8 am → 4 pm);
  - `ridesByLevel[4]`;
  - `balks`, `switches`, `abandons`, `peakQueue`.

### 3.5 Return to the village and last lift
- At every decision after 14:00:
  - `tReturn = routeHome(home).dist[node]` (s-sim, queues included);
  - `tBoard` = time until boarding the **last** lift of that route (ride + its queue; `homeRoute().board`): 16:30
    only bounds that boarding, the ride and the descent to the village may finish afterwards (Dec. 2026: comparing
    the entire `tReturn` forbade a slope whose way back goes through a lift, e.g. the north face of Le Petit Bois,
    for the whole day);
  - `tRemaining = (LAST_RIDE_MIN − minutes) / MIN_PER_S`.
  - If `tBoard + 25 + 20 %` reaches or exceeds `tRemaining` and the route goes through a lift, the skier switches to
    `returning` and thinks "Must get back to {village} before closing!".
- Normal departure (fatigue, 16:30, low mood): route to **their** village. Multi-source is used only as a fallback.
- **Missed return** (no more route to their village, but a route to another): they go to the nearest village and
  take the **shuttle** (disappearance). Mood −8, thought "Missed the last lift to {village}, shuttle bus home…",
  complaint `missedReturn:{liftId of the bottleneck}`, `stats.today.lift.missedReturns++`. We stay in a "chill"
  game: neither lost nor stuck, but visible and costly for reputation.
- The bottleneck is the lift on the return route that had the highest `waitEma` at the moment of failure. This is
  the one the advice names.

### 3.6 Units: a single "perceived time" scale
- All thresholds are gathered in `QUEUE` (balance.js), in s-sim.
- A single formatter `fmtWait(s)` displays `≈ X min` with `X = s × QUEUE.DISPLAY_MIN_PER_S` (0.25). It is used
  everywhere: panel, labels, thoughts, KPIs, report.
- With 0.25, the thresholds already used by the labels (20 and 60 s) become **5 and 15 min**, values familiar in ski
  resorts: green < 5 min, orange < 15 min, red beyond. Base patience is 10 min, return patience 20 min.
- The mismatch with the clock is accepted (travel time and clock are compressed differently) and documented in the
  GDD.

### 3.7 What the player sees
**Lift panel** (`infoPanel.js` `liftView`), new "Role" section at the top:
- Role badge: `Main access`, `Link → Combe d'Or`, `Way back → Les Granges`, `Loop`, `Beginners`.
- Importance: bar from 0 to 100 % (`unlockShare`) with a sentence. For example "Only access to 2.4 km of runs
  (31 % of the area)" or "Alternative: Fir chairlift".
- "Who it's for": 4 coloured dots (green, blue, red, black) lit if `vSki[L] > 0`. A crossed-out dot means `trap`,
  with a tooltip "No green way down from the top".
- "Per ride: 320 m of skiable vertical · 4 runs".
- Wait: current and average in `fmtWait`, small hourly histogram (9 bars), "Turned away today: 34", and the
  breakdown of rides by level.

**Thoughts**: 8 new keys (§5, step 7), always **named** so that the player knows where to act.

**Icons**: the existing red clock gets a "!" if the saturated lift is critical (`unlockShare ≥ 0.25` or role
`return`). After 15:00, a shuttle icon appears above the lift that caused missed returns.

**Advice** (advice.js): new identifiers ranked by weight.
- `bottleneck`: critical, saturated lift.
- `morningRush`: queue at a main access above 15 min before 10:30, and a single lift leaving the village.
- `returnRush`: `missedReturns` above 0.
- `beginnerTrap`: beginners arrive at a base where all lifts are `trap[0]`.
- `idleLift`: lift open for at least one day with fewer than 5 % of the rides and low `vSki`.
- `unbalanced`: an empty parallel lift while another is saturated.
- `overCapacity`: visitors above the comfortable capacity.

**Resort KPIs** (stationPanel and night report):
- "Average wait: ≈ 6 min";
- "Time in lines: 14 % of the day" = `waitSum / presenceSum`;
- "Turned away: 52", "Missed returns: 3";
- "Comfortable capacity ≈ 420 skiers/day" = `Σ thr × 183 × 0.8 / RIDES_PER_VISITOR`, only for useful lifts
  (`vSki > 0`), compared with the day's visitors.

Night report: "Average wait ≈ 6 min (yesterday 9 min)".

---

## 4. What the player can do, and why it is fun
- **The bottleneck moves.** You double the morning main access, the queue migrates to the pass link, you upgrade it
  to a detachable 6-seat chairlift, then the mountain restaurant overflows. This is the Mini Metro or Factorio kind
  of pleasure, in a chill atmosphere: every fix is seen **live** (queues emptying, skiers switching queue,
  thoughts like "off to the Fir chairlift").
- **Three ways to treat a queue**, with different trade-offs:
  - A **parallel** lift: cheaper, more robust to breakdowns (`breakdown` event).
  - An **upgrade** in place: more expensive, more comfortable; it also raises enjoyment per minute and attracts
    even more people.
  - An **alternative**: a run to another bottom station, or a second gateway to the sector. It is the cheapest and
    the most elegant, but it requires thinking about the layout.
- **Designing for levels**: every summit needs a green descent if you want beginners. A carpet and a school near
  the village absorb the morning beginner rush. An "all black" lift is empty, and that is intended: it serves the
  experts, who pay for variety.
- **Linking valleys creates value and risk.** A link attracts explorers (diversity, new clientele from the other
  village). But in the afternoon they have to be **brought back**: the return lift becomes critical at 4 pm. Size it
  too small, and the shuttles lower the reputation.
- **Read before building**: the panel says "only access to 31 % of the area". The player understands that a
  breakdown there would be a disaster and that a second access is worth its price.
- **Slow lift versus fast lift trade-off.** A long T-bar with a big vertical remains attractive to good skiers
  (high V) but puts beginners off. A fast detachable chairlift on a small slope makes nice loops but saturates.
  **Enjoyment per minute** makes these trade-offs readable.
- **Price interacts with all this**: more visitors means more queues. The comfortable capacity tells the player when
  to build rather than raise the price.

---

## 5. Implementation plan (ordered, each step is playable and testable)

**Step 0 — Quick fixes** (½ day, independent)
1. `graph.js` (lift masks): only traverse a run edge if it is compatible with the level. The full replacement comes
   at step 2. Fix `liftFitness` right away by computing 4 "compatible" masks (`e.maskL[4]`).
2. `skiers.js` `_stepQueue`: abandoning a queue leads to a new choice, no longer to leaving the resort.
3. `skiers.js` `onBoard`: `longQueue` thought with `minutes = fmtWait` (same unit as the panel).

**Step 1 — Constants** (`src/config/balance.js`), new blocks. Keep `SKIER.MOOD.queueFreeSeconds` only for
balance-sim compatibility until step 8.
```js
export const QUEUE = {
  DISPLAY_MIN_PER_S: 0.25, GREEN: 20, ORANGE: 60, ICON_ON: 40, ICON_OFF: 28, SAT_WAIT: 60, SAT_TIME: 20,
  FREE_BASE: 8, FREE_RIDE: 0.12, PATIENCE_BASE: 40, PATIENCE_MIN: 15, PATIENCE_MAX: 150,
  PATIENCE_LEVEL: [1.2, 1, 0.9, 0.85], PATIENCE_NO_ALT: 1.5, PATIENCE_RETURN: 2,
  BAN_SECONDS: 40, FEDUP_ABANDONS: 2, FEDUP_CHANCE: 0.4,
  SWITCH_EVERY: 2, SWITCH_RATIO: 1.6, SWITCH_MIN_LEFT: 15, PERCEIVE_LEN_W: 0.3, PERCEIVE_SIGMA: 0.25,
  EMA_TAU: 20, ROUTE_REFRESH: 8,
};
export const CHOICE = {
  FIT_W: { 2: 1, 1: 0.7, 0: 0.25, '-1': -0.6 }, HARD_TOL: 60, VARIETY_STEP: 0.12, VARIETY_MAX: 5,
  WALK_AV: 1.5, WAIT_AV: 2.0, COMFORT_RIDE: 0.08, RATE_REF: 1.5, SHARPNESS: 1.5, MIXED_LIFT: 0.35, TRAP: 0.02,
  NOVEL_TOP: 0.6, NEW_BASES: 0.3, FAV: 0.5, REPEAT_EXPLORER: 0.3, NOISE: [0.75, 1.25],
  MORNING_END: 630, MORNING_UP: 0.3, RETURN_FROM: 840, RETURN_MARGIN: 25, RETURN_MARGIN_PCT: 0.2,
  FIRST_TIMERS: 0.5, CARPET_BOOST: 4, CONF_CARPET: 0.25, CONF_GREEN: 0.15, CONF_LESSON: 0.5,
  LUNCH: { from: 705, to: 795, hunger: 1.8 }, SHUTTLE_MOOD: -8, ACCESS_SHARE: 0.25,
};
```
Replace the local constants `PATIENCE`, `SAT_WAIT/SAT_TIME`, `QUEUE_WAIT`, `QUEUE_ON/OFF` and `QL_GREEN/ORANGE` with
those of `QUEUE`. Add `fmtWait(s)` to `src/ui/kit.js` and use it in `infoPanel.js`, `networkMarkers.js`
(QueueLabels) and `skiers.js`.

**Step 2 — Graph** (`src/sim/graph.js`)
- `_build`: `this._yOrder` (Int32Array of live nodes sorted by y).
- `_computeDynamic`: call `_computeLiftValues()` at the end. It produces:
  - the arrays `_vDown`, `_tDown` (Float32Array N×4), `_exit` (Uint8Array N×4), `_sector` (Int16Array N);
  - `this.sectors = [{id, nodes, homeIdx, nameKey|name, x, z}]`;
  - per lift edge, `e.val = {vSki:[4], tDown:[4], nVar:[4], trap:[4], unlock:[4], unlockShare, returnFor, strand,
    baseBottom, baseTop, alts:[liftId], basesAhead:Uint32Array(4), role}`.
- `_routesHome[h]`: one Dijkstra per village.
- `refreshLiftCosts(getWait)`: sets `e.cost = rideTime + getWait(liftId)` on the lift edges, then reruns
  `_dijkstra` for the 5 types and the villages. Called by lifts.js every `ROUTE_REFRESH` s-sim.
- Public API:
  - `liftValue(liftId)`;
  - `sectorOf(node)`, `sectorName(id)`;
  - `vDownAt(n, L)`, `exitAt(n, L)`;
  - `routeHome(h)`;
  - `homeIndexOf(node)` (village of the `home` node).
  - `liftFitness` remains as a facade (via `trap` and `vSki`) for backward compatibility.
- Maps (optional): `areas: [{x, z, nameKey}]` in `maps.js`, with the keys `map.<id>.area.<n>` in FR and EN.
  No `terrainVersion` increment (these are labels only).

**Step 3 — Lifts** (`src/entities/lifts.js`)
- In `_addRuntime`, and reset in `_resetStats`: `waitEma`, `hourWait` (Float32Array 9) and `hourN`,
  `ridesByLevel` (Int32Array 4), `balks`, `switches`, `abandons`, `peakQueue`.
- `_board` feeds these statistics, plus `stats.today.lift.waitSum` and `.rides`.
- New methods: `remainingWait(liftId, skier)` = `index / thr`; `noteBalk(id)`, `noteSwitch(id)`,
  `noteAbandon(id)`.
- In `tick`, an accumulator `_routeT` calls `graph.refreshLiftCosts((id) => this.rt.get(id)?.waitEma || 0)`
  every `QUEUE.ROUTE_REFRESH` s-sim. The timer relies on `simTime` (deterministic).
- `_checkSaturation` uses `QUEUE.SAT_WAIT/SAT_TIME`. If the lift is critical, the toast uses the key
  `lift.saturatedCritical`.

**Step 4 — Skiers** (`src/sim/skiers.js`)
- `Agent.reset`: add `home, explore, conf, visited, favLift, favGain, abandons, banLift, banUntil, returning,
  recentPistes` (circular Int32Array(8)), `patience`, `switchT`.
- `spawn`:
  - `home = graph.homeIndexOf(node)` (lodged guests: village nearest to the lodging);
  - `explore = rng()`;
  - `conf`: beginner → 0 with probability `FIRST_TIMERS`, otherwise 1.
  - The order of the `rng` draws is fixed and documented, for determinism.
- `_decide`: replace the weight loop with `_scorePiste(a, e, i)` and `_scoreLift(a, e, i, hasCompatiblePiste)`
  (§3.3). Add the return phase (§3.5) before needs. Needs (hunger, cold) come before the choice, as today.
- `_takeEdge` (lift):
  - computation of `Tperceived` and `Pmax`;
  - if `Tperceived > Pmax`, the skier balks: `noteBalk`, ban, new `_decide` on the next tick. Safeguard: at most 2
    balks in a row, then they take the least bad queue;
  - otherwise `enqueue` and `a.patience = Pmax`.
- `_stepQueue`: abandoning uses `a.patience` (no longer `PATIENCE`); queue switching via `val.alts`, every
  `SWITCH_EVERY` s.
- `onBoard`: mood relative to the ride (`FREE_BASE + FREE_RIDE × rideTime`), thought `fastQueue`, and `conf +=
  CONF_CARPET` for the carpet.
- `_finishRun`:
  - `visited |= 1 << (sector % 32)`;
  - `recentPistes`;
  - `conf += CONF_GREEN` (green, beginner);
  - remember `favLift` if the mood gain of the lap (from boarding to the end of the run) exceeds `favGain`.
- `_finishService` (school): `conf += CONF_LESSON`.
- `_startLeaving` and `_followRoute(G_HOME)`: use `routeHome(a.home)`, then the shuttle as a fallback (§3.5).
- `_step`: hunger × `LUNCH.hunger` in the midday window.
- `update`: `stats.today.lift.presenceSum += simDt × active`.
- Perf:
  - per decision, fewer than 10 candidates and array reads (`val` in direct access, no allocation);
  - queue switching is tested every 2 s per queuing skier, over 3 alternatives at most;
  - target: `_decide` averaging under 15 µs, and no frame-time gap with 1,200 skiers.

**Step 5 — Interface**
- `infoPanel.js` `liftView`: Role section, Importance, Who it's for, Per ride, Wait (histogram), Turned away. The
  refresh is cached on `graph.version`.
- `networkMarkers.js` QueueLabels: thresholds `QUEUE.GREEN/ORANGE` and text `N · ≈ X min`.
- `problemIcons.js`: "!" badge if critical; shuttle icon (new cell of `drawIcon`) on the bottleneck lift in case of
  missed returns.
- `stationPanel.js`: 4 KPIs (wait, share in queues, turned away, comfortable capacity versus visitors).
- `reportModal.js`: average wait line and missed returns.
- `thoughtFeed` (locales `feed.*`): grouping of the new thoughts.

**Step 6 — Advice** (`src/sim/advice.js`): `bottleneck` (weight 86), `returnRush` (84), `morningRush` (79),
`beginnerTrap` (77), `unbalanced` (63), `overCapacity` (61), `idleLift` (35). They draw on the per-lift counters and
on `stats.today.lift`. The generic `queue` advice is kept as a fallback (non-critical lift).

**Step 7 — Locales** (`src/locales/fr/*.js` and `src/locales/en/*.js`, to keep in sync). The French texts live in
`src/locales/fr`.

| Key | EN |
|---|---|
| `panel.lift.role` | Role |
| `panel.lift.role.access` | Main access |
| `panel.lift.role.link` | Link → {sector} |
| `panel.lift.role.return` | Way back → {village} |
| `panel.lift.role.loop` | Loop |
| `panel.lift.role.beginner` | Beginners |
| `panel.lift.importance` | Only access to {km} of runs ({pct}% of the area) |
| `panel.lift.alternative` | Alternative: {name} |
| `panel.lift.forWhom` | Who it's for |
| `panel.lift.trap` | No {diff} way down from the top |
| `panel.lift.perRide` | Per ride: {m} m of skiable vertical · {n} runs |
| `panel.lift.balks` | Turned away today |
| `panel.lift.waitByHour` | Wait by hour |
| `panel.station.avgWait` / `.queueShare` / `.balks` / `.missed` / `.capacity` | Average wait / Time in lines / Turned away / Missed returns / Comfortable capacity |
| `ui.wait` | ≈ {n} min |
| `lift.saturatedCritical` | {name} is overloaded: it is the only way to {sector}! |
| `skier.thought.wentElsewhere` | Too busy at {name}, I'll take {alt}. |
| `skier.thought.switchedQueue` | This line isn't moving, off to {alt}! |
| `skier.thought.newSector` | Let's go explore {sector}! |
| `skier.thought.lapping` | One more lap on {name}, I love it! |
| `skier.thought.trapTop` | Only runs too hard up there, I'm not going up. |
| `skier.thought.homeRush` | Must get back to {village} before closing! |
| `skier.thought.missedReturn` | Missed the last lift to {village}, shuttle bus home… |
| `skier.thought.fastQueue` | The line at {name} moves fast after all! |
| `skier.thought.carpetPractice` | One more go on the carpet and I'm ready! |
| `feed.<key>` (for each thought above) | short versions, with `.m`/`.f` variants like `feed.longQueue` |
| `panel.advice.bottleneck` | {name} is the only way to {sector} ({pct}% of the area) and is overloaded: add a parallel lift or upgrade it. |
| `panel.advice.morningRush` | Morning jam at {name}, the only lift from {village}: add a second lift at the village. |
| `panel.advice.returnRush` | {n} skiers missed the way back to {village}: {name} overflows late in the day. Raise its capacity or add another link. |
| `panel.advice.beginnerTrap` | {name} has no green way down: beginners won't ride it. Draw a green run from its top. |
| `panel.advice.unbalanced` | {alt} stays empty while {name} is overloaded: connect it better or make its top more appealing. |
| `panel.advice.overCapacity` | {visitors} visitors for a comfortable capacity of {cap}: build more lifts (or raise the ticket price). |
| `panel.advice.idleLift` | {name} is rarely used: few runs at its top, draw a new one. |
| `panel.report.avgWait` | Average lift wait: ≈ {n} min (yesterday {prev} min) |

Add the thoughts to `EMOTE_FOR` (skiers.js):
- `wentElsewhere` and `switchedQueue`: no bubble (neutral);
- `newSector` and `fastQueue`: WOW;
- `lapping` and `carpetPractice`: HAPPY;
- `trapTop` and `missedReturn`: ANGRY;
- `homeRush`: TIRED.

**Step 8 — Balancing** (`tools/balance-sim.mjs`, which must keep printing PASS everywhere)
- Queue mood: replace `queueFreeSeconds` with `QUEUE.FREE_BASE + QUEUE.FREE_RIDE × meanRide`, with `meanRide` =
  mean length of the plan's lifts divided by the speed. Neutral by construction (≈ 15 s). Check
  `Le Petit Bois S1 visitors/day 60–110`, which is already at the upper limit (111).
- Bottleneck (new, **reported only** at first): `rhoPeak = 0.35 × visitors / (capacity of the village's departure
  lifts × 40 s)`, which gives `waitPeak` with the same curve. It is displayed in verbose mode and in the summary.
  The weight in the mood stays at 0 until in-game telemetry (step 9) has calibrated it. The plans (`PLANS`) mark the
  first lift of each village as `access`.
- `extraLift`: when `rhoPeak > 1`, the scripted player first doubles the main access, like the `morningRush`
  advice.
- `lift-check.mjs`: not concerned (geometry). We rerun it to make sure nothing moved.

**Step 9 — Telemetry and verification**
- `__peakside.liftReport()` (console) prints a table per lift: role, importance, `vSki[4]`, `trap`, rides by level,
  average and maximum wait, turned away, switches, abandons, missed returns. Also add `__peakside.flowReport()`:
  laps per visitor, % of explorers who saw at least 2 sectors, share of time in queues, hourly queue histogram.
- Scenarios to play and targets:
  1. **Le Petit Bois**: carpet, T-bar, then a detachable chairlift whose top only leads to a red run. Target: 0
     beginner rides on the chairlift (today > 0), carpet queue at its maximum between 9 and 10 am, then falling.
  2. **Two parallel lifts** at the same base: mean queue gap `|q1 − q2| / (q1 + q2) < 0.3`, and queue switches > 0
     as soon as a queue exceeds 15 s.
  3. **Val Mélèze**, two villages joined by a single link: rides on the return link between 15:00 and 16:30 above
     2× the morning average; missed returns > 0 if its throughput is low; ≈ 0 after doubling. `returnRush` advice
     displayed, then gone.
  4. **Aiguille Blanche**: 30 to 60 % of skiers see at least 2 sectors; measure laps per visitor (today about 2).
  5. **Well-built resort**: displayed average wait between 3 and 8 min, time in queues between 8 and 20 %.
  6. **Determinism**: two games with the same seed give the same night reports over 3 days.
  7. **Performance**: `_computeDynamic` under 10 ms with 60 lifts; 1,200 skiers at 60 fps as before.
- `node tools/balance-sim.mjs`: all PASS. `node tools/lift-check.mjs`: unchanged.

**Step 10 — Saves and documentation**
- Saves:
  - Nothing new is saved per skier (they are recreated on load: `rebuildFromState → clearAll`), nor per lift
    (runtime statistics).
  - `stats.today.lift = {waitSum, rides, presenceSum, balks, missedReturns}` is created **lazily** (reads
    `|| 0`), with a default value added in the `save.js` migration.
  - History entries get the optional fields `wait` and `queueShare`.
  - No `STATE_VERSION` or `terrainVersion` increment.
- Documentation: GDD §4 and §6 (roles, enjoyment per minute, return to the village, perceived time) and a "Lift
  model" amendment in ARCHITECTURE.md (new graph and lift APIs).

---

## 6. Open questions for the owner
- **Laps per day.** With the current compression, a 2,600 m gondola takes the whole day, and the summit of Aiguille
  Blanche (2–3 chained lifts) is out of reach for a skier who arrives at 10 am. The new model makes this
  consistent: gondolas become **main arteries**, not loop lifts. If telemetry shows fewer than 1.5 laps per visitor
  on the big maps, I propose a global factor `LIFT_SPEED_SCALE ≈ 1.5`, which also speeds up the cabins on screen
  (readable from afar in RTS fashion). The length of the day must not be touched: the short day is a pillar of the
  design.
- **A "Smooth day" mission** (≥ 300 visitors and < 10 % of time in queues) would make the queue a positive
  objective. It would need a new identifier placed carefully in `MISSIONS`.
- **A "Flow" layer** (thickness of the lift lines according to rides, colour according to role) would be the
  natural follow-up to the queue labels once the model is in place.
