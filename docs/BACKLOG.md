# Peakside — polish backlog (after first playtest + genre research)

Lessons from public player feedback on similar ski-resort builders: piste tracing feel is the #1 delight; the #1 frustration is not being able to edit/move/upgrade lifts and runs; lift placement by trial and error; shallow late game; lag with many lifts; no autosave; stuck skiers; tiny UI text; building-placement rules too strict.

## Must have (next pass)
1. **Lift upgrade in place**: info panel "Améliorer" → pick a higher lift type, same stations, pay the difference (new cost − 50% of old cost), connections preserved, queue kept.
2. **Lift station move**: lift tool edit mode (like piste edit) — click a station handle, click new spot, live preview, pay only extra cost.
3. **Undo** (Ctrl+Z + button in tool options bar): undo the last construction within 30 s real time, full refund.
4. **Queue visibility**: small floating label above each lift bottom station with queue length, colored green/orange/red by estimated wait; toast + complaint when a lift is overloaded; optional "Files d'attente" overlay toggle in the toolbar.
5. **Stuck/lost skiers**: a visible "?" bubble over lost skiers, auto-recovery (walk to nearest node), and a station-panel line "X skieurs perdus aujourd'hui — vérifiez les liaisons".
6. **Pistes may cross under cable lifts** (only ground lifts/stations block). Buildings may sit right next to pistes and at lift tops (only overlap is forbidden).
7. **Readable UI**: base font ≥ 15 px, HUD numbers larger, tooltips ≥ 14 px.
8. **Camera**: start angled (pitch ~0.6) framing the village + lower mountain; smooth zoom-to-cursor.
9. **Visual polish**: snow facets visible at midday (stronger directional light contrast / slight vertex color variation per face), thinner piste borders, softer pastel dawn/dusk.
10. **Problem heatmap / hints**: station panel "Conseils" list generated from today's complaints (e.g. "Les débutants manquent de pistes vertes près du village", "Le Téléski du Col sature : ajoutez une remontée ou améliorez-la").

## Nice to have
- Performance test with 50 lifts / 80 pistes / 1200 skiers on the largest map.
- Mobile: tool option bars & tooltips readable on touch.
