import { expect, test } from 'bun:test';

import { groundsToWeigh } from '../src/hunt-ground';

// Run 2026-12-08: "Boglings north of New Haven", swept empty, was weighed again at once and won
// again, 25 steps away: five times in three minutes, some 950 model calls. A ground found empty has
// nothing to hunt until its spawns are back.
test('the grounds weighed: the nearest few and those it hunts at, but none found empty lately', () => {
  const g = (name: string, recentlyEmpty = false, kills = 0) => ({ name, recentlyEmpty, kills });
  const grounds = [g('Boglings', true, 3), g('Mongbats'), g('Wilds'), g('Far', false, 9), g('Farther')];
  expect(groundsToWeigh(grounds, 3, 'Boglings').map((x) => x.name)).toEqual(['Mongbats', 'Wilds', 'Far']);
});
