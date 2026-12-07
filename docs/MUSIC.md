# Musique — « Le Télésiège »

Code : `src/audio/music.js` (tout est synthétisé, aucun fichier audio). Branchement : `src/audio/audio.js`.

## Parti pris
**Musique de chambre alpine en 6/8, accordée sur les harmoniques naturelles du cor des Alpes.**
La pièce se balance comme un télésiège (mesure à 6/8, la première croche de chaque temps légèrement appuyée),
au-dessus d'un bourdon. Toutes les hauteurs sont en intonation juste par rapport à ce bourdon, avec la gamme que joue
un vrai cor des Alpes (harmoniques 8 à 14) : do, ré, mi, **fa « du cor » (11/8, un quart de ton sous fa#)**,
sol, la, **si♭ naturel (7/4)**. Ce fa et ce si♭ « faux-justes » sont la signature : on les reconnaît en deux notes.
Pas de batterie lo-fi : une pulsation feutrée (grosse caisse en feutre + crissement de pas dans la neige).

## Instruments (Web Audio)
- **Cithare** (lead de jour) : Karplus-Strong pré-calculé par registre, joué en double corde désaccordée de ±3 cents (tympanon).
- **Balancier** : la même cithare, plus sombre, en ostinato roulant (do-sol-ré'-mi'…).
- **Flûte** : sinus + souffle filtré, vibrato qui s'installe (matin).
- **Cor des Alpes** : dents de scie filtrées avec « coup de lèvre » (appel, contrechant, lead du soir et de la tempête).
- **Verre** : célesta FM (nuit, échos, paillettes).
- **Bourdon** + **nappe** (accords justes 4:5:6:7), **clarines** lointaines (cloches de vaches inharmoniques, beau temps).
- Bus maître : réverbération à convolution (impulsion générée, réflexions « parois de vallée »), écho ping-pong
  d'une noire pointée (la vallée qui répond), wow de bande (délai modulé) et saturation douce (WaveShaper).

## Thèmes écrits (degrés sur do)
- **A, « Le Télésiège »** (thème principal, 8 mesures) : `do SOL fa SOL | la sol mi RÉ | do SOL fa SOL | si♭ la sol MI | ré mi sol la | DO' la sol | mi fa sol mi ré | DO`.
  La tête « do-SOL / fa-SOL » (court-long, comme un hoquet de yodel) est le motif à fredonner.
- **B, « La Vallée »** : hymne plus lent, chanté sur un bourdon déplacé dans une autre vallée (fa, sol, la ou si♭).
- **L'Appel** : la tête de A en augmentation, au cor grave ; la montagne répond deux octaves plus haut.
- **Contrechant**, **montée du cor** (build), **coda** (tête ralentie) ; les jingles reprennent ces mêmes motifs.

## Forme (un cycle ≈ 2 min 30 à 4 min)
Appel → départ (ostinato puis pulsation) → A → A varié → B (autre vallée) → [B'] → **pause** (plus de pulsation,
fragments de la tête lancés entre verre, cithare et cor) → **montée** → A en tutti → coda ralentie → **silence**
(le bourdon s'efface, le vent prend la place). À chaque cycle : variation de A tirée au sort (contrechant,
dialogue question-réponse, doublure à l'octave, ornements yodel, réharmonisation), tonalité (do, ré ou si♭),
vallée de B. Le premier énoncé de A est toujours joué tel qu'écrit, pour qu'on le reconnaisse.

## Heures du jour (même pièce, autre lumière)
| | tempo (noire pointée) | thème joué par | densité / couleur |
|---|---|---|---|
| Matin | 54 | flûte | ostinato léger, clarines, frais |
| Jour | 60 | cithare | tout l'ensemble, le plus lumineux |
| Soir | 52 | cor | plus chaud, nappes, pulsation à moitié |
| Nuit | 44 | verre (célesta) | sans pulsation, fragments et longs silences, plus doux (-4 dB) |

Les changements d'orchestration tombent **en fin de phrase** (chaque section est composée d'un bloc) ; filtres,
réverbe, tempo et volume glissent en quelques secondes.

## Météo
- **Soleil** : plus brillant, clarines. **Nuageux** : légèrement voilé.
- **Neige** : plus doux, plus de réverbe, paillettes de verre aléatoires (flocons), pulsation allégée.
- **Tempête** : mode « sombre » (tierce, sixte et septième mineures : le même thème en mineur), registre plus grave,
  sous-octave du bourdon, thème au cor.

## Jingles (dans la tonalité et l'accord du moment, la musique s'efface dessous)
- **Étoile** : la tête du thème, rapide, posée sur l'octave avec un arpège de verre et le cor.
- **Mission** : réponse montante (mi-sol-la-do').
- **Rapport du soir** : l'accord du cor (4:5:6:7) se résout sur la tonique sous les deux dernières mesures du thème.
Quand la musique est audible, ils remplacent les jingles sfx en do majeur (fanfare, mission, rapport) ; sinon le sfx joue.

## Réglages possibles
- Si le fa du cor (11/8) gêne : `MODES.clair[3] = 45 / 32` (fa# « normal »).
- Volume global : `OUT_LEVEL` ; par heure/météo : `level` dans `MOODS` / `WEATHERS`.
