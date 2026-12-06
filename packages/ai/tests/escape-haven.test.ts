import { expect, test } from 'bun:test';

import { havenOf } from '../src/encounter';

// Escaping, it ran to the town it chose or straight back from its attackers (v3.md): it runs first to
// a guard or a healer in view when one is nearer than any bank, as v1 did (aid.ts shelterNearHelper).
test('it runs to a guard or healer in view before a farther bank', () => {
  const here = { x: 100, y: 100 };
  const banks = [{ x: 160, y: 100 }];
  expect(havenOf(here, banks, [])).toEqual({ x: 160, y: 100 });
  expect(havenOf(here, banks, [{ name: 'WarriorGuard/Person', position: { x: 110, y: 104 } }])).toEqual({
    x: 110,
    y: 104
  });
  expect(havenOf(here, banks, [{ name: 'WanderingHealer/Person', position: { x: 92, y: 100 } }])).toEqual({
    x: 92,
    y: 100
  });
  expect(havenOf(here, banks, [{ name: 'Orc', position: { x: 101, y: 100 } }])).toEqual({ x: 160, y: 100 });
  expect(havenOf(here, [], [])).toBeUndefined();
});
