# Peakside : revue de game design (décembre 2026)

Sources : GDD, FUN, BACKLOG, ARCHITECTURE, le code de `src/config`, `src/sim`, `src/ui` et `src/input`, et
`node tools/balance-sim.mjs` (6 saisons, 5 parties par carte, avec et sans `--events`). Ce simulateur suit un joueur
scripté « raisonnable » : les plafonds qu'il atteint sont des indices, pas des preuves. Les chiffres cités en
viennent, sauf mention contraire.
La refonte du choix des remontées et des files d'attente est confiée à un autre designer. On ne la traite pas ici, on
indique seulement où elle se branche (§2.2, §2.5).

---

## 1. Verdict

Peakside a déjà ce qui coûte le plus cher à faire : un vrai jouet (tracé de piste par spline, relief dessiné à la
main, skieurs individuels qui pensent à voix haute) et une couche « fun pass » (F1 à F4) bien faite : carte objectif,
« Montre-moi », bulles d'émotion, +€ flottants, rapport de nuit non bloquant, événements.

Le problème est en dessous, dans la **structure** de l'économie et de la progression :

- **Après la saison 1 ou 2, il n'y a plus de décision intéressante.** L'argent s'accumule, les étoiles plafonnent sur
  un critère d'humeur moyenne difficile à lire, et la fin de saison ne pose aucun nouvel enjeu.
- **Plusieurs leviers ont une réponse unique**, donc ce ne sont pas des décisions : le prix du forfait, la
  décoration, les choix des événements.
- **Les systèmes les plus riches pèsent très peu sur la partie.** La neige ferme environ un jour par saison. Les
  villages multiples ne changent pas les règles. Les investisseurs agissent sans le joueur.

Aujourd'hui, c'est un très beau Snowtopia doté d'un tableur qui se résout tout seul. Pour devenir un « Two Point de la
neige », il manque deux choses : **des objectifs propres à chaque carte** et **une économie où la capacité des
remontées compte**.

---

## 2. Problèmes, classés par impact sur le fun

### 2.1 Pas d'arc de partie : le milieu et la fin de partie sont vides (impact : très fort)

**Pourquoi ça fait mal.** Dans Two Point ou Islanders, chaque niveau a une ligne d'arrivée et une pression. Dans
Peakside, une fois le réseau posé, on regarde tourner la station. L'argent devient un simple score.

**Preuves (balance-sim).**
- Les Trois Hameaux : 775 k€ → 1,46 M€ en S5, puis 1,46 M€ → **3,05 M€** en S6, avec **0 €** investi en S6 (le
  plan de construction est épuisé). Petit Bois : 0 € investi en S6, 601 k€ en caisse.
- La réputation plafonne à 65–68 sur les grandes cartes, 73–78 sur les petites. Or ★4 demande une réputation de 72 et
  ★5 de 84 (`maps.js:139-142`, `maps.js:178-182`). Résultat : **★3 en S6** à Aiguille et aux Trois Hameaux. La
  télécabine (★4) et le palace n'y sont donc jamais débloqués, alors que le GDD (§7) en fait « le gros objectif de la
  saison 5+ ».
- La mission `stars5` rapporte 0 € (`balance.js:277`). Après elle, la liste est vide.
- Le bilan de saison se limite à un résumé et un graphique (`reportModal.js:286-330`) : pas de note, pas d'objectif
  pour la saison suivante. L'intersaison est un écran vide.

**Correctif : des « contrats de carte » (taille M).** Chaque carte reçoit 3 paliers d'objectifs (bronze, argent, or),
avec une limite de saisons pour l'or. Au moins un objectif par carte doit être **propre à son relief** (§2.7). Le
palier bronze débloque la carte suivante, à la place de « ★2 ». En fin de saison, on affiche une note (★ de saison,
objectifs tenus) et on propose 2 ou 3 « projets de saison » au choix : un défi avec prime, par exemple « +15 % de
visiteurs pendant les vacances d'hiver », « une rouge depuis le sommet », « 0 skieur perdu ». Il faut aussi des
dépenses de prestige qui servent à quelque chose : retenue collinaire (§2.6), liaison grand domaine (§2.7), piste
homologuée pour une course.

