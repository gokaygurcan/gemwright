import { expect, spyOn, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';

// One of a kind in view that it cannot fight where it is (out of reach, not admitted) leaves going
// after that kind elsewhere as it was: what it may do does not blink with what passes the screen.
const deliberating = (attackable: boolean) => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const where = { x: 100, y: 100, z: 0, map: 1 };
  mind.observe({ resident: 'r', at: 1, kind: 'awake', data: { serial: 1, self: {}, skills: {} }, where });
  const offered = spyOn(affordances, 'options').mockImplementation(() =>
    attackable ? [{ key: 'attack Mongbat', id: 'attack 9', steps: [{ verb: 'fight', serial: 9 }] }] : []
  );
  const journeys = spyOn(mind, 'journeys').mockImplementation(function* () {
    yield {
      key: 'attack Mongbat',
      where: { x: 140, y: 100, z: 0, map: 1 },
      walk: 20,
      chance: 1,
      expected: {}
    } as never;
  });
  const sights = spyOn(mind, 'sights').mockImplementation(() => [{ serial: 9, kind: 'mobile' }] as never);
  const call = spyOn(mind, 'call').mockImplementation(() => 'Mongbat');
  try {
    return [...choices(mind, undefined, new Set(), { bankers: [], vendors: [] })].map((option) => option.key);
  } finally {
    for (const spy of [offered, journeys, sights, call]) spy.mockRestore();
  }
};

test('a creature in view it cannot fight leaves seeking its kind elsewhere as it was', () => {
  expect(deliberating(false)).toContain('go 140,100: attack Mongbat');
  expect(deliberating(true)).not.toContain('go 140,100: attack Mongbat');
});

test('with something it would fight on screen, it fights there before going after another kind elsewhere', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const where = { x: 100, y: 100, z: 0, map: 1 };
  mind.observe({ resident: 'r', at: 1, kind: 'awake', data: { serial: 1, self: {}, skills: {} }, where });
  const offered = spyOn(affordances, 'options').mockImplementation(() => [
    { key: 'attack Zombie', id: 'attack 9', steps: [{ verb: 'fight', serial: 9 }] }
  ]);
  const journeys = spyOn(mind, 'journeys').mockImplementation(function* () {
    yield { key: 'attack Rat', where: { x: 340, y: 100, z: 0, map: 1 }, walk: 80, chance: 1, expected: {} } as never;
  });
  const sights = spyOn(mind, 'sights').mockImplementation(() => [{ serial: 9, kind: 'mobile' }] as never);
  const call = spyOn(mind, 'call').mockImplementation(() => 'Zombie');
  const threat = spyOn(mind, 'threat').mockImplementation(() => true);
  const seen = spyOn(mind, 'sight').mockImplementation(
    () => ({ serial: 9, kind: 'mobile', position: { x: 105, y: 100, z: 0 } }) as never
  );
  try {
    const keys = [...choices(mind, undefined, new Set(), { bankers: [], vendors: [] })].map((option) => option.key);
    expect(keys).not.toContain('go 340,100: attack Rat');
  } finally {
    for (const spy of [offered, journeys, sights, call, threat, seen]) spy.mockRestore();
  }
});

test('a town animal on screen that brings it nothing leaves seeking elsewhere as it was', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const where = { x: 100, y: 100, z: 0, map: 1 };
  mind.observe({ resident: 'r', at: 1, kind: 'awake', data: { serial: 1, self: {}, skills: {} }, where });
  const offered = spyOn(affordances, 'options').mockImplementation(() => [
    { key: 'attack Cat', id: 'attack 9', steps: [{ verb: 'fight', serial: 9 }] }
  ]);
  const journeys = spyOn(mind, 'journeys').mockImplementation(function* () {
    yield { key: 'attack Rat', where: { x: 340, y: 100, z: 0, map: 1 }, walk: 80, chance: 1, expected: {} } as never;
  });
  const sights = spyOn(mind, 'sights').mockImplementation(() => [{ serial: 9, kind: 'mobile' }] as never);
  const call = spyOn(mind, 'call').mockImplementation(() => 'Cat');
  const seen = spyOn(mind, 'sight').mockImplementation(
    () => ({ serial: 9, kind: 'mobile', position: { x: 105, y: 100, z: 0 } }) as never
  );
  const worth = spyOn(mind, 'appraise').mockImplementation(
    (key: string) =>
      ({
        n: 3,
        seconds: 5,
        value: key === 'attack Cat' ? 0 : 100,
        outcome: { ...empty(), seconds: 5 }
      }) as never
  );
  try {
    const keys = [...choices(mind, undefined, new Set(), { bankers: [], vendors: [] })].map((option) => option.key);
    expect(keys).toContain('go 340,100: attack Rat');
  } finally {
    for (const spy of [offered, journeys, sights, call, seen, worth]) spy.mockRestore();
  }
});

// 3,843 Mongbat trips found 63 fights: a spawn's odds of holding its kind are part of what the trip is
// worth, and the walk there is spent whether or not it finds one (once: it hunts there, not back).
test('a trip is worth the odds of finding its kind there, and costs the walk there', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const where = { x: 100, y: 100, z: 0, map: 1 };
  mind.observe({ resident: 'r', at: 1, kind: 'awake', data: { serial: 1, self: {}, skills: {} }, where });
  const offered = spyOn(affordances, 'options').mockImplementation(() => []);
  const journeys = spyOn(mind, 'journeys').mockImplementation(function* () {
    yield {
      key: 'attack Mongbat',
      where: { x: 110, y: 100, z: 0, map: 1 },
      walk: 2,
      chance: 0.02,
      expected: {}
    } as never;
    yield {
      key: 'attack Skeleton',
      where: { x: 120, y: 100, z: 0, map: 1 },
      walk: 4,
      chance: 0.9,
      expected: {}
    } as never;
  });
  const worth = spyOn(mind, 'appraise').mockImplementation(
    (key: string) =>
      ({
        n: 100,
        seconds: 5,
        value: key === 'attack Mongbat' ? 200 : 150,
        outcome: { ...empty(), seconds: 5 }
      }) as never
  );
  try {
    const plans = [...choices(mind, undefined, new Set(), { bankers: [], vendors: [] })];
    expect(plans[0]?.key).toBe('go 120,100: attack Skeleton');
    expect(plans.find((p) => p.key === 'go 120,100: attack Skeleton')?.seconds).toBe(5 + 4);
  } finally {
    for (const spy of [offered, journeys, worth]) spy.mockRestore();
  }
});
