# Peakside — Multijoueur (coop)

## Décisions (validées avec le porteur du projet)

| Sujet | Choix |
|---|---|
| Mode | Coop : 2 à 4 joueurs gèrent **la même station** (même caisse, mêmes étoiles) |
| Réseau | P2P WebRTC via **PeerJS** (serveur de rencontre public gratuit), marche sur GitHub Pages |
| Rejoindre | **Code de 6 lettres** (menu → Multijoueur → Rejoindre), à **tout moment** (même en saison 3) |
| Droits | **Tous égaux** (construire, démolir, prix, prêts, terrains) |
| Temps | **L'hôte décide** (pause / vitesse). Les invités voient la vitesse mais ne la changent pas |
| Fenêtres bloquantes | **L'hôte ferme pour tous** (bilan, fin de saison) |
| Choix d'événement | **Le premier qui clique** décide pour tout le monde |
| Présence | Curseurs en direct, constructions en cours visibles, pings sur la carte (Alt + clic) |
| Fil d'activité | **Seulement les gros trucs** : prêts, prix du forfait, démolitions, dépenses ≥ 50 k€ |
| Annuler (Ctrl+Z) | **Mes actions seulement** |
| Sauvegarde | **Chez tout le monde** (emplacement « Multijoueur ») ; n'importe qui peut relancer en hôte |
| Départ | Nouvelle partie **ou** sauvegarde (y compris une partie solo) |
| Hôte qui part | **Un autre devient hôte** (le plus petit numéro de joueur), la partie continue |
| Équilibrage | Identique au solo |
| Identité | Pseudo + couleur choisis dans le menu Multijoueur |
| Skieurs | **Chiffres identiques, skieurs approximatifs** : chaque écran simule ses skieurs, l'hôte fait foi pour l'argent, le temps, la météo, les étoiles |

## Architecture (`src/net/`)

- `index.js` — points d'entrée (`hostGame`, `joinGame`, profil). Seul `profile.js` (pseudo, couleur, limites) est
  dans le bundle principal : `start.js` (et tout le reste, PeerJS compris) se charge la première fois qu'on ouvre
  ou rejoint une salle, donc un joueur solo ne le télécharge jamais.
- `transport.js` — PeerJS (importé à la demande). L'hôte s'enregistre sous `peakside-v1-<CODE>-<gen>` ; `gen` augmente à chaque migration
  d'hôte (le code ne change pas). Un invité sonde les `gen` 0..7 et garde la plus haute qui répond.
- `session.js` — salle : rôle, joueurs (`slot` 0..3, nom, couleur), poignée de main (même `PROTOCOL` et même
  `BUILD` exigés), relais, battement de cœur, migration d'hôte. Survit au passage menu → partie.
