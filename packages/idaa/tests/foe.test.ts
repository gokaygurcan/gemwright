import { expect, test } from 'bun:test';

import { currentFoe } from '../src/act-hunt';
import { makePerception } from './perception-fixture';

// Run 2026-12-09 02:22: a bogling at 12% fled; each step chose prey anew, and she went for another.
test('the creature it is fighting stays its foe while in sight, fleeing or not', () => {
  const fleeing = { serial: 0x14da6, position: { x: 100, y: 103, z: 0, direction: 0 } } as never;
  const other = { serial: 0x14d5b, position: { x: 101, y: 100, z: 0, direction: 0 } } as never;
  const p = makePerception([other, fleeing]);
  expect(currentFoe(p, undefined, 0x14da6)).toBe(fleeing);
  expect(currentFoe(p, 0x14d5b, 0x14da6)).toBe(other);
  expect(currentFoe(p, undefined, 0x999)).toBeUndefined();
  expect(currentFoe(p, undefined, null)).toBeUndefined();
});
