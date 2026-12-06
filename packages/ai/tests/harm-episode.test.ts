import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

// Harm short of death from others was only left in whatever it was doing (v3.md): a creature's
// danger was learned only when it killed. Hurt and alive, being struck by it is an episode of its own:
// what that creature did to it, learned.
test('struck and surviving, it learns what the creature did to it', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining']);
  let at = 0;
  const see = (kind: string, data: object) => {
    at += 1000;
    mind.observe({ resident: 'r', at, kind, data, where: { x: 100, y: 100, z: 0, map: 1 } });
  };
  see('awake', { serial: 1, self: { health: { current: 60, max: 60 } } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 3, kind: 'item', graphic: 0xe86, parent: 2, is: ['Pickaxe'] });
  see('seen', { serial: 9, kind: 'mobile', graphic: 17, x: 101, y: 100, z: 0, is: ['Orc'] });
  mind.acting = true;
  see('acted', { verb: 'double-click', serial: 3 });
  see('animated', { serial: 9, type: 0, action: 0 });
  see('damage', { key: 1, value: { amount: 12 } });
  see('acted', { verb: 'double-click', serial: 3 });
  expect(mind.knows('struck by Orc')).toBe(true);
  expect(mind.appraise('struck by Orc')?.outcome.health).toBeLessThan(0);
});
