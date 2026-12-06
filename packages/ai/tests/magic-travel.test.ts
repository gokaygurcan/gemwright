import { expect, test } from 'bun:test';

import { recallRune as runeGraphic, spellbook } from '@gemwright/common/game/items';

import { markRune, recallBy } from '../src/magic-travel';
import { Mind } from '../src/mind';
import { spellNamed } from '../src/spell-rules';
import { traitsOf } from '../src/traits';

// Recall and runes as more ways (v3.md, the way): a mage marks a rune where it will want to come back
// to (a town's bank), remembers where, as the rune itself does not say, and recalls there when that is
// quicker than the walk, if it can cast it: Magery, its book, the reagents, the mana.
const mage = (reagents = true, mana = 40) => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Magery']);
  let at = 0;
  const see = (kind: string, data: object, x = 100, y = 100) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x, y, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 60, max: 60 }, mana: { current: mana, max: 60 } } });
  see('skill', { skill: 'Magery', value: 70, base: 70, cap: 100, lock: 0 });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 3, kind: 'item', graphic: spellbook, parent: 2, is: ['Spellbook'] });
  see('revealed', { serial: 4, kind: 'item', graphic: runeGraphic, parent: 2, is: ['RecallRune'] });
  if (reagents)
    for (const [i, graphic] of spellNamed('Recall').reagents.entries())
      see('revealed', {
        serial: 10 + i,
        kind: 'item',
        graphic,
        amount: 5,
        parent: 2,
        is: [spellNamed('Recall').reagentTypes[i]]
      });
  return { mind, see };
};
const walk = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

test('a rune it marked is remembered where it was marked', () => {
  const { mind, see } = mage();
  see('care', { action: 'rune-marked', serial: 4, x: 1400, y: 1600, z: 0, map: 1 });
  expect(mind.care.runes.get(4)).toEqual({ x: 1400, y: 1600, z: 0, map: 1 });
});

test('it recalls to a rune by the place it goes to when that is quicker than the walk', () => {
  const { mind, see } = mage();
  see('care', { action: 'rune-marked', serial: 4, x: 1400, y: 1600, z: 0, map: 1 });
  expect(recallBy(mind, { x: 100, y: 100 }, { x: 1405, y: 1602 }, walk, 0.2)).toBe(4);
  expect(recallBy(mind, { x: 1390, y: 1600 }, { x: 1405, y: 1602 }, walk, 0.2)).toBeUndefined();
  expect(recallBy(mind, { x: 100, y: 100 }, { x: 3000, y: 3000 }, walk, 0.2)).toBeUndefined();
});

test('without the reagents or the mana it walks', () => {
  for (const { mind, see } of [mage(false), mage(true, 3)]) {
    see('care', { action: 'rune-marked', serial: 4, x: 1400, y: 1600, z: 0, map: 1 });
    expect(recallBy(mind, { x: 100, y: 100 }, { x: 1405, y: 1602 }, walk, 0.2)).toBeUndefined();
  }
});

test('at a bank with a blank rune it marks one, once a town', () => {
  const { mind, see } = mage();
  const bankers = [{ x: 102, y: 100 }];
  expect(markRune(mind, bankers)?.steps).toEqual([
    { verb: 'practice', skill: 'Magery', spell: 45, serial: 4, delay: 4000 }
  ]);
  see('revealed', { serial: 5, kind: 'item', graphic: runeGraphic, parent: 2, is: ['RecallRune'] });
  see('care', { action: 'rune-marked', serial: 4, x: 100, y: 100, z: 0, map: 1 });
  expect(markRune(mind, bankers)).toBeUndefined();
});
