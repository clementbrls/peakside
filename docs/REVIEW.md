# Peakside: game design review (December 2026)

Sources: GDD, FUN, BACKLOG, ARCHITECTURE, the code in `src/config`, `src/sim`, `src/ui` and `src/input`, and
`node tools/balance-sim.mjs` (6 seasons, 5 games per map, with and without `--events`). This simulator follows a
"reasonable" scripted player: the ceilings it reaches are hints, not proof. The figures quoted come from it unless
stated otherwise.
The redesign of lift choice and queues is entrusted to another designer. It is not covered here; we only point out
where it plugs in (§2.2, §2.5).

---

## 1. Verdict

Peakside already has what is most expensive to build: a real toy (spline run drawing, hand-drawn relief, individual
skiers who think out loud) and a well-made "fun pass" layer (F1 to F4): objective card, "Show me", emotion bubbles,
floating +€, non-blocking night report, events.

The problem lies underneath, in the **structure** of the economy and of progression:

- **After season 1 or 2, there are no more interesting decisions.** Money piles up, the stars plateau on an
  average-mood criterion that is hard to read, and the end of the season poses no new stakes.
- **Several levers have a single answer**, so they are not decisions: ticket price, decoration, event choices.
- **The richest systems weigh very little on the game.** Snow closes the resort about one day per season. Multiple
  villages do not change the rules. Investors act without the player.

Today it is a very beautiful Snowtopia fitted with a spreadsheet that solves itself. To become a "Two Point of the
snow", two things are missing: **objectives specific to each map** and **an economy where lift capacity matters**.

---

## 2. Problems, ranked by impact on fun

### 2.1 No game arc: the mid-game and end-game are empty (impact: very high)

**Why it hurts.** In Two Point or Islanders, every level has a finish line and some pressure. In Peakside, once the
network is laid out, you watch the resort run. Money becomes a mere score.

**Evidence (balance-sim).**
- Les Trois Hameaux: 775 k€ → 1.46 M€ in S5, then 1.46 M€ → **3.05 M€** in S6, with **0 €** invested in S6 (the
  construction plan is exhausted). Le Petit Bois: 0 € invested in S6, 601 k€ in the bank.
- Reputation plateaus at 65–68 on the big maps, 73–78 on the small ones. Yet ★4 requires a reputation of 72 and ★5
  of 84 (`maps.js:139-142`, `maps.js:178-182`). Result: **★3 in S6** at Aiguille Blanche and Les Trois Hameaux. The
  gondola (★4) and the palace are therefore never unlocked, although the GDD (§7) makes them "the big objective of
  season 5+".
- The `stars5` mission pays 0 € (`balance.js:277`). After it, the list is empty.
- The season summary is limited to a recap and a chart (`reportModal.js:286-330`): no grade, no objective for the
  next season. The off-season is an empty screen.

**Fix: "map contracts" (size M).** Each map gets 3 tiers of objectives (bronze, silver, gold), with a season limit
for gold. At least one objective per map must be **specific to its terrain** (§2.7). The bronze tier unlocks the
next map, in place of "★2". At the end of the season, display a grade (season ★, objectives met) and offer 2 or 3
"season projects" to choose from: a challenge with a bonus, for example "+15 % visitors during the winter
holidays", "a red run from the summit", "0 lost skiers". We also need prestige spending that serves a purpose:
reservoir (§2.6), large-area link (§2.7), run homologated for a race.

### 2.2 The economy is upside down: lifts cost, services pay (impact: very high)

**Why it hurts.** The core of the game is laying out lifts. Yet economically it is the worst possible decision, and
the player ends up feeling it.

**Evidence.**
- Demand does not depend on lift throughput. The formula `market = map.market × (…attract) × pf × wf × sf × cal`
  contains no capacity term (`demand.js:165`). The number of visitors only depends on the km of connected runs,
  reputation, services and price.
