import { expect, test } from 'bun:test';

import { droppable, shedding } from '../src/burden';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

// Owen Ward digging at New Haven, 22 Nov 22:49: at and over his 390 stones he put down the copper,
// shadow iron and other colored ore he had just dug. Colored ore and ingots are never thrown away;
// iron ore and the rest are what can go.
function owen(current: number) {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 3425, y: 2606, z: 48, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current, max: 390 } },
    skills: { Mining: 100, Blacksmith: 74.3 }
  });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  const items: [string, number][] = [
    ['CopperOre', 2],
    ['ShadowIronOre', 2],
    ['ValoriteIngot', 1],
    ['IronOre', 7],
    ['Saw', 2]
  ];
  for (const [i, [name, stones]] of items.entries())
    see('revealed', {
      serial: 100 + i,
      kind: 'item',
      graphic: 6583,
      parent: 2,
      is: [name],
      properties: weighs(stones)
    });
  return mind;
}

const colored = new Set([100, 101, 102]);

test('a miner making room never offers its colored ore or ingots', () => {
  const offered = droppable(owen(385)).map((item) => item.serial);
  expect(offered.length).toBeGreaterThan(0);
  expect(offered.some((serial) => colored.has(serial))).toBe(false);
});

test('a miner over its limit never puts down colored ore or ingots', () => {
  const shed = shedding(owen(398));
  expect(shed).toBeDefined();
  expect(colored.has(shed?.serial ?? 0)).toBe(false);
});
