import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import type { Spawner } from '../src/spawns';
import { traitsOf } from '../src/traits';

// One spawner at 1802,1506 keeps mongbats, zombies and ogres: each kind was forecast alone, so a
// resident set out for a mongbat into ogres (v3.md). A hunting place is weighed with everything about
// it: the other kinds it keeps, and the deaths it has had there.
const place = (x: number, kinds: Record<string, number>): Spawner => ({
  name: `p ${x}`,
  x,
  y: 100,
  z: 0,
  map: 'Trammel',
  range: 10,
  max: 6,
  kinds: Object.keys(kinds),
  mx: kinds,
  delay: [5, 10]
});

const fighter = () => {
  const mind = new Mind(
    'r',
    () => {},
    traitsOf([], () => 0.5).traits,
    [place(300, { mongbat: 6 }), place(500, { mongbat: 3, ogre: 3 })],
    ['Swords']
  );
  mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 60, max: 60 } }, skills: { Swords: 40 } },
    where: { x: 400, y: 100, z: 0, map: 1 }
  });
  return mind;
};
const died = (mind: Mind, x: number) =>
  [...mind.journeys()].find((j) => j.key === 'attack Mongbat' && j.where.x === x)?.expected.died ?? Number.NaN;

test('a hunting place is as dangerous as everything it keeps', () => {
  const mind = fighter();
  expect(died(mind, 500)).toBeGreaterThan(died(mind, 300));
});

test('a place it died at is more dangerous to it', () => {
  const mind = fighter();
  const before = died(mind, 300);
  mind.observe({ resident: 'r', at: Date.now(), kind: 'died', data: {}, where: { x: 302, y: 101, z: 0, map: 1 } });
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'acted',
    data: { verb: 'walk', direction: 0 },
    where: { x: 400, y: 100, z: 0, map: 1 }
  });
  expect(died(mind, 300)).toBeGreaterThan(before);
});
