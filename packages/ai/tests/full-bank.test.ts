import { expect, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';

const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

// A blacksmith whose bank box holds its 125 things, 40 of them bucklers it made, ingots and gems the
// rest, and a pack of ingots it wants to put away. What it made is what makes room: sold to a
// blacksmith, so the bank takes the rest again. Its ingots and gems stay.
function smith() {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 10, y: 10, z: 0, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current: 300, max: 450 } },
    skills: { Mining: 100, Blacksmith: 80 }
  });
  see('revealed', {
    serial: 2,
    kind: 'item',
    graphic: 3701,
    parent: 1,
    layer: 21,
    is: ['Backpack'],
    properties: [{ cliloc: 1073841, arguments: '3\t125\t300' }]
  });
  see('revealed', {
    serial: 5,
    kind: 'item',
    graphic: 2475,
    parent: 1,
    layer: 29,
    is: ['BankBox'],
    properties: [{ cliloc: 1073841, arguments: '125\t125\t900' }]
  });
  for (let i = 0; i < 40; i++)
    see('revealed', {
      serial: 100 + i,
      kind: 'item',
      graphic: 7027,
      parent: 5,
      is: ['Buckler'],
      properties: weighs(5)
    });
  for (let i = 0; i < 85; i++)
    see('revealed', {
      serial: 200 + i,
      kind: 'item',
      graphic: i % 2 ? 7154 : 3859,
      amount: 10,
      parent: 5,
      is: [i % 2 ? 'ShadowIronIngot' : 'FireRuby'],
      properties: weighs(1)
    });
  see('revealed', {
    serial: 20,
    kind: 'item',
    graphic: 7154,
    amount: 500,
    parent: 2,
    is: ['ValoriteIngot'],
    properties: weighs(50)
  });
  (
    mind as unknown as {
      beliefs: { learn: (key: string, context: object, outcome: object, worth: () => number) => void };
    }
  ).beliefs.learn('double-click my Tongs > gump-response 1:2', {}, { ...empty(), gained: { Buckler: 1 } }, () => 0);
  see('heard', { serial: 30, cliloc: 1042759, arguments: '5000' });
  return mind;
}

test('with its bank box full, a smith sells the goods it made from it, and keeps its ingots and gems', () => {
  const found = choices(smith(), undefined, new Set(), {
    bankers: [{ x: 11, y: 10 }],
    vendors: [{ x: 12, y: 10, types: ['Blacksmith'] }]
  });
  const sale = found.find((o) => o.steps.some((s) => s.verb === 'sell-to'));
  expect(sale?.consumes).toContain(100);
  const sold = found.filter((o) => o.steps.some((s) => s.verb === 'sell-to')).flatMap((o) => o.consumes ?? []);
  expect(sold.some((id) => id >= 200 || id === 20)).toBe(false);
});
