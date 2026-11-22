import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { options } from '../src/options';
import { traitsOf } from '../src/traits';

const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

// A miner who practises Tinkering (49.5: lockpicks, an ingot each), at the bank with its supplies in
// the box: a pack of 100 things of 125 and 290 stones of room, and a lockpick it has seen weighs a stone.
test('practice from the bank takes a session of supplies its pack can hold, and returns the rest after', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining'], ['Tinkering']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 10, y: 10, z: 0, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current: 100, max: 390 } },
    skills: { Mining: 100, Tinkering: 49.5 }
  });
  see('revealed', {
    serial: 2,
    kind: 'item',
    graphic: 3701,
    parent: 1,
    layer: 21,
    is: ['Backpack'],
    properties: [{ cliloc: 1073841, arguments: '100\t125\t100' }]
  });
  see('revealed', { serial: 5, kind: 'item', graphic: 2475, parent: 1, layer: 29, is: ['BankBox'] });
  see('revealed', { serial: 6, kind: 'item', graphic: 7864, parent: 2, is: ['TinkerTools'], properties: weighs(1) });
  see('revealed', {
    serial: 7,
    kind: 'item',
    graphic: 7154,
    amount: 1000,
    parent: 5,
    is: ['IronIngot'],
    properties: weighs(100)
  });
  see('revealed', { serial: 8, kind: 'item', graphic: 5371, parent: 5, is: ['Lockpick'], properties: weighs(1) });
  const practice = options(mind, undefined, new Set(), [{ x: 10, y: 10 }], []).find((o) => o.key.includes('Tinkering'));
  const verbs = practice?.steps.map((s) => s.verb) ?? [];
  const crafts = verbs.filter((v) => v === 'craft').length;
  const withdraw = practice?.steps.find((s) => s.verb === 'withdraw');
  expect(crafts).toBe(24);
  expect(withdraw).toMatchObject({ items: [7], amounts: { 7: 24 } });
  expect(verbs.slice(-2)).toEqual(['say', 'deposit']);
  expect(practice?.steps.at(-1)).toMatchObject({ verb: 'deposit', items: [7] });
});
