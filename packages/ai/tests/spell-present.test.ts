import { expect, test } from 'bun:test';

import { spellbook } from '@gemwright/common/game/items';
import { scrollOf } from '@gemwright/common/game/rules';
import { Layer } from '@gemwright/network/layers';

import { Mind } from '../src/mind';
import { spellbookAtHand, TrainingHands } from '../src/training-hands';
import { learnScrolls } from '../src/training-spells';
import { traitsOf } from '../src/traits';

// A scroll dropped on a book that already holds its spell comes back with ServUO's "That spell is
// already present in that spellbook" (500179, Spellbook.cs): the spell is known, not refused.
test('a spell the book already holds is known when the shard says so', async () => {
  const entities = new Map<number, object>([
    [2, { serial: 2, kind: 'item', graphic: 0x0e75, parent: 1, layer: Layer.Backpack }],
    [3, { serial: 3, kind: 'item', graphic: spellbook, parent: 2, properties: [{ cliloc: 1023834, arguments: '' }] }],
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
    [3, { serial: 3, kind: 'item', graphic: spellbook, parent: 5, properties: [{ cliloc: 1023834, arguments: '' }] }]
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

// A looted scroll for a spell its book lacks: the first thing it tries is to learn it.
test('a carried scroll its book lacks is learned before anything else', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const observe = (kind: string, data: object) => mind.observe({ resident: 'r', at: Date.now(), kind, data });
  observe('awake', { serial: 1, self: { health: { current: 100, max: 100 } } });
  observe('revealed', { serial: 2, parent: 1, layer: Layer.Backpack, is: ['Backpack'] });
  observe('revealed', { serial: 3, parent: 2, graphic: spellbook, is: ['Spellbook'] });
  observe('revealed', { serial: 4, parent: 2, graphic: scrollOf(10), is: ['CunningScroll'] });
  expect(learnScrolls(mind)).toEqual([
    expect.objectContaining({ urgent: true, steps: [{ verb: 'learn-spell', spell: 10, scroll: 7990, probe: false }] })
  ]);
  observe('care', { action: 'spell-known', spell: 10 });
  expect(learnScrolls(mind)).toEqual([]);
});

// What a book is, is what its hover names it: a grand grimoire looks like a spellbook, and is not one.
test('a book its hover names otherwise is not a spellbook to learn into or cast from', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const observe = (kind: string, data: object) => mind.observe({ resident: 'r', at: Date.now(), kind, data });
  observe('awake', { serial: 1, self: { health: { current: 100, max: 100 } } });
  observe('revealed', { serial: 2, parent: 1, layer: Layer.Backpack, is: ['Backpack'] });
  observe('revealed', { serial: 3, parent: 2, graphic: spellbook, is: ['GrandGrimoire'] });
  observe('revealed', { serial: 4, parent: 2, graphic: scrollOf(10), is: ['CunningScroll'] });
  expect(learnScrolls(mind)).toEqual([]);
  const entities = new Map<number, object>([
    [2, { serial: 2, kind: 'item', graphic: 0x0e75, parent: 1, layer: Layer.Backpack }],
    [3, { serial: 3, kind: 'item', graphic: spellbook, parent: 2, properties: [{ cliloc: 1060801, arguments: '' }] }]
  ]);
  expect(spellbookAtHand({ serial: 1, entities } as never)).toBe(false);
});
