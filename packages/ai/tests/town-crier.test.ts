import { expect, test } from 'bun:test';

import { identify } from '../src/knowledge';
import { Mind } from '../src/mind';
import { options } from '../src/options';
import { traitsOf } from '../src/traits';

// A town crier (ServUO TownCrier, "the town crier") only tells the shard's news, and a quest giver
// ("Quest Giver", 1072269) offers only quests: residents pass both by, while another person is met.
test('town criers and quest givers are left alone; another person in view is still met', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining']);
  let at = 0;
  const where = { x: 100, y: 100, z: 0, map: 1 };
  const see = (kind: string, data: object) => mind.observe({ resident: 'r', at: at++, kind, data, where });
  see('awake', { serial: 1, self: { health: { current: 112, max: 112 }, weight: { current: 50, max: 390 } } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  const person = (serial: number, name: string, title: string, quester = false) => ({
    serial,
    kind: 'mobile' as const,
    graphic: 400,
    name,
    x: 103,
    y: 100,
    z: 0,
    properties: [
      { cliloc: 1050045, arguments: ` \t${name}\t ${title}` },
      ...(quester ? [{ cliloc: 1072269, arguments: '' }] : [])
    ]
  });
  for (const shown of [
    person(10, 'Chapman', 'the town crier'),
    person(11, 'Marcy', ''),
    person(12, 'Denby', 'the animal trainer', true)
  ])
    see('seen', { ...shown, is: identify(shown) });
  mind.steps = (from, to) => Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  const keys = options(mind, undefined, new Set()).map((o) => o.key);
  expect(keys).not.toContain('double-click Chapman');
  expect(keys).not.toContain('double-click Denby');
  expect(keys).toContain('double-click Marcy');
});

// Jasper the Inspector and Denby, 5 Dec: addressed before their hover was read, their quest menus
// opened. One it passes by is not answered: its menu is closed and the plan ends.
test('a menu a quest giver opens by mistake is closed unanswered', async () => {
  const { Hands } = await import('../src/hands');
  const replies: [number, number, number][] = [];
  const gumps = new Map<string, { serial: number; id: number; layout: string }>();
  const entities = new Map([
    [
      824,
      {
        serial: 824,
        kind: 'mobile',
        position: { x: 2, y: 1, z: 0 },
        properties: [
          { cliloc: 1050045, arguments: ' \tDenby\t the animal trainer' },
          { cliloc: 1072269, arguments: '' }
        ]
      }
    ]
  ]);
  const world = { serial: 1, position: { x: 1, y: 1, z: 0 }, entities, gumps, heard: 0, journalSince: () => [] };
  const session = {
    world,
    use: () => {
      gumps.set('900:269917563', { serial: 900, id: 269917563, layout: '{ button 0 0 1 1 1 0 4 }' });
    },
    replyGump: (serial: number, id: number, button: number) => {
      replies.push([serial, id, button]);
      gumps.delete(`${serial}:${id}`);
    }
  };
  const hands = new Hands(
    session as never,
    undefined,
    () => undefined,
    () => 'Denby',
    () => 0
  );
  expect(await hands.do({ verb: 'use', serial: 824 }, () => true)).toBe(false);
  expect(replies).toEqual([[900, 269917563, 0]]);
});
