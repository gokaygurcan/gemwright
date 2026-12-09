import { expect, test } from 'bun:test';

import { goldAfter, unsellable } from '../src/goods';

// Run 2026-12-08: "Sold 32x log (gold 0 -> 0)": the shard ends the sale (0x3B) and sends the new gold
// (0x11) 34 ms later; read in between, the trip recorded the sale as 0 gold.
test('the gold a sale brought is read once the shard has told it', async () => {
  const world = { status: { gold: 0 } };
  setTimeout(() => {
    world.status.gold = 32;
  }, 40);
  expect(await goldAfter(world, 0, 1000)).toBe(32);
  expect(await goldAfter({ status: { gold: 5 } }, 5, 100)).toBe(0);
});

// Run 2026-12-09: a Glass Sword and a smith's hammer were offered at vendor after vendor 118 times;
// none listed them. A vendor of a kind that buys an item and leaves it off its list will not buy it.
test('what a vendor of the kind that buys it leaves off its sell list is not sellable', () => {
  const sword = { serial: 7, graphic: 0x13b6 };
  const hammer = { serial: 8, graphic: 0x13e3 };
  expect(unsellable([sword, hammer], ['Blacksmith'], new Set([8]))).toEqual([7]);
  expect(unsellable([sword], ['Provisioner'], new Set())).toEqual([]);
});
