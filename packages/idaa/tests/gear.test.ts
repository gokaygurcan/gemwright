import { describe, expect, test } from 'bun:test';

import type { Entity } from '@gemwright/network';

import { compareGear, handsClash, heldWeapon, notForHer, offeredForEmpty, openSlots } from '../src/gear';

const item = (serial: number, graphic: number, layer: number, props: [number, string][] = []): Entity =>
  ({
    serial,
    kind: 'item',
    graphic,
    layer,
    properties: [[1050039, ''], ...props].map(([cliloc, args]) => ({ cliloc, arguments: args }))
  }) as unknown as Entity;

describe('gear', () => {
  test('a worn ring keeps its skill bonuses in the comparison', () => {
    const worn = item(1, 0x108a, 8, [
      [1060451, '#1044100\t15'],
      [1060452, '#1044087\t15']
    ]);
    const candidate = item(2, 0x108a, 0, [[1060415, '8']]);
    const said = compareGear(candidate, worn).join('\n');
    expect(said).toContain('only the worn one has Swordsmanship bonus 15');
    expect(said).toContain('only the worn one has Tactics bonus 15');
  });

  test('the held weapon is the weapon, not the shield in the other hand', () => {
    const shield = item(1, 0x1b72, 2);
    const sword = item(2, 0x13b9, 1);
    expect(heldWeapon([shield, sword])?.serial).toBe(2);
    expect(heldWeapon([shield])).toBeUndefined();
  });

  test('an empty place the pack has something for is open; a filled place, the pack and skipped items are not', () => {
    const shoes = item(10, 0x170f, 3);
    const hat = item(11, 0x1713, 0);
    const helmet = item(12, 0x1451, 0);
    const robe = item(13, 0x1f03, 0);
    const layerOf = (g: number) => ({ 5907: 6, 5201: 6, 5903: 3, 7939: 22 })[g] ?? null;
    const slots = openSlots(
      [shoes, item(14, 0x0e75, 21)],
      [hat, helmet, robe, item(15, 0x170f, 0)],
      layerOf,
      (i) => i.serial === 13
    );
    expect(slots.map((s) => [s.layer, s.items.map((i) => i.serial)])).toEqual([[6, [11, 12]]]);
  });

  // loop8: the shield came off for a two-handed sword; back on a one-handed blade, its place stayed
  // empty, the shield never offered again.
  test('a piece taken off for another is offered again for its place once that place is empty', () => {
    const shield = item(20, 0x1b72, 0);
    expect(offeredForEmpty(shield, { notWorn: new Set() })).toBe(true);
    expect(offeredForEmpty(shield, { notWorn: new Set([20]) })).toBe(false);
  });
});

describe('not for her', () => {
  const swordsman = { weaponSkill: 'Swordsmanship', race: 'Human' };
  const P = (...lines: number[]) => lines.map((cliloc) => [cliloc, ''] as [number, string]);
  // A swordsman needs no mace, fencing or archery weapon; a human nothing only elves or gargoyles wear.
  test('weapons of another fighting skill, and pieces only another race can wear', () => {
    expect(notForHer(item(1, 0x13f8, 0, P(1061173)), swordsman)).toBe(true); // gnarled staff: mace fighting
    expect(notForHer(item(2, 0x1405, 0, P(1061174)), swordsman)).toBe(true); // war fork: fencing
    expect(notForHer(item(3, 0x13b2, 0, P(1061175)), swordsman)).toBe(true); // bow: archery
    expect(notForHer(item(4, 0x090c, 0, P(1061172)), swordsman)).toBe(true); // Glass Sword: gargoyles only
    expect(notForHer(item(5, 0x13ff, 0, P(1061172, 1075086)), swordsman)).toBe(true); // elves only
    expect(notForHer(item(6, 0x13b9, 0, P(1061172)), swordsman)).toBe(false); // viking sword
    expect(notForHer(item(7, 0x1413, 0), swordsman)).toBe(false); // a helmet
  });
});

// Run 2026-12-08: she wore a gnarled staff after resurrection; a place held by a piece not for her
// is open to a piece that is.
test('a place held by a piece not for her is open to one that is', () => {
  const staff = item(20, 0x13f8, 2, [[1061173, '']]);
  const shield = item(21, 0x1b72, 0);
  const layerOf = (g: number) => ({ 7026: 2 })[g] ?? null;
  const swordsman = { weaponSkill: 'Swordsmanship', race: 'Human' };
  const slots = openSlots(
    [staff],
    [shield],
    layerOf,
    () => false,
    (w) => notForHer(w, swordsman)
  );
  expect(slots.map((s) => s.layer)).toEqual([2]);
});

// Run 2026-12-09: a bardiche (0xF4D) worn over the shield while a scimitar was in hand: "Equipment refused".
test('a two-handed weapon needs the other hand free, and a one-handed one needs the two-hander off', () => {
  const scimitar = { graphic: 0x13b6, layer: 1 };
  const shield = { graphic: 0x1b72, layer: 2 };
  const bardiche = { graphic: 0xf4d, layer: 2 };
  expect(handsClash(0xf4d, 2, [scimitar, shield])).toBe(scimitar);
  expect(handsClash(0x13b6, 1, [bardiche])).toBe(bardiche);
  expect(handsClash(0x13b6, 1, [shield])).toBeNull();
  expect(handsClash(0x1b72, 2, [scimitar])).toBeNull();
});

// Run 2026-12-09 02:22: rules name a sword's skill "Swords", the character's is "Swordsmanship":
// every sword not yet hovered was "not for her", and she punched with a viking sword in the pack.
test("a sword not yet looked at is a swordsman's weapon", () => {
  const who = { weaponSkill: 'Swordsmanship', race: 'Human' };
  expect(notForHer({ serial: 1, kind: 'item', graphic: 0x13b9 } as never, who)).toBe(false);
  expect(notForHer({ serial: 2, kind: 'item', graphic: 0xf49 } as never, who)).toBe(false);
  expect(notForHer({ serial: 3, kind: 'item', graphic: 0x1406 } as never, who)).toBe(true);
});
