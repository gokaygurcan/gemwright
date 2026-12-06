import { expect, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import { practice } from '../src/practice';
import { traitsOf } from '../src/traits';

// Practice was worth its diligence and nothing else, whatever its tries had taught it (v3.md). Now it is
// worth what its own tries brought: skill in a skill it grows (a supporting one counts), against the
// time they took. Untried, it is worth trying as far as it is curious. Nothing about the server's rates.
const worth = (gained: number) => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining'], ['ArmsLore']);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 50, max: 50 } } });
  see('skill', { skill: 'Mining', value: 60, base: 60, cap: 100, lock: 0 });
  see('skill', { skill: 'ArmsLore', value: 20, base: 20, cap: 100, lock: 0 });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 3, kind: 'item', graphic: 0xe86, parent: 2, is: ['Pickaxe', 'BaseAxe'] });
  const beliefs = (mind as unknown as { beliefs: import('../src/beliefs').Beliefs }).beliefs;
  for (let i = 0; i < 10; i++)
    beliefs.learn(
      'practise ArmsLore',
      {},
      { ...empty(), seconds: 1, skill: gained, skills: gained ? { ArmsLore: gained } : {} },
      () => 0
    );
  return practice(mind).find((o) => o.key === 'practise ArmsLore')?.value ?? Number.NaN;
};

test('practice is worth what its own tries taught, not a fixed diligence', () => {
  expect(worth(0.1)).toBeGreaterThan(worth(0));
});
