import { expect, test } from 'bun:test';

import { Layer } from '@gemwright/network/layers';
import type { PlayerSession } from '@gemwright/network/session';

import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

// An item's hover says who may wear it (ServUO: "Elves Only" 1075086, "Gargoyles Only" 1111709): an
// elf never tries the gargoyle's Cyclone (5 Dec, "Only gargoyles can wear this."), a human neither.
test('it wears only what its own race may', () => {
  const as = (body: number) => {
    const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
    const see = (kind: string, data: object) =>
      mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
    see('awake', { serial: 1, self: { body, health: { current: 50, max: 50 } } });
    see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
    const item = (serial: number, cliloc?: number) =>
      see('revealed', {
        serial,
        kind: 'item',
        graphic: 0x901,
        parent: 2,
        is: ['Cyclone'],
        properties: cliloc ? [{ cliloc, arguments: '' }] : []
      });
    item(10, 1111709);
    item(11, 1075086);
    item(12);
    return [10, 11, 12].map((serial) => mind.wears(serial));
  };
  expect(as(605)).toEqual([false, true, true]); // an elf
  expect(as(400)).toEqual([false, false, true]); // a human
  expect(as(666)).toEqual([true, false, true]); // a gargoyle
});

// A crossbow is two-handed in ServUO (Layer.TwoHanded) though the client's tiles put it in one hand:
// its hover says "two-handed weapon" (1061171), and the shield comes off before it goes on.
test('a two-handed weapon goes on with the shield put away first', async () => {
  const { Hands } = await import('../src/hands');
  const moved: number[] = [];
  const equipped: [number, number][] = [];
  const entities = new Map<number, Record<string, unknown>>([
    [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: Layer.Backpack }],
    [5, { serial: 5, kind: 'item', graphic: 7107, parent: 1, layer: Layer.TwoHanded }],
    [6, { serial: 6, kind: 'item', graphic: 0x13fd, parent: 2, properties: [{ cliloc: 1061171, arguments: '' }] }]
  ]);
  const world = { serial: 1, position: { x: 1, y: 1, z: 0 }, entities };
  const session = {
    world,
    moveItem: async (serial: number, to: number) => {
      moved.push(serial);
      entities.set(serial, { ...entities.get(serial), parent: to, layer: undefined });
    },
    equipItem: async (serial: number, layer: number) => {
      equipped.push([serial, layer]);
      if ([...entities.values()].some((e) => e.parent === 1 && e.layer === Layer.TwoHanded)) return;
      entities.set(serial, { ...entities.get(serial), parent: 1, layer });
    }
  } as unknown as PlayerSession;
  const hands = new Hands(
    session,
    undefined,
    () => undefined,
    () => undefined,
    () => 0
  );
  expect(await hands.do({ verb: 'equip', serial: 6, layer: Layer.OneHanded }, () => true)).toBe(true);
  expect(moved).toEqual([5]);
  expect(equipped).toEqual([[6, Layer.TwoHanded]]);
});

// Javan Brook, 5 Dec 18:50: a female leather bustier refused with "Only females can wear this."
// (1010388). The shard says why, and the why is the kind's: no bustier is tried again, other things
// are. A refusal that gives no such reason holds for that one piece alone.
test('a refusal that names who may wear it rules out the whole kind', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { body: 400, health: { current: 50, max: 50 } } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  const item = (serial: number, is: string[]) =>
    see('revealed', { serial, kind: 'item', graphic: 0x1c0a, parent: 2, is });
  item(10, ['LeatherBustierArms']);
  item(11, ['LeatherBustierArms']);
  item(12, ['LeatherChest']);
  item(13, ['StuddedChest']);
  item(14, ['StuddedChest']);
  see('wear-refused', { serial: 10, reason: 1010388 });
  see('wear-refused', { serial: 13 });
  expect([10, 11, 12, 13, 14].map((serial) => mind.wears(serial))).toEqual([false, false, true, false, true]);
});
