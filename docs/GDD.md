# Peakside — Game Design Document

Jeu de gestion **chill** de station de ski, 100 % navigateur, style **low poly pastel**.
On trace des pistes, on pose des remontées et des bâtiments, des skieurs individuels viennent, skient, mangent, dépensent, et repartent contents… ou pas. Contrairement aux jeux du genre sans économie, **l'argent est central** : chaque installation coûte, rapporte et s'entretient.

Tous les chiffres sont dans `src/config/balance.js` et `src/config/maps.js` (ne jamais coder un chiffre de gameplay en dur ailleurs).

## 1. Boucle de jeu

1. **Construire** (à tout moment, même en pause, construction instantanée) : pistes, remontées, bâtiments, hébergements, décorations.
2. **Semaine** — un tour de jeu = une semaine de la saison ; on regarde sa **journée type** (~4 min à x1, 07:30 → 18:00) : les skieurs arrivent à l'Accueil (8:00–13:00), achètent leur forfait, louent du matériel, prennent un cours, enchaînent remontées et pistes selon leur niveau, mangent/boivent, puis repartent fatigués. Remontées ouvertes 8:30, dernier départ 16:30.
3. **Nuit** (court fondu, fin de la semaine) : damage, neige de culture, météo de la semaine écoulée, entretien payé, mensualités de prêt, réputation mise à jour, **rapport de la semaine** (recettes/dépenses détaillées, satisfaction, top plaintes et compliments, météo des 3 prochaines semaines), sauvegarde auto. Tous les montants « par jour / par nuit » du code sont par tour, donc par semaine. **Argent de la semaine** : les recettes d'exploitation (forfaits, restauration, location, cours, taxe de séjour) = ce que dépensent les skieurs de la journée affichée × `TIME.WEEK_MONEY` (1,5) ; l'entretien, le damage, la neige de culture et les pisteurs sont donnés par semaine à la même échelle ; les prix de construction ne changent pas. Une saison de 20 semaines rapporte donc ce que rapportait l'ancienne saison de 30 jours.
4. **Saison** = 20 semaines, du 6 décembre au 24 avril (dates affichées dans le HUD). Affluence par semaine (`CALENDAR.weekFactor`, moyenne ≈ 1,2) : ouverture calme, « Vacances de Noël » (sem. 3–4, ×1,65–1,75), janvier creux (×0,9), « Vacances d'hiver » de février (sem. 10–13, zones qui se chevauchent, jusqu'à ×1,85), mars correct, « Vacances de printemps » (Pâques, sem. 18–19, ×1,2), « Fin de saison » (sem. 20, ×0,75, plus chaud). Neige : chutes, fonte et neige de culture sont par semaine (×1,5 par rapport à l'ancien jour : mêmes totaux sur la saison). Fin de saison → bilan de saison → intersaison (jeu en pause, construction libre) → bouton « Lancer la saison N+1 » (neige réinitialisée).

Vitesses : pause, x1, x2, x4, plus un bouton **« Aller à ce soir »** (à côté des vitesses, masqué la nuit et pour les invités en coop) qui joue le reste de la journée en accéléré : vraie simulation à pas fixe (même résultat qu'en jouant), pas un saut ; il s'arrête à la nuit, ou dès qu'on touche aux vitesses / la pause. Pas de game over : si l'argent passe sous 0, découvert à 2 %/semaine et construction bloquée.

## 2. Cartes (fixes)

| Carte | Taille | Dénivelé | Départ | Marché | Villages | Particularité |
|---|---|---|---|---|---|---|
| Le Petit Bois | 1500 m | ~265 m | 130 k€ | 250/semaine | 1 | Colline boisée skiable des deux côtés : trois combes douces au-dessus du village, rouges au sommet (Tête du Bois), Combe de l'Envers derrière |
| Val Mélèze | 2100 m | ~545 m | 230 k€ | 550/semaine | 2 | Vallée principale (adret doux, ubac raide et rocheux, cirque sous la Pointe de Mélèze) + Combe d'Or et son hameau (Les Chalets d'Or) derrière la Crête d'Or |
| Aiguille Blanche | 2900 m | ~940 m | 420 k€ | 1300/semaine | 3 | Massif skiable sur trois faces (Grande Combe → La Chapelle, Vallon → Les Granges, face nord et glacier → L'Envers), col de l'Envers, couloirs et barres ; sommet en 2–3 remontées enchaînées |
| Les Trois Hameaux | 2900 m | ~800 m | 480 k€ | 1500/semaine | 3 | Trois vallées autour du Roc des Trois (Saint-Ours, Le Villard, Les Arolles), à relier par le Col du Villard et le Plan du Roc |
| Vallée inconnue | 6400 m (9,6 km réels, maquette 2/3) | ~1300–2800 m réels | 170 k€ | 1100/semaine | 2 | **Relief réel des Alpes** (graine → une des ~50 zones Copernicus DEM + orientation) ; 2–3 pieds de pistes sur des replats réels ; route dans la vallée + lacets ; **terrain acheté en construisant** |
| Stations réelles | 6400 m (9,6 km réels) | ~1200–3000 m réels | 170 k€ | 1100/semaine | 2 | **Relief réel** d'un grand domaine au choix (Tignes, Val Thorens, Méribel, Courchevel, Val d'Isère, Les Arcs, La Plagne, Alpe d'Huez, Verbier, Zermatt, Ax 3 Domaines, Grandvalira), vierge ; départ au village principal, routes réelles (OpenStreetMap) ; mêmes règles que la Vallée inconnue |

Zonage voulu : vert autour des villages, bleu/rouge à mi-pente, rouge/noir et rochers près des sommets. Les grandes cartes se parcourent en enchaînant les remontées (limites de longueur et de dénivelé par type, `LIFTS` dans balance.js) : on monte un versant et on redescend sur une autre vallée / un autre village.

Déblocage : Val Mélèze à ★2 sur Le Petit Bois, Les Trois Hameaux à ★2 et Aiguille Blanche à ★3 sur Val Mélèze. Option **Bac à sable** à la création (5 M€, tout débloqué).
L'Accueil (billetterie + parking) est pré-placé dans chaque village (pied de pistes) de la carte : point d'arrivée et de départ des skieurs.

### Vallée inconnue / Stations réelles : relief réel et terrains

- **Relief réel** (Copernicus DEM GLO-30, 30 m, Alpes françaises, Valais, Val d'Aoste, Tessin, Tyrol ; Pyrénées pour deux stations) : des carrés de **9,6 km** joués en **maquette à l'échelle 2/3** (carte de 7,2 km, horizontal ET vertical : pentes, classes de pistes et équilibrage inchangés), choisis hors jeu pour leur jouabilité (`tools/dem/build.mjs` : dénivelé 900–1900 m, surtout des pentes skiables, une vallée qui sort par un bord avec peu de fond de vallée, au moins deux replats à des altitudes différentes, peu de lacs / villes / falaises / glaciers), nettoyés des bosses de forêts et de bâtiments du modèle de surface. 401² hauteurs tous les 24 m, fichiers compressés de ~110 Ko (`public/terrain/`), un seul chargé par partie.
- **Vallée inconnue** : la **graine** (1–999 999, menu : champ + « Nouvelle graine », `state.mapSeed`) tire une des ~50 zones et une des 8 orientations (4 rotations × miroir) : même graine = même vallée, au bit près dans tous les navigateurs (données entières, uniquement + − × ÷ / `Math.sqrt` ; `src/world/detmath.js`). Changer les zones ou le placement = monter `terrainVersion` (anciennes sauvegardes « Ancienne version de la carte »).
- **Stations réelles** : une carte, un menu déroulant (noms de lieux seulement) ; le relief réel du domaine (Alpes ou Pyrénées : Ax 3 Domaines, Grandvalira), nord en haut, **vierge** ; le village de départ est au pied des pistes principal de la station (ex. Tignes ~2100 m, Val Thorens ~2300 m), `state.mapSite` ; la route de vallée et la route d'accès au village suivent les **routes réelles** (OpenStreetMap, `src/config/resortRoads.js`, `tools/dem/roads.mjs`) quand elles sont construites, sinon la route calculée.
- **Unités réelles** affichées partout (courbes de niveau tous les 25 / 100 m réels, curseur, infobulles, longueurs et dénivelés des remontées / pistes, rayons, km du domaine) : altitude = `map.altBase` + y × 3/2, longueur = longueur jeu × 3/2 (`src/world/altitude.js`, `map.displayScale`) ; les **cartes faites main** affichent la même maquette 3/4 (× 4/3 depuis 1200 m : Le Petit Bois 1200 → ~1560 m, l'Aiguille Blanche ~1250 m de dénivelé) ; les pentes sont inchangées ; objectifs et équilibrage restent en mètres jeu en interne. Le **climat** suit l'altitude réelle (`map.climate`, `WEATHER.REAL`, calé sur des statistiques d'enneigement naturel des Alpes) : jour 1 ~5 cm à 1000 m (souvent nu), ~45 cm à 1500 m, ~90 cm à 2000 m, ~130 cm à 2500 m, 170 cm à 3000 m ; mi-saison ~20 cm aléatoires à 1000 m, 65 cm à 1500 m, 120 cm à 2000 m, 160 cm à 2500 m ; température donnée à 1500 m, −0,6 °C / 100 m (isotherme 0 °C ~1350 m en moyenne au cœur de l'hiver : pluie en bas, neige en haut, les redoux fondent d'abord le bas) ; Pyrénées ~120 m plus chaudes ; **expositions marquées** (`WEATHER.REAL.ASPECT_*`) : une face nord raide garde sa neige comme une pente ~150 m plus haute, une face sud la perd comme une pente ~130 m plus basse en hiver et jusqu'à ~250 m au printemps (la limite de la neige remonte bien plus vite côté soleil ; les cartes faites main gardent l'effet doux 70 / 40 m) ; le **village de départ est bas** dans le domaine (près de la route, au pied des grandes pentes, ≥ ~1250 m réels quand c'est possible) ; la **limite des arbres** suit l'altitude réelle (~2200 m, 2300 m en Valais, 2050 m au Tyrol, 2250 m dans les Pyrénées) : un départ à 2100 m n'a presque pas de forêt, c'est réaliste ; en dessous, une **forêt qui suit le relief** (`src/world/forest.js`) : forêt fermée sur les versants jusqu'à ~250 m sous la limite, qui s'éclaircit en bouquets jusqu'à la limite et quelques groupes ~100 m au-dessus ; limite plus haute en adret et sur les crêtes, plus basse dans les combes ; replats, fonds de vallée et alpages déboisés autour des villages, couloirs d'avalanche et ravines dégagés, ripisylves le long des torrents ; épicéas / sapins en bas, aroles à la limite (pins à crochets dans les Pyrénées), arbres plus petits vers le haut ; la forêt est dessinée à sa **densité réelle** (forêt fermée, ~6,5 m entre les arbres, jusqu'à ~400 000 arbres) grâce à deux **niveaux de détail** : silhouettes très simples au loin, sapins détaillés à moins de ~1,2 km de la caméra, une légère teinte de sous-bois sous les forêts denses seulement (`terrain.forest`) ; **glaciers** au-dessus de ~2950 m réels, sur les replats et creux (langues, moraine), jamais près d'un village ni sur la route ; rochers sur les faces réelles de plus de ~40°.
- **Pieds de pistes** placés **sur** le relief : sites notés (pente faible sur l'emprise du village, replat autour, terrains de 15–30 ° autour plutôt que des murs, pas de rocher, de glace ni de lac) ; le départ est assez bas pour que la part sans neige reste ≤ 12–15 %, à 220–1700 m de la route, la montée vers lui ne franchit ni crête ni ravin ; 1–2 autres pieds de pistes dans la bande skiable, à ≥ 900 m, séparés par une crête ou un vallon. Seul un **nivellement doux et local** (plan ajusté au terrain, pente ≤ 3,5 %, raccord sur ~240 m). 3 × 4 parcelles de départ, le grand côté vers l'amont ; la caméra de départ regarde vers l'amont.
- **Route** : entre par le point le plus bas du bord de carte et suit le fond de vallée (déblais / remblais ≤ 3 m) jusqu'à un autre bord (vallée traversante) ou jusqu'au fond de la vallée (cul-de-sac : les voitures y font demi-tour), puis montée en lacets (pente ≤ 12 %) jusqu'au village de départ. Voitures (≤ 24, phares la nuit) : trafic dans la vallée et montées au village (stationnement 20–60 s). Rien ne se construit sur la route, arbres dégagés le long. Une piste qui croise la route passe sur une **galerie couverte** (purement visuel, gratuit). **Parking** (25 k€, 150 €/j, ★0) : uniquement à moins de 45 m de la route ; c'est une base d'arrivée (`base: true`, comme un village) : parking + remontée d'accès = seconde entrée du domaine.
- Crédits : « produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved » + clause de non-responsabilité ; routes des Stations réelles « © les contributeurs d'OpenStreetMap » (ODbL) (menu Crédits).
- **Terrains** : grille 20 × 20 parcelles de 320 m (480 m réels). Au départ : 3 × 4 parcelles autour du village de départ (~900 × 1200 m), liseré clair autour des terrains possédés. **Pas d'achat à part** (l'ancien outil Terrains a disparu, décembre 2026) : tracer une piste, poser une remontée ou un bâtiment sur un terrain pas encore à soi **achète automatiquement** les parcelles qu'il touche (piste : axe + bords ; remontée : couloir de 8 m ; bâtiment : emprise). L'aperçu l'affiche dans le coût (« 34 308 € (dont terrain 28 000 €) », ligne « dont terrain » des remontées / bâtiments) et l'argent doit couvrir construction + terrain ; un petit message « Terrain acheté avec la construction » suit. **Annuler** (Ctrl+Z) rembourse aussi le terrain et remet en vente les parcelles qu'aucune autre construction n'occupe ; démolir plus tard ne rend pas le terrain (il reste à vous). Le **décor** reste limité à ses terrains (« Décors : uniquement sur vos terrains ») : un sapin à 50 € n'achète pas une parcelle à 15 k€. Les **investisseurs** apportent leur propre terrain (hébergements posés sans condition de terrain).
- **Prix d'une parcelle** = 12 k€ × intérêt × **neige**, arrondi au k€ (1 k€ minimum) : il ne dépend **que de l'endroit**, jamais du nombre de parcelles déjà possédées (l'ancien prix montait de 20 % par parcelle achetée : un grand domaine devenait inabordable). Neige = 0,08 + 0,92 × fiabilité^1,3, la fiabilité étant la moyenne sur la parcelle de la neige de début de saison à l'altitude réelle + exposition de mi-saison (~0 vers 1000 m ou en adret bas, ~0,85 à 1500 m, 1 au-dessus de ~1650 m) : une parcelle où il ne neige quasiment jamais est presque gratuite ; intérêt = 0,6 + dénivelé skiable / 260 m, borné 0,6–1,9 (dénivelé skiable : seule la partie au-dessus du village de départ − 120 m compte, la vallée basse est bon marché). Soit ~7–23 k€ la parcelle (Tignes : médiane 14 k€). Payé comme une construction (catégorie « Constructions »).
- **Secteurs à étoiles** (lisibles) : par distance au terrain de départ (anneaux) 0, 0, ★1 « Alentours du village », ★2 « Secteur éloigné » (2 anneaux : vallée basse, autres pieds de pistes), ★3 « Confins du domaine » au-delà ; une parcelle couverte à ≥ 30 % par un **glacier** demande au moins ★4 (« Glacier »). Ces secteurs sont **assombris et désaturés** sur le terrain tant qu'il manque des étoiles (le reste du terrain non possédé n'est qu'à peine terni) ; une construction qui y entre est rouge sur ces tronçons et l'aperçu dit pourquoi (« Glacier — il faut 4 ★ »). Les terrains déjà possédés restent à vous (anciennes sauvegardes comprises). Skieurs et graphe non concernés.
- **Bac à sable** : tout est acheté. Autres cartes : pas de terrains (tout possédé), anciennes sauvegardes inchangées (même `state.zones`).
- Repères : coût du terrain d'une première piste qui sort du terrain de départ ~15–45 k€ (1–3 parcelles) ; un domaine de 40 parcelles achetées ~0,5 M€ (ancien prix ~4 M€), 140 parcelles (taille de Tignes) ~1,9 M€ (ancien ~43 M€), à comparer aux ~25 M€ de remontées et pistes d'un tel domaine. `tools/balance-sim.mjs` : 16 parcelles dans le plan de la Vallée inconnue = 0,31 M€ (ancien 1,2 M€) ; ★2 après 6 saisons pour le joueur scripté.

## 3. Pistes (tracé par points)

- Outil Piste : clic = point de départ (aimanté à une gare d'arrivée de remontée, à un point d'une piste existante ou à l'Accueil, rayon 18 m), clics successifs vers le bas, la piste est une **spline lissée** (Catmull-Rom) qui suit le terrain. Clic droit / Entrée / double-clic = terminer, Retour arrière = annuler le dernier point, Échap = annuler.
- Aperçu en direct : ruban coloré par tronçon selon la pente, couleur globale de la piste, longueur, coût, arbres abattus. Montée > 3 % ou pente > 100 % = tronçon rouge invalide.
- **Difficulté auto** à partir du 85ᵉ centile de pente sur fenêtres de 10 m : ≤ 25 % verte, ≤ 40 % bleue, ≤ 60 % rouge, sinon noire.
- Largeur 10–50 m (curseur, défaut 20). Coût = 500 + 0,5 €/m² + 0,3 €/m² de forêt dense abattue (le prix d'un arbre suit la densité de la carte : ~13 €/arbre sur les cartes réelles).
- Édition après coup : sélectionner la piste → poignées déplaçables, largeur, nom, damage on/off, neige de culture (installation 40 €/m), ouvrir/fermer, supprimer (remboursement 50 %).
- Une piste peut finir sur une autre piste (jonction) ou près d'une gare de départ.
- Balises latérales low-poly de la couleur de la piste + panneau au départ avec le nom.

## 4. Remontées

| Type | Coût | €/m | Entretien/j | Débit | Vitesse | Long. max | Dénivelé max | Étoiles | Notes |
|---|---|---|---|---|---|---|---|---|---|
| Tapis roulant | 2,5 k | 30 | 40 | 1/s | 2,5 m/s | 120 m | 20 m | 0 | pente ≤ 25 %, débutants |
| Téléski | 12 k | 55 | 200 | 0,83/s | 6,5 | 700 | 220 | 0 | débutants le détestent |
| Télésiège 2 | 32 k | 95 | 450 | 1/s | 6 | 1000 | 330 | ★1 | fermé par tempête |
| TSD 4 | 105 k | 185 | 1100 | 1,54/s | 10 | 1400 | 450 | ★2 | fermé par tempête |
| TSD 6 | 200 k | 270 | 1900 | 2,3/s | 10 | 1700 | 550 | ★3 | fermé par tempête |
| Télécabine 8 | 270 k | 320 | 2400 | 2,67/s | 12 | 2600 | 900 | ★4 | ouvert par tempête, le plus confortable |

Les limites (longueur entre gares et dénivelé) obligent à enchaîner les remontées pour monter les grandes faces ; pendant la pose, l'aperçu affiche « longueur / max » et « dénivelé / max » et la gare amont s'arrête d'elle-même à la limite. Les valeurs de référence sont dans `src/config/balance.js` (LIFTS).

Outil : clic gare aval, clic gare amont (doit monter), aperçu validité (longueur, pente, garde au sol, coût, arbres). Pylônes générés automatiquement. File d'attente visible en bas ; panneau info : file, attente moyenne, montées du jour, ouvrir/fermer, supprimer (remboursement 50 %).

**Rôle et valeur d'une remontée** (modèle détaillé : `docs/LIFT_MODEL.md`). Chaque remontée reçoit, à chaque changement du réseau, une « carte de valeur » calculée sur le graphe :
- **Plaisir par montée** `vSki` par niveau : dénivelé skiable compatible depuis le sommet (meilleure descente, pondérée par l'adéquation et la neige, + 12 % par piste différente, max 5). Une remontée dont le sommet n'a **aucune descente à un niveau** est un **piège** pour ce niveau (`trap`) : ces skieurs ne la prennent (presque) plus.
- **Importance** : part du domaine (mètres de pistes compatibles, pondérés par niveau) accessible depuis les villages **uniquement** par elle.
- **Rôle** : *Artère* (au départ d'un village, ≥ 25 % du domaine), *Retour → village* (seul chemin vers un village), *Liaison → secteur*, *Débutants*, *Boucle*. Les « secteurs » sont les bases (gares aval + villages reliés à pied), nommés d'après le village ou un lieu-dit de la carte.
- **Files** : les skieurs voient la longueur de la file (pas le débit), renoncent si elle dépasse leur patience (comptés « refoulés »), changent de file vers une remontée parallèle, abandonnent après leur patience et refont un choix (ils ne quittent plus la station). Une alerte « saturée » (attente estimée > ≈ 15 min pendant ≈ 5 min) devient « seule porte vers {secteur} » pour une remontée critique.
- **Capacité confortable** = Σ débit × fenêtre d'ouverture × 0,8 / 2 tours par visiteur, sur les remontées utiles : à comparer aux visiteurs du jour.

## 5. Bâtiments & hébergements

| Bâtiment | Coût | Entretien | Capacité | Prix | Effet | Étoiles |
|---|---|---|---|---|---|---|
| Café | 10 k | 100 | 10 | 6 € | réchauffe, +3 humeur | 0 |
| Restaurant | 40 k | 350 | 30 | 18 € | faim, +5 | 0 |
| Restaurant d'altitude | 110 k | 800 | 40 | 26 € | faim, +10, altitude ≥ 55 % | ★3 |
| Location de ski | 20 k | 200 | 15 | 22 € | matériel (sinon −10 humeur) | 0 |
| École de ski | 35 k | 450 | 20 | 45 € | débutants +10, réputation | ★1 |


**Hébergements : proposés par des investisseurs, placés par le joueur** (refonte déc. 2026). Chalet (24 lits), hôtel (80 lits, +4 humeur clients) et palace (140 lits, +8 humeur clients). Quand la station devient attractive, un investisseur fait une **offre** : une carte dans la colonne de gauche (sous l'objectif et l'événement), jamais bloquante, avec les clients attendus et 3 semaines pour répondre. Le joueur choisit le **contrat** puis **place** le bâtiment lui-même (outil hébergement, fantôme posé d'avance sur un bon emplacement) à 250 m au plus d'un village :
- **Clé en main** : gratuit, la station touche la taxe de séjour de ses clients (comme avant) ;
- **Partenariat** : la station paie une part (chalet 10 k€, hôtel 30 k€, palace 60 k€) et touche en plus 12 € par client de ce bâtiment et par semaine (× WEEK_MONEY), amorti en ~2,3–2,6 saisons.
**Skis aux pieds** : à 30 m (du bord) d'un départ de remontée ou d'une piste, ses clients ont +3 d'humeur, ce qui fait de l'emplacement un vrai choix. Refuser ou laisser expirer ne coûte rien : une autre offre vient après 3 semaines. Pas d'entretien, pas démolissables (« Propriété d'investisseurs »), pas de bouton Hébergements dans la barre d'outils.

| Type | Conditions | Plafond (par étoiles ★1…★5) |
|---|---|---|
| Chalet | ★1 et réputation ≥ 40 | 2 / 3 / 4 / 5 / 6 |
| Hôtel | ★2 et réputation ≥ 50 | 0 / 1 / 2 / 3 / 4 |
| Palace | ★4 et réputation ≥ 70 | 0 / 0 / 0 / 1 / 2 |

Règles (`INVESTORS` dans balance.js, `src/sim/investors.js`, évaluées chaque nuit après la réputation) : jamais pendant les 5 premières semaines de la 1re saison, au plus un bâtiment placé toutes les 3 semaines, une offre à la fois, 35 % de chance par nuit. Un type n'est proposé que si ses lits se rempliraient au moins à moitié : les clients logés sont plafonnés à 25 % du marché, donc une fois les lits nombreux, les nouveaux resteraient vides et aucun investisseur ne vient (le panneau Station le dit). Une annonce (toast + son), une ligne du rapport de nuit et la carte signalent l'offre ; l'ouverture est fêtée (fanfare, confettis). En multijoueur, accepter / refuser passe par l'hôte (comme les prêts).

Placement libre pour les autres bâtiments, rotation par 15°, terrain aplani automatiquement (différence de hauteur ≤ 5 m sous l'emprise). Un bâtiment est desservi avec la même règle que les pistes et remontées : un point du réseau (gare, départ/arrivée ou bord de piste) à ≤ 30 m du bord du bâtiment, ou l'Accueil à ≤ 110 m. Pendant la pose, une étiquette en direct et le chemin à pied l'indiquent ; un bâtiment non desservi porte l'étiquette « Non relié ». Les hébergements font apparaître leurs clients le matin à côté d'eux.
Décorations (sapin, banc, lampadaire, bonhomme de neige, igloo, fanions) : bonus d'humeur dans un rayon, cumul plafonné.

**Panneau de la station** (décor, 3 k€, débloqué à 5 étoiles : récompense de la station accomplie ; +1,5 d'humeur dans 30 m) : le nom de la station en lettres géantes en relief (capitales rouges, « TIGNES ») sur un socle métallique, le spot photo des stations ; la longueur suit le nom (18 m de lettres au plus, les noms plus longs ont des lettres plus petites). Le nom est celui de la carte (sur « Stations des Alpes » : celui de la vraie station) tant que le joueur ne l'a pas changé ; on le renomme en cliquant sur n'importe quel panneau (tous affichent le même nom, vider le champ rend le nom par défaut). Ses deux extrémités (largeur maximale, pour qu'un renommage ne le fasse jamais déborder) doivent aussi être hors piste, hors bâtiment et hors route.

## 6. Skieurs (individuels)

Chaque skieur : prénom, niveau (débutant 30 %, intermédiaire 40 %, confirmé 20 %, expert 10 %), budget, faim, froid, fatigue, humeur 0–100 (départ 65), couleur de tenue, et une liste de **pensées** (« Trop d'attente au Téléski des Sapins », « Super piste bleue ! », « J'ai faim et pas de resto ici »…). Cliquer un skieur ouvre sa fiche et la caméra peut le suivre.

Comportement : Accueil → forfait (humeur selon prix vs prix juste) → location si besoin → cours si débutant et école → boucle { choisir une remontée/piste adaptée à son niveau, faire la queue, monter, skier } → manger/boire quand le besoin monte → rentrer quand fatigué ou à la fermeture. Choix pondérés par l'adéquation niveau/difficulté, la longueur des files, la nouveauté. Si bloqué (aucune sortie), il redescend à pied lentement (−15 humeur).

**Choix des remontées : plaisir par minute** (LIFT_MODEL §3.3). Une remontée vaut `vSki / (2 × attente perçue + trajet + descente + 1,5 × marche)`, modulé par la nouveauté du secteur (explorateurs), le matin (on monte haut), l'habitude (remontée préférée), le confort et le bruit. Une piste vaut son adéquation × neige × ce qu'elle permet ensuite ; une piste qui finit en cul-de-sac pour le niveau est évitée. Profil tiré à l'arrivée : village d'origine, goût d'explorer, « grand débutant » (50 % des débutants : tapis d'abord, confiance +0,25 par tour de tapis, +0,15 par verte, +0,5 après un cours).

**Retour au village** (§3.5) : chaque skieur doit rentrer à **son** village. Quand le chemin du retour passe par une remontée et prend (files comprises, +20 % + 25 s) le temps restant avant 16:30, il rentre (« Il faut rentrer à … »). Une remontée ou une piste dont on ne pourrait plus revenir à temps perd son attrait. S'il rate la dernière remontée, il prend la **navette** depuis le village le plus proche (−8 humeur, plainte nommant la remontée goulet de son retour, « Retours ratés » au rapport).

**Temps ressenti** : 1 s-sim = 2,625 min d'horloge, mais les attentes sont affichées en « minutes ressenties » = s-sim × 0,25 (`fmtWait`) : vert < 5 min, orange < 15 min. La journée courte est un pilier : un skieur fait 1 à 2 tours par jour ; un aller-retour entre deux vallées ne tient pas dans une journée aux vitesses actuelles (voir LIFT_MODEL §6, `LIFT_SPEED_SCALE`).

**Secours sur piste** (postes débloqués à 2 étoiles : avant, personne ne se blesse ; centre de secours à 3 étoiles). Un skieur peut se blesser en skiant ; le risque grimpe sur une piste trop dure pour son niveau, avec une neige médiocre ou non damée, la fatigue, la tempête et la foule ; des **filets de sécurité** (option payante de la piste) le divisent par deux. Le blessé reste allongé sur la piste (marqueur croix rouge visible de loin tant qu'aucun pisteur ne vient l'aider ; cliquer dessus sélectionne le skieur). Les **postes de secours** (2 pisteurs) envoient le pisteur libre le plus proche : il circule **uniquement sur les pistes** (à ski en descente, en motoneige et plus lentement en montée, avec de courts passages en motoneige entre pistes proches ; sans blessé, il peut aussi prendre les remontées ouvertes, sans faire la queue ; le centre de secours a aussi ses 2 pisteurs), donne les premiers soins, ramène le blessé en barquette, uniquement au **centre de secours** (6 lits, 1 h de soins) ou, à défaut, à l'**accueil** (2 lits, soins lents), puis rentre au poste. Sans secours à temps, le blessé redescend seul en boitant (grosse perte d'humeur). À 18 h, la nuit attend que chaque skieur soit rentré au village ou bloqué sur la montagne (blessé que personne ne vient chercher, blessé qui redescend en boitant, skieur égaré), au plus 2 minutes pour les retardataires. Dès 17 h, sans attendre que les autres soient rentrés, les skieurs bloqués sont évacués par un **hélicoptère de secours** : il arrive de la vallée, descend en stationnaire au-dessus de chacun à tour de rôle, le treuille, puis repart vers l'hôpital (les skieurs quittent la station) ; la nuit attend son départ. L'évacuation est **gratuite et sans perte de réputation** : l'hélicoptère est un spectacle, la pression sur les secours vient des skieurs (ils le pensent et s'en plaignent), du calque Secours et des conseils. Dans les deux cas, les skieurs qui passent se plaignent du manque de secours sur cette piste. Le calque **Secours** colore les pistes selon le délai d'intervention. On peut cliquer sur un pisteur (base, mission en cours, délai), suivre les blessés en direct dans le panneau de la station, et régler l'effectif de chaque base (1 à 4 pisteurs, chacun coûte de l'entretien). Une icône signale un centre de soins plein. Une base construite près de l'arrivée d'une remontée a des pisteurs 25 % plus rapides. Chaque blessé remis aux soins est fêté (étiquette, confettis, carillon). Certains après-midi, un skieur s'égare hors piste : il attend avec un « ? » qu'un pisteur vienne le chercher en motoneige et le ramène au village (sinon il rentre seul, mécontent). Dès 4 étoiles, la station doit avoir un centre de secours ouvert et relié.

## 7. Économie

**Recettes** : forfaits (prix réglable 0–120 €), restauration (multiplicateur 0,6–1,8), location, école, **taxe de séjour** (4 € par client et par nuit, ×(1 + 0,1 × étoiles)) et part des hébergements en partenariat (12 € par client). Les clients des hébergements d'investisseurs achètent en plus forfaits et repas comme tout skieur ; il n'y a plus de prix des nuitées ni d'entretien d'hébergement.
**Dépenses** : construction, entretien quotidien des remontées (**économies d'échelle** au-delà de 15 remontées : l'entretien de chacune × (15 / remontées)^0,3, soit ×0,69 à 52 remontées ; le total continue de croître) et des bâtiments, damage (0,015 €/m² par nuit), neige de culture (0,012 €/m² par nuit d'utilisation), mensualités de prêt, découvert.

**Fréquentation journalière** :
```
offre      = Σ_niveaux part_niveau × (1 − exp(−longueur_adaptée / refLen_carte))   (pistes reliées à l'Accueil uniquement)
attractivité = offre^0.7 × (0.4 + 0.6·R/100) × (0.75 + 0.25·services)
prix juste = (8 + 16·offre + 2,2·étoiles) × renomméePrix   (prix conseillé ≈ 0,7 × prix juste)
facteurPrix = min(1.6, (prixJuste / prix)^1.3)
visiteurs  = marché × renomméeMarché × (0.1 + 0.9·attractivité) × facteurPrix × météo × neige × calendrier × bruit(0.92–1.08)
renommée   = 1 + k × ln(km reliés / 20 km) au-delà de 20 km (sinon 1), ≤ 2 ; k = 0,8 (prix), 0,2 (marché)
           + clients des hébergements = min(lits × occupation, 25 % du marché), occupation = (0.15 + 0.55·attractivité) × min(1, calendrier)
```
Comme l'élasticité dépasse 1, baisser le forfait rapporte plus (plus de skieurs et de dépenses) tant que facteurPrix n'a pas atteint son plafond, vers 70 % du prix juste : c'est le **prix conseillé** du panneau Finances (`economy.advisedTicketPrice`) ; plus bas, il ne vient personne de plus. Le prix juste reste la référence d'humeur des skieurs (forfait « donné » / « trop cher »). Monter au-dessus du prix conseillé sert à raccourcir les files. Un interrupteur **« Suivre le prix conseillé »** (panneau Finances, actif par défaut dans une nouvelle partie, inactif dans une ancienne sauvegarde) recalcule le forfait tout seul (toutes les 2 s et chaque nuit) ; toucher le curseur le désactive.
**Renommée du domaine** (déc. 2026) : l'offre sature après quelques km, si bien qu'un très grand domaine (un vrai Tignes reconstruit en jeu : 52 remontées, 44 km reliés) n'attirait personne de plus et perdait de l'argent (115 k€ de recettes pour 131 k€ de charges par semaine). Au-delà de 20 km reliés, un grand domaine vaut un forfait plus cher (surtout) et attire un peu plus loin (un peu, pour ne pas créer de files) ; seules les grandes cartes y arrivent, l'équilibre des petites ne change pas. Trop de skieurs pour la capacité des remontées → files → humeur ↓ → réputation ↓ → moins de visiteurs : la station s'auto-régule, le joueur doit équilibrer **capacité, variété, services et prix**.

**Réputation** R (0–100, départ 40) : R += (humeur moyenne au départ − R) × 0,07 chaque nuit (de 40 à ~84, seuil de ★5, en ~2 saisons pour une station où l'on est bien).
**Étoiles** (0–5) : seuils par carte combinant réputation, km de pistes reliées et record de visiteurs. Elles débloquent remontées/bâtiments.

**Banque** : prêts 50 k / 150 k / 400 k / 1 M, plafond d'endettement 100 k + 150 k par étoile, 10 % d'intérêts fixes, remboursés en 30 semaines, soit 1,5 saison (prélèvement chaque semaine), remboursement anticipé possible. Quand une construction est refusée faute d'argent (ou à découvert), le message propose un bouton **« Emprunter X € »** : le plus petit prêt qui couvre le manque et que le plafond autorise, avec confirmation du remboursement (sinon une phrase explique pourquoi la banque ne peut pas aider).

**Objectifs** (missions avec primes, ×1 / ×1,5 / ×2,5 selon la carte) : première piste, première remontée, premier jour, premier café/resto, 3 couleurs, location, X visiteurs, école, télésiège, saison bénéficiaire, journée à 75 % de satisfaction, neige de culture, premier investisseur attiré, Y visiteurs, rembourser un prêt, ★2–★5. Ils servent de tutoriel doux.

### Repères d'équilibrage (à vérifier avec `tools/balance-sim.mjs`)
- Petit Bois, saison 1 : ~80 k€ investis (téléski + tapis + 2 pistes + café/location), 90–170 visiteurs/semaine (au prix conseillé), bénéfice ≈ 40–80 k€ sur la saison. ★2 atteignable en saison 2.
- Station moyenne (Val Mélèze, saison 3–4) : ~750 visiteurs/semaine, ~50 k€ de recettes/semaine, ~15 k€ de charges/semaine (×1,5 d'une journée).
- Le passage jours → semaines garde la progression par saison (une semaine rapporte 1,5 ancien jour, 20 semaines ≈ 30 jours) ; à la minute de jeu, on progresse donc 1,5× plus vite qu'avant.
- Hébergements d'investisseurs : revenus liés (taxe + forfaits/repas des clients logés) ≤ ~25 % des recettes à ★4 ; un bonus agréable, pas la source principale.
- **Rythme** : on ne doit jamais attendre longtemps sans rien pouvoir construire. Un joueur qui achète dès qu'il peut (`tools/balance-sim.mjs --pace`) passe au plus ~5–8 semaines sans achat en saison 1 (le premier télésiège arrive vers la semaine 8–10 au Petit Bois), ~10 semaines ensuite ; au-delà, c'est une étoile qui manque (objectif affiché), pas l'argent.
- Un investissement « normal » doit être amorti en **1 à 3 saisons** ; (l'hôtel est offert par les investisseurs). Jamais d'argent infini trop tôt : la saison 5+ doit toujours proposer un gros objectif (TSD6, télécabine).

## 8. Météo & neige

Météo du jour par chaîne de Markov (soleil, nuageux, neige, tempête), prévisions à 3 jours. Lendemain de chute = « jour de poudreuse » (+15 % visiteurs). Tempête : télésièges fermés, visiteurs ×0,5. Effets visuels : flocons, ciel, brouillard, soleil qui se lève et se couche (dégradés roses/oranges).

**Température.** Au village : courbe de saison (≈ −1 °C au début, ≈ −5,5 °C en milieu de saison, ≈ +8 °C en semaine 20 : redoux de printemps). S'y ajoutent une anomalie persistante (vagues de chaud et de froid d'une à deux semaines, ±3,4 °C par semaine) et un décalage selon la météo (soleil +1, neige −1,5, tempête −3). En altitude : −0,8 °C par 100 m.

**Neige naturelle, par altitude** (profil tous les 25 m, du village au sommet) :
- Les chutes sont tirées au village : +12–28 cm (neige), +28–50 cm (tempête). Elles augmentent de 15 % par 100 m, puis se tassent (×0,55).
- Entre +0,5 et +2,5 °C, la neige tourne à la pluie, qui fait fondre jusqu'à 3 cm de plus.
- Fonte : 2 cm par °C au-dessus de 0, ×1,3 au soleil.
- Début de saison : 40 cm au village, +22 cm par 100 m.
- Résultat : le bas s'amincit, voire se découvre, en fin de saison (au village, < 15 cm à un moment dans ≈ 30 % des saisons), alors que les sommets restent blancs.

**Neige des pistes** = neige naturelle à chaque altitude + une couche faite par la station, uniforme sur la piste. Cette couche vient de la neige de culture, du damage (qui économise 25 % de la fonte) et du damage protecteur lors d'un redoux. Elle ne fond qu'une fois la neige naturelle du bas partie. Les canons ajoutent 6 cm par nuit si la nuit est à ≤ −3 °C en bas de piste (soit environ 5 °C sous la température du jour) et si le bas fait moins de 80 cm. C'est la parade pour les pistes basses.

**Ouverture et qualité.** C'est le **bas** de la piste qui compte : < 35 cm = qualité limitée, < 15 cm = fermeture automatique, réouverture à 20 cm. Le panneau de la piste affiche « Neige : X cm en haut · Y cm en bas ». La demande suit la neige moyenne skiée, soit (haut + bas) / 2 sur les pistes ouvertes.

**Visuels.**
- Le terrain passe de blanc à des plaques de neige puis à de l'herbe ou de la terre selon la profondeur locale (plus vite sur les versants au soleil et les pentes raides) : la limite de la neige est visible.
- Les pistes sont peintes tronçon par tronçon : neige de culture bleutée, plaques de neige pourrie ou de boue quand elles sont minces, gris si elles sont fermées.
- Les sapins perdent leur neige en bas.
- Le calque « Neige » montre la vraie profondeur : rouge < 15, jaune 35, vert 60, bleu ≥ 100.

## 9. Interface

- Barre du haut : argent (+ variation du jour), date (Saison 2 · Jour 12 · Sam · 10:45 · Vacances de Noël), visiteurs présents/du jour, étoiles + réputation, météo + température, vitesses. Une boussole (après la météo) tourne avec la caméra : l’aiguille rouge montre le nord, un clic remet le nord en haut (touche N). Elle sert à lire l’exposition : une face nord garde sa neige, une face sud la perd (voir Neige). La fiche d’une piste donne aussi son exposition (« Sud-Est · au soleil, la neige fond plus vite »), d’après l’orientation moyenne de ses pentes.
- Barre d'outils en bas : Sélection, Pistes, Remontées, Bâtiments, Hébergements, Décor, Démolir | Calques (pente, neige) | Station (stats, objectifs), Finances (prix, graphiques), Banque, Menu (sauvegarder, charger, paramètres).
- Panneaux d'info contextuels, toasts de notification, rapport de nuit (désactivable), bilan de saison.
- Menu principal : une action principale (Continuer, sinon Nouvelle partie), puis Nouvelle partie, Charger et Multijoueur ; en pied, Paramètres (langue, qualité, volumes, et les Crédits), la langue, un lien vers le code sur GitHub, « Jouable hors ligne ». Installer le jeu et la mise à jour prête s’affichent dans un petit bandeau en haut de l’écran, pas comme boutons du menu ; si on ferme le bandeau d’installation, un bouton « Installer » discret le remplace dans le pied du menu.
- Mobile : contrôles tactiles basiques (1 doigt = déplacer, 2 doigts = zoom/rotation, tap = sélectionner), UI qui s'adapte ; la compatibilité complète viendra plus tard.

## 10. Audio (100 % généré, pas de fichiers)

- Musique chill procédurale (WebAudio) : progressions d'accords jazzy douces (pad + piano électrique + basse ronde + batterie lo-fi feutrée + craquements vinyle), mélodie pentatonique aléatoire, change d'ambiance jour/soir.
- Ambiance : vent filtré (plus fort en tempête), légère rumeur de foule proportionnelle aux skieurs proches de la caméra, cloche de remontée.
- Effets : clics UI, pose de construction, caisse enregistreuse (mission/recette), erreur.
- Volumes séparés musique / effets / ambiance.

## 11. Sauvegarde

Auto chaque nuit (emplacement « auto ») + 3 emplacements manuels dans `localStorage`, export/import en fichier `.json`. Chaque carte a une version de terrain (`terrainVersion`) : une sauvegarde faite sur une ancienne version du relief est affichée « Ancienne version de la carte » et ne peut pas être chargée (ni importée). Progression des étoiles par carte gardée à part (déblocages). Langue, qualité et volumes persistés.
