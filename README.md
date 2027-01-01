<div align="center">

# Peakside

**A chill low-poly ski-resort builder that runs in your browser.**
Draw pistes, build lifts, welcome thousands of tiny skiers and keep the books balanced.

### [▶ Play / Jouer — clementbrls.github.io/peakside](https://clementbrls.github.io/peakside/)

No install, no account. Works on desktop and phones, installable and playable offline. French and English.

> **Public beta (0.9).** The game is complete and playable, and still evolving. Found a bug or have an idea? [Report it](https://github.com/clementbrls/peakside/issues/new). Saves made with 0.9 will keep loading in later 0.9.x and 1.x releases.

![A busy resort on a sunny day](docs/media/hero.webp)

</div>

<p align="center">
  <img src="docs/media/resort.gif" alt="Skiers riding the lifts and skiing down" width="720">
</p>

## Features

- **Six maps**, including two big ones with the **real relief of the Alps** (Copernicus DEM): *Uncharted Valley* (a random one of ~50 ski valleys) and *Real Resorts* (start at the village and road of an actual resort, then draw everything yourself).
- **Build freely**: pistes drawn point by point (colour follows the real slope), six kinds of lifts, cafés, restaurants, rentals, a ski school, lodgings, decor, terraforming. Land is bought as you build; far sectors and glaciers open with your stars.
- **A linked domain on the big maps**: gondolas and fast chairs carry skiers to far sectors, and every extra linked sector brings +6 % visitors (up to +30 %).
- **A living skier sim**: every skier has a level, a mood, tiredness and cold, and rides 4 to 6 lifts a day with queues, meals, lessons and sometimes a fall. The café sells hot drinks against the cold. The difficulty does not depend on your graphics quality.
- **Weather and snow**: snowfall, melt, snow cannons, grooming, north / south exposure, nights, a 20-week season with holidays.
- **Economy**: passes, food, rentals, lessons, upkeep, marketing, bank loans, investors who build lodgings, stars and reputation, weekly and season reports, objectives that double as a gentle tutorial.
- **Read your resort**: demand gauges, "why N visitors?", mood overlay, a news journal, "Show me" hints.
- **Shareable piste map**: an illustrated poster of your resort (N / E / S / W, unfolded or top-down views), exported as PNG or shared.
- **Co-op multiplayer (beta)**: 2 to 4 players on the same resort with a 6-letter code (peer-to-peer, no server of ours).
- **Trustworthy saves**: one autosave per game, a calm error screen that exports your game, file export / import.
- **Offline and installable** (PWA), battery saver, procedural music and sounds, **FR / EN** (numbers follow the language).

<table>
  <tr>
    <td width="50%"><img src="docs/media/build-lift.webp" alt="Choosing a lift to build"><br><sub>Pick a lift, see its throughput, length and price.</sub></td>
    <td width="50%"><img src="docs/media/piste-map.webp" alt="The shareable piste map poster"><br><sub>The piste map poster, ready to share.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/snowfall.webp" alt="Snowfall at dawn over the village"><br><sub>Snowfall at dawn over the village.</sub></td>
    <td width="50%" align="center"><img src="docs/media/phone.webp" alt="The game on a phone" height="420"><br><sub>Touch controls and a compact layout on phones.</sub></td>
  </tr>
</table>

## Controls

The full list (with your own keyboard layout) is in the game: **Menu → Settings → Controls**.

| | Camera | Actions |
|---|---|---|
| **Mouse** | drag = pan, wheel = zoom, right-drag / Shift-drag / Alt-drag = orbit, Shift + wheel = tilt | click to place, Enter to validate, Esc or right-click to cancel |
| **Trackpad** | two fingers = pan, pinch = zoom, Shift / Alt + two fingers = orbit | same as the mouse |
| **Touch** | one finger = pan, two fingers = zoom and rotate | tap to select and place |
| **Keyboard** | arrows or WASD / ZQSD = pan, Shift + arrows or Q / E = rotate, Shift + up / down = tilt, + / − or PageUp / PageDown = zoom, N = north up, U = top-down, R = reset | 1 … 7 = tools, R = rotate a building, [ ] = piste width, Backspace = remove last point, P = pipette, Del = demolish, Ctrl + Z = undo, Space = pause, Shift + 1 … 4 = speed |

The mouse wheel / trackpad behaviour can be forced in the settings.

## Run locally

```sh
npm install
npm run dev      # dev server with hot reload
npm run build    # production build in dist/
npm run preview  # serve the production build
```

Every push to `main` builds the game and publishes `dist/` to the `gh-pages` branch, served by GitHub Pages (see `.github/workflows/deploy.yml`). The game is an installable web app that plays offline: after one visit the browser keeps every file (service worker, see `src/pwa/`); only multiplayer needs the internet. That first visit downloads about 9 MB (code, real-terrain data, font) so the game can then run offline.

**Developer mode**: add `?dev` to the URL (e.g. `http://localhost:5173/?dev`) to get the test panel (time, weather, snow, money, visitors…; F9 or Ctrl+Shift+D shows / hides it). It is a cheat panel, so it is not in the settings and lasts only for that page load; `?dev=0` turns it off.

## Development

```sh
node tools/save-check.mjs        # released saves still load (CI)
node tools/balance-sim.mjs       # aggregate economy model, balance targets (CI)
npm run playtest -- --quick      # the headless bot engine (tools/playtest): bots play the real game in Node, PASS / FAIL targets (CI)
npm run playtest                 # full matrix: 6 maps x 4 bots x 2 seeds x 3 seasons, report in playtest-out/
node tools/playtest/fidelity.mjs # headless vs the real page (Vite + headless Chrome): same numbers within noise
```

`npm run playtest` runs the real simulation without a browser (`createGame({headless: true})`) and lets bot players (`good`, `average`, `greedy`, `idle`) build and run resorts season after season; options `--maps --strategies --seeds --seasons --jobs --override`. It writes `playtest-out/latest.{json,md,html}`: stars, reputation, cash, visitors, rides per skier, where the skiers' day goes, waits, mood, leave reasons, income split and payback of lifts vs services. See `docs/ARCHITECTURE.md` "headless game and bot playtests" to add a bot or a target.

## Multiplayer

Co-op games are peer-to-peer (WebRTC): the players' browsers talk to each other directly, and the public [PeerJS](https://peerjs.com/) server (a third-party service, not run by this project) is only used to find each other with the 6-letter code. There is no TURN relay, so some networks cannot connect (corporate or school networks, some mobile / 4G connections, symmetric NAT). As with any peer-to-peer connection, the players of a game can see each other's IP address.

## Project structure

Source is in `src/` (three.js scene, simulation, UI), assets in `public/`, scripts in `tools/`. Start with the docs:

- `docs/GDD.md`: game design
- `docs/ARCHITECTURE.md`: code structure
- `docs/FUN.md`: what makes the game fun, and the plan to get there
- `docs/LIFT_MODEL.md`: lift throughput and queue model
- `docs/BACKLOG.md`: what is next, from the beta to 1.0
- `docs/REVIEW.md`: design review notes
- `docs/MULTIPLAYER.md`: co-op design and network protocol
- `CHANGELOG.md`: what is in each release
- `tools/balance-sim.mjs`: economy balance check (`node tools/balance-sim.mjs`; `--pace`: weeks without a purchase)
- `tools/playtest/`: headless game + bot players (`npm run playtest`, see Development)
- `tools/autoplay.js`: a scripted player plays the real game in the browser (`npm run dev`, then in the console `const ap = await import('/tools/autoplay.js'); ap.summary(await ap.autoplay({ weeks: 40, price: 'cap' }))`)
- `tools/dem/build.mjs`: builds the real-terrain assets (`public/terrain/`, `src/config/demZones.js`) from Copernicus DEM GLO-30 tiles; `tools/dem/sheet.mjs`: contact sheets of the placed maps; `tools/dem/lakes.py`: real lakes and dams (`src/config/lakes.js`); `tools/dem/roads.mjs`: builds the real roads of the resorts (`src/config/resortRoads.js`) from an OpenStreetMap (Overpass) extract; `tools/dem/domains.mjs`: builds their real lifts and pistes (`public/domains/`, sandbox start) from an extract made by `tools/dem/overture.py`

## Credits

Real relief of "Uncharted Valley" and "Real Resorts": produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved. The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.

Roads, lakes, dams, lifts and pistes of "Real Resorts" (`src/config/resortRoads.js`, `src/config/lakes.js`, `public/domains/`): derived from OpenStreetMap data, © OpenStreetMap contributors, available under the Open Database License (ODbL), https://www.openstreetmap.org/copyright.

Built with [three.js](https://threejs.org/) (MIT), [Vite](https://vite.dev/) (MIT), [PeerJS](https://peerjs.com/) (MIT) and the [Nunito](https://fontsource.org/fonts/nunito) font (SIL Open Font License 1.1). The full licence texts of everything the game ships are in [`public/THIRD_PARTY_LICENSES.txt`](public/THIRD_PARTY_LICENSES.txt) (also linked from Settings → Credits).

Peakside is not affiliated with any ski resort; the names of real resorts are used descriptively.

## Licence

Code: [MIT](LICENSE) — anyone can use, modify and redistribute it, including commercially. The OpenStreetMap-derived road, lake, lift and piste data stays under the ODbL and the Copernicus relief data under its own terms (see the exceptions at the end of [LICENSE](LICENSE)); bundled libraries and fonts keep their licences.
