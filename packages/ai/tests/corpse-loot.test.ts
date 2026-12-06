import { expect, test } from 'bun:test';

import { looting } from '../src/looting';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

// Two mongbat corpses lay in New Haven with their gold, 6 Dec: only a resident's own kill was ever
// looted, and only if nothing was hitting it then. Any corpse in view is looted as far as the shard
// allows (its refusals followed, never a criminal act); a kill it had to leave is gone back to.
const resident = () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Fishing']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 100, y: 100, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 50, max: 50 }, weight: { current: 50, max: 400 } } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('seen', { serial: 9, kind: 'mobile', graphic: 39, x: 104, y: 100, z: 0, is: ['Mongbat'] });
  see('death', { serial: 9, corpse: 500 });
  see('seen', { serial: 500, kind: 'item', graphic: 0x2006, x: 104, y: 100, z: 0, is: ['Corpse'] });
  return { mind, see };
};
const keys = (mind: Mind) => looting(mind).map((o) => o.key);

test('a corpse in view is looted, whoever killed it', () => {
  const { mind } = resident();
  expect(keys(mind)).toEqual(['loot Corpse of Mongbat']);
  expect(looting(mind)[0]?.steps).toEqual([
    { verb: 'walk', x: 104, y: 100, range: 2 },
    { verb: 'loot', serial: 500 }
  ]);
});

test('a corpse the shard will not let it loot, or would make it a criminal for, is left', () => {
  for (const reason of [1005035, 1005036, 1010049]) {
    const { mind, see } = resident();
    see('care', { action: 'loot-forbidden', serial: 500, reason });
    expect(keys(mind)).toEqual([]);
  }
});

test('a corpse it has emptied is not looted again', () => {
  const { mind, see } = resident();
  see('care', { action: 'looted', serial: 500 });
  expect(keys(mind)).toEqual([]);
});

test('its own kill it had to leave is gone back to from out of sight', () => {
  const { mind, see } = resident();
  see('care', { action: 'corpse-skipped', serial: 600, x: 160, y: 100, map: 1, name: 'Corpse of Mongbat' });
  expect(looting(mind).find((o) => o.key === 'go back to loot Corpse of Mongbat')?.steps).toEqual([
    { verb: 'walk', x: 160, y: 100, range: 2 },
    { verb: 'loot', serial: 600 }
  ]);
  see('care', { action: 'looted', serial: 600 });
  expect(keys(mind)).not.toContain('go back to loot Corpse of Mongbat');
});

// The shard's answer on opening a corpse is followed (ServUO Corpse.Open, CheckLoot): not its to loot,
// or only as a criminal, it lifts nothing and never tries that corpse again.
test('told it may not loot, or only as a criminal, it takes nothing', async () => {
  const { Hands } = await import('../src/hands');
  for (const cliloc of [1005035, 1005036]) {
    const journal: { cliloc?: number }[] = [];
    const lifted: number[] = [];
    const entities = new Map<number, object>([
      [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21 }],
      [500, { serial: 500, kind: 'item', graphic: 0x2006, position: { x: 101, y: 100, z: 0 } }],
      [501, { serial: 501, kind: 'item', graphic: 0xeed, parent: 500, amount: 30 }]
    ]);
    const world = {
      serial: 1,
      position: { x: 100, y: 100, z: 0 },
      entities,
      journal,
      get heard() {
        return journal.length;
      },
      journalSince: (n: number) => journal.slice(n),
      gumps: new Map()
    };
    const session = {
      world,
      use: () => {
        journal.push({ cliloc });
      },
      moveItem: async (serial: number) => {
        lifted.push(serial);
      }
    };
    const noticed: [string, Record<string, unknown>][] = [];
    const hands = new Hands(
      session as never,
      undefined,
      () => undefined,
      () => 'Gold',
      () => 30
    );
    hands.notice = (kind, data) => noticed.push([kind, data as Record<string, unknown>]);
    expect(await hands.do({ verb: 'loot', serial: 500 }, () => true)).toBe(false);
    expect(lifted).toEqual([]);
    expect(noticed).toContainEqual(['care', { action: 'loot-forbidden', serial: 500, reason: cliloc }]);
  }
});
