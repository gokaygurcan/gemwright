import { expect, test } from 'bun:test';

import type { PlayerSession } from '@gemwright/network/session';

import type { Encounter } from '../src/encounter';
import type { HistoryEvent } from '../src/history';
import { Mind } from '../src/mind';
import { options } from '../src/options';
import { traitsOf } from '../src/traits';
import { seeing } from './fixtures/mind-sync';

const event = (at: number, kind: string, data: object): HistoryEvent => ({ resident: 'r', at, kind, data });

// A fighter with a mobile beside it, its name read.
function beside(is: string[], name: string, properties?: object[]) {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  mind.observe(event(0, 'awake', { serial: 1, self: { health: { current: 50, max: 50 } }, skills: { Swords: 60 } }));
  mind.observe(
    event(0, 'seen', {
      serial: 3,
      kind: 'mobile',
      graphic: 201,
      x: 11,
      y: 10,
      z: 0,
      is,
      ...(properties && { properties })
    })
  );
  mind.observe(event(0, 'changed', { serial: 3, name, is }));
  const session = {
    world: {
      serial: 1,
      position: { x: 10, y: 10, z: 0, direction: 0 },
      entities: new Map([[3, { serial: 3, kind: 'mobile', graphic: 201, name, position: { x: 11, y: 10, z: 0 } }]])
    }
  } as unknown as PlayerSession;
  const attacks = () => options(seeing(mind, session), undefined, new Set()).filter((o) => o.key.startsWith('attack'));
  // It struck it a moment ago: one that strikes it is fought back.
  const struck = () => {
    mind.observe(event(Date.now(), 'animated', { serial: 3, type: 0, action: 0 }));
    mind.observe(event(Date.now(), 'damage', { key: 1, value: { amount: 5 } }));
  };
  return { mind, attacks, struck };
}

// Javan Brook and Tristan Ash, 27 Nov 01:07 to 01:11 in Britain: five attacks on townspeople. Inside
// the guards' protection (ServUO 500112) it attacks nothing, not even what strikes it.
test('in a guard zone it attacks nothing', () => {
  const cat = beside(['HellCat'], 'a hell cat');
  expect(cat.attacks().map((o) => o.key)).toEqual(['attack HellCat']);
  cat.mind.observe(event(1, 'heard', { serial: 4294967295, cliloc: 500112, arguments: '' }));
  expect(cat.attacks()).toEqual([]);
  cat.struck();
  expect(cat.attacks()).toEqual([]);
});

// Vendors, healers (wandering ones too) and quest givers are all ServUO BaseVendor: a quest giver it
// would hunt as a creature (MondainQuester) it never attacks, while a hireling it still may.
test('a quest giver is never hunted, a hireling outside the guards still is', () => {
  expect(beside(['MondainQuester', 'Person'], 'Lowel').attacks()).toEqual([]);
  expect(beside(['HireFighter', 'Person'], 'Ansel').attacks()).toHaveLength(1);
});

// Javan Brook, 27 Nov 01:09:15: a trip to a hireling spawn in Britain ended in an attack on the
// townsperson standing there. Arrived, it attacks only one it may: never in a guard zone.
test('arrived at a spawn, it attacks no one it may not', async () => {
  const { Hands } = await import('../src/hands');
  const attacked: number[] = [];
  const world = {
    serial: 1,
    position: { x: 10, y: 10, z: 0 },
    entities: new Map([[20, { serial: 20, kind: 'mobile', position: { x: 11, y: 10, z: 0 } }]])
  };
  const session = {
    world,
    attack: async (serial: number) => {
      attacked.push(serial);
      world.entities.delete(serial);
    }
  } as unknown as PlayerSession;
  const guarded = { mayAttack: () => false, allows: () => true } as unknown as Encounter;
  const hands = new Hands(
    session,
    undefined,
    () => undefined,
    () => 'HireBard',
    () => 0,
    undefined,
    () => true,
    guarded
  );
  expect(await hands.do({ verb: 'seek', kind: 'HireBard', x: 100, y: 10, range: 10 }, () => true)).toBe(false);
  expect(attacked).toEqual([]);
});

// Haven Island, 5 Dec: one standing on the floor at 35 kept attacking the skeleton a tile over on the
// floor at 15 below it, and ServUO never took the attack (Mobile.CheckAttack: no line of sight). It
// goes for one it can see.
test('arrived at a spawn, it attacks one it can see, not one on the floor below', async () => {
  const { Hands } = await import('../src/hands');
  const attacked: number[] = [];
  const world = {
    serial: 1,
    position: { x: 3563, y: 2452, z: 35 },
    entities: new Map([
      [20, { serial: 20, kind: 'mobile', position: { x: 3563, y: 2453, z: 15 } }],
      [21, { serial: 21, kind: 'mobile', position: { x: 3562, y: 2452, z: 35 } }]
    ])
  };
  const session = {
    world,
    attack: async (serial: number) => {
      attacked.push(serial);
      world.entities.delete(serial);
    }
  } as unknown as PlayerSession;
  const terrain = { sight: (_from: object, to: { z?: number }) => to.z === 35 };
  const open = { mayAttack: () => true, allows: () => true } as unknown as Encounter;
  const hands = new Hands(
    session,
    terrain as never,
    () => undefined,
    () => 'Skeleton',
    () => 0,
    undefined,
    () => true,
    open
  );
  await hands.do({ verb: 'seek', kind: 'Skeleton', x: 3598, y: 2450, range: 8 }, () => true);
  expect(attacked).toEqual([21]);
});