- `sync.js` (`game.net`) — branché sur la partie :
  - **Actions locales optimistes** : `pistes/lifts/buildings/decorations.create|update|remove|upgrade|relocate`,
    `zones.buy`, `undo.undo`, `economy.setTicketPrice` sont enveloppées. Chaque appel de premier niveau prend une
    photo de l'**état répliqué** avant/après et envoie la **différence** (entités ajoutées / modifiées / supprimées,
    `terrainEdits` et `removedTrees` ajoutés, zones, prix, prêts, missions, événements, compteurs d'ids, Δargent).
    L'hôte applique et relaie ; les autres appliquent via `netAdd / netChange / netRemove` de chaque système.
  - **Appels hôte** (RPC) : `economy.takeLoan / repayLoan`, `dailyEvents.choose` — exécutés chez l'hôte seulement
    (premier arrivé), la différence revient à tous.
  - **Instantané hôte** (1 Hz) : tout l'état « simulation » (argent, temps, météo, réputation, étoiles, stats,
    missions, prêts, événements…) + champs vivants des entités (neige, qualité, ouvert…). Empreinte des
    constructions toutes les 5 s → resynchronisation automatique si un invité a divergé.
  - **Pause de l'hôte** : `hp` {hold, away} (une fenêtre bloquante tient son horloge / son onglet est en
    arrière-plan) part avec chaque instantané et tout de suite quand il change (`t: 'hp'`). Chez l'invité, `hold`
    tient aussi son horloge (`clock.netHold`) et une pastille sous l'horloge explique l'arrêt (« En pause par
    l'hôte », « L'hôte est absent… », et « En attente de l'hôte… » la nuit une fois la carte du soir fermée).
  - **Jour / nuit** : seule l'hôte calcule la demande, la nuit (météo, économie, investisseurs, objectifs) et la fin
    de saison ; il envoie `night` (bilan), `season`, puis `day` (demande du jour) quand il continue.
  - **Ids** : `allocId(state)` — le joueur 0 utilise `state.nextId`, le joueur k ≥ 1 `k·10⁶ + compteur`
    (`state.idSlots`) : pas de collision quand deux joueurs construisent en même temps.
- `presence.js` — curseurs, constructions en cours (fantômes), pings (Alt + clic). Le fil d'activité (« grosses
  choses seulement » : démolitions, prêts, prix, dépenses ≥ 50 k€) est dans `sync.js`. Les toasts produits chez
  l'hôte par un appel hôte (prêt, choix d'événement) sont renvoyés au joueur qui a cliqué (`fx`).
- UI : `ui/menu.js` (écran Multijoueur), `ui/netPanel.js` (pastille de salle sous le HUD + panneau de salle),
  textes `locales/*/net.js`. Sauvegarde automatique dans l'emplacement `mp` quand une salle est ouverte.

