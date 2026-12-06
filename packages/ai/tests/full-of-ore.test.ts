import { expect, test } from 'bun:test';

import { harvestTiles } from '@gemwright/common/game/rules';

import { Mind } from '../src/mind';
import { choices } from '../src/planning';
import type { Terrain } from '../src/terrain';
import { traitsOf } from '../src/traits';

const rock = harvestTiles.rock.land[0] as number;
const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

// Nolan Frost at the Magincia forge, 22 Nov 18:59: Mining 100, 450 of 450 stones, his tool worn
// out, 39 piles of iron ore in his pack and a forge 3 tiles off, and he never smelted it. Ore is
// kept only until it can be smelted, then smelted and kept as ingots.
function nolan() {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 3525, y: 2538, z: 20, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current: 450, max: 450 } },
    skills: { Mining: 100, Blacksmith: 78.6 }
  });
  see('revealed', {
    serial: 2,
    kind: 'item',
    graphic: 3701,
    parent: 1,
    layer: 21,
    is: ['Backpack'],
    properties: [{ cliloc: 1073841, arguments: '42\t125\t450' }]
  });
  see('revealed', { serial: 5, kind: 'item', graphic: 2475, parent: 1, layer: 29, is: ['BankBox'] });
  for (let i = 0; i < 39; i++)
    see('revealed', {
      serial: 100 + i,
      kind: 'item',
      graphic: 6585,
      amount: 5,
      parent: 2,
      is: ['IronOre'],
      properties: weighs(i < 38 ? 11 : 10)
    });
  see('heard', { serial: 20, cliloc: 1042759, arguments: '14138' });
  return mind;
}

test('a miner full of ore it can smelt smelts the whole load, and does not bank it', () => {
  const found = choices(nolan(), undefined, new Set(), {
    bankers: [{ x: 3530, y: 2540 }],
    vendors: [{ x: 3523, y: 2538, types: ['Blacksmith'] }],
    forges: [{ x: 3525, y: 2535, z: 20, id: 4017 }]
  });
  const smelt = found.find((o) => o.id?.startsWith('smelt '));
  expect(smelt?.consumes).toHaveLength(39);
  expect(found.some((o) => o.key === 'deposit' && o.consumes?.some((id) => id >= 100 && id < 139))).toBe(false);
});

// His bank held 1,539 iron ore beside his ingots. Ore waits in the bank only until it can be smelted:
// with room in his pack and Mining 100, the ore in his bank is taken out to the forge.
test('ore waiting in the bank is smelted once it can be', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 3525, y: 2538, z: 20, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current: 50, max: 450 } },
    skills: { Mining: 100, Blacksmith: 78.6 }
  });
  see('revealed', {
    serial: 2,
    kind: 'item',
    graphic: 3701,
    parent: 1,
    layer: 21,
    is: ['Backpack'],
    properties: [{ cliloc: 1073841, arguments: '3\t125\t50' }]
  });
  see('revealed', { serial: 5, kind: 'item', graphic: 2475, parent: 1, layer: 29, is: ['BankBox'] });
  see('revealed', {
    serial: 300,
    kind: 'item',
    graphic: 6585,
    amount: 60,
    parent: 5,
    is: ['IronOre'],
    properties: weighs(120)
  });
  see('heard', { serial: 20, cliloc: 1042759, arguments: '14138' });
  const found = choices(mind, undefined, new Set(), {
    bankers: [{ x: 3530, y: 2540 }],
    vendors: [],
    forges: [{ x: 3525, y: 2535, z: 20, id: 4017 }]
  });
  expect(found[0]?.id).toStartWith('smelt 300 ');
});

// What he does once the pickaxe is in his full pack decides whether buying it first was right:
// digging with no room for the ore is an error; smelting first is not.
test('with a pickaxe again and his pack still full of ore, he smelts before he digs', () => {
  const mind = nolan();
  mind.observe({
    resident: 'r',
    at: 1000,
    kind: 'revealed',
    data: { serial: 60, kind: 'item', graphic: 3718, parent: 2, is: ['Pickaxe'], properties: weighs(11) },
    where: { x: 3525, y: 2538, z: 20, map: 1 }
  });
  const terrain = {
    bestTiles: () => [{ x: 3526, y: 2538, z: 20, land: rock }],
    findTiles: () => [],
    named: () => new Set<number>()
  } as unknown as Terrain;
  const found = choices(mind, terrain, new Set(), {
    bankers: [{ x: 3530, y: 2540 }],
    vendors: [],
    forges: [{ x: 3525, y: 2535, z: 20, id: 4017 }]
  });
  expect(found[0]?.id).toStartWith('smelt ');
});

// Owen Ward at New Haven, 23 Nov 00:45: 396 of 390 stones, 27 iron ore in his pack, and the only
// thing he weighed was putting it down. Over the limit the shard only tires him as he walks
// (ServUO WeightOverloading), so the forge is still within reach: he smelts it rather than drop it.
test('a miner over its weight limit walks its ore to the forge instead of dropping it', () => {
  const mind = nolan();
  mind.observe({
    resident: 'r',
    at: 1000,
    kind: 'self',
    data: { weight: { current: 459, max: 450 } },
    where: { x: 3525, y: 2538, z: 20, map: 1 }
  });
  const found = choices(mind, undefined, new Set(), {
    bankers: [{ x: 3600, y: 2600 }],
    vendors: [{ x: 3523, y: 2538, types: ['Blacksmith'] }],
    forges: [{ x: 3525, y: 2530, z: 20, id: 4017 }]
  });
  expect(found[0]?.id).toStartWith('smelt ');
});

// A mine is where the ore is and a forge to smelt it at; a lone rock by the road is a long carry from
// any. Of two rocks as near to it, a miner digs at the one a forge stands beside.
test('of two rocks as near, a miner digs at the one beside a forge', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 3500, y: 2500, z: 20, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current: 60, max: 390 } },
    skills: { Mining: 100, Blacksmith: 78.6 }
  });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 60, kind: 'item', graphic: 3718, parent: 2, is: ['Pickaxe'], properties: weighs(11) });
  see('revealed', {
    serial: 70,
    kind: 'item',
    graphic: 6585,
    amount: 2,
    parent: 2,
    is: ['IronOre'],
    properties: weighs(24)
  });
  const lone = { x: 3480, y: 2500, z: 20, land: rock };
  const mine = { x: 3520, y: 2500, z: 20, land: rock };
  const terrain = {
    bestTiles: () => [lone, mine],
    findTiles: () => [],
    named: () => new Set<number>()
  } as unknown as Terrain;
  const found = choices(mind, terrain, new Set(), {
    bankers: [],
    vendors: [],
    forges: [{ x: 3522, y: 2500, z: 20, id: 4017 }]
  }).filter((o) => o.id.startsWith('harvest '));
  expect(found[0]?.id).toContain('3520,2500');
});
