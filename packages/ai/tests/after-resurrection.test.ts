import { expect, spyOn, test } from 'bun:test';

import { Mind } from '../src/mind';
import { options } from '../src/options';
import { traitsOf } from '../src/traits';

// Amara Wade and Finn Gray, raised by a healer at 13-14 of 112: health comes back a point every few
// seconds whatever it does, so it does what is safe and useful meanwhile, and fights no new fight.
function raised(guarded: boolean) {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining'], ['Tinkering']);
  let at = 0;
  const where = { x: 100, y: 100, z: 0, map: 1 };
  const see = (kind: string, data: object) => mind.observe({ resident: 'r', at: at++, kind, data, where });
  see('awake', {
    serial: 1,
    self: { health: { current: 112, max: 112 }, weight: { current: 50, max: 390 } },
    skills: { Mining: 80, Tinkering: 40 }
  });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('died', {});
  see('self', { health: { current: 30, max: 112 } });
  if (guarded) see('heard', { cliloc: 500112 });
  else see('heard', { cliloc: 500113 });
  mind.steps = (from, to) => Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  return { mind, see };
}
const fighting = (o: { steps: { verb: string; back?: boolean }[] }) =>
  o.steps.some((s) => s.verb === 'seek' || (s.verb === 'fight' && !s.back));

test('raised in a guarded town, it does anything but fight while its health comes back', () => {
  const { mind } = raised(true);
  const found = options(mind, undefined, new Set(), [{ x: 104, y: 100 }], [{ x: 106, y: 100, types: ['Tinker'] }]);
  expect(found.some(fighting)).toBe(false);
  expect(found.some((o) => o.key === 'rest after resurrection')).toBe(true);
  expect(found.some((o) => o.key !== 'rest after resurrection')).toBe(true);
});

test('raised outside a town with one a short run off, it goes there to get its health back', () => {
  const { mind } = raised(false);
  const found = options(mind, undefined, new Set(), [{ x: 140, y: 100 }], []);
  expect(found).toHaveLength(1);
  expect(found[0]?.steps.at(-1)).toMatchObject({ verb: 'walk', x: 140, y: 100 });
});

test('raised far from any town, it stays by the healer rather than walk back', () => {
  const { mind } = raised(false);
  const found = options(mind, undefined, new Set(), [{ x: 2100, y: 100 }], []);
  expect(found.some((o) => o.steps.some((s) => s.verb === 'walk' && s.x === 2100))).toBe(false);
  expect(found.some((o) => o.key === 'rest after resurrection')).toBe(true);
});

// Inside the guards' protection it attacks no one, not even what strikes it (attack-rules.test.ts).
test('struck while its health comes back in a guarded town, it does not fight back', () => {
  const { mind, see } = raised(true);
  see('seen', { serial: 50, kind: 'mobile', graphic: 3, is: ['Zombie'], x: 101, y: 100, z: 0 });
  see('changed', { serial: 50, name: 'a zombie' });
  const struck = spyOn(mind, 'struck').mockImplementation((serial) => serial === 50);
  try {
    const found = options(mind, undefined, new Set(), [{ x: 104, y: 100 }], []);
    expect(found.some((o) => o.steps.some((s) => s.verb === 'fight'))).toBe(false);
  } finally {
    struck.mockRestore();
  }
});