Côté invité, les systèmes vérifient `game.net?.isGuest` : pas de nuit, pas de demande, pas d'événements, pas
d'objectifs, l'argent ne bouge que par les actions du joueur (le reste vient de l'hôte). La migration d'hôte ne
recharge rien : le nouvel hôte bascule simplement ces drapeaux.

## Statut V1 : « Bêta »

Le multijoueur porte une étiquette **Bêta** (bouton Multijoueur du menu, en-tête de l'écran Multijoueur) et une
phrase d'avertissement (écran Multijoueur, panneau « Ouvrir la partie » en jeu) : la connexion passe par un serveur
de rencontre public, et il faut la même version du jeu partout. Choix fait sur preuves : tous les scénarios de base
ci-dessous passent, aucun écart de synchronisation durable, aucune erreur console.

**Même version obligatoire** : la poignée de main envoie `PROTOCOL` (2) et `BUILD`, le nom du fichier haché du
module `session.js` dans le build de production (`start-<hash>.js` : il change avec n'importe quelle modification du
jeu, puisque ce morceau importe le bundle principal par son nom haché). Un joueur sur une autre version est refusé
avec le message « mettez-le à jour tous les deux » au lieu de diverger en silence. En dev, tout le monde a
`session.js` : pas de blocage.

## Ce qui a été testé (décembre 2026, build de dev, 2 puis 3 joueurs)

Banc de test : une page avec 3 iframes du jeu (chaque iframe = un pair PeerJS), boucle du jeu pilotée par
minuterie, actions faites par les vrais systèmes (les suggestions « Montre-moi » construisent comme le joueur), état
comparé écran par écran (constructions, argent, étoiles, temps, météo, prêts, prix, empreinte `_hash`).

| Scénario | Résultat |
|---|---|
| Héberger une nouvelle partie, rejoindre par code (≈ 2 s) | OK |
| Partie solo en cours → « Ouvrir la partie », un ami rejoint (carte « Vallée inconnue », semaine 1) | OK |
| Héberger une sauvegarde (emplacement Multijoueur), les autres rejoignent ; ids sans collision ensuite | OK |
| Constructions des deux / trois côtés (remontées, pistes, bâtiments, décor, ~60 entités) | OK, identiques partout |
| Constructions simultanées des 3 joueurs (15 décors + 3 pistes dans la même seconde) | OK |
| Argent, étoiles, météo, temps, vitesse (l'hôte décide ; un invité est refusé avec un message) | OK (écart d'argent < 1 s de recettes entre deux instantanés) |
| Carte d'événement : premier clic gagne (hôte et invité en même temps), choix d'un invité seul | OK |
| Bilan de nuit / fin de saison : l'hôte ferme pour tous, « Lancer la saison suivante » de l'hôte | OK |
| Prêts par tranches (invité emprunte, refus « tranches de 10 k » renvoyé à l'invité, l'hôte rembourse) | OK |
| Objectif d'épargne : personnel (jamais envoyé, gardé dans la sauvegarde de chacun) | OK |
| « Avancer jusqu'à l'objectif » / « Aller à ce soir » : hôte seulement (invité refusé), les invités suivent | OK |
| Résumé (digest) : seulement chez l'hôte | OK |
| Annuler (Ctrl+Z) ses propres actions (bâtiment, remontée + terrain acheté rendu des deux côtés) | OK |
| Démolition (fil d'activité chez les autres) ; amélioration / renommage de piste / remontée | OK |
| Achat de terrain avec une remontée (carte à secteurs), annulation qui le rend | OK |
| Offre d'investisseur : carte chez tous, un invité accepte et place, la carte disparaît partout | OK |
| Restaurant d'altitude en terrasse (`terrainEdits` avec `fall`) : relief identique au cm près | OK |
| L'hôte ferme son onglet → le joueur suivant devient hôte en ~0,5 s, le 3ᵉ se reconnecte, la partie continue | OK |
| Un invité ferme son onglet puis revient avec le code | OK |
| Divergence forcée chez un invité → resynchronisation automatique (empreinte toutes les 5 s, 2 ratés) | OK (~10 s) |
| Sauvegarde de chaque côté puis relance de l'emplacement Multijoueur | OK |
| Version différente (hello avec un autre `BUILD`) | refusé, message « version » |
| Serveur PeerJS injoignable | menu : « Connexion impossible au serveur de rencontre… » (≈ 0,5 s) ; en jeu : « Impossible d'ouvrir la partie en ligne (serveur de rencontre injoignable) », la partie continue en solo |
| Performances (~45 entités) | instantané 3,5 ko/s, état d'accueil ~10 ko, capture + diff d'une action < 0,1 ms, relais invité → hôte → invité 3-4 ms en local |

Corrigé pendant ces tests : les 7 « Could not connect to peer » que PeerJS écrivait en erreurs console à chaque
connexion (sondage normal des générations d'hôte) — `debug: 0` ; message d'échec réseau plus précis ; contrôle de
version strict (ci-dessus).

## Limites connues

- Le serveur de rencontre public de PeerJS (et ses serveurs TURN publics) n'a pas de garantie de disponibilité ; sur
  certains réseaux très fermés (entreprise, certains partages 4G) la connexion directe peut échouer.
- Si l'onglet de l'hôte passe en arrière-plan, le jeu se met en pause pour tout le monde (le navigateur gèle
  l'onglet). De même, une fenêtre bloquante ouverte chez l'hôte (étoile gagnée, menu pause, confirmation de prêt)
  arrête le temps pour tous ; les invités voient le temps figé sans explication.
- Chez un invité, la carte de nuit se ferme d'elle-même après son compte à rebours (toast « L'hôte passera à la
  suite ») : il attend l'hôte sans rien à l'écran. Pareil s'il clique « Lancer la saison suivante ».
- Les skieurs sont simulés par chaque écran (mêmes chiffres, pas les mêmes skieurs) ; les compteurs par piste
  (passages de la semaine) sont ceux de l'écran.
- Pas de verrou : deux joueurs peuvent construire au même endroit au même instant (les deux constructions
  existent). L'ordre des listes peut différer après une resynchronisation (sans effet).
- Vérifié sur le build de dev avec des pairs dans le même navigateur, pas entre deux machines distantes.
