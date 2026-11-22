import { expect, test } from 'bun:test';

import { buys, sells } from '../src/game/rules';

// ServUO MondainQuester: IsActiveVendor is false and InitSBInfo empty, so a quest giver (New Haven's
// George Hephaestus, the blacksmith instructor) neither buys nor sells, whatever lists its kind names.
test('a quest giver neither buys nor sells, while a vendor of its trade does', () => {
  expect(buys('GeorgeHephaestus')).toEqual([]);
  expect(sells('GeorgeHephaestus')).toEqual([]);
  expect(buys('Blacksmith').some((offer) => offer.type === 'IronIngot')).toBe(true);
});
