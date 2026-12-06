import { expect, test } from 'bun:test';

import { GHOST_BODIES } from '@gemwright/common/game/bodies';
import { Layer } from '@gemwright/network/layers';

import { shed } from '../src/dress';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

// Amara Wade, 5 Dec: dead, carrying a death robe, she tried to put it down 9,552 times, each refused
// ("I am dead and cannot do that", 1019048). Dead, the only thing a resident does is get itself
// resurrected: no robe, no training, nothing else.
test('a ghost never tries to put down a death robe', async () => {
  const ghost = [...GHOST_BODIES][0] as number;
  const entities = new Map<number, Record<string, unknown>>([
    [1, { serial: 1, kind: 'mobile', graphic: ghost }],
    [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: Layer.Backpack }],
    [7, { serial: 7, kind: 'item', graphic: 7939, hue: 2301, parent: 2 }]
  ]);
  const drops: number[] = [];
  const session = {
    world: { serial: 1, entities, heard: 0, journalSince: () => [] },
    resyncPosition: async () => true,
    dropAtFeet: async (serial: number) => {
      drops.push(serial);
    }
  };
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { body: ghost } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 7, kind: 'item', graphic: 7939, hue: 2301, parent: 2, is: ['DeathRobe'] });
  let calls = 0;
  const stopping = () => ++calls > 50;
  const done = await shed(
    session as never,
    mind,
    stopping,
    () => {},
    () => {}
  );
  expect(drops).toEqual([]);
  expect(done).toBe(false);
});
