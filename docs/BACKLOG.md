# Peakside — backlog

Updated for the 0.9 public beta. The first backlog (after the first playtest and a look at player feedback on similar
ski-resort builders) is done; what is left is the list below, which leads to 1.0. Design notes: `docs/FUN.md`, `docs/REVIEW.md`.

## Done for the 0.9 beta (was "must have")
- **Lift upgrade in place** (info panel: pick a higher lift type, same stations, pay the difference, queue kept).
- **Lift station move** (lift tool edit mode, live preview, extra cost only) and piste editing (move / remove points).
- **Undo** (Ctrl+Z and the "Undo" button, full refund; multiplayer: each player undoes their own actions).
- **Queue visibility**: queue labels at the lift bottoms (people · wait), "Queues" view, complaints and toasts when a
  lift is overloaded.
- **Stuck / lost skiers**: skiers with no piste left walk back, "lost skiers" line in the station panel, unconnected
  pistes / lifts flagged on the map, problem icons (long queues, closed pistes, injured skiers, full buildings).
- **Looser build rules**: cable lifts only block at their stations (ground lifts along their line), buildings may sit
  next to pistes.
- **Readable UI** (larger text, GUI scale setting) and a **phone layout** (bottom sheets, "More" sheet, cards that
  fold to pills while a build tool is in use, "Tap" wording on touch screens).
- **Camera**: starts angled over the village and the lower mountain, zoom to the cursor, Google-Earth style keys.
- **Visual polish**: faceted snow, pastel dawn / dusk, night lights; the first morning of a game is shown in
  late-morning light (the opening screen was a dull dawn).
- **Hints**: "Show me" objectives as a tutorial, "Why N visitors?", mood view, insight toasts, the news journal.
- **Autosave**, save slots, file export / import, offline play (PWA), battery saver, co-op multiplayer (beta).
- **Performance**: fixed pool of simulated skiers (the quality only sets how many are drawn), `tools/perfprobe.js`,
  `tools/quality-check.js`.

## Done since the 0.9 beta
- **Mood breakdown**: Resort > Visitors shows what pleases or annoys skiers, by cause, with the places to fix.

## Next (after the beta, towards 1.0)
1. **Map size per resort**: the real-terrain maps all use the same 9.6 km square; size it to each resort (small
   family resorts vs. big linked domains), with the land prices and the start money to match.
2. **Deferred features**: what was left out of the 0.9 beta on purpose, e.g. a star bonus (prime) when a star is won, season
   projects with a reward (see `docs/REVIEW.md`).
3. **Next-star card**: always show what the next star needs (and how far the resort is), not only in the Objectives
   tab.
4. **Visible investors**: the lodgings investors build appear on the map with their guests and what they bring,
   offers easier to compare.
5. **Highlights ("moments forts")**: replay-like moments of the week (first full lift, record day, a rescue, a
   celebrity), in the weekly report and the journal.

## Nice to have
- Performance test with 50 lifts / 80 pistes / 1200 skiers on the largest map, on a mid-range phone.
- A TURN relay (or a fallback) for multiplayer on networks where peer-to-peer fails.
