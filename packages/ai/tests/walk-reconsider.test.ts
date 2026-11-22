import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

const sighting = (kind: 'seen' | 'gone') => ({
  resident: 'r',
  at: Date.now(),
  kind,
  data: { serial: 900, kind: 'mobile', is: ['Mongbat'], notoriety: 3 }
});

// Walking to his ore, a miner thought everything over again each time a mongbat came into view or
// left it: 37,000 of 43,000 slow decisions in 38 minutes, each a pause in his walk. A creature that is
// not after him is nothing to a miner on his way; a fighter, though, is looking for one.
test('a creature coming and going is something to think over for a fighter, not for a miner', () => {
  const miner = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining']);
  const fighter = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Macing', 'Tactics']);
  for (const mind of [miner, fighter]) {
    mind.observe({ resident: 'r', at: Date.now(), kind: 'awake', data: { serial: 1, self: {} } });
    mind.observe(sighting('seen'));
    mind.observe(sighting('gone'));
  }
  expect(miner.noticed).toBe(0);
  expect(fighter.noticed).toBe(2);
  // Struck at, a miner notices as anyone does.
  miner.observe({ resident: 'r', at: Date.now(), kind: 'swing', data: { attacker: 900, target: 1 } });
  expect(miner.noticed).toBe(1);
});
