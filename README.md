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

## Docs

- `docs/GDD.md`: game design
- `docs/ARCHITECTURE.md`: code structure
- `docs/FUN.md`: what makes the game fun, and the plan to get there
- `tools/balance-sim.mjs`: economy balance check (`node tools/balance-sim.mjs`)
