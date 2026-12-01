import { expect, test } from 'bun:test';

import { droppable, shedding } from '../src/burden';
import type { Encounter } from '../src/encounter';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

// Owen Ward digging at New Haven, 22 and 23 Nov: at and over his 390 stones he put down the ore he
// had just dug, and others their saws and the library application they kept picking up. A player puts
// down only what is of no use to him, or, overloaded with something after him, enough to get away.
// Colored ore and ingots never.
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
    ['Saw', 2],
    ['LibraryApplication', 1]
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

const useless = 105;
const colored = new Set([100, 101, 102]);
const chased = (mind: Mind) => {
  mind.encounter = { fleeing: () => true } as unknown as Encounter;
  return mind;
};

test('a miner making room offers only what is of no use to it', () => {
  expect(droppable(owen(385)).map((item) => item.serial)).toEqual([useless]);
});

test('a miner over its limit puts down what is of no use first, then its cheapest, never colored', () => {
  const mind = owen(398);
  expect(shedding(mind)?.serial).toBe(useless);
  mind.refuseDrop(useless);
  expect(shedding(mind)?.serial).toBe(103);
});

test('overloaded and in danger, it puts down what it must to get away, never colored ore or ingots', () => {
  const offered = droppable(chased(owen(398))).map((item) => item.serial);
  expect(offered).toContain(103);
  expect(offered.some((serial) => colored.has(serial))).toBe(false);
});

// Nolan Ford, 26 Nov 16:00 to 00:11: a Library Application his quest counted (a quest item, kept to
// his backpack, ServUO Container.TryDropItem) was put down 1,037 times; each time the shard said so
// (1074769) and handed it back, and a step away he tried again. A quest item is not put down anywhere.
test('a quest item the shard keeps to its backpack is not tried again a step away', () => {
  const mind = owen(385);
  const at = (x: number, kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 100 + x, kind, data, where: { x: 1468 + x, y: 1688, z: 0, map: 1 } });
  at(0, 'acted', { verb: 'drop', serial: useless, x: 1468, y: 1688, z: 0, container: 4294967295 });
  at(0, 'heard', { serial: 4294967295, name: 'System', cliloc: 1074769, arguments: '' });
  mind.refuseDrop(useless);
  at(1, 'self', {});
  expect(mind.canDrop(useless)).toBe(false);
});