### 2.2 L'économie est à l'envers : les remontées coûtent, les services rapportent (impact : très fort)

**Pourquoi ça fait mal.** Le cœur du jeu, c'est poser des remontées. Or, économiquement, c'est la pire décision
possible, et le joueur finit par le sentir.

**Preuves.**
- La demande ne dépend pas du débit des remontées. La formule `market = map.market × (…attract) × pf × wf × sf × cal`
  ne contient aucun terme de capacité (`demand.js:165`). Le nombre de visiteurs ne dépend que des km de pistes
  reliées, de la réputation, des services et du prix.
- Temps de remboursement relevés par le simulateur (saison 3) :

  | Carte | Restaurant | Location | École | TSD4 | Télécabine |
  |---|---|---|---|---|---|
  | Petit Bois | 18 j | 12 j | 21 j | 2,1 saisons | 3,3 saisons |
  | Aiguille | **4 j** | **3 j** | **4 j** | 5,2 saisons | **7,8 saisons** |

  Le GDD vise « 1 à 3 saisons » pour tout investissement. On est hors cible dans les deux sens.
- Les services sont comptés en présence/absence (`servicesScore`, `demand.js:79-88`). Un seul restaurant suffit pour
  le score.

**Correctif (taille M, à faire avec la refonte des files).**
1. Introduire une **capacité confortable** : la somme des débits des remontées reliées, multipliée par la fenêtre
   d'ouverture. Au-delà, la demande sature, ou le prix juste baisse.
2. Plafonner les recettes de service par la capacité réelle des bâtiments, y compris pour les visiteurs virtuels
   (§2.5).
3. Viser par simulation : services remboursés en 0,5 à 1 saison, TSD et télécabine en 1,5 à 3 saisons, sur toutes
   les cartes.

### 2.3 Le prix du forfait a une réponse unique (impact : fort, correctif S)

**Pourquoi ça fait mal.** Dans un jeu de gestion, le prix est la décision la plus parlante. Ici, il existe une bonne
réponse fixe, et le conseil affiché (« prix juste ») n'est même pas cette réponse.

**Preuves.** L'élasticité vaut 1,3, plafonnée à 1,6 (`balance.js:169`). Une élasticité supérieure à 1 signifie que
**baisser le prix fait toujours monter la recette**, jusqu'au plafond. Calcul avec un prix juste de 29 € (Val Mélèze,
S3) :

| Prix | Visiteurs | Recette forfait | Recette avec 25 € d'extras par skieur | Humeur à l'arrivée |
|---|---|---|---|---|
| 20 € (0,7 × prix juste) | ×1,60 | 32,0 | **72,0** | **+6,2** |
| 29 € (prix juste) | ×1,00 | 29,0 | 54,0 | 0 |
| 40 € | ×0,66 | 26,3 | 42,8 | −7,6 |

Fixer le prix à environ 70 % du prix juste donne **+33 % de recettes, +60 % de visiteurs et +6 d'humeur** pour chaque
skieur (`skiers.js:587`). Cela fait aussi monter la réputation et le record de visiteurs, donc les étoiles. Le curseur
monte jusqu'à 120 € alors que le prix juste ne dépasse jamais 35 €.

**Correctif.**
- Prendre une élasticité inférieure à 1 autour du prix juste, et plus forte au-delà de 1,3 fois le prix juste.
- Faire du prix le **régulateur de la foule** : après la refonte des files, un prix bas doit remplir les files.
- Montrer pendant le réglage une estimation « visiteurs / recette / attente » (style Two Point).
- Ramener le curseur à 0–60 €.

### 2.4 La progression a des failles bon marché (impact : fort, correctif S)

**Pourquoi ça fait mal.** Les étoiles reposent sur les km de pistes, la réputation et le record de visiteurs. Les deux
premiers critères s'achètent pour presque rien. Dès qu'un joueur trouve la faille, la progression perd son sens.

**Preuves.**
- **Pistes superposées.** La validation d'une piste ne vérifie aucun chevauchement (`pistes.js:388-400`). Deux pistes
  sur le même couloir comptent deux fois dans les km des étoiles et dans l'offre. Une piste coûte environ 8 €/m
  (`COST_PER_M2` 0,5 × largeur 16). Les 6 km de ★5 à Petit Bois coûtent donc environ 50 k€ si on les empile.
