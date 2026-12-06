import { expect, test } from 'bun:test';

import type { Route } from '../src/walk-graph';
import { chooseWay } from '../src/way';

// Britain to Minoc (v3.md): through the moongate or the long walk past Covetous. The way is chosen by
// the time each takes, how dangerous it has found the ground along each (its own hazards), its load
// and its boldness: two residents may take different ways for the same trip.
const gate: Route = {
  steps: 120,
  legs: [
    { kind: 'walk', x: 1420, y: 1700, z: 0 },
    { kind: 'gate', x: 1336, y: 1997, z: 0, to: 'Minoc' },
    { kind: 'walk', x: 2500, y: 500, z: 0 }
  ]
};
const foot: Route = {
  steps: 900,
  legs: [
    { kind: 'walk', x: 1800, y: 1200, z: 0 },
    { kind: 'walk', x: 2300, y: 700, z: 0 },
    { kind: 'walk', x: 2500, y: 500, z: 0 }
  ]
};
const near = (spot: { x: number; y: number }) => (p: { x: number; y: number }) =>
  Math.max(Math.abs(p.x - spot.x), Math.abs(p.y - spot.y)) <= 18 ? 0.8 : 0;

test('the quicker way when nothing tells it otherwise', () => {
  expect(chooseWay([gate, foot], { tile: 0.2, overload: 0, boldness: 0.5, hazard: () => 0 })).toBe(gate);
});

test('it walks round a gate where it has been hurt, more so the more cautious it is', () => {
  const hurtAtGate = near({ x: 1336, y: 1997 });
  expect(chooseWay([gate, foot], { tile: 0.2, overload: 0, boldness: 0, hazard: hurtAtGate })).toBe(foot);
  expect(chooseWay([gate, foot], { tile: 0.2, overload: 0, boldness: 1, hazard: hurtAtGate })).toBe(gate);
});

test('a single way is the way', () => {
  expect(chooseWay([foot], { tile: 0.2, overload: 0, boldness: 0.5, hazard: () => 0.9 })).toBe(foot);
});
