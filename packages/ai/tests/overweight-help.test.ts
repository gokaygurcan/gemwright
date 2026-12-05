import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';

// 0dbdf111, 5 Dec, 3482,2367: stranded again and again while carrying 282 of 274 stones, its one
// option was to ask for help, and it was dropped as "too heavy" though asking adds nothing to carry:
// it chose nothing at all. What adds no weight is never too heavy.
test('stuck while over its weight, it still asks for help', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  let at = Date.now() - 60_000;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 3482, y: 2367, z: -3, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 83, max: 83 }, weight: { current: 282, max: 274 } } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  for (let i = 0; i < 3; i++) see('stranded', {});
  mind.steps = (from, to) => Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  const places = { bankers: [], vendors: [], forges: [] };
  expect(choices(mind, undefined, new Set(), places as never).map((o) => o.key)).toContain('ask for stuck help');
});
