// Ski patrol: injuries, patrol posts, main patrol station (src/sim/patrol.js, injuries in src/sim/skiers.js).
export default {
  'patrol.card.patrollers': 'Patrollers',
  'patrol.card.beds': 'Care beds',
  'patrol.card.heal': 'Care time',
  // skiers (activity in the info panel, thoughts)
  'skier.activity.injured': 'Injured, waiting for the ski patrol ({min} min)',
  'skier.activity.carried': 'On the ski patrol sled',
  'skier.activity.limping': 'Injured, limping down to the village',
  'skier.activity.care': 'Being treated',
  'skier.thought.injured': 'Ouch! I fell on {name}…',
  'skier.thought.noPatrol': 'That poor skier is still waiting… not enough ski patrol here!',
  'skier.thought.limpedDown': 'Nobody came for me, I’m limping down on my own.',
  'skier.thought.rescued': 'The ski patrol is here, finally.',
  'skier.thought.patrolFast': 'The ski patrol was here in no time!',
  'skier.thought.healed': 'All patched up, back on the slopes!',
  // feedback (station panel / report)
  'econ.complaint.noPatrol': 'Not enough ski patrol near {name}',
  'econ.complaint.injuryWait': 'Injured and left waiting on {name}',
  'econ.compliment.patrolFast': 'Fast ski patrol',
  // info panel
  'patrol.panel.missions': 'Interventions today',
  'patrol.panel.patrollersVal': '{busy} busy / {n}',
  'patrol.panel.queue': 'Waiting for a bed',
  'patrol.panel.healed': 'Healed today',
  'patrol.panel.postNote': 'Patrollers only ride the pistes (and short walks between them): link the post to the pistes it should cover.',
  // station panel
  'patrol.station.title': 'Ski patrol',
  'patrol.station.patrollers': 'Patrollers',
  'patrol.station.patrollersVal': '{busy} busy / {n} ({posts} posts)',
  'patrol.station.injuries': 'Injured today',
  'patrol.station.injuriesVal': '{n} ({now} waiting now)',
  'patrol.station.response': 'Average response',
  'patrol.station.limped': 'Limped down alone',
  'patrol.station.healed': 'Healed',
  // night report
  'patrol.report.line': 'Ski patrol: {n} injured, {rescued} rescued (average {wait} min).',
  'patrol.report.limped': '{n} injured skiers limped down alone: no patrol came.',
};