- **Sapins décoratifs.** Chaque fois qu'un skieur arrive sur un nouveau nœud, il gagne la moitié du bonus de
  décoration, plafonné à 6 (`skiers.js:808-815`, `DECORATION_MOOD_CAP`, `balance.js:110`). 30 sapins à 50 €
  (1 500 €) au pied d'une remontée donnent **+3 d'humeur à chaque tour** à tous les skieurs. Une piste bien adaptée
  rapporte +6. Comme la réputation suit l'humeur moyenne, le chemin le moins cher vers ★4 et ★5 consiste à planter
  des sapins. Rapport humeur/prix : le sapin (0,004 humeur par €) est 4 fois plus rentable que l'igloo (0,001).
  Les autres décorations n'ont donc aucun intérêt.

**Correctif.**
- Mesurer les km « uniques » (couverture de la ligne centrale, en déduisant les chevauchements au-delà de 50 %), ou
  refuser une piste qui recouvre une autre à plus de 60 %.
- Décoration : au plus un bonus par zone et par skieur et par jour, rendements décroissants, et un coût en humeur
  inversé (un sapin = décor de fond, pas un levier).

### 2.5 Les visiteurs virtuels et le réglage graphique faussent la partie (impact : fort, correctif M)

**Pourquoi ça fait mal.** Le réglage de qualité graphique change la difficulté. De plus, sur les grandes cartes, une
part importante des visiteurs paie sans jamais consommer de capacité.

**Preuves.**
- `maxAgents` vaut 300, 700 ou 1200 selon la qualité (`balance.js:281-283`, `skiers.js:136`). Au-delà du plafond, un
  visiteur est « virtuel » (`skiers.js:1127-1143`). Il paie forfait, repas, location et école dès qu'**un** bâtiment
  de chaque type existe, sans file d'attente ni place assise. Le soir, il reçoit l'humeur moyenne des vrais skieurs
  (`skiers.js:305-312`).
- Les places d'agents se libèrent quand un skieur rentre chez lui. La part de virtuels dépend donc du nombre de
  skieurs présents **en même temps** : estimation à confirmer en jeu avec `skiers.stats.virtual`. Mais avec
  1 000 à 2 400 visiteurs par jour sur les grandes cartes, presque tous arrivés avant 11 h, un plafond de 300 ou 700
  agents est forcément atteint aux heures de pointe. Résultat : moins d'agents réels, des files plus courtes, une
  humeur moyenne plus haute, et cette humeur s'applique à tous les visiteurs, virtuels compris.

**Correctif.** Faire passer les visiteurs virtuels par un **modèle agrégé de capacité**, celui-là même que le
simulateur et la refonte des files vont devoir définir. Rendre ce modèle indépendant du réglage graphique : la
qualité décide combien d'agents on **affiche**, pas combien on **simule**.

### 2.6 Neige et météo : un très beau modèle qui ne demande presque aucune décision (impact : moyen à fort, correctif M)

**Pourquoi ça fait mal.** Le GDD consacre une page entière à la neige, et `snow.js` + `weather.js` totalisent 490
lignes. Pourtant le joueur n'a presque rien à arbitrer : la neige agit comme un bruit de fond.

**Preuves (simulateur, jours par saison).**
- Domaine entièrement fermé : 0 à 0,6 jour. Fermetures partielles : 0 à 1,2 jour. Bas de piste « médiocre » : 0 à
  1,4 jour.
- Neige moyenne en bas de piste : 54 à 88 cm. Le facteur neige vaut alors environ 1 (`SNOW_FACTOR`).
- On part avec 40 cm au village, +22 cm par 100 m (`balance.js:233-234`). Le domaine est donc ouvert dès le jour 1.
- L'exposition (adret / ubac) n'existe **que dans le rendu** (`terrain.js:503-505`). Le modèle de neige des pistes ne
  dépend que de l'altitude. L'« adret doux, ubac raide » de Val Mélèze n'a aucun effet de jeu.
