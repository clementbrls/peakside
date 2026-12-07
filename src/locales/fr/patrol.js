// Secours sur piste : blessés, postes de secours, centre de secours (src/sim/patrol.js, blessures dans src/sim/skiers.js).
export default {
  'patrol.card.patrollers': 'Pisteurs',
  'patrol.card.beds': 'Lits de soin',
  'patrol.card.heal': 'Durée des soins',
  // skieurs (activité dans le panneau d’info, pensées)
  'skier.activity.injured': 'Blessé, attend les secours ({min} min)',
  'skier.activity.carried': 'Sur la barquette des secours',
  'skier.activity.limping': 'Blessé, redescend en boitant',
  'skier.activity.care': 'En soins',
  'skier.thought.injured': 'Aïe ! Je suis tombé sur {name}…',
  'skier.thought.noPatrol': 'Ce skieur attend toujours… il manque des secours ici !',
  'skier.thought.limpedDown': 'Personne n’est venu, je redescends en boitant.',
  'skier.thought.rescued': 'Les secours sont là, enfin.',
  'skier.thought.patrolFast': 'Les secours sont arrivés en un clin d’œil !',
  'skier.thought.healed': 'Bien soigné, je retourne skier !',
  // retours (panneau station / bilan)
  'econ.complaint.noPatrol': 'Pas assez de secours près de {name}',
  'econ.complaint.injuryWait': 'Blessé laissé sans secours sur {name}',
  'econ.compliment.patrolFast': 'Secours rapides',
  // panneau d’info
  'patrol.panel.missions': 'Interventions du jour',
  'patrol.panel.patrollersVal': '{busy} en intervention / {n}',
  'patrol.panel.queue': 'En attente d’un lit',
  'patrol.panel.healed': 'Soignés aujourd’hui',
  'patrol.panel.postNote': 'Les pisteurs ne circulent que sur les pistes (et de courtes marches entre elles) : reliez le poste aux pistes à couvrir.',
  // panneau station
  'patrol.station.title': 'Secours',
  'patrol.station.patrollers': 'Pisteurs',
  'patrol.station.patrollersVal': '{busy} en intervention / {n} ({posts} postes)',
  'patrol.station.injuries': 'Blessés du jour',
  'patrol.station.injuriesVal': '{n} ({now} en attente)',
  'patrol.station.response': 'Délai moyen',
  'patrol.station.limped': 'Redescendus seuls',
  'patrol.station.healed': 'Soignés',
  // bilan du soir
  'patrol.report.line': 'Secours : {n} blessés, {rescued} secourus (en {wait} min en moyenne).',
  'patrol.report.limped': '{n} blessés sont redescendus seuls : personne n’est venu.',
};
