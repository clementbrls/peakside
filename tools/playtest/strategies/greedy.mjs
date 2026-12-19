// Greedy player: milks the skiers. Ticket at 1.3 x the fair price (well above the advised one), services first and
// many of them, partner deals with investors, lifts only for the missions and the bare coverage, no upgrades.
import { makeBrain } from './brain.mjs';

const brain = makeBrain({
  order: ['services', 'missions', 'returns', 'coverage', 'growth'],
  price: 1.3, upgrades: false, perBase: false, investors: 'partner', loans: true, loanBurden: 0.4,
  servicesPer: { cafe: 120, rental: 160, restaurant: 140, school: 220, summitRestaurant: 350 },
  servicesMax: { cafe: 6, rental: 4, restaurant: 6, school: 3, summitRestaurant: 3 },
  pistesPerTop: 2,
});
export default { name: 'greedy', description: 'ticket at 1.3 x fair price, services first and plenty, no lift upgrades', ...brain };