- Payback times measured by the simulator (season 3):

  | Map | Restaurant | Rental | School | Detachable 4-seat chairlift | Gondola |
  |---|---|---|---|---|---|
  | Le Petit Bois | 18 d | 12 d | 21 d | 2.1 seasons | 3.3 seasons |
  | Aiguille Blanche | **4 d** | **3 d** | **4 d** | 5.2 seasons | **7.8 seasons** |

  The GDD aims at "1 to 3 seasons" for every investment. We are off target in both directions.
- Services are counted as present/absent (`servicesScore`, `demand.js:79-88`). A single restaurant is enough for the
  score.

**Fix (size M, to do together with the queue redesign).**
1. Introduce a **comfortable capacity**: the sum of the throughputs of the connected lifts, multiplied by the
   opening window. Beyond it, demand saturates, or the fair price drops.
2. Cap service revenue by the real capacity of the buildings, including for virtual visitors (§2.5).
3. Aim by simulation for: services repaid in 0.5 to 1 season, detachable chairlifts and gondola in 1.5 to 3
   seasons, on all maps.

### 2.3 Ticket price has a single answer (impact: high, fix S)

**Why it hurts.** In a management game, price is the most telling decision. Here there is one fixed good answer, and
the displayed advice ("fair price") is not even that answer.

**Evidence.** Elasticity is 1.3, capped at 1.6 (`balance.js:169`). An elasticity above 1 means that **lowering the
price always raises revenue**, up to the cap. Calculation with a fair price of €29 (Val Mélèze, S3):

| Price | Visitors | Ticket revenue | Revenue with €25 of extras per skier | Mood on arrival |
|---|---|---|---|---|
| €20 (0.7 × fair price) | ×1.60 | 32.0 | **72.0** | **+6.2** |
| €29 (fair price) | ×1.00 | 29.0 | 54.0 | 0 |
| €40 | ×0.66 | 26.3 | 42.8 | −7.6 |

Setting the price at about 70 % of the fair price gives **+33 % revenue, +60 % visitors and +6 mood** for every
skier (`skiers.js:587`). It also raises reputation and the visitor record, hence the stars. The slider goes up to
€120 although the fair price never exceeds €35.

**Fix.**
- Take an elasticity below 1 around the fair price, and stronger beyond 1.3 times the fair price.
- Make price the **crowd regulator**: after the queue redesign, a low price must fill the queues.
- Show an estimate "visitors / revenue / wait" while adjusting (Two Point style).
- Bring the slider back to 0–60 €.

### 2.4 Progression has cheap loopholes (impact: high, fix S)

**Why it hurts.** The stars rest on km of runs, reputation and the visitor record. The first two criteria can be
bought for almost nothing. As soon as a player finds the loophole, progression loses its meaning.

**Evidence.**
- **Overlapping runs.** Run validation does not check any overlap (`pistes.js:388-400`). Two runs on the same
  corridor count twice in the star km and in the supply. A run costs about €8/m (`COST_PER_M2` 0.5 × width 16). The
  6 km of ★5 at Le Petit Bois therefore cost about €50k if stacked.
- **Decorative fir trees.** Each time a skier reaches a new node, they gain half of the decoration bonus, capped at
  6 (`skiers.js:808-815`, `DECORATION_MOOD_CAP`, `balance.js:110`). 30 fir trees at €50 (€1,500) at the foot of a
  lift give **+3 mood on every lap** to all skiers. A well-suited run gives +6. Since reputation follows average
  mood, the cheapest path to ★4 and ★5 is to plant fir trees. Mood/price ratio: the fir tree (0.004 mood per €) is
  4 times more profitable than the igloo (0.001). The other decorations therefore have no interest.

**Fix.**
- Measure "unique" km (centre-line coverage, deducting overlaps beyond 50 %), or refuse a run that covers another
  by more than 60 %.
- Decoration: at most one bonus per zone per skier per day, diminishing returns, and an inverted mood cost (a fir
  tree = background scenery, not a lever).

### 2.5 Virtual visitors and the graphics setting distort the game (impact: high, fix M)

**Why it hurts.** The graphics quality setting changes the difficulty. Moreover, on the big maps, a large share of
the visitors pay without ever consuming capacity.

