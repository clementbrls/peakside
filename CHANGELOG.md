# Changelog

## Unreleased

- **New versions show up much faster**, and by themselves: about half a second after opening the game instead of several seconds and a click on "Update". Never during a game: the switch waits for the title screen.
- **Cleaner piste junctions.** Where pistes meet, cross or overlap, the snow is now drawn in one piece: rounded corners, a continuous coloured border around the junction, and no more slivers of ground or bits of border in the middle. Already-drawn pistes too; their route, colour and length do not change.
- **Lakes freeze and thaw.** Ice follows the temperature at each lake's altitude and the lake's size: high lakes are frozen and snow-covered from December, the big reservoirs close later, from the shore inwards, and open again in spring. Games already started on a resort with lakes get it too.
- **Pistes are flatter from side to side.** The ground is levelled across green and blue pistes (less on reds, not on blacks), with a snow bank on each side. Already-drawn pistes too; their colour, length and slope do not change. The banks are lit like the mountain around them, without dark edges.
- **Goals you can act on.** The objective card shows the next thing you can build or improve; goals that only need time (a profitable season, a first investor...) move to the background and are still ticked and rewarded.
- **The next star in words.** The objective card says what is still missing for the next star (one line on phones, tap to open it).
- **"Show me" for the first chairlift** suggests converting a drag lift when that is cheaper than a new chairlift.
- **Real piste bridges over the road.** A piste that crosses the road climbs a snow ramp and passes over it on a bridge with railings, skiers on top and cars underneath (it used to run into a concrete box). Already-drawn pistes get their bridge when the game loads; length, slope and colour of the piste do not change. Where there is no room (the piste ends at the road, or a building or a station is in the way), the piste crosses at road level.
- **Loading a game saved during the day: the skiers are still there**, on the pistes and at the lifts, instead of an empty resort until the evening. Older saves too.
- **The evening no longer hangs at 18:00 on big resorts**: lifts keep carrying down the skiers who need one to get home, and the night comes after one minute at most.
- New game: the "oldest autosave will be replaced" question opens in the middle of the screen, even when the menu is scrolled down.
- **Messages that agree with each other.** Skiers only complain about hard snow or long waits when the Visitors panel and the lift signs say so too, and waiting for the lifts to open no longer counts as a queue. Goals are ticked as soon as they are reached, not at night. In sandbox, every marketing campaign is available and a new star no longer "unlocks" lifts you already have. The new-game screen counts skiers per week, like the rest of the game.
- **Real lakes and dams on the Real Resorts** (Chevril, Lac de Tignes, Oule, Cleuson, Verney...), at their real place and outline, in 3D, on the resort tiles and on the piste map. New games only: games already started keep their ground.
- **Sandbox on a real resort: start with the resort already built.** Its real lifts and pistes (OpenStreetMap) are in place from the first day, with basic services; the bare mountain is still one click away on the new-game screen.

## 0.9.0 — public beta (20 December 2026)

First public release of Peakside, a relaxed low-poly ski-resort manager that runs in the browser (installable, and it works offline). This is a **public beta**: the game is complete and playable, but it will keep evolving. **Feedback is welcome**: the "Report a bug" link (menu, settings, error screen) opens GitHub issues.

**Build your resort**
- Six maps: Le Petit Bois, Val Mélèze, Aiguille Blanche, Les Trois Hameaux, and two big maps with the **real relief of the Alps**: "Uncharted Valley" (a random one of about fifty valleys) and "Real Resorts" (start at the village and road of an actual resort).
- Pistes drawn point by point (green, blue, red, black: the colour follows the real slope), six kinds of lifts (magic carpet, drag lift, chairlifts, gondola), buildings (café, restaurant, rental, ski school, rescue, lodgings), decor, terraforming, forests to clear.
- Land is bought as you build; distant sectors and glaciers open up with stars.
- **Big maps: one linked ski area.** A gondola or a fast chairlift carries skiers to the distant sectors, which finally get their share of the traffic. Each extra linked sector adds a **"Linked domain"** bonus (+6 % visitors per sector, up to +30 %), shown in Resort → Visitors. A lift's panel shows its share of the resort's rides.

**Skiers who live their day**
- Every skier is simulated: level, mood, tiredness, cold, queues, meals, rental, lessons, falls, rescue. A ski day is **4 to 6 rides** per skier. The **café** sells hot drinks against the cold (the restaurant only half-warms them up).
- Weather, natural and made snow, grooming, north / south exposure, night, event days, a 20-week season with holidays and varying crowds.
- Difficulty no longer depends on graphics quality: 3,000 skiers are always simulated, and quality only changes how many are drawn.

**Economy**
- Passes, food, rental, lessons, tourist tax; maintenance, grooming, snowmaking, pisteurs; marketing campaigns, building upgrades, snow fences.
- Bank (loans of any amount, debt ceiling depending on stars), savings goal, investors who build lodgings, goals with bonuses that double as the tutorial.
- Stars and reputation, weekly report, season review, recommended pass price.

**Read your resort**
- Demand gauges, "Why N visitors?", mood overlay, resort log, "Show me" help.
- **Shareable piste map**: an illustrated poster of your resort (N / E / S / W views, unfolded, top-down), to download as a PNG or share.

**Play your way**
- Mouse, trackpad (pinch to zoom), keyboard (arrows / WASD, shortcuts) and touch; compact toolbar and a phone-friendly interface.
- **Online co-op (beta)**: 2 to 4 players on the same resort, with a 6-letter code.
- Installable (PWA) and playable offline; file export / import; battery saver; French and English (numbers, money and distances follow the language); fully generated music and sounds.
- **Reliable saves**: one autosave per game (the last 3 games are kept), also when you quit, switch tabs or close the page; "Continue" resumes the latest; if something goes wrong, a calm screen lets you export your game. **Saves made with 0.9 will keep loading in later versions (0.9.x and 1.x).**
