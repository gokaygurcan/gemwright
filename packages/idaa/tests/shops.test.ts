import { expect, test } from 'bun:test';

import { NoWay } from '../src/shops';

// Run 2026-12-08: the way to the Buccaneer's Den blacksmith was planned from the tunnel's far end a
// moment before the teleporter moved her; the failure struck the blacksmith off for the whole trip.
test('a shop no way was found to is set aside only where that was found, not from elsewhere', () => {
  const noWay = new NoWay();
  noWay.record('vendor:bucs-smith', { x: 2618, y: 977 });
  expect(noWay.blocks('vendor:bucs-smith', { x: 2619, y: 978 })).toBe(true);
  expect(noWay.blocks('vendor:bucs-smith', { x: 2727, y: 2133 })).toBe(false);
  expect(noWay.blocks('vendor:other', { x: 2618, y: 977 })).toBe(false);
});
