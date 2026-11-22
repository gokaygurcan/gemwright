import { expect, test } from 'bun:test';

import type { PlayerSession } from '@gemwright/network/session';

import { Hands } from '../src/hands';

// A Mongbat three tiles off that, while it walks over, another kills (a corpse left) or flies away.
async function chase(killed: boolean) {
  const entities = new Map<number, object>([
    [50, { serial: 50, kind: 'mobile', graphic: 39, position: { x: 13, y: 10, z: 0 } }]
  ]);
  const world = {
    serial: 1,
    position: { x: 10, y: 10, z: 0 },
    entities,
    deaths: new Map<number, { corpse: number }>(),
    swings: new Map(),
    warMode: false
  };
  const attacked: number[] = [];
  const session = {
    world,
    phase: 'ready',
    walk: async () => {
      world.position.x++;
      if (entities.delete(50) && killed) world.deaths.set(50, { corpse: 60 });
      return true;
    },
    attack: async (serial: number) => {
      if (!entities.has(serial)) throw new Error('Attack target is not observed');
      attacked.push(serial);
    },
    setWarMode: () => {}
  } as unknown as PlayerSession;
  const terrain = {
    pathAsync: async () => [
      { x: 11, y: 10, z: 0 },
      { x: 12, y: 10, z: 0 }
    ]
  } as unknown as import('../src/terrain').Terrain;
  const done = await new Hands(session, terrain).do({ verb: 'fight', serial: 50 }, () => true);
  return { done, attacked };
}

test('a target killed by another while it closed in is seen dead, not attacked', async () => {
  expect(await chase(true)).toEqual({ done: true, attacked: [] });
});

test('a target gone from view while it closed in is given up, not attacked', async () => {
  expect(await chase(false)).toEqual({ done: false, attacked: [] });
});

test('a kill whose loot the shard will not let it lift is still a kill', async () => {
  const entities = new Map<number, Record<string, unknown>>([
    [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21 }],
    [50, { serial: 50, kind: 'mobile', graphic: 39, position: { x: 11, y: 10, z: 0 } }]
  ]);
  const world = {
    serial: 1,
    position: { x: 10, y: 10, z: 0 },
    entities,
    deaths: new Map<number, { corpse: number }>(),
    swings: new Map(),
    warMode: false,
    combatant: 50
  };
  const session = {
    world,
    phase: 'ready',
    attack: async () => {
      entities.delete(50);
      world.deaths.set(50, { corpse: 60 });
      entities.set(60, { serial: 60, kind: 'item', graphic: 8198, position: { x: 11, y: 10, z: 0 } });
      entities.set(61, { serial: 61, kind: 'item', graphic: 3821, parent: 60, amount: 40 });
    },
    use: async () => {},
    doubleClick: async () => {},
    moveItem: async () => {
      throw new Error('Server rejected item lift (belongs to another)');
    },
    setWarMode: () => {}
  } as unknown as PlayerSession;
  const hands = new Hands(session, undefined, undefined, (serial) => (serial === 61 ? 'Gold' : undefined));
  (hands as unknown as { worth: () => number }).worth = () => 40;
  expect(await hands.do({ verb: 'fight', serial: 50 }, () => true)).toBe(true);
});
