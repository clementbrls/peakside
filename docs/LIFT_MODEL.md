# Peakside — choix des remontées et files d'attente (modèle cible)

> Objectif : un modèle **réaliste** (les skieurs font ce que font de vrais skieurs) et **lisible** (le joueur voit
> pourquoi une file se forme, comprend ce qui rend une remontée importante, et peut agir). Coût calcul faible,
> déterministe (`game.rng`), aucun changement de sauvegarde bloquant.

En une phrase : chaque remontée reçoit, à chaque changement du réseau, une **fiche de valeur** (dénivelé skiable
par niveau, variété, accès à d'autres secteurs ou villages, rôle de retour). Chaque skieur a un **plan de journée**
(son village, son goût pour l'exploration, sa confiance s'il débute). Il choisit la remontée qui lui donne le plus
de **plaisir par minute**, en voyant les files. Il peut renoncer, changer de file ou rentrer à temps. Le joueur voit
tout cela dans le panneau de la remontée, dans les pensées des skieurs et dans les conseils.

---

## 1. Diagnostic du modèle actuel

### 1.1 Le choix est local et myope (`src/sim/skiers.js` `_decide`, l. ~801)
- Le poids d'une remontée vaut `CHOICE_WEIGHT[liftFitness]`, divisé par `1 + attente/45`, multiplié par le confort,
  par ×0,25 pour un débutant au téléski et par ×0,8 si c'est la même que la dernière.
  `liftFitness` (`graph.js`) ne dit qu'une chose : « il existe en haut **au moins un** segment de piste de cette
  couleur ». Une remontée qui ouvre 150 m de verte et une autre qui ouvre 3 km de pistes vers un autre village
  ont donc **exactement le même poids**. Le dénivelé, la longueur, la variété, l'accès à un autre secteur ou village,
  le rôle de seule voie de retour et le moment de la journée sont ignorés.
- **Bug de réalisme important.** Le masque `e.mask` (`graph.js` `_computeDynamic`, « lift masks ») descend à travers
  des pistes de **n'importe quelle difficulté**. Prenons un sommet qui ne mène qu'à une noire, laquelle finit sur une
  verte : le masque contient le vert, la remontée obtient fitness = 2 pour un débutant, il monte, puis il est coincé
  en haut. Il prend alors la noire (−18 d'humeur, « trop dure ») ou rentre chez lui (`nothingForMe`). Un sommet sans
  descente adaptée devrait être **inutile** pour ce niveau, pas idéal.
- Anti-répétition systématique (×0,8 sur la même remontée, ×0,35 sur la même piste) : personne ne fait « sa »
  boucle préférée toute la matinée, alors que c'est le comportement le plus courant en vrai.
- Aléa ×0,6–1,4 sur des poids de 0,005 à 1 : les écarts de valeur sont écrasés par l'aléa ou par le filtre fitness.

### 1.2 Les files : seuils incohérents, perception absente, patience qui ne joue pas
- Le même concept a **sept seuils différents**, tous en secondes de simulation (s-sim) :
  `PATIENCE = 150` (skiers.js), `/45` (choix), `queueFreeSeconds = 15` (balance.js), `SAT_WAIT = 90` (lifts.js),
  `QUEUE_WAIT = 18` (advice.js), `QUEUE_ON/OFF = 18/11` (problemIcons.js), `QL_GREEN/ORANGE = 20/60`
  (networkMarkers.js).
- **Unités affichées contradictoires** : pour une file de 45 s-sim, le panneau affiche « 45 s » (`fmtSeconds`),
  l'étiquette « 45 s », mais le skier pense « **118 minutes** de queue » (`onBoard` : `wait × MIN_PER_S`).
- `PATIENCE = 150` s-sim représente 82 % de la fenêtre d'ouverture (183 s-sim) : elle ne se déclenche presque
  jamais. Quand elle se déclenche, `a.leaving = true` : le skier **quitte la station** pour une file abandonnée.
- Personne ne « regarde » la file avant de s'y engager, ni ne change de file pour une remontée parallèle vide.
  La file n'influence que faiblement le poids (/1+w/45), donc des files de 90 s se forment à côté d'une remontée vide.
- Les tables de route (nourriture, retour) utilisent un coût de file fixe `LIFT_QUEUE_COST = 20` : on va
  manger ou rentrer par une remontée saturée alors qu'une alternative vide existe.

### 1.3 Fin de journée et villages
- `routeTo('home')` est multi-source : on rentre au village **le plus proche**, pas à celui où l'on a garé sa voiture
  ou dormi. Il n'y a donc **aucun flux de retour** : les liaisons entre vallées n'ont aucune valeur l'après-midi,
  la « vague de 16 h » sur le télésiège qui repasse le col n'existe pas, et rater la dernière remontée n'a aucune
  conséquence. C'est pourtant une des dynamiques les plus marquantes des grands domaines reliés.

### 1.4 Échelle de temps (à garder en tête pour tout le reste)
- 1 s-sim = 2,625 min d'horloge. Les remontées tournent 183 s-sim par jour (8:30–16:30).
- **Modèle « journée de ski » (déc. 2026, GDD « Rythme d'une journée de ski »)** : les vitesses ne sont plus réalistes
  en m/s-sim. Câbles × 6,5, ski × 5 (× `PISTE.SKI_SPEED` 8 / 10,5 / 13 / 14,5), marche × 9, le tout × le rythme de la
  carte (`pace` : 1 au Petit Bois, 1,3 à Val Mélèze, 1,4 à Aiguille Blanche / Vallée inconnue / Stations réelles, 1,6 aux Trois Hameaux). Un téléski de 490 m se monte en
  ~12 s-sim, un tour complet prend ~30 s-sim.
- Un skieur fait **4 à 6 montées par jour** (balance.js : `ESTIMATED_RIDES_PER_VISITOR: 4,5`, mesuré 4,2–5,8 avec
  `tools/laps-check.js`). Les intervalles d'embarquement sont ÷ 2,5 (débit × 2,5) et tous les temps de file de `QUEUE`
  ÷ 2,5 (patience de base 16 s-sim, attente tolérée 3,2 s + 0,048 × montée, vert 8 s, orange 24 s) ; une minute
  ressentie = 1,6 s-sim. Fatigue 0,08–0,16 par piste : rarement 1 avant 16:30.
- **Débits** (`LIFTS[type].seats / interval`, au rythme 1 ; × le rythme de la carte, voir `liftFlow`) : tapis 2,5 skieurs/s (1 place, 0,4 s) · téléski 2,08 (2 places, 0,96 s) · TSF2 2,86 (2 places, 0,7 s) · TSD4 5,0 (4 places, 0,8 s) · TSD6 6,67 (6 places, 0,9 s) · télécabine 8,0 (8 places, 1,0 s : recalculé, 6,67 avec 1,2 s). Intervalles resserrés du paquet « balance2 » pour que le haut débit pèse ; l'écartement visuel des sièges suit (vérifié à ×1 : pas de chaîne continue ; ×4 non vérifié).
- Les nombres en s-sim des sections suivantes (patience 40–60 s, seuils 20 / 60 s, `PLAN_HORIZON` 480…) datent du
  premier modèle : les valeurs en vigueur sont celles de `balance.js` (`QUEUE`, `CHOICE` : `PLAN_HORIZON` 180,
  `RETURN_MARGIN` 10, `PLAN_SLACK` 24, `WALK_COST` 12 ; `graph.js` : `BOARD_SKI_K` [2 ; 1,2 ; 1 ; 1]).
- Une décision compte moins qu'avant (un tour = 1/5 de la journée, plus la moitié), mais l'attente reste jugée
  **par rapport au tour qu'elle permet**, pas en absolu.
- Embarquement : `lifts.tick` embarque une fois par véhicule parti pendant le pas (jusqu'à 8 par pas), l'intervalle
  d'un tapis (0,4 s ÷ rythme) étant plus court qu'un pas de simulation à ×4.

### 1.5 Ce que voit le joueur, et l'outil d'équilibrage
- Le panneau d'une remontée montre longueur, dénivelé, débit, file, attente et montées. Il ne dit ni **à quoi sert**
  la remontée, ni **pour qui**, ni **pourquoi** elle est vide ou saturée. Le conseil `queue` est générique
  (« ajoutez une remontée ou remplacez-la »), qu'il y ait une alternative ou non.
- `tools/balance-sim.mjs` additionne la capacité de toutes les remontées (`liftRides`) : un goulet unique (l'artère
  du village) est invisible, et doubler une artère n'a pas plus d'effet qu'une remontée isolée au fond d'un vallon.

---

## 2. Pourquoi une remontée compte plus qu'une autre (en vrai) → ce qu'on calcule

| Facteur réel | Grandeur calculée (sur le graphe) | Effet en jeu |
|---|---|---|
| Dénivelé skiable par montée (« le tour vaut le coup ») | `vSki[L]` : dénivelé de la meilleure descente **compatible** avec le niveau L, pondéré par l'adéquation et la qualité de neige | attire selon le plaisir par minute |
| Variété au sommet | `nVar[L]` : nombre de pistes distinctes compatibles dans le bassin | bonus jusqu'à +60 % |
| Adaptée au niveau, **y compris pour redescendre** | `trap[L]` : aucune descente compatible jusqu'à une remontée ou un village | ×0,02 : les débutants n'y montent pas |
| Porte d'un secteur ou d'un autre village | `unlock[L]` : mètres de pistes compatibles inaccessibles depuis les villages **sans** elle | « importance », alerte de goulet |
| Seule voie de retour | `strand` et `returnFor[h]` : zones qui ne peuvent plus rentrer au village h sans elle | rôle « Retour », vague de fin de journée |
| Départ au village (artère du matin) | `baseBottom` contient un village et `unlockShare` ≥ 25 % | rush du matin, rôle « Artère » |
| Temps de montée, confort | `rideTime`, `comfort` | coût en temps, bonus de confort |
| Altitude et neige (fin de saison) | `vSki` utilise la qualité des pistes ouvertes | en avril, le flux monte vers les remontées hautes |
| Restaurant au sommet | tables de route vers `food` (déjà) | pic de midi |
| Débit × dénivelé (indicateur de l'industrie : dénivelé transporté par heure) | `thr × rise` | « capacité confortable » de la station |

---

## 3. Modèle proposé

### 3.1 Précalculs sur le graphe (`graph.js`, à chaque `_computeDynamic`)
Ces calculs ont lieu uniquement après une construction, un changement d'ouverture, de vent, une fermeture des
remontées ou un début de journée. Ils sont gratuits dans la boucle de jeu. N = nombres de nœuds, L = 4 niveaux.

**a) Descente compatible depuis chaque nœud** : tableaux `vDown`, `tDown` (Float32Array N×4) et `exitOK` (Uint8Array N×4).
- Arête piste e, niveau L : `f = FIT[L][e.difficulty]`.
  - f = −2 : arête exclue.
  - f = −1 : tolérée seulement si `e.len ≤ CHOICE.HARD_TOL` (60 m, « le petit passage bleu sur la verte »).
  - Gain `g = max(0, −e.dy) × FIT_W[f] × (0,7 + 0,3·qualité)`, avec `FIT_W = {2: 1, 1: 0,7, 0: 0,25, −1: −0,6}`.
  - Temps `t = e.len / (PISTE.SKI_SPEED[L] × 0,8)`.
- Arête marche : `g = 0`, `t = e.cost`. Les remontées sont ignorées (on parle de **descente**).
- Un nœud est une **base** s'il a une arête remontée sortante ou s'il est un village. Pour une base, `exitOK = 1`.
- DP sur les nœuds triés par altitude croissante (`_yOrder`, calculé dans `_build`), en **2 passes** pour absorber
  les petites marches montantes (≤ 12 m) :
  `vDown[n] = max_e (g + vDown[to])`, `tDown` suit le chemin retenu, `exitOK[n] |= exitOK[to]`.

**b) Fiche de valeur de chaque remontée** (`e.val`, sur l'arête `lift`), avec `top = e.to` :
- `vSki[L] = vDown[top][L] × (1 + 0,12 × min(5, nVar[L] − 1))`.
- `nVar[L]` : pistes distinctes compatibles atteignables depuis `top` par descente. DFS avec tampon, sans
  traverser de remontée.
- `tDown[L]` = `tDown[top][L]` et `trap[L] = !exitOK[top][L]`.
- `unlock[L]` : on fait un BFS depuis les villages sur les arêtes utilisables et compatibles, **en excluant
  cette remontée**, puis `unlock[L]` = (mètres compatibles atteints avec elle) − (sans elle).
- `unlockShare = Σ_L LEVEL_MIX[L] × unlock[L] / domaine[L]` (0..1). C'est « l'importance » montrée au joueur.
- `returnFor` (masque de bits par village) : on refait la BFS inverse depuis chaque village h sans la remontée. Si
  des nœuds atteints depuis h ne peuvent plus revenir à h, le bit h est mis. `strand` = mètres de pistes concernés.
- `baseBottom` et `baseTop` : les **secteurs** (voir c), et `alts` : jusqu'à 3 remontées « parallèles ». Une
  remontée est parallèle si sa gare aval est à 1 marche au plus, qu'elle mène au même `baseTop` ou que
  `vSki ≥ 0,7×` celui de celle-ci (sert au changement de file).
- `basesAhead[L]` (Uint32) : bits des secteurs atteignables depuis le sommet en 2 remontées au plus, avec des
  descentes compatibles (sert à l'exploration).
- **Rôle principal**, par priorité, pour l'UI et les pensées :
  1. `access` (« Artère ») : `baseBottom` contient un village et `unlockShare ≥ 0,25`.
  2. `return` (« Retour vers {village} ») : `returnFor` non nul pour un village qui n'est pas dans `baseBottom`.
  3. `link` (« Liaison vers {secteur} ») : `baseTop ≠ baseBottom`.
  4. `beginner` (« Débutants ») : tapis, ou `!trap[0]` sans rouge ni noire au sommet.
  5. `loop` (« Boucle »).

**c) Secteurs** : une base est un groupe de gares aval et de villages reliés à pied. Chaque nœud reçoit
`sector[n]` = la base qu'il rejoint en descente au moindre coût. C'est **un seul Dijkstra inverse multi-source à
étiquettes**, sur pistes et marches. Nom d'un secteur :
- le village s'il en contient un ;
- sinon le lieu nommé le plus proche (nouveau champ facultatif `areas: [{x, z, nameKey}]` dans `maps.js`, par exemple
  « Combe d'Or », « Plan du Roc », « Col du Villard ». Ces noms existent déjà dans les descriptions des cartes) ;
- sinon « Secteur du {nom de la plus grande remontée} ».

**d) Routes par village** : `routeHome(h)`, un Dijkstra par village (3 au plus), plus `routeTo('home')` multi-source
gardé comme secours. **Coûts vivants** : toutes les `QUEUE.ROUTE_REFRESH` (8 s-sim), le coût de chaque arête
remontée devient `rideTime + waitEma`. On relance seulement les 5 + H Dijkstra (moins de 1 ms sur ~2 000 nœuds),
pas les fiches de valeur.

Coût de l'ensemble : ~60 remontées × 4 niveaux × (V + E ≈ 3 000) ≈ 0,7 M opérations, soit moins de 10 ms. Si on
dépasse 16 ms sur Aiguille Blanche, on déplace `unlock` et `returnFor` dans `_build` (topologie seule) et on les
invalide paresseusement à l'ouverture ou à la fermeture.

### 3.2 Le skieur : profil et plan de journée (champs d'`Agent`, tirés à `spawn`)
| Champ | Valeur | Rôle |
|---|---|---|
| `home` | index du village d'arrivée (pour un client logé : village le plus proche du logement) | il doit y **rentrer** |
| `explore` | `rng()` (0 = habitué, 1 = explorateur) | goût pour les secteurs nouveaux ou pour « sa » boucle |
| `conf` | débutant : 0 si « grand débutant » (50 %), sinon 1 ; autres niveaux : 1 | tapis d'abord, puis vertes |
| `visited` | bits des secteurs visités aujourd'hui (Uint32) | nouveauté |
| `favLift`, `favGain` | remontée du tour qui a le plus fait monter l'humeur | boucle préférée |
| `abandons`, `banLift`, `banUntil` | abandons de file du jour | renoncement, pas de départ immédiat |
| `returning` | rentre au village (plan de fin de journée) | patience ×2, routes vers le village |

**Phases de la journée** (horloge du jeu) :
- **Matin (< 10:30)** : « on monte ». Bonus `1 + 0,3 × vSki/vSkiMax` (premières traces). Tout le monde part d'un
  village, d'où le **rush du matin sur les artères**.
- **Milieu de journée** : boucles et exploration. Entre 11:45 et 13:15, la faim augmente ×1,8, ce qui donne le
  **creux de midi** dans les files et le pic des restaurants. C'est un levier facultatif : la consommation de repas
  par skieur ne change pas.
- **Après 14:00** : plan de retour (§3.5). Les remontées qui éloignent du village perdent leur attrait.

**Grands débutants** : tant que `conf < 1`, le tapis ×4 et les autres remontées × `conf`.
`conf` augmente de +0,25 par tour de tapis, +0,15 par verte et +0,5 après un cours. Résultat visible : le tapis
bouchonne à 9 h, puis les débutants « diplômés » partent sur le télésiège des vertes. Une **école** désengorge le
tapis : c'est une synergie lisible.

### 3.3 Choix d'une remontée : plaisir par minute
Pour chaque arête remontée ℓ candidate (déjà fournie par `_gather`, avec le coût de marche `cc`) :

```
V      = vSki[ℓ][L]                                          // « mètres de plaisir » du tour
T      = WALK_AV·cc + WAIT_AV·Tperçu + rideTime·(1 − 0,08·comfort) + tDown[ℓ][L]
rate   = V / T                                               // dénivelé plaisir par seconde
U      = rate × Accès × Plan × Confort × Habitude × Bruit
Accès  = 1 + explore·(0,6·[baseTop ∉ visited] + 0,3·min(1, popcount(basesAhead[L] & ~visited)/3))
Plan   = matin : 1 + 0,3·vSki/vSkiMax ;  après 14:00 : clamp((tRestant − tRetourDepuisSommet)/60, 0,05, 1)
Confort= (1 + 0,06·comfort) × (débutant au téléski ? 0,3 : 1) × (tapis et conf<1 ? 4 : conf ou 1)
Habitude = ℓ == favLift ? 1 + 0,5·(1 − explore) : (ℓ == lastLift ? 1 − 0,3·explore : 1)
Bruit  = 0,75 + 0,5·rng()
poids  = (U / RATE_REF)^SHARPNESS × (trap[L] ? 0,02 : 1) × (nœud avec piste compatible ? MIXED_LIFT : 1)
```
Constantes de départ : `WALK_AV = 1,5`, `WAIT_AV = 2,0`, `RATE_REF = 1,5`, `SHARPNESS = 1,5`, `MIXED_LIFT = 0,35`.
`WAIT_AV` vient d'un résultat classique des études de transport : le temps d'attente est ressenti environ deux fois
plus long que le temps de trajet.

- **Pistes** : on garde le poids actuel (`CHOICE_WEIGHT[fit] × qualité`), avec trois ajouts.
  - Anticipation : `× (0,6 + 0,4·min(1, (−dy + vDown[to][L]) / 150))`.
  - Fin de piste sans issue pour ce niveau (`!exitOK[to][L]`) : `× 0,05`. Les skieurs ne descendent plus dans un
    cul-de-sac.
  - Piste pas encore skiée aujourd'hui (8 dernières pistes en mémoire) : `× (1 + 0,3·explore)`.
- **Nœud mixte** (gare intermédiaire) : `MIXED_LIFT = 0,35` fait qu'environ 75 % des skieurs continuent à descendre
  et 25 % refont le haut. On le règle avec la télémétrie (§5, étape 9).
- **Liaison** (remontée sans piste propre à son sommet : `!trap && !(vSki > 0) && vLink > 0`) : son trajet est réparti sur
  `CHOICE.LINK_LAPS = 3` tours au sommet (`_scoreLift`, `src/sim/skiers.js`), c'est-à-dire que `vLink` est divisé par 3 : un
  skieur qui monte par une télécabine vers un secteur éloigné compte y faire environ trois descentes avant de revenir. Sans
  cela, une liaison valait un seul tour et les secteurs lointains n'étaient jamais choisis.
- `nothingForMe` (« rien pour moi ») est désormais calculé sur `!trap` et `vSki > 0`, et non plus sur le meilleur fit.

Exemple, à une base avec un téléski (V = 200, montée 100 s, descente 60 s) et un TSD4 (V = 200, montée 50 s,
descente 60 s). Files vides : environ 30 % / 70 %. Si le TSD4 a 40 s d'attente (comptée ×2), on passe à environ
50 % / 50 % ; à 60 s, à environ 58 % / 42 %.
**Les files s'équilibrent d'elles-mêmes** et le joueur voit le téléski reprendre du service.

### 3.4 Files : perception, renoncement, changement de file, patience
- **Attente perçue**. Un skieur voit la longueur de la file, pas le débit :
  `Tperçu = N × (0,7/thr + 0,3/1) × lognormal(σ = 0,25)`.
  - Pour une remontée lointaine (plan de retour, `basesAhead`), on utilise `waitEma` : l'attente « que l'on sait »
    depuis les tours précédents.
  - Pensée positive si l'attente réelle est inférieure à la moitié de l'attente perçue (« La file du TSD6 avance
    vite en fait ! ») : cela récompense le haut débit.
- **Patience personnelle**, calculée au moment de rejoindre la file :
  `Pmax = 40 s × clamp((V/120)^0,4, 0,6, 1,8) × [1,2 | 1 | 0,9 | 0,85]_niveau × (pas d'alternative ? 1,5 : 1)
  × (returning ? 2 : 1) × (0,75 + 0,5·humeur/100)`, bornée entre 15 et 150 s-sim.
  On attend plus longtemps pour la télécabine du sommet que pour un tapis, et plus encore quand c'est le seul chemin
  du retour.
- **Renoncement à l'arrivée** : si `Tperçu > Pmax`, le skieur ne rejoint pas la file. Il refait son choix avec cette
  remontée interdite pendant 40 s. Le compteur `rt.balks` est incrémenté (« refoulés »). Pensée « Trop de monde au
  {name}, je prends le {alt} » si une alternative existe.
- **Changement de file** : toutes les 2 s, si `reste = index/thr > 15 s` et qu'une remontée de `alts` a
  `attente × 1,6 < reste`, le skieur quitte la file et marche vers l'autre. Compteur `rt.switches`. Pensée
  « Ça n'avance pas, je file au {alt} ».
- **Abandon** (attente > Pmax pendant la file) : humeur −3, pensée `impatient`, puis **nouveau choix** (pas de
  départ). Interdiction de 40 s. Au 2ᵉ abandon de la journée, 40 % de chances de rentrer (« ras-le-bol »).
- **Humeur liée à l'attente** : l'attente tolérée croît avec le trajet.
  `libre = 8 + 0,12 × rideTime` ; humeur `−0,15 × max(0, attente − libre)` (même pente qu'aujourd'hui). Pour un trajet
  typique de 60 s, `libre ≈ 15 s`, comme aujourd'hui : l'effet est **neutre** sur l'équilibrage.
- **Statistiques par remontée** (lifts.js, non sauvegardées) :
  - `waitEma`, moyenne glissante avec τ = 20 s ;
  - `hourWait[9]` (moyenne par heure, 8 h → 16 h) ;
  - `ridesByLevel[4]` ;
  - `balks`, `switches`, `abandons`, `peakQueue`.

### 3.5 Retour au village et dernière remontée
- À chaque décision après 14:00 :
  - `tRetour = routeHome(home).dist[nœud]` (s-sim, files comprises) ;
  - `tEmbarque` = temps jusqu'à l'embarquement dans la **dernière** remontée de cette route (trajet + sa file ;
    `homeRoute().board`) : 16:30 ne borne que cet embarquement, la montée et la descente au village peuvent finir
    après (déc. 2026 : comparer `tRetour` entier interdisait toute la journée un versant dont le retour passe par
    une remontée, p. ex. la face nord du Petit Bois) ;
  - `tRestant = (LAST_RIDE_MIN − minutes) / MIN_PER_S`.
  - Si `tEmbarque + 25 + 20 %` atteint ou dépasse `tRestant` et que la route passe par une remontée, le skieur passe en
    `returning` et pense « Il faut rentrer à {village} avant la fermeture ! ».
- Départ normal (fatigue, 16:30, humeur basse) : route vers **son** village. Le multi-source sert uniquement de
  secours.
- **Retour raté** (plus de route vers son village, mais une route vers un autre) : il rejoint le village le plus proche
  et prend la **navette** (disparition). Humeur −8, pensée « Raté la dernière remontée vers {village}, retour en
  navette… », plainte `missedReturn:{liftId du goulet}`, `stats.today.lift.missedReturns++`. On reste dans un jeu
  « chill » : ni perdu, ni bloqué, mais visible et coûteux pour la réputation.
- Le goulet est la remontée de la route de retour qui avait le plus grand `waitEma` au moment de l'échec. C'est elle
  que le conseil nomme.

### 3.6 Unités : une seule échelle de « temps ressenti »
- Tous les seuils sont regroupés dans `QUEUE` (balance.js), en s-sim.
- Un seul formateur `fmtWait(s)` affiche `≈ X min` avec `X = s × QUEUE.DISPLAY_MIN_PER_S` (0,25). Il sert partout :
  panneau, étiquettes, pensées, KPI, rapport.
- Avec 0,25, les seuils déjà utilisés par les étiquettes (20 et 60 s) deviennent **5 et 15 min**, des valeurs
  familières en station : vert < 5 min, orange < 15 min, rouge au-delà. La patience de base vaut 10 min, celle du
  retour 20 min.
- Le décalage avec l'horloge est assumé (temps de déplacement et horloge sont compressés différemment) et documenté
  dans le GDD.

### 3.7 Ce que voit le joueur
**Panneau remontée** (`infoPanel.js` `liftView`), nouvelle section « Rôle » en tête :
- Badge de rôle : `Artère`, `Liaison → Combe d'Or`, `Retour → Les Granges`, `Boucle`, `Débutants`.
- Importance : barre de 0 à 100 % (`unlockShare`) avec une phrase. Par exemple « Seul accès à 2,4 km de pistes (31 %
  du domaine) » ou « Une alternative : TSD des Sapins ».
- « Pour qui » : 4 pastilles de couleur (vert, bleu, rouge, noir) allumées si `vSki[L] > 0`. Une pastille barrée
  signifie `trap`, avec une infobulle « Aucune descente verte depuis le sommet ».
- « Par montée : 320 m de dénivelé skiable · 4 pistes ».
- Attente : actuelle et moyenne en `fmtWait`, mini-histogramme horaire (9 barres), « Refoulés aujourd'hui : 34 »,
  et la répartition des montées par niveau.

**Pensées** : 8 nouvelles clés (§5, étape 7), toujours **nommées** pour que le joueur sache où agir.

**Icônes** : l'horloge rouge existante reçoit un « ! » si la remontée saturée est critique (`unlockShare ≥ 0,25` ou
rôle `return`). Après 15:00, une icône de navette apparaît au-dessus de la remontée qui a causé des retours ratés.

**Conseils** (advice.js) : nouveaux identifiants classés par poids.
- `bottleneck` : remontée critique et saturée.
- `morningRush` : file d'une artère supérieure à 15 min avant 10:30, et une seule remontée au départ du village.
- `returnRush` : `missedReturns` supérieur à 0.
- `beginnerTrap` : des débutants arrivent à une base où toutes les remontées sont `trap[0]`.
- `idleLift` : remontée ouverte depuis au moins un jour avec moins de 5 % des montées et `vSki` faible.
- `unbalanced` : une remontée parallèle vide pendant qu'une autre sature.
- `overCapacity` : visiteurs supérieurs à la capacité confortable.

**KPI de la station** (stationPanel et rapport de nuit) :
- « Attente moyenne : ≈ 6 min » ;
- « Temps passé en file : 14 % de la journée » = `waitSum / presenceSum` ;
- « Refoulés : 52 », « Retours ratés : 3 » ;
- « Capacité confortable ≈ 420 skieurs/jour » = `Σ thr × 183 × 0,8 / RIDES_PER_VISITOR`, uniquement pour les remontées
  utiles (`vSki > 0`), comparée aux visiteurs du jour.

Rapport de nuit : « Attente moyenne ≈ 6 min (hier 9 min) ».

---

## 4. Ce que le joueur peut faire, et pourquoi c'est amusant
- **Le goulet se déplace.** On double l'artère du matin, la file migre vers la liaison du col, on la passe en TSD6,
  puis c'est le restaurant d'altitude qui déborde. C'est le plaisir de type Mini Metro ou Factorio, dans une
  ambiance chill : chaque correction se voit **en direct** (files qui se vident, skieurs qui changent de file,
  pensées « je file au TSD des Sapins »).
- **Trois façons de soigner une file**, avec des compromis différents :
  - Une remontée **parallèle** : moins chère, plus robuste aux pannes (événement `breakdown`).
  - Une **amélioration** sur place : plus chère, plus confortable ; elle augmente aussi le plaisir par minute et
    attire encore plus de monde.
  - Une **alternative** : une piste vers une autre gare aval, ou une deuxième porte vers le secteur. C'est la moins
    chère et la plus élégante, mais elle demande de réfléchir au tracé.
- **Concevoir pour les niveaux** : chaque sommet doit avoir une descente verte si l'on veut des débutants. Un tapis
  et une école près du village absorbent le rush débutant du matin. Une remontée « que du noir » est vide et c'est
  voulu : elle sert les experts, qui paient pour la variété.
- **Relier des vallées crée de la valeur et un risque.** Une liaison attire les explorateurs (diversité, nouvelle
  clientèle venue de l'autre village). Mais l'après-midi, il faut les **ramener** : la remontée de retour devient
  critique à 16 h. On la sous-dimensionne, et les navettes font baisser la réputation.
- **Lire avant de construire** : le panneau dit « seul accès à 31 % du domaine ». Le joueur comprend qu'une panne là
  serait un drame et qu'un deuxième accès vaut son prix.
- **Compromis remontée lente contre remontée rapide.** Un long téléski à gros dénivelé reste attractif pour les bons
  skieurs (V élevé) mais rebute les débutants. Un TSD rapide sur une petite pente fait de belles boucles mais
  sature. Le **plaisir par minute** rend ces arbitrages lisibles.
- **Le prix interagit avec tout ça** : plus de visiteurs signifie plus de files. La capacité confortable indique
  quand il faut construire plutôt que remonter le prix.

---

## 5. Plan d'implémentation (ordonné, chaque étape est jouable et testable)

**Étape 0 — Correctifs rapides** (½ jour, indépendants)
1. `graph.js` (masques des remontées) : ne traverser une arête piste que si elle est compatible avec le niveau. Le
   remplacement complet vient à l'étape 2. Corriger tout de suite `liftFitness` en calculant 4 masques
   « compatibles » (`e.maskL[4]`).
2. `skiers.js` `_stepQueue` : abandonner une file mène à un nouveau choix, plus au départ de la station.
3. `skiers.js` `onBoard` : pensée `longQueue` avec `minutes = fmtWait` (même unité que le panneau).

**Étape 1 — Constantes** (`src/config/balance.js`), nouveaux blocs. Ne garder `SKIER.MOOD.queueFreeSeconds` que pour
la compatibilité de balance-sim jusqu'à l'étape 8.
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
Remplacer les constantes locales `PATIENCE`, `SAT_WAIT/SAT_TIME`, `QUEUE_WAIT`, `QUEUE_ON/OFF` et `QL_GREEN/ORANGE` par
celles de `QUEUE`. Ajouter `fmtWait(s)` dans `src/ui/kit.js` et l'utiliser dans `infoPanel.js`,
`networkMarkers.js` (QueueLabels) et `skiers.js`.

**Étape 2 — Graphe** (`src/sim/graph.js`)
- `_build` : `this._yOrder` (Int32Array des nœuds vivants triés par y).
- `_computeDynamic` : appeler `_computeLiftValues()` à la fin. Celle-ci produit :
  - les tableaux `_vDown`, `_tDown` (Float32Array N×4), `_exit` (Uint8Array N×4), `_sector` (Int16Array N) ;
  - `this.sectors = [{id, nodes, homeIdx, nameKey|name, x, z}]` ;
  - par arête remontée, `e.val = {vSki:[4], tDown:[4], nVar:[4], trap:[4], unlock:[4], unlockShare, returnFor, strand,
    baseBottom, baseTop, alts:[liftId], basesAhead:Uint32Array(4), role}`.
- `_routesHome[h]` : un Dijkstra par village.
- `refreshLiftCosts(getWait)` : met `e.cost = rideTime + getWait(liftId)` sur les arêtes remontées, puis relance
  `_dijkstra` pour les 5 types et les villages. Appelé par lifts.js toutes les `ROUTE_REFRESH` s-sim.
- API publique :
  - `liftValue(liftId)` ;
  - `sectorOf(node)`, `sectorName(id)` ;
  - `vDownAt(n, L)`, `exitAt(n, L)` ;
  - `routeHome(h)` ;
  - `homeIndexOf(node)` (village du nœud `home`).
  - `liftFitness` reste en façade (via `trap` et `vSki`) pour la rétrocompatibilité.
- Maps (facultatif) : `areas: [{x, z, nameKey}]` dans `maps.js`, avec les clés `map.<id>.area.<n>` en FR et EN.
  Pas d'incrément de `terrainVersion` (ce sont des étiquettes seules).

**Étape 3 — Remontées** (`src/entities/lifts.js`)
- Dans `_addRuntime`, et remis à zéro dans `_resetStats` : `waitEma`, `hourWait` (Float32Array 9) et `hourN`,
  `ridesByLevel` (Int32Array 4), `balks`, `switches`, `abandons`, `peakQueue`.
- `_board` alimente ces statistiques, plus `stats.today.lift.waitSum` et `.rides`.
- Nouvelles méthodes : `remainingWait(liftId, skier)` = `index / thr` ; `noteBalk(id)`, `noteSwitch(id)`,
  `noteAbandon(id)`.
- Dans `tick`, un accumulateur `_routeT` appelle `graph.refreshLiftCosts((id) => this.rt.get(id)?.waitEma || 0)`
  toutes les `QUEUE.ROUTE_REFRESH` s-sim. Le minuteur repose sur `simTime` (déterministe).
- `_checkSaturation` utilise `QUEUE.SAT_WAIT/SAT_TIME`. Si la remontée est critique, le toast utilise la clé
  `lift.saturatedCritical`.

**Étape 4 — Skieurs** (`src/sim/skiers.js`)
- `Agent.reset` : ajouter `home, explore, conf, visited, favLift, favGain, abandons, banLift, banUntil, returning,
  recentPistes` (Int32Array(8) circulaire), `patience`, `switchT`.
- `spawn` :
  - `home = graph.homeIndexOf(node)` (logés : village le plus proche du logement) ;
  - `explore = rng()` ;
  - `conf` : débutant → 0 avec la probabilité `FIRST_TIMERS`, sinon 1.
  - L'ordre des tirages `rng` est fixé et documenté, pour le déterminisme.
- `_decide` : remplacer la boucle de poids par `_scorePiste(a, e, i)` et `_scoreLift(a, e, i, hasCompatiblePiste)`
  (§3.3). Ajouter la phase de retour (§3.5) avant les besoins. Les besoins (faim, froid) passent avant le choix,
  comme aujourd'hui.
- `_takeEdge` (remontée) :
  - calcul de `Tperçu` et `Pmax` ;
  - si `Tperçu > Pmax`, le skieur renonce : `noteBalk`, interdiction, nouveau `_decide` au tick suivant. Garde-fou :
    2 renoncements de suite au plus, puis il prend la file la moins mauvaise ;
  - sinon `enqueue` et `a.patience = Pmax`.
- `_stepQueue` : l'abandon utilise `a.patience` (plus `PATIENCE`) ; changement de file via `val.alts`, toutes les
  `SWITCH_EVERY` s.
- `onBoard` : humeur relative au trajet (`FREE_BASE + FREE_RIDE × rideTime`), pensée `fastQueue`, et `conf +=
  CONF_CARPET` pour le tapis.
- `_finishRun` :
  - `visited |= 1 << (sector % 32)` ;
  - `recentPistes` ;
  - `conf += CONF_GREEN` (verte, débutant) ;
  - mémoriser `favLift` si le gain d'humeur du tour (de l'embarquement à la fin de la piste) dépasse `favGain`.
- `_finishService` (école) : `conf += CONF_LESSON`.
- `_startLeaving` et `_followRoute(G_HOME)` : utiliser `routeHome(a.home)`, puis la navette en secours (§3.5).
- `_step` : faim × `LUNCH.hunger` dans la fenêtre de midi.
- `update` : `stats.today.lift.presenceSum += simDt × active`.
- Perf :
  - par décision, moins de 10 candidats et des lectures de tableaux (`val` en accès direct, aucune allocation) ;
  - le changement de file est testé toutes les 2 s par skieur en file, sur 3 alternatives au plus ;
  - cible : `_decide` en moyenne sous 15 µs, et aucun écart de temps de frame avec 1 200 skieurs.

**Étape 5 — Interface**
- `infoPanel.js` `liftView` : section Rôle, Importance, Pour qui, Par montée, Attente (histogramme), Refoulés. Le
  rafraîchissement est mis en cache sur `graph.version`.
- `networkMarkers.js` QueueLabels : seuils `QUEUE.GREEN/ORANGE` et texte `N · ≈ X min`.
- `problemIcons.js` : badge « ! » si critique ; icône navette (nouvelle cellule de `drawIcon`) sur la remontée
  goulet en cas de retours ratés.
- `stationPanel.js` : 4 KPI (attente, part en file, refoulés, capacité confortable contre visiteurs).
- `reportModal.js` : ligne d'attente moyenne et retours ratés.
- `thoughtFeed` (locales `feed.*`) : regroupement des nouvelles pensées.

**Étape 6 — Conseils** (`src/sim/advice.js`) : `bottleneck` (poids 86), `returnRush` (84), `morningRush` (79),
`beginnerTrap` (77), `unbalanced` (63), `overCapacity` (61), `idleLift` (35). Ils se nourrissent des compteurs
par remontée et de `stats.today.lift`. Le conseil `queue` générique est gardé en secours (remontée non critique).

**Étape 7 — Locales** (`src/locales/fr/*.js` et `src/locales/en/*.js`, à synchroniser)
| Clé | FR | EN |
|---|---|---|
| `panel.lift.role` | Rôle | Role |
| `panel.lift.role.access` | Artère | Main access |
| `panel.lift.role.link` | Liaison → {sector} | Link → {sector} |
| `panel.lift.role.return` | Retour → {village} | Way back → {village} |
| `panel.lift.role.loop` | Boucle | Loop |
| `panel.lift.role.beginner` | Débutants | Beginners |
| `panel.lift.importance` | Seul accès à {km} de pistes ({pct} % du domaine) | Only access to {km} of runs ({pct}% of the area) |
| `panel.lift.alternative` | Alternative : {name} | Alternative: {name} |
| `panel.lift.forWhom` | Pour qui | Who it's for |
| `panel.lift.trap` | Aucune descente {diff} depuis le sommet | No {diff} way down from the top |
| `panel.lift.perRide` | Par montée : {m} m de dénivelé skiable · {n} pistes | Per ride: {m} m of skiable vertical · {n} runs |
| `panel.lift.balks` | Refoulés aujourd'hui | Turned away today |
| `panel.lift.waitByHour` | Attente par heure | Wait by hour |
| `panel.station.avgWait` / `.queueShare` / `.balks` / `.missed` / `.capacity` | Attente moyenne / Temps en file / Refoulés / Retours ratés / Capacité confortable | Average wait / Time in lines / Turned away / Missed returns / Comfortable capacity |
| `ui.wait` | ≈ {n} min | ≈ {n} min |
| `lift.saturatedCritical` | {name} sature : c'est la seule porte vers {sector} ! | {name} is overloaded: it is the only way to {sector}! |
| `skier.thought.wentElsewhere` | Trop de monde au {name}, je prends le {alt}. | Too busy at {name}, I'll take {alt}. |
| `skier.thought.switchedQueue` | Ça n'avance pas, je file au {alt} ! | This line isn't moving, off to {alt}! |
| `skier.thought.newSector` | Allons découvrir {sector} ! | Let's go explore {sector}! |
| `skier.thought.lapping` | Encore un tour sur {name}, je l'adore ! | One more lap on {name}, I love it! |
| `skier.thought.trapTop` | Que des pistes trop dures là-haut, je ne monte pas. | Only runs too hard up there, I'm not going up. |
| `skier.thought.homeRush` | Il faut rentrer à {village} avant la fermeture ! | Must get back to {village} before closing! |
| `skier.thought.missedReturn` | Raté la dernière remontée vers {village}, retour en navette… | Missed the last lift to {village}, shuttle bus home… |
| `skier.thought.fastQueue` | La file du {name} avance vite en fait ! | The line at {name} moves fast after all! |
| `skier.thought.carpetPractice` | Encore un tour de tapis et je me lance ! | One more go on the carpet and I'm ready! |
| `feed.<clé>` (pour chacune des pensées ci-dessus) | versions courtes, avec variantes `.m`/`.f` comme `feed.longQueue` | short versions |
| `panel.advice.bottleneck` | {name} est la seule porte vers {sector} ({pct} % du domaine) et sature : doublez-la par une remontée parallèle ou passez à un modèle plus rapide. | {name} is the only way to {sector} ({pct}% of the area) and is overloaded: add a parallel lift or upgrade it. |
| `panel.advice.morningRush` | Bouchon du matin au {name}, seule remontée au départ de {village} : ajoutez une deuxième remontée au village. | Morning jam at {name}, the only lift from {village}: add a second lift at the village. |
| `panel.advice.returnRush` | {n} skieurs ont raté le retour vers {village} : la file du {name} déborde en fin de journée. Augmentez son débit ou créez une autre liaison. | {n} skiers missed the way back to {village}: {name} overflows late in the day. Raise its capacity or add another link. |
| `panel.advice.beginnerTrap` | {name} n'a pas de descente verte : les débutants ne le prennent pas. Tracez une verte depuis son sommet. | {name} has no green way down: beginners won't ride it. Draw a green run from its top. |
| `panel.advice.unbalanced` | {alt} reste vide pendant que {name} sature : reliez-le mieux ou rendez son sommet plus attirant. | {alt} stays empty while {name} is overloaded: connect it better or make its top more appealing. |
| `panel.advice.overCapacity` | {visitors} visiteurs pour une capacité confortable de {cap} : il faut plus de remontées (ou un forfait plus cher). | {visitors} visitors for a comfortable capacity of {cap}: build more lifts (or raise the ticket price). |
| `panel.advice.idleLift` | {name} est peu utilisé : peu de pistes à son sommet, tracez-en une nouvelle. | {name} is rarely used: few runs at its top, draw a new one. |
| `panel.report.avgWait` | Attente moyenne aux remontées : ≈ {n} min (hier {prev} min) | Average lift wait: ≈ {n} min (yesterday {prev} min) |

Ajouter les pensées à `EMOTE_FOR` (skiers.js) :
- `wentElsewhere` et `switchedQueue` : aucune bulle (neutres) ;
- `newSector` et `fastQueue` : WOW ;
- `lapping` et `carpetPractice` : HAPPY ;
- `trapTop` et `missedReturn` : ANGRY ;
- `homeRush` : TIRED.

**Étape 8 — Équilibrage** (`tools/balance-sim.mjs`, qui doit continuer à afficher PASS partout)
- Humeur de file : remplacer `queueFreeSeconds` par `QUEUE.FREE_BASE + QUEUE.FREE_RIDE × rideMoyen`, avec
  `rideMoyen` = longueur moyenne des remontées du plan divisée par la vitesse. C'est neutre par construction (≈ 15 s).
  Vérifier `Petit Bois S1 visitors/day 60–110`, qui est déjà en limite haute (111).
- Goulet (nouveau, **reporté seulement** au début) : `rhoPeak = 0,35 × visiteurs / (capacité des remontées de
  départ village × 40 s)`, qui donne `waitPeak` avec la même courbe. On l'affiche en mode verbose et dans le résumé.
  Le poids dans l'humeur reste à 0 tant que la télémétrie en jeu (étape 9) ne l'a pas calibré. Les plans
  (`PLANS`) marquent la première remontée de chaque village comme `access`.
- `extraLift` : quand `rhoPeak > 1`, le joueur scripté double d'abord l'artère, comme le conseil `morningRush`.
- `lift-check.mjs` : non concerné (géométrie). On le relance pour s'assurer que rien n'a bougé.

**Étape 9 — Télémétrie et vérification**
- `__peakside.liftReport()` (console) affiche un tableau par remontée : rôle, importance, `vSki[4]`, `trap`,
  montées par niveau, attente moyenne et maximale, refoulés, changements, abandons, retours ratés. Ajouter aussi
  `__peakside.flowReport()` : tours par visiteur, % d'explorateurs ayant vu au moins 2 secteurs, part du temps en
  file, histogramme horaire des files.
- Scénarios à jouer et cibles :
  1. **Petit Bois** : tapis, téléski, puis un TSD dont le sommet ne mène qu'à une rouge. Cible : 0 montée de
     débutant sur le TSD (aujourd'hui > 0), file du tapis au maximum entre 9 et 10 h, puis en baisse.
  2. **Deux remontées parallèles** à la même base : écart moyen des files `|q1 − q2| / (q1 + q2) < 0,3`, et
     changements de file > 0 dès qu'une file dépasse 15 s.
  3. **Val Mélèze**, deux villages reliés par une seule liaison : montées sur la liaison de retour entre 15:00 et
     16:30 supérieures à 2× la moyenne du matin ; retours ratés > 0 si son débit est faible ; ≈ 0 après doublement.
     Conseil `returnRush` affiché, puis disparu.
  4. **Aiguille Blanche** : 30 à 60 % des skieurs voient au moins 2 secteurs ; mesurer les tours par visiteur
     (aujourd'hui environ 2).
  5. **Station bien construite** : attente moyenne affichée entre 3 et 8 min, temps en file entre 8 et 20 %.
  6. **Déterminisme** : deux parties avec la même graine donnent les mêmes rapports de nuit pendant 3 jours.
  7. **Performance** : `_computeDynamic` sous 10 ms avec 60 remontées ; 1 200 skieurs à 60 fps comme avant.
- `node tools/balance-sim.mjs` : tout PASS. `node tools/lift-check.mjs` : inchangé.

**Étape 10 — Sauvegardes et documentation**
- Sauvegardes :
  - Rien de nouveau n'est sauvegardé par skieur (ils sont recréés au chargement : `rebuildFromState → clearAll`), ni
    par remontée (statistiques d'exécution).
  - `stats.today.lift = {waitSum, rides, presenceSum, balks, missedReturns}` est créé **paresseusement** (lectures
    `|| 0`), avec une valeur par défaut ajoutée dans la migration de `save.js`.
  - Les entrées d'historique reçoivent les champs facultatifs `wait` et `queueShare`.
  - Pas d'incrément de `STATE_VERSION` ni de `terrainVersion`.
- Documentation : GDD §4 et §6 (rôles, plaisir par minute, retour au village, temps ressenti) et un amendement
  « Lift model » dans ARCHITECTURE.md (nouvelles API du graphe et des remontées).

---

## 6. Questions ouvertes pour le propriétaire
- **Tours par jour.** Avec la compression actuelle, une télécabine de 2 600 m prend toute la journée, et le sommet
  d'Aiguille Blanche (2–3 remontées enchaînées) est hors de portée d'un skieur arrivé à 10 h. Le nouveau modèle rend
  cela cohérent : les télécabines deviennent des **artères**, pas des remontées de boucle. Si la télémétrie montre
  moins de 1,5 tour par visiteur sur les grandes cartes, je propose un facteur global `LIFT_SPEED_SCALE ≈ 1,5`, qui
  accélère aussi les cabines à l'écran (lisible à distance RTS). Il ne faut pas toucher à la durée de journée : la
  journée courte est un pilier du design.
- **Une mission « Journée fluide »** (≥ 300 visiteurs et < 10 % du temps en file) ferait de la file un objectif
  positif. Il faudrait un nouvel identifiant placé avec soin dans `MISSIONS`.
- **Un calque « Flux »** (épaisseur des lignes de remontée selon les montées, couleur selon le rôle) serait la
  suite naturelle des étiquettes de file une fois le modèle en place.
