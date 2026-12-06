import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import type { Spawner } from '../src/spawns';
import { traitsOf } from '../src/traits';

// Places are priced once per motivation (v3.md), not by a route search to every spawn place at every
// decision (the hottest part of the profile): the same list until it moves off its screen, learns
// something of the places, has something befall it, or takes up another motivation.
const spawner = (x: number, y: number): Spawner => ({
  name: `s ${x}`,
  x,
  y,
  z: 0,
  map: 'Trammel',
  range: 10,
  max: 3,
  kinds: ['greatermongbat'],
  mx: { greatermongbat: 3 },
  delay: [5, 10]
});

test('journeys are priced once while it stays where it priced them', () => {
  const mind = new Mind(
    'r',
    () => {},
    traitsOf([], () => 0.5).traits,
    [spawner(200, 200), spawner(300, 300)],
    ['Macing']
  );
  let searches = 0;
  mind.steps = (a, b) => {
    searches++;
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  };
  const at = (x: number, y: number) =>
    mind.observe({
      resident: 'r',
      at: Date.now(),
      kind: 'acted',
      data: { verb: 'walk', direction: 0 },
      where: { x, y, z: 0, map: 1 }
    });
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Macing: 60 } },
    where: { x: 100, y: 100, z: 0, map: 1 }
  });
  [...mind.journeys()];
  const first = searches;
  expect(first).toBeGreaterThan(0);
  at(105, 100);
  [...mind.journeys()];
  expect(searches).toBe(first);
  at(140, 100);
  [...mind.journeys()];
  expect(searches).toBeGreaterThan(first);
});

// Travelling, it prices only places in its corridor (v3.md): one off the way is not even searched.
test('travelling, only places in its corridor are priced', async () => {
  const { buildCorridor } = await import('../src/corridor');
  const mind = new Mind(
    'r',
    () => {},
    traitsOf([], () => 0.5).traits,
    [spawner(200, 100), spawner(100, 400)],
    ['Macing']
  );
  const searched: string[] = [];
  mind.steps = (a, b) => {
    searched.push(`${b.x},${b.y}`);
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  };
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Macing: 60 } },
    where: { x: 100, y: 100, z: 0, map: 1 }
  });
  mind.corridor = buildCorridor({ x: 100, y: 100 }, { x: 300, y: 100 }, [], 0.5, () => true);
  const places = [...mind.journeys()].map((j) => `${j.where.x},${j.where.y}`);
  expect(places).toContain('200,100');
  expect(places).not.toContain('100,400');
  expect(searched).not.toContain('100,400');
});

// Priced once, the list is priced again when a way fails (v3.md): a shut door or closed ground means
// the walks it priced may no longer be walks.
test('a failed way prices the journeys again', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [spawner(200, 200)], ['Macing']);
  let searches = 0;
  mind.steps = (a, b) => {
    searches++;
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  };
  const where = { x: 100, y: 100, z: 0, map: 1 };
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Macing: 60 } },
    where
  });
  [...mind.journeys()];
  const first = searches;
  [...mind.journeys()];
  expect(searches).toBe(first);
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'route-failed',
    data: { from: where, goal: { x: 150, y: 150, z: 0 }, until: Date.now() + 60_000 },
    where
  });
  [...mind.journeys()];
  expect(searches).toBeGreaterThan(first);
});
