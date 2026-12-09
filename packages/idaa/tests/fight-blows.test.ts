import { expect, test } from 'bun:test';

import { lastBlowBetween, strayAttacker } from '../src/hunt-fight';

// Run 2026-12-09 02:34: a greater mongbat kept striking her while her bogling took no blow;
// its blows held the fight open for a minute.
test('a fight lives on blows between the character and its target, not on blows from others', () => {
  const damage = new Map([
    [7, { at: 1000, amount: 5 }],
    [1, { at: 9000, amount: 3 }]
  ]);
  const struckBy = new Map([[9, { at: 9000, damage: 3 }]]);
  expect(lastBlowBetween(damage, struckBy, 7)).toBe(1000);
  struckBy.set(7, { at: 5000, damage: 4 });
  expect(lastBlowBetween(damage, struckBy, 7)).toBe(5000);
});

// Run 2026-12-09 02:34: a greater mongbat struck her through a whole fight with a bogling, unanswered.
test('a blow from someone other than its target is to be answered, once for each such attacker', () => {
  const asked = new Set<number>();
  expect(strayAttacker({ attacker: 9 }, 7, asked)).toBe(9);
  asked.add(9);
  expect(strayAttacker({ attacker: 9 }, 7, asked)).toBeNull();
  expect(strayAttacker({ attacker: 7 }, 7, asked)).toBeNull();
  expect(strayAttacker({ attacker: null }, 7, asked)).toBeNull();
  expect(strayAttacker(null, 7, asked)).toBeNull();
});
