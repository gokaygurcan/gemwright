import { expect, spyOn, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import type { Spawner } from '../src/spawns';
import { traitsOf } from '../src/traits';
import { tuning } from '../src/tuning';

// New Haven's two greater mongbat spawners as Spawns/trammel.xml has them, 55 tiles apart.
const spawners: Spawner[] = [
  {
    name: 'haven greater mongbat 2',
    x: 3754,
    y: 2530,
    z: 44,
    map: 'Trammel',
    range: 15,
    max: 5,
    kinds: ['greatermongbat'],
    mx: { greatermongbat: 5 },
    delay: [5, 10]
  },
  {
    name: 'haven greater mongbat 1',
    x: 3776,
    y: 2585,
    z: 34,
    map: 'Trammel',
    range: 15,
    max: 7,
    kinds: ['greatermongbat', 'bird'],
    mx: { greatermongbat: 5, bird: 2 },
    delay: [5, 10]
  }
];

// Tristan Ash at 14:43 on 21 Nov: at 3769,2577 within sight of the second spawner, no greater
// mongbat there; then 8 seconds later at 3760,2538 beside the first, leaving the second empty.
test('a spawner it has just found empty is not where it goes straight back to', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, spawners, ['Macing', 'Tactics']);
  mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const now = Date.now();
  const at = (x: number, y: number, z: number, when: number) =>
    mind.observe({
      resident: 'r',
      at: when,
      kind: 'acted',
      data: { verb: 'walk', direction: 0 },
      where: { x, y, z, map: 1 }
    });
  mind.observe({
    resident: 'r',
    at: now - 8000,
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Macing: 60, Tactics: 60 } },
    where: { x: 3769, y: 2577, z: 34, map: 1 }
  });
  // Greater mongbats it has fought before (Tristan Ash had many times): what one brings it, learned.
  const beliefs = (mind as unknown as { beliefs: import('../src/beliefs').Beliefs }).beliefs;
  for (let i = 0; i < 20; i++)
    beliefs.learn(
      'attack GreaterMongbat',
      {},
      { ...empty(), seconds: 8, killed: 1, gained: { Gold: 30 }, skill: 0.2, skills: { Macing: 0.1, Tactics: 0.1 } },
      () => 0
    );
  at(3769, 2577, 34, now - 8000);
  at(3760, 2538, 40, now);
  const offered = spyOn(affordances, 'options').mockImplementation(() => []);
  try {
    const best = choices(mind, undefined, new Set(), { bankers: [], vendors: [] })[0];
    const journey = [...mind.journeys()].find((j) => j.where.x === 3776);
    expect(journey).toBeUndefined();
    expect(best?.key === 'go 3776,2585: attack GreaterMongbat' && best.rate > tuning.changeCourseBelow).toBe(false);
  } finally {
    offered.mockRestore();
  }
});
