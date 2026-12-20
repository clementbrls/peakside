// Average player: the same ideas as the good one, done slower and with mistakes: acts every other week (2 purchases),
// serves each level somewhere but not from every base, waits for long lines before upgrading, never touches the
// ticket price (the starting one), no loans, (on a map with a market >= 1000: every week, 4 actions), and now and then builds something careless.
import { makeBrain } from './brain.mjs';

const brain = makeBrain({
  actions: 2, actEvery: 2, perBase: false, saturation: 0.3, longWait: 24, widenAt: 2, price: 'keep', loans: false, repay: false,
  bigMap: { market: 1000, actions: 4, actEvery: 1 }, events: 'random', investors: 'free', mistakes: 0.15, pistesPerTop: 2, chairFirst: false, snowmaking: false, sectors: 0,
  servicesPer: { cafe: 300, rental: 500, restaurant: 400, school: 700, summitRestaurant: 1200 },
});
export default { name: 'average', description: 'slower (every other week, 2 actions), no per-base coverage, fixed price, careless now and then', ...brain };
