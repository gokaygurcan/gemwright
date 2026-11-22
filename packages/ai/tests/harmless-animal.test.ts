import { expect, spyOn, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';
import { tuning } from '../src/tuning';

// A bull and a mongbat promising the same: hunting the bull, a harmless animal, is worth far less than
// nothing, below where the resident changes course; the mongbat stays as it was (live: 4,974 bulls
// chosen at about -0.36 in seven hours, above the -1 a course change needs).
test('hunting a harmless animal is worth far less than a monster promising the same', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const where = { x: 100, y: 100, z: 0, map: 1 };
  mind.observe({ resident: 'r', at: 1, kind: 'awake', data: { serial: 1, self: {}, skills: {} }, where });
  mind.appraise = () => ({ n: 1, seconds: 10, value: -3, outcome: empty() });
  const spies = [
    spyOn(affordances, 'options').mockImplementation(() => [
      { key: 'attack Bull', id: 'attack 9', steps: [{ verb: 'fight', serial: 9 }] },
      { key: 'attack Mongbat', id: 'attack 10', steps: [{ verb: 'fight', serial: 10 }] }
    ]),
    spyOn(mind, 'sights').mockImplementation(
      () =>
        [
          { serial: 9, kind: 'mobile' },
          { serial: 10, kind: 'mobile' }
        ] as never
    ),
    spyOn(mind, 'call').mockImplementation((serial) => (serial === 9 ? 'Bull' : 'Mongbat')),
    spyOn(mind, 'threat').mockImplementation(() => true),
    spyOn(mind, 'sight').mockImplementation(
      (serial) => ({ serial, kind: 'mobile', position: { x: 101, y: 100, z: 0 } }) as never
    )
  ];
  try {
    const rate = (key: string) =>
      choices(mind, undefined, new Set(), { bankers: [], vendors: [] }).find((o) => o.key === key)?.rate ?? NaN;
    expect(rate('attack Mongbat')).toBeGreaterThan(tuning.changeCourseBelow);
    expect(rate('attack Bull')).toBeLessThanOrEqual(tuning.changeCourseBelow);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
