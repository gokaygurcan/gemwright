import { describe, expect, test } from 'bun:test';

import { type Entity, Layer, type PlayerSession } from '@gemwright/network';

import { IdaaLogger } from '../src/logger';
import { findOwnedDeathRobes, shedDeathRobes } from '../src/wardrobe';

function mockSession(entities: Entity[], status = { hits: 73, maxHits: 73 }) {
  const map = new Map<number, Entity>(entities.map((e) => [e.serial, e]));
  const dropped: number[] = [];
  const equipped: { serial: number; layer: number }[] = [];
  const session = {
    signal: new AbortController().signal,
    world: {
      serial: 0x100,
      status,
      heard: 0,
      journalSince: () => [],
      entities: map,
      childrenOf: (parent: number) => [...map.values()].filter((e) => e.parent === parent)
    },
    resyncPosition: async () => true,
    dropAtFeet: async (serial: number) => {
      dropped.push(serial);
      const ent = map.get(serial);
      if (ent) ent.parent = undefined;
    },
    equipItem: async (serial: number, layer: number) => {
      equipped.push({ serial, layer });
      const ent = map.get(serial);
      if (ent) {
        ent.parent = 0x100;
        ent.layer = layer;
      }
    }
  };
  return { session: session as unknown as PlayerSession, dropped, equipped };
}

describe('wardrobe: death robe shedding', () => {
  test('shedDeathRobes drops worn and carried death robes onto the floor and ignores normal robes', async () => {
    const logger = new IdaaLogger({ write: () => {} });
    const { session, dropped } = mockSession([
      { serial: 0x100, kind: 'mobile', graphic: 0x0191 },
      { serial: 0x200, kind: 'item', graphic: 0x0e75, parent: 0x100, layer: Layer.Backpack },
      // Worn ServUO DeathRobe (graphic 0x1f03, hue 2301)
      { serial: 0x301, kind: 'item', graphic: 0x1f03, hue: 2301, parent: 0x100, layer: Layer.OuterTorso },
      // Second DeathRobe in backpack
      { serial: 0x302, kind: 'item', graphic: 0x1f03, hue: 2301, parent: 0x200 },
      // Normal colored robe (hue 0x0005) — must NOT be dropped
      { serial: 0x303, kind: 'item', graphic: 0x1f03, hue: 5, parent: 0x200 }
    ]);

    expect(findOwnedDeathRobes(session).map((e) => e.serial)).toEqual([0x301, 0x302]);
    const cleared = await shedDeathRobes(session, () => true, logger);
    expect(cleared).toBe(true);
    expect(dropped).toEqual([0x301, 0x302]);
    expect(findOwnedDeathRobes(session)).toEqual([]);
  });
});
