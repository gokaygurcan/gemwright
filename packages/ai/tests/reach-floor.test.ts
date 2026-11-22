import { expect, test } from 'bun:test';

import { Reach } from '../src/reach';
import type { Ground } from '../src/walk-graph-build';

// Corrine's shop in New Haven (3444,2637): a floor (static 1997 at 27, stood on at 28) over land at
// 22; from the bank's height (21) neither that nor the land is a height anyone stands at there.
const inside = (x: number, y: number) => Math.abs(x - 3444) <= 5 && Math.abs(y - 2637) <= 5;
const shop: Ground = {
  cell: (x, y) => ({ land: { z: 22 }, statics: inside(x, y) ? [{ id: 1997, z: 27 }] : [] }),
  tile: () => ({ height: 1 }),
  standingZ: (x, y, fromZ) => (inside(x, y) ? (Math.abs(fromZ - 28) <= 2 ? 28 : undefined) : 22)
};

test('a spot on a floor above the land is stood on at that floor, asked from any height', () => {
  const reach = new Reach({} as never, shop);
  expect(reach.stand({ x: 3444, y: 2637, z: 21 })).toEqual({ x: 3444, y: 2637, z: 28 });
});
