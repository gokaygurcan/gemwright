import { expect, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

const where = { x: 3397, y: 2551, z: 6, map: 1 };
const miner = () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Blacksmith', 'Mining']);
  mind.observe({ resident: 'r', at: 0, kind: 'awake', data: { serial: 1, self: {}, skills: { Mining: 90 } }, where });
  return mind;
};
const unanswered = (mind: Mind, name: string) =>
  mind.observe({ resident: 'r', at: 1, kind: 'care', data: { action: 'no-target', name }, where });

// Owen Ward, 20 Nov 10:34:27: after 16,798 digs with his shovel, one double-click got no cursor
// within 3 seconds (hands.ts use) and the kind was noted as one with no target. On 21 Nov he died,
// bought a new shovel, and was still never offered a dig with it.
test('one use that went unanswered does not bar a kind of tool that has shown a target before', () => {
  const mind = miner();
  const beliefs = (mind as unknown as { beliefs: import('../src/beliefs').Beliefs }).beliefs;
  beliefs.learn('double-click my Shovel/SturdyShovel > target land240', {}, { ...empty(), seconds: 1.5 }, () => 0);
  unanswered(mind, 'Shovel/SturdyShovel');
  expect(mind.untargeted('Shovel/SturdyShovel')).toBe(false);
});

test('a kind of tool that never showed a target stays one not used that way', () => {
  const mind = miner();
  unanswered(mind, 'Scythe');
  expect(mind.untargeted('Scythe')).toBe(true);
});