**Evidence.**
- `maxAgents` is 300, 700 or 1200 depending on quality (`balance.js:281-283`, `skiers.js:136`). Beyond the cap, a
  visitor is "virtual" (`skiers.js:1127-1143`). They pay ticket, meals, rental and school as soon as **one**
  building of each type exists, with no queue and no seat. In the evening, they receive the average mood of the
  real skiers (`skiers.js:305-312`).
- Agent slots are freed when a skier goes home. The share of virtuals therefore depends on the number of skiers
  present **at the same time**: estimate to be confirmed in game with `skiers.stats.virtual`. But with 1,000 to
  2,400 visitors per day on the big maps, almost all arrived before 11 am, a cap of 300 or 700 agents is bound to
  be reached at peak hours. Result: fewer real agents, shorter queues, a higher average mood, and this mood applies
  to all visitors, virtual ones included.

**Fix.** Route virtual visitors through an **aggregate capacity model**, the very one that the simulator and the
queue redesign will have to define. Make this model independent of the graphics setting: quality decides how many
agents we **display**, not how many we **simulate**.

### 2.6 Snow and weather: a very beautiful model that asks for almost no decisions (impact: medium to high, fix M)

**Why it hurts.** The GDD devotes a whole page to snow, and `snow.js` + `weather.js` total 490 lines. Yet the player
has almost nothing to arbitrate: snow acts as background noise.

**Evidence (simulator, days per season).**
- Domain fully closed: 0 to 0.6 day. Partial closures: 0 to 1.2 days. "Poor" run bottoms: 0 to 1.4 days.
- Average snow at run bottoms: 54 to 88 cm. The snow factor is then about 1 (`SNOW_FACTOR`).
- We start with 40 cm at the village, +22 cm per 100 m (`balance.js:233-234`). The domain is therefore open from
  day 1.
- Exposure (sunny / shady side) exists **only in rendering** (`terrain.js:503-505`). The run snow model depends only
  on altitude. Val Mélèze's "gentle sunny side, steep shady side" has no gameplay effect.
- Snowmaking is placed once, then runs on its own. Grooming is the **first expense item** on the big maps (€12.7k
  per day at Les Trois Hameaux in S5, more than the lifts), but it is a switch that nobody touches and whose effect
  on mood (`qualityFactor`, at most ±3) is not visible.
- Events confirm it: paying for protective grooming during a thaw costs −9 % of the day's revenue, against −5 % if
  the event is ignored. The benefit (6 cm) almost never counts.

**Fix.**
- **Lean season start**: 15 to 20 cm at the village. "Open the domain before Christmas" becomes a first
  mini-objective, which rewards snowmaking and high runs.
- **Exposure**: melt is multiplied by 1.4 on sunny sides and by 0.7 on shady sides. Val Mélèze thus gains a real
  choice (the sun pleases skiers, the shady side keeps the snow).
- **Limited snowmaking**: a reservoir, purchasable and upgradable, supplies X m³ per night. The player chooses the
  priority runs.
- **Grooming**: a simple plan (all runs / main runs / none) with a visible effect, for example a "bumpy run"
  thought and the quality displayed on the run ribbon.

### 2.7 Maps and villages play the same (impact: medium to high, fix M)

**Why it hurts.** You unlock a map to **play differently**. Here, only the scale and the relief change.

**Evidence.**
- The same list of 20 missions is used everywhere, with just a bonus multiplier (`rewardScale`).
- The star criteria are the same (reputation, km, visitor record). Only the thresholds vary (`maps.js:62-68` and
  following).
- Villages are mere spawn points, weighted by the length of runs reachable from each (`graph.js:152-156`). The
  market is shared across the whole map. **Linking** Les Trois Hameaux through the Col du Villard brings in nothing
  more than developing each valley separately.

**Fix.**
- **Clientele per village**: each village brings its share of the market and its clientele. For example, Saint-Ours
  family-oriented (many beginners), Les Arolles for experienced skiers, Le Villard "day-trip" (no lodging but
  price-sensitive).
