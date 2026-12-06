import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

// A harvest spot was ranked by yield per second alone (v3.md): a seam in the wilds beat a safer one
// where it had just died. Now a spot is as hazardous as the resident has found it: its deaths there,
// and the places it was set upon, within the hour.
const miner = () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining']);
  const see = (kind: string, data: object, x = 100, y = 100) =>
    mind.observe({ resident: 'r', at: Date.now(), kind, data, where: { x, y, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 60, max: 60 } } });
  return { mind, see };
};

test('a spot it died at is hazardous, one far from it is not', () => {
  const { mind, see } = miner();
  expect(mind.hazard({ x: 105, y: 100 })).toBe(0);
  see('died', {}, 104, 101);
  expect(mind.hazard({ x: 105, y: 100 })).toBeGreaterThan(0);
  expect(mind.hazard({ x: 400, y: 400 })).toBe(0);
});

test('a spot where it was set upon is hazardous', () => {
  const { mind, see } = miner();
  see('seen', { serial: 9, kind: 'mobile', graphic: 1, x: 101, y: 100, z: 0, is: ['Orc'] });
  see('animated', { serial: 9, type: 0, action: 0 });
  see('damage', { key: 1, value: { amount: 8 } });
  expect(mind.hazard({ x: 103, y: 100 })).toBeGreaterThan(0);
});

// Where its walks kept failing is ground it weighs as hazardous too (v3.md, the way): the way chosen
// goes round it as round a place it died at.
test('a spot where its walk failed is hazardous', () => {
  const { mind, see } = miner();
  expect(mind.hazard({ x: 150, y: 150 })).toBe(0);
  see('route-failed', { from: { x: 148, y: 151, z: 0 }, goal: { x: 300, y: 300, z: 0 }, until: Date.now() + 60_000 });
  expect(mind.hazard({ x: 150, y: 150 })).toBeGreaterThan(0);
});
