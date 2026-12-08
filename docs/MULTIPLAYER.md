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
- `session.js` — salle : rôle, joueurs (`slot` 0..3, nom, couleur), poignée de main, relais, battement de cœur,
  migration d'hôte. Survit au passage menu → partie.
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

Limites connues : si l'onglet de l'hôte passe en arrière-plan, le jeu se met en pause pour tout le monde (le
navigateur gèle l'onglet). Le serveur public PeerJS n'a pas de garantie de disponibilité.