- **"Large area" bonus** when two villages are linked on skis in both directions: +X % of the fair price and a
  shared market.
- **Star criterion specific to each map**, for example:
  - Val Mélèze ★3: link the Combe d'Or.
  - Aiguille Blanche ★3: an 800 m vertical descent, from the summit to the village.
  - Les Trois Hameaux ★3: the three villages linked.

  This is simple to code (add a `stars[i].extra` field in `maps.js`) and gives each map an identity.

### 2.8 The objective card stays stuck on waiting missions (impact: medium, fix S)

**Why it hurts.** The "one objective at a time" rule (FUN §2) is excellent, provided that the objective depends on
the player.

**Evidence.** The card displays the first mission not done (`objectives.js:269-275`). Yet `profitableSeason`
progresses at the pace of the season days (`objectives.js:163`). Placed in 11th position, it immobilises the card
for about twenty days, i.e. about 1 h 20 of play at ×1, just when the player most needs a heading. Other missions
are just as passive:
- `firstInvestor`: depends on the investors' luck.
- `repayLoan`: pushes the player to take on debt just to tick a box.
- `visitors1` and `visitors2`: it is enough to wait for a holiday day.

Finally, `profitableSeason` does not count construction (`economy.js:327`): the mission is almost automatic.

**Fix.**
- The card displays the next **actionable** mission. Passive missions become an "in progress" line under the card.
- Replace `repayLoan` and `profitableSeason` with missions that require building, for example "a red run of more
  than 600 m" or "no queue over 2 min during a holiday day".

### 2.9 Events are pretty but their choices are obvious or have no effect (impact: medium, fix S to M)

**Evidence (`--events`, player who always answers versus player who ignores everything).**

| Event | If accepted | If ignored |
|---|---|---|
| Slalom | **+20 %** | 0 % |
| Festival | +11 % | +2 % |
| Breakdown: repair | −3 % | 0 % |
| Thaw: protect | −9 % | −5 % |

The "powder day" is not an event: it is an automatic weather bonus.

Over 3 seasons, the money gap between the two players stays modest: €384k against €372k at Aiguille Blanche. The
answer is therefore always the same: accept the events that pay, refuse those that cost. This is not a dilemma.

**Fix.**
- Offer events that **require building**, with a deadline, for example "a FIS race wants a homologated 500 m black
  run within 5 days" or "a club of 40 beginners arrives on Saturday: a carpet and a school are needed at the
  village".
- Give the remaining choices a real opportunity cost, for example closing your best run during a holiday day.

### 2.10 Investors act without the player (impact: medium, fix M)

**Why it hurts.** Lodging accounts for 7 to 22 % of revenue (simulator). It appears at random (20 % or 6 % chance
per night, `balance.js:187-188`), at an automatically chosen spot. The player has no say. Yet growing the village
is one of the genre's great pleasures (Islanders, Two Point).

**Fix: investor offers.** Example: "A hotelier offers 80 beds: they want flat land within 60 m of a blue run
*ski-in*. Designate a plot within 3 days." The player keeps the free-of-charge approach intended by the GDD, but
decides where, when, and on what condition. We can also add competing offers (chalets or hotel, not both).

### 2.11 Building does not say what it earns (impact: medium, fix M)

**Why it hurts.** The magic of Islanders lies in the **score displayed before placing**. Peakside shows validity
(length, vertical, link) but not the effect on the resort. The player places, waits a day, then reads the report.

**Fix.** While placing, display an estimated-effect label, based on `computeOffer` and `fairTicketPrice`, which
already exist:
- for a run: "+0.6 km blue · +18 visitors/d · fair price +€1";
- for a lift: "serves 3 runs · 1,900 pers./h · estimated queue −40 %".

### 2.12 Nothing is really at stake (impact: medium, solved together with 2.1)

There is no game over, a loan costs a fixed 10 % interest (`balance.js:212-218`) and overdraft only blocks
construction. This is consistent with a "chill" game. But combined with the §2.1 problem, there is neither risk to
take nor bet to win. Map contracts (§2.1) bring the missing gentle tension: a deadline, a missed tier, not a
defeat.

