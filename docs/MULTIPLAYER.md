# Peakside — Multiplayer (co-op)

## Decisions (agreed with the project owner)

| Topic | Choice |
|---|---|
| Mode | Co-op: 2 to 4 players run **the same resort** (same cash, same stars) |
| Network | P2P WebRTC through **PeerJS** (free public matchmaking server), works on GitHub Pages |
| Joining | **6-letter code** (menu → Multiplayer → Join), at **any time** (even in season 3) |
| Rights | **Everyone is equal** (build, demolish, prices, loans, land) |
| Time | **The host decides** (pause / speed). Guests see the speed but cannot change it |
| Blocking windows | **The host closes them for everyone** (report, end of season) |
| Event choice | **Whoever clicks first** decides for everyone |
| Presence | Live cursors, constructions in progress visible, pings on the map (Alt + click) |
| Activity feed | **Big things only**: loans, pass price, demolitions, spending ≥ 50 k€ |
| Undo (Ctrl+Z) | **My own actions only** |
| Saving | **For everybody** ("Multiplayer" slot); anyone can relaunch it as host |
| Start | New game **or** a save (including a solo game) |
| Host leaves | **Another player becomes host** (lowest player number), the game goes on |
| Balance | Same as solo |
| Identity | Nickname + colour chosen in the Multiplayer menu |
| Skiers | **Same numbers, approximate skiers**: each screen simulates its own skiers; the host is the authority for money, time, weather and stars |

## Architecture (`src/net/`)

- `index.js`: entry points (`hostGame`, `joinGame`, profile). Only `profile.js` (nickname, colour, limits) is in the
  main bundle: `start.js` (and everything else, PeerJS included) loads the first time a room is opened or joined, so
  a solo player never downloads it.
- `transport.js`: PeerJS (imported on demand). The host registers as `peakside-v1-<CODE>-<gen>`; `gen` goes up at each host
  migration (the code does not change). A guest probes `gen` 0..7 and keeps the highest one that answers.
- `session.js`: the room: role, players (`slot` 0..3, name, colour), handshake (same `PROTOCOL` and same
  `BUILD` required), relay, heartbeat, host migration. Survives the menu → game transition.
