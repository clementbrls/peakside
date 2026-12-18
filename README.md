# Peakside

A chill low-poly ski-resort builder that runs in the browser (Vite + three.js).

**Play:** https://clementbrls.github.io/peakside/

Build lifts, draw pistes, place cafés and rental shops, and grow a small resort while keeping the books balanced. French is the main language; English is also included.

## Run locally

```sh
npm install
npm run dev
```

## Build

```sh
npm run build
```

Every push to `main` builds the game and publishes `dist/` to the `gh-pages` branch, served by GitHub Pages (see `.github/workflows/deploy.yml`).

The game is an installable web app that plays offline: after one visit with a connection, the browser keeps every file (service worker, see `src/pwa/`) and the game starts without a network; only multiplayer needs the internet.

## Docs

- `docs/GDD.md`: game design
- `docs/ARCHITECTURE.md`: code structure
- `docs/FUN.md`: what makes the game fun, and the plan to get there
- `tools/balance-sim.mjs`: economy balance check (`node tools/balance-sim.mjs`; `--pace`: weeks without a purchase)
- `tools/autoplay.js`: a scripted player plays the real game in the browser (`npm run dev`, then in the console `const ap = await import('/tools/autoplay.js'); ap.summary(await ap.autoplay({ weeks: 40, price: 'cap' }))`)
- `tools/dem/build.mjs`: builds the real-terrain assets (`public/terrain/`, `src/config/demZones.js`) from Copernicus DEM GLO-30 tiles; `tools/dem/sheet.mjs`: contact sheets of the placed maps; `tools/dem/roads.mjs`: builds the real roads of the resorts (`src/config/resortRoads.js`) from an OpenStreetMap (Overpass) extract

## Credits

Real relief of "Vallée inconnue" and "Stations réelles": produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved. The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.

Roads of "Stations réelles" (`src/config/resortRoads.js`): derived from OpenStreetMap data, © OpenStreetMap contributors, available under the Open Database License (ODbL), https://www.openstreetmap.org/copyright.
