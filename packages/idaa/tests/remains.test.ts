import { expect, test } from 'bun:test';

import type { Entity } from '@gemwright/network';

import { isOwnRemains, remainsNow } from '../src/remains';

// ServUO Corpse.cs: a player's body turns to bones after 7 minutes and the bones vanish 7 minutes
// later; its owner, within 2 tiles, gathers everything back by opening it, body or bones.
test('her remains are a body for 7 minutes, bones for 7 more, then gone', () => {
  const died = { x: 900, y: 1000, z: 0, diedAt: 0 };
  expect(remainsNow(died, 3 * 60_000)).toEqual({ x: 900, y: 1000, z: 0, minutesAgo: 3, form: 'body' });
  expect(remainsNow(died, 9 * 60_000)?.form).toBe('bones');
  expect(remainsNow(died, 15 * 60_000)).toBeNull();
});

test('her remains are a body or bones by where she died that bear her name', () => {
  const at = { x: 900, y: 1000 };
  const item = (graphic: number, x: number, name: string) =>
    ({
      serial: 1,
      kind: 'item',
      graphic,
      position: { x, y: 1000, z: 0 },
      properties: [{ cliloc: 1046414, arguments: name }]
    }) as unknown as Entity;
  expect(isOwnRemains(item(0x2006, 901, 'Rowan Thorn'), 'Rowan Thorn', at)).toBe(true);
  expect(isOwnRemains(item(0x0eca, 900, 'Rowan Thorn'), 'Rowan Thorn', at)).toBe(true);
  expect(isOwnRemains(item(0x2006, 901, 'a skeleton'), 'Rowan Thorn', at)).toBe(false);
  expect(isOwnRemains(item(0x2006, 930, 'Rowan Thorn'), 'Rowan Thorn', at)).toBe(false);
});
