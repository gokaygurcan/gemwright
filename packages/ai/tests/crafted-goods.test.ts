import { expect, test } from 'bun:test';

import type { PlayerSession } from '@gemwright/network/session';

import { depositing } from '../src/banking';
import { empty } from '../src/beliefs';
import { sales } from '../src/commerce';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';
import { seeing } from './fixtures/mind-sync';

// Rowan Drake made wooden chairs with his saw and banked 33 of them: a sale for what a carpenter pays
// came to nothing, as giving the chairs up was counted at that same price. What it made it crafts to
// sell or to learn, never to keep: the sale is all gain, and it does not bank them.
function carpenter() {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Carpentry']);
  mind.observe({ resident: 'r', at: 0, kind: 'awake', data: { serial: 1, self: {}, skills: { Carpentry: 60 } } });
  for (const [serial, parent, layer, graphic, name] of [
    [2, 1, 21, 0xe75, 'Backpack'],
    [20, 2, undefined, 0xb57, 'WoodenChair']
  ] as const)
    mind.observe({
      resident: 'r',
      at: 0,
      kind: 'revealed',
      data: { serial, kind: 'item', parent, ...(layer ? { layer } : {}), graphic, is: [name], amount: 1 }
    });
  (
    mind as unknown as {
      beliefs: { learn: (key: string, context: object, outcome: object, worth: () => number) => void };
    }
  ).beliefs.learn(
    'double-click my Saw > gump-response 2066278152:23',
    {},
    { ...empty(), gained: { WoodenChair: 1 } },
    () => 0
  );
  const world = {
    serial: 1,
    position: { x: 10, y: 10, z: 0 },
    entities: new Map<number, object>([
      [2, { serial: 2, kind: 'item', parent: 1, layer: 21, graphic: 0xe75 }],
      [20, { serial: 20, kind: 'item', parent: 2, graphic: 0xb57 }]
    ])
  };
  return seeing(mind, { world } as unknown as PlayerSession);
}

test('a crafter sells what it made for all the gold it brings', () => {
  const sale = sales(carpenter(), [{ x: 12, y: 10, types: ['Carpenter'] }]).find((o) => o.consumes?.includes(20));
  expect(sale?.foresight?.gained?.Gold).toBeGreaterThan(0);
  expect(sale?.foresight?.lost?.WoodenChair).toBeUndefined();
});

test('a crafter does not bank what it made', () => {
  expect(depositing(carpenter(), [{ x: 12, y: 10 }]).some((o) => o.consumes?.includes(20))).toBe(false);
});
