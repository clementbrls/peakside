// Good player: a sound network (every skier level has pistes from each base it serves), lifts upgraded or doubled
// when they turn skiers away, snowmaking when the snow is thin, services when the visitors call for them, the
// advised ticket price, loans for priority purchases while the burden stays low. Plays every week.
import { makeBrain } from './brain.mjs';

const brain = makeBrain({});
export default { name: 'good', description: 'sound network per base and level, upgrades, services on demand, advised price, sensible loans', ...brain };
