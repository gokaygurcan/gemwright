import { expect, test } from 'bun:test';

import { spellbook } from '@gemwright/common/game/items';
import { Layer } from '@gemwright/network/layers';

import { TrainingHands } from '../src/training-hands';

// A scroll dropped on a book that already holds its spell comes back with ServUO's "That spell is
// already present in that spellbook" (500179, Spellbook.cs): the spell is known, not refused.
test('a spell the book already holds is known when the shard says so', async () => {
  const entities = new Map<number, object>([
    [2, { serial: 2, kind: 'item', graphic: 0x0e75, parent: 1, layer: Layer.Backpack }],
    [3, { serial: 3, kind: 'item', graphic: spellbook, parent: 2 }],
    [4, { serial: 4, kind: 'item', graphic: 7990, amount: 1, parent: 2 }]
  ]);
  const world = { serial: 1, entities, journal: [] as { cliloc?: number }[], childrenOf: () => [] };
  const session = {
    world,
    // As the shard answers: the message, then the scroll bounced back (network items.ts throws).
    moveItem: async () => {
      world.journal.push({ cliloc: 500179 });
      throw new Error('Item transfer refused; item returned to another location');
    }
  };
  const noticed: [string, object][] = [];
  const hands = new TrainingHands(session as never, (kind, data) => noticed.push([kind, data]));
  const learned = await hands.learn({ verb: 'learn-spell', spell: 10, scroll: 7990, probe: false }, () => true);
  expect(learned).toBe(true);
  expect(noticed).toContainEqual(['care', { action: 'spell-known', spell: 10 }]);
});

// "You do not have that spell!" (500015) is ServUO's answer whenever no book in hand or straight in the
// backpack holds it (Spellbook.FindSpellbookInList): with the book in a bag or the bank, it says
// nothing about what the book holds.
test('a spell is not counted missing while its book is not at hand', async () => {
  const entities = new Map<number, object>([
    [2, { serial: 2, kind: 'item', graphic: 0x0e75, parent: 1, layer: Layer.Backpack }],
    [5, { serial: 5, kind: 'item', graphic: 0x0e76, parent: 2 }],
    [3, { serial: 3, kind: 'item', graphic: spellbook, parent: 5 }]
  ]);
  const world = {
    serial: 1,
    entities,
    journal: [] as { cliloc?: number }[],
    childrenOf: () => [],
    target: undefined
  };
  const session = {
    world,
    useSkill: () => {
      world.journal.push({ cliloc: 500015 });
    }
  };
  const noticed: [string, object][] = [];
  const hands = new TrainingHands(session as never, (kind, data) => noticed.push([kind, data]));
  await hands.learn({ verb: 'learn-spell', spell: 10, scroll: 7990, probe: true }, () => true);
  expect(noticed.map(([kind]) => kind)).not.toContain('spell-missing');
});