- `sync.js` (`game.net`): plugged into the game:
  - **Optimistic local actions**: `pistes/lifts/buildings/decorations.create|update|remove|upgrade|relocate`,
    `zones.buy`, `undo.undo`, `economy.setTicketPrice` are wrapped. Each top-level call snapshots the
    **replicated state** before/after and sends the **difference** (entities added / changed / removed,
    `terrainEdits` and `removedTrees` appended, zones, price, loans, missions, events, id counters, Δmoney).
    The host applies and relays; the others apply through each system's `netAdd / netChange / netRemove`.
  - **Host calls** (RPC): `economy.takeLoan / repayLoan`, `dailyEvents.choose`, run on the host only
    (first come, first served); the difference comes back to everyone.
  - **Host snapshot** (1 Hz): the whole "simulation" state (money, time, weather, reputation, stars, stats,
    missions, loans, events…) + live entity fields (snow, quality, open…). A fingerprint of the
    constructions every 5 s → automatic resync if a guest has diverged.
  - **Host pause**: `hp` {hold, away} (a blocking window holds its clock / its tab is in the
    background) goes out with each snapshot and immediately when it changes (`t: 'hp'`). On a guest, `hold`
    also holds the clock (`clock.netHold`) and a pill under the clock explains the stop ("Paused by the host",
    "The host is away…", and "Waiting for the host…" at night once the evening card is closed).
  - **Day / night**: only the host computes demand, the night (weather, economy, investors, goals) and the end
    of the season; it sends `night` (report), `season`, then `day` (the day's demand) when it moves on.
  - **Ids**: `allocId(state)`: player 0 uses `state.nextId`, player k ≥ 1 uses `k·10⁶ + counter`
    (`state.idSlots`), so there is no collision when two players build at the same time.
- `presence.js`: cursors, constructions in progress (ghosts), pings (Alt + click). The activity feed ("big
  things only": demolitions, loans, prices, spending ≥ 50 k€) is in `sync.js`. Toasts produced on
  the host by a host call (loan, event choice) are sent back to the player who clicked (`fx`).
- UI: `ui/menu.js` (Multiplayer screen), `ui/netPanel.js` (room pill under the HUD + room panel),
  texts in `locales/*/net.js`. Autosave to the `mp` slot while a room is open.

On a guest, the systems check `game.net?.isGuest`: no night, no demand, no events, no
goals, and money only moves through the player's own actions (the rest comes from the host). Host migration
reloads nothing: the new host just flips these flags.

## Status: "Beta"

Multiplayer carries a **Beta** label (the menu's Multiplayer button, the header of the Multiplayer screen) and a
warning sentence (Multiplayer screen, "Open the game" panel in game): the connection goes through a public
matchmaking server, and everybody needs the same version of the game. The choice rests on evidence: all the basic
scenarios below pass, with no lasting sync gap and no console error.

**Same version required**: the handshake sends `PROTOCOL` (2) and `BUILD`, the hashed file name of the
`session.js` module in the production build (`start-<hash>.js`: it changes with any change to the
game, since this chunk imports the main bundle by its hashed name). A player on another version is refused
with the "both of you, update it" message instead of silently diverging. In dev, everybody has
`session.js`: no blocking.

## What was tested (December 2026, dev build, 2 then 3 players)

Test bench: a page with 3 game iframes (each iframe = one PeerJS peer), game loop driven by a
timer, actions made by the real systems ("Show me" suggestions build like the player does), state
compared screen by screen (constructions, money, stars, time, weather, loans, price, `_hash` fingerprint).

| Scenario | Result |
|---|---|
| Host a new game, join by code (≈ 2 s) | OK |
| Solo game in progress → "Open the game", a friend joins ("Uncharted Valley" map, week 1) | OK |
| Host a save (Multiplayer slot), the others join; no id collision afterwards | OK |
| Constructions from two / three sides (lifts, pistes, buildings, decor, ~60 entities) | OK, identical everywhere |
| Simultaneous constructions by the 3 players (15 decor items + 3 pistes in the same second) | OK |
| Money, stars, weather, time, speed (the host decides; a guest is refused with a message) | OK (money gap < 1 s of income between two snapshots) |
| Event card: first click wins (host and guest at the same time), a guest's choice alone | OK |
| Night report / end of season: the host closes for everyone, the host's "Start the next season" | OK |
| Loans in steps (a guest borrows, the "steps of 10 k" refusal is sent back to the guest, the host repays) | OK |
| Savings goal: personal (never sent, kept in each player's save) | OK |
| "Advance to the goal" / "Go to tonight": host only (guest refused), guests follow | OK |
| Digest: on the host only | OK |
| Undo (Ctrl+Z) of one's own actions (building, lift + bought land given back on both sides) | OK |
| Demolition (activity feed for the others); upgrading / renaming a piste / lift | OK |
| Land purchase with a lift (sector map), undo gives it back | OK |
| Investor offer: card for everyone, a guest accepts and places, the card disappears everywhere | OK |
| Mountain restaurant on a terrace (`terrainEdits` with `fall`): relief identical to the centimetre | OK |
| The host closes their tab → the next player becomes host in ~0.5 s, the 3rd reconnects, the game goes on | OK |
| A guest closes their tab then comes back with the code | OK |
| Forced divergence on a guest → automatic resync (fingerprint every 5 s, 2 misses) | OK (~10 s) |
| Save on each side then relaunch the Multiplayer slot | OK |
| Different version (hello with another `BUILD`) | refused, "version" message |
| PeerJS server unreachable | menu: "Could not reach the matchmaking server…" (≈ 0.5 s); in game: "Could not open the game online (matchmaking server unreachable)", the game goes on solo |
| Performance (~45 entities) | snapshot 3.5 kB/s, welcome state ~10 kB, capture + diff of one action < 0.1 ms, guest → host → guest relay 3-4 ms locally |

Fixed during these tests: the 7 "Could not connect to peer" messages PeerJS wrote as console errors at each
connection (normal probing of the host generations): `debug: 0`; more precise network-failure message; strict
version check (above).

## Known limits

- PeerJS's public matchmaking server (and its public TURN servers) has no availability guarantee; on
  some very locked-down networks (corporate, some 4G sharing) the direct connection can fail.
- If the host's tab goes to the background, the game pauses for everybody (the browser freezes
  the tab). Likewise, a blocking window open on the host (star earned, pause menu, loan confirmation)
  stops time for all; guests see time frozen with no explanation.
- On a guest, the night card closes by itself after its countdown (toast "The host will move on")
  so the guest waits for the host with nothing on screen. Same if they click "Start the next season".
- Skiers are simulated by each screen (same numbers, not the same skiers); per-piste counters
  (the week's rides) are the screen's own.
- No lock: two players can build in the same place at the same moment (both constructions
  exist). List order can differ after a resync (no effect).
- Checked on the dev build with peers in the same browser, not between two distant machines.