- La neige de culture se pose une fois puis tourne toute seule. Le damage est le **premier poste de dépense** sur les
  grandes cartes (12,7 k€ par jour aux Trois Hameaux en S5, plus que les remontées), mais c'est un interrupteur que
  personne ne touche et dont l'effet sur l'humeur (`qualityFactor`, au plus ±3) ne se voit pas.
- Les événements le confirment : payer le damage protecteur lors d'un redoux coûte −9 % de la recette du jour, contre
  −5 % si on ignore l'événement. Le bénéfice (6 cm) ne compte presque jamais.

**Correctif.**
- **Début de saison maigre** : 15 à 20 cm au village. « Ouvrir le domaine avant Noël » devient un premier
  mini-objectif, qui récompense la neige de culture et les pistes hautes.
- **Exposition** : la fonte est multipliée par 1,4 en adret et par 0,7 en ubac. Val Mélèze gagne ainsi un vrai choix
  (le soleil plaît aux skieurs, l'ubac garde la neige).
- **Neige de culture limitée** : une retenue collinaire, achetable et améliorable, fournit X m³ par nuit. Le joueur
  choisit les pistes prioritaires.
- **Damage** : un plan simple (toutes les pistes / les principales / aucune) avec un effet visible, par exemple une
  pensée « piste bosselée » et la qualité affichée sur le ruban de la piste.

### 2.7 Les cartes et les villages se jouent pareil (impact : moyen à fort, correctif M)

**Pourquoi ça fait mal.** On débloque une carte pour **jouer autrement**. Ici, seules l'échelle et le relief
changent.

**Preuves.**
- La même liste de 20 missions sert partout, avec seulement un multiplicateur de prime (`rewardScale`).
- Les critères d'étoiles sont les mêmes (réputation, km, record de visiteurs). Seuls les seuils varient
  (`maps.js:62-68` et suivantes).
- Les villages sont de simples points d'apparition, pondérés par la longueur de pistes qu'on atteint depuis chacun
  (`graph.js:152-156`). Le marché est commun à toute la carte. **Relier** les Trois Hameaux par le Col du Villard ne
  rapporte rien de plus que de développer chaque vallée séparément.

**Correctif.**
- **Clientèle par village** : chaque village apporte sa part du marché et sa clientèle. Par exemple, Saint-Ours
  familial (beaucoup de débutants), Les Arolles pour skieurs confirmés, Le Villard « journée » (pas d'hébergement mais
  un prix sensible).
- **Bonus « grand domaine »** quand deux villages sont reliés à ski dans les deux sens : +X % du prix juste et un
  marché commun.
- **Critère d'étoile propre à chaque carte**, par exemple :
  - Val Mélèze ★3 : relier la Combe d'Or.
  - Aiguille ★3 : une descente de 800 m de dénivelé, du sommet au village.
  - Trois Hameaux ★3 : les trois villages reliés.

  C'est simple à coder (ajouter un champ `stars[i].extra` dans `maps.js`) et cela donne une identité à chaque carte.

### 2.8 La carte objectif reste bloquée sur des missions d'attente (impact : moyen, correctif S)

**Pourquoi ça fait mal.** La règle « un seul objectif à la fois » (FUN §2) est excellente, à condition que cet
objectif dépende du joueur.

**Preuves.** La carte affiche la première mission non faite (`objectives.js:269-275`). Or `profitableSeason`
progresse au rythme des jours de saison (`objectives.js:163`). Placée en 11ᵉ position, elle immobilise la carte
pendant une vingtaine de jours, soit environ 1 h 20 de jeu à ×1, au moment où le joueur a le plus besoin d'un cap.
D'autres missions sont tout aussi passives :
- `firstInvestor` : dépend du hasard des investisseurs.
- `repayLoan` : pousse à s'endetter pour cocher une case.
- `visitors1` et `visitors2` : il suffit d'attendre un jour de vacances.

Enfin, `profitableSeason` ne compte pas les constructions (`economy.js:327`) : la mission est quasi automatique.

**Correctif.**
- La carte affiche la prochaine mission **actionnable**. Les missions passives deviennent une ligne « en cours » sous
  la carte.
- Remplacer `repayLoan` et `profitableSeason` par des missions qui demandent de construire, par exemple « une piste
  rouge de plus de 600 m » ou « aucune file de plus de 2 min pendant une journée de vacances ».

### 2.9 Les événements sont jolis mais leurs choix sont évidents ou sans effet (impact : moyen, correctif S à M)

**Preuves (`--events`, joueur qui répond toujours contre joueur qui ignore tout).**

| Événement | Si on accepte | Si on ignore |
|---|---|---|
| Slalom | **+20 %** | 0 % |
| Festival | +11 % | +2 % |
| Panne : réparer | −3 % | 0 % |
| Redoux : protéger | −9 % | −5 % |

Le « jour de poudreuse » n'est pas un événement : c'est un bonus météo automatique.

Sur 3 saisons, l'écart d'argent entre les deux joueurs reste modeste : 384 k€ contre 372 k€ à Aiguille. On a donc
toujours la même réponse : accepter les événements qui rapportent, refuser ceux qui coûtent. Ce n'est pas un dilemme.

**Correctif.**
- Proposer des événements qui **demandent de construire** avec une échéance, par exemple « une course FIS veut une
  noire de 500 m homologuée d'ici 5 jours » ou « un club de 40 débutants arrive samedi : il faut un tapis et une école
  au village ».
- Donner aux choix restants un vrai coût d'opportunité, par exemple fermer sa meilleure piste pendant un jour de
  vacances.

### 2.10 Les investisseurs agissent sans le joueur (impact : moyen, correctif M)

**Pourquoi ça fait mal.** Les hébergements représentent 7 à 22 % des recettes (simulateur). Ils apparaissent au
hasard (20 % ou 6 % de chance par nuit, `balance.js:187-188`), à un endroit choisi automatiquement. Le joueur n'a
aucune prise. Faire grandir le village est pourtant l'un des grands plaisirs du genre (Islanders, Two Point).

**Correctif : des offres d'investisseurs.** Exemple : « Un hôtelier propose 80 lits : il veut un terrain plat à moins
de 60 m d'une piste bleue *skis aux pieds*. Désignez une parcelle d'ici 3 jours. » Le joueur garde la gratuité voulue
par le GDD, mais il décide où, quand, et à quelle condition. On peut aussi ajouter des offres concurrentes
(chalets ou hôtel, pas les deux).

### 2.11 Construire ne dit pas ce que ça rapporte (impact : moyen, correctif M)

**Pourquoi ça fait mal.** La magie d'Islanders tient au **score affiché avant de poser**. Peakside montre la validité
(longueur, dénivelé, liaison) mais pas l'effet sur la station. Le joueur pose, attend un jour, puis lit le rapport.

**Correctif.** Pendant la pose, afficher une étiquette d'effet estimé, à partir de `computeOffer` et
`fairTicketPrice` qui existent déjà :
- pour une piste : « +0,6 km bleu · +18 visiteurs/j · prix juste +1 € » ;
- pour une remontée : « désert 3 pistes · 1 900 pers./h · file estimée −40 % ».

### 2.12 Rien n'est vraiment en jeu (impact : moyen, se règle avec 2.1)

Il n'y a pas de game over, un prêt coûte 10 % d'intérêts fixes (`balance.js:212-218`) et le découvert ne fait que
bloquer la construction. C'est cohérent avec un jeu « chill ». Mais combiné au problème §2.1, il n'existe ni risque à
prendre ni pari à gagner. Les contrats de carte (§2.1) apportent la tension douce qui manque : une échéance, un palier
manqué, pas une défaite.

### 2.13 Note : le GDD n'est plus à jour (correctif S)

GDD contre code : `offre^0.7` contre 1.0 ; prix juste `12 + 30·offre + 6·étoiles` contre `8 + 16·offre + 2.2·étoiles` ;
plancher 0,1 contre 0,06 ; réputation 0,4/0,6 contre 0,3/0,7 (`balance.js:161-168`) ; dette 150 k€ par étoile contre
180 k€ ; largeur de piste 10–50 m (défaut 20) contre 8–36 m (défaut 16). Le §9 cite encore un bouton Hébergements.
Un GDD faux trompe les futurs contributeurs et les agents.

---

## 3. Choix du propriétaire que je remettrais en cause

1. **« L'argent est central. »** Ce n'est vrai qu'en saison 1. Ensuite, l'argent sert de score. Deux options :
   - garder l'argent sous tension toute la partie (des remontées rentables mais chères, des dépenses de prestige) ;
   - ou assumer qu'il devient secondaire, et faire des contrats et des étoiles la vraie monnaie.

   Aujourd'hui, le jeu ne choisit pas.
2. **« Le prix juste affiché comme conseil. »** Il donne la réponse au joueur, et cette réponse est fausse (§2.3).
   Mieux vaut montrer les **conséquences** d'un prix (foule, files, humeur) qu'une cible à recopier.
3. **« Hébergements 100 % automatiques. »** C'était une bonne idée pour retirer de la gestion pénible. Mais cela a
   aussi retiré une décision de construction. Des offres à arbitrer (§2.10) gardent la simplicité sans la passivité.
4. **« Étoiles = réputation + km + record de visiteurs, jamais perdues. »** Chacun de ces critères pose problème :
   - la réputation est une moyenne d'humeur lente à bouger (`LERP 0.12`, soit environ 6 jours de demi-vie) et opaque
     pour le joueur ;
   - les km se gonflent en empilant des pistes ;
   - le record se fait sur un seul samedi de vacances.

   Les étoiles devraient récompenser **la forme du domaine** : couleurs, dénivelé, liaisons, capacité.
5. **« Neige physique détaillée. »** Soit on lui donne de vraies conséquences (§2.6), soit on la simplifie. En l'état,
   c'est le système le plus coûteux pour le moins de décisions.
6. **« Mêmes missions sur toutes les cartes. »** Il vaut mieux suivre le modèle de Two Point : chaque niveau raconte
   sa propre histoire.
7. **« Saison de 30 jours à 4 min par jour »**, soit environ 2 h par saison à ×1. C'est acceptable seulement si la
   saison a des temps forts préparés à l'avance. Il faudrait :
   - un **calendrier visible** (« Vacances d'hiver dans 4 j ») ;
   - une intersaison qui devienne **le moment des grandes décisions** (projets, contrats, offres d'investisseurs) ;
   - éventuellement des saisons de 20 jours si le contenu ne suit pas.
8. **Gameplay dépendant du réglage graphique** (§2.5). Ce n'est pas un choix assumé mais un effet de bord, et il faut
   le corriger avant tout équilibrage fin.

---

## 4. Ordre de travail recommandé

1. **Rustines d'intégrité (S, environ 1 à 2 jours).**
   - Chevauchement des pistes dans les km et l'offre.
   - Bonus de décoration par zone et par jour.
   - Élasticité du prix inférieure à 1 autour du prix juste, curseur 0–60 €.
   - Carte objectif qui saute les missions passives.
   - Mise à jour du GDD.

   But : que le simulateur et les playtests mesurent le vrai jeu et pas ses failles.
2. **Capacité ↔ revenus (M), en binôme avec la refonte des files.**
   - Capacité confortable dans `computeDemand`.
   - Visiteurs virtuels passés par un modèle agrégé, indépendant de la qualité graphique.
   - Recettes de services plafonnées par la capacité.
   - Rééquilibrer jusqu'à ce que le simulateur affiche des remboursements de 0,5 à 3 saisons pour **tout**.

   Ajouter au simulateur une vérification « jamais plus de X M€ sans rien à construire ».
3. **Contrats de carte + critère d'étoile propre à chaque carte + bilan de saison noté (M).**
   C'est le chantier qui répare le milieu et la fin de partie, la rejouabilité et l'identité des cartes (§2.1, §2.7,
   §2.12). C'est le plus rentable pour le fun.
4. **La neige qui compte (M)** : début de saison maigre, exposition, retenue collinaire, plan de damage. Val Mélèze et
   Aiguille deviennent des puzzles différents de Petit Bois.
5. **Décisions de construction narratives (M)** : offres d'investisseurs à arbitrer, événements avec construction et
   échéance, étiquettes d'effet estimé pendant la pose (§2.9 à §2.11).

Lien avec la refonte des remontées : les chantiers 2 et 3 dépendent du modèle de file retenu. Il faut décider ensemble
de la **métrique de capacité** (montées par heure, attente moyenne), car elle doit servir trois choses : la demande
(§2.2), le prix (§2.3) et les visiteurs virtuels (§2.5).
