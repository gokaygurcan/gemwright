import { expect, test } from 'bun:test';

import { harvestTiles } from '@gemwright/common/game/rules';

import { burden, shedding } from '../src/burden';
import { Mind } from '../src/mind';
import { choices } from '../src/planning';
import type { Terrain } from '../src/terrain';
import { traitsOf } from '../src/traits';

const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

function miner(current: number, max: number) {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 3451, y: 2526, z: 48, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current, max }, stamina: { current: 1, max: 48 } },
    skills: { Mining: 100, Blacksmith: 80 }
  });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  // A small pile of dull copper ore (ServUO 0x19B7: 2 stones an ore) it already carries.
  see('revealed', {
    serial: 70,
    kind: 'item',
    graphic: 6583,
    amount: 5,
    parent: 2,
    is: ['DullCopperOre'],
    properties: weighs(10)
  });
  for (let i = 0; i < 20; i++)
    see('revealed', { serial: 100 + i, kind: 'item', graphic: 4148, parent: 2, is: ['Saw'], properties: weighs(2) });
  return mind;
}

// Owen Ward, 23 Nov 11:07:53, at 383 of 390 stones: a dig brought one dull copper ore as a large pile
// (ServUO 0x19B9: 12 stones an ore) and put him at 395. The dig was taken as fitting the 7 stones left.
test('a dug ore that comes as a large pile is not taken to fit where only a small one would', () => {
  const mind = miner(383, 390);
  mind.observe({
    resident: 'r',
    at: 1,
    kind: 'revealed',
    data: { serial: 80, kind: 'item', graphic: 6585, amount: 1, parent: 2, is: ['IronOre'], properties: weighs(12) },
    where: { x: 3451, y: 2526, z: 48, map: 1 }
  });
  expect(burden(mind, { gained: { DullCopperOre: 1 } })).toBeUndefined();
});

// Owen Ward, 24 Nov 08:21, over his limit with ore he dug and 0 to 3 stamina: every step was refused
// ("too fatigued to move", 500109) and he put nothing down. He puts down just enough of his cheapest
// ore, iron, to be under his limit again, and never colored ore.
test('over its limit, it puts down just enough iron ore to move again', () => {
  const mind = miner(416, 411);
  mind.observe({
    resident: 'r',
    at: 1,
    kind: 'revealed',
    data: { serial: 80, kind: 'item', graphic: 6585, amount: 10, parent: 2, is: ['IronOre'], properties: weighs(120) },
    where: { x: 3451, y: 2526, z: 48, map: 1 }
  });
  expect(shedding(mind)).toEqual({ serial: 80, amount: 1 });
});

// Caledonia Fallow in the New Haven mountains, 26 Nov 16:00: 441 of 443 stones, and digs that on
// average bring little were taken to fit the 2 stones left. One that comes brings a whole pile (ServUO
// 0x19B9, 12 stones), so each put her over, she put down one ore, and she dug again: 80 times in
// 8 hours. Whether a dig fits is judged by what one that comes brings.
test('a dig whose pile would not fit is not taken, however little digs bring on average', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 3514, y: 2747, z: 0, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current: 441, max: 443 } },
    skills: { Mining: 10, Blacksmith: 10 }
  });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 60, kind: 'item', graphic: 3718, parent: 2, is: ['Pickaxe'], properties: weighs(11) });
  see('revealed', {
    serial: 70,
    kind: 'item',
    graphic: 6585,
    amount: 31,
    parent: 2,
    is: ['IronOre'],
    properties: weighs(372)
  });
  const terrain = {
    bestTiles: () => [{ x: 3515, y: 2745, z: 14, land: harvestTiles.rock.land[0] as number }],
    findTiles: () => [],
    named: () => new Set<number>()
  } as unknown as Terrain;
  const found = choices(mind, terrain, new Set(), { bankers: [], vendors: [], forges: [] });
  expect(found.filter((o) => o.id.startsWith('harvest ')).map((o) => o.id)).toEqual([]);
});
