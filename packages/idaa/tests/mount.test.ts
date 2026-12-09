import { expect, test } from 'bun:test';

import type { Entity } from '@gemwright/network';

import { etherealIn, riding } from '../src/mount';

// ServUO Ethereals.cs: an ethereal statuette in the pack, double-clicked, becomes the mount on the
// rider's mount layer; dismounted, it shrinks back into the pack.
const item = (serial: number, graphic: number, parent: number, layer?: number) =>
  ({ serial, kind: 'item', graphic, parent, layer }) as unknown as Entity;

test('the ethereal statuette in the pack, and whether she rides', () => {
  const pack = [item(1, 0x0f61, 9), item(2, 0x20dd, 9)];
  expect(etherealIn(pack)?.serial).toBe(2);
  expect(etherealIn([item(1, 0x0f61, 9)])).toBeUndefined();
  expect(riding([item(3, 0x3ea0, 7, 25)])).toBe(true);
  expect(riding([item(4, 0x1415, 7, 13)])).toBe(false);
});
