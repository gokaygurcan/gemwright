import { expect, spyOn, test } from 'bun:test';

import type { Atlas } from '../src/atlas';
import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import type { Spawner } from '../src/spawns';
import { traitsOf } from '../src/traits';

const spawner = (name: string, x: number, y: number, kind: string): Spawner => ({
  name,
  x,
  y,
  z: 0,
  map: 'Trammel',
  range: 10,
  max: 5,
  kinds: [kind],
  mx: { [kind]: 5 },
  delay: [5, 10]
});

// Rel'Ahm in Moonglow, 23:48 on 21 Nov: Mongbats he knew well in New Haven, through the moongate,
// against giant rats on his own island he knew nothing of. He went for the Mongbats, every time.
test('it hunts on the land it stands on, never across the water', () => {
  const mind = new Mind(
    'r',
    () => {},
    traitsOf([], () => 0.5).traits,
    [spawner('moonglow rats', 4480, 1200, 'giantrat'), spawner('haven mongbats', 3396, 2645, 'mongbat')],
    ['Macing', 'Tactics']
  );
  mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 20;
  mind.atlas = {
    at: (p: { x: number }) => ({ map: 1, regions: [], kind: 'wild', guarded: false, land: p.x > 4000 ? 2 : 1 })
  } as unknown as Atlas;
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Macing: 60, Tactics: 60 } },
    where: { x: 4471, y: 1154, z: 0, map: 1 }
  });
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'place',
    data: { map: 1, regions: ['Moonglow'], kind: 'town', guarded: true, land: 2, island: 'Moonglow' },
    where: { x: 4471, y: 1154, z: 0, map: 1 }
  });
  const beliefs = (mind as unknown as { beliefs: import('../src/beliefs').Beliefs }).beliefs;
  for (let i = 0; i < 20; i++)
    beliefs.learn(
      'attack Mongbat',
      {},
      { ...empty(), seconds: 8, killed: 1, gained: { Gold: 40 }, skill: 0.2, skills: { Macing: 0.1 } },
      () => 0
    );
  const offered = spyOn(affordances, 'options').mockImplementation(() => []);
  try {
    const sought = choices(mind, undefined, new Set(), { bankers: [], vendors: [] }).flatMap((o) =>
      o.steps.flatMap((s) => (s.verb === 'seek' ? [`${s.kind} ${s.x}`] : []))
    );
    expect(sought).toContain('GiantRat 4480');
    expect(sought).not.toContain('Mongbat 3396');
  } finally {
    offered.mockRestore();
  }
});
