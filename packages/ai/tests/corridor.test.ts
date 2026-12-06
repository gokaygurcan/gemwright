import { expect, test } from 'bun:test';

import { buildCorridor, inCorridor } from '../src/corridor';

// Travelling from Britain to Minoc a resident has no business with Yew (v3.md): its world for the trip
// is the corridor of the ways there (walking and through a gate), widened by a band as curious as it
// is, and the destination's surroundings. Nothing between a gate and where it leads is on the way.
const from = { x: 1000, y: 1000 };
const to = { x: 2000, y: 400 };
const legs = [
  { kind: 'walk', x: 1100, y: 1100, z: 0 },
  { kind: 'gate', x: 1100, y: 1100, z: 0 },
  { kind: 'walk', x: 1900, y: 450, z: 0 },
  { kind: 'walk', x: 2000, y: 400, z: 0 }
];

test('places along the way and about the destination are in it; others are not', () => {
  const corridor = buildCorridor(from, to, legs, 0.5, () => true);
  expect(inCorridor(corridor, { x: 1050, y: 1050 })).toBe(true);
  expect(inCorridor(corridor, { x: 1950, y: 425 })).toBe(true);
  expect(inCorridor(corridor, { x: 2030, y: 380 })).toBe(true);
  expect(inCorridor(corridor, { x: 1500, y: 700 })).toBe(true);
  expect(inCorridor(corridor, { x: 400, y: 1600 })).toBe(false);
});

test('a curious resident takes in more of either side', () => {
  const off = { x: 1514, y: 723 };
  expect(
    inCorridor(
      buildCorridor(from, to, legs, 0, () => true),
      off
    )
  ).toBe(false);
  expect(
    inCorridor(
      buildCorridor(from, to, legs, 1, () => true),
      off
    )
  ).toBe(true);
});

test('a way that leaves the cities it is kept to is not a way it may take', () => {
  expect(buildCorridor(from, to, legs, 0.5, (p) => p.x < 1500).valid).toBe(false);
  expect(buildCorridor(from, to, legs, 0.5, () => true).valid).toBe(true);
});