### 2.13 Note: the GDD is out of date (fix S)

GDD versus code: `supply^0.7` versus 1.0; fair price `12 + 30·supply + 6·stars` versus `8 + 16·supply +
2.2·stars`; floor 0.1 versus 0.06; reputation 0.4/0.6 versus 0.3/0.7 (`balance.js:161-168`); debt €150k per star
versus €180k; run width 10–50 m (default 20) versus 8–36 m (default 16). §9 still cites a Lodging button. A wrong
GDD misleads future contributors and agents.

---

## 3. Owner decisions I would question

1. **"Money is central."** This is only true in season 1. After that, money serves as a score. Two options:
   - keep money under tension throughout the game (profitable but expensive lifts, prestige spending);
   - or accept that it becomes secondary, and make contracts and stars the real currency.

   Today, the game does not choose.
2. **"The fair price displayed as advice."** It gives the player the answer, and this answer is wrong (§2.3). It is
   better to show the **consequences** of a price (crowd, queues, mood) than a target to copy.
3. **"100 % automatic lodging."** It was a good idea to remove tedious management. But it also removed a building
   decision. Offers to arbitrate (§2.10) keep the simplicity without the passivity.
4. **"Stars = reputation + km + visitor record, never lost."** Each of these criteria is problematic:
   - reputation is an average of mood that is slow to move (`LERP 0.12`, i.e. a half-life of about 6 days) and
     opaque to the player;
   - km are inflated by stacking runs;
   - the record is set on a single holiday Saturday.

   The stars should reward **the shape of the domain**: colours, vertical, links, capacity.
5. **"Detailed physical snow."** Either we give it real consequences (§2.6), or we simplify it. As it stands, it is
   the most expensive system for the fewest decisions.
6. **"Same missions on all maps."** It is better to follow the Two Point model: each level tells its own story.
7. **"A 30-day season at 4 min per day"**, i.e. about 2 h per season at ×1. This is acceptable only if the season
   has highlights prepared in advance. We would need:
   - a **visible calendar** ("Winter holidays in 4 d");
   - an off-season that becomes **the moment of big decisions** (projects, contracts, investor offers);
   - possibly 20-day seasons if the content does not keep up.
8. **Gameplay depending on the graphics setting** (§2.5). This is not a deliberate choice but a side effect, and it
   must be fixed before any fine balancing.

---

## 4. Recommended order of work

1. **Integrity patches (S, about 1 to 2 days).**
   - Run overlap in km and supply.
   - Decoration bonus per zone and per day.
   - Price elasticity below 1 around the fair price, slider 0–60 €.
   - Objective card that skips passive missions.
   - GDD update.

   Goal: have the simulator and playtests measure the real game and not its loopholes.
2. **Capacity ↔ revenue (M), paired with the queue redesign.**
   - Comfortable capacity in `computeDemand`.
   - Virtual visitors routed through an aggregate model, independent of graphics quality.
   - Service revenue capped by capacity.
   - Rebalance until the simulator shows paybacks of 0.5 to 3 seasons for **everything**.

   Add to the simulator a check "never more than X M€ with nothing to build".
3. **Map contracts + star criterion specific to each map + graded season summary (M).**
   This is the work item that repairs the mid-game and end-game, replayability and the identity of the maps (§2.1,
   §2.7, §2.12). It is the most profitable for fun.
4. **Snow that matters (M)**: lean season start, exposure, reservoir, grooming plan. Val Mélèze and Aiguille
   Blanche become puzzles different from Le Petit Bois.
5. **Narrative building decisions (M)**: investor offers to arbitrate, events with building and a deadline,
   estimated-effect labels while placing (§2.9 to §2.11).

Link with the lift redesign: work items 2 and 3 depend on the queue model chosen. We must decide together on the
**capacity metric** (rides per hour, average wait), because it must serve three things: demand (§2.2), price (§2.3)
and virtual visitors (§2.5).
