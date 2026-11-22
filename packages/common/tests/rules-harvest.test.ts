import { expect, test } from 'bun:test';

import { harvestOf } from '../src/game/rules';

// ServUO gives pole arms (a Scythe) the lumberjacking system, but wood is cut with an axe or hatchet.
test('only axes and hatchets cut wood', () => {
  expect(harvestOf('Hatchet')).toBe('lumberjacking');
  expect(harvestOf('WarAxe')).toBe('lumberjacking');
  expect(harvestOf('Scythe')).toBeUndefined();
  expect(harvestOf('Pickaxe')).toBe('mining');
});
