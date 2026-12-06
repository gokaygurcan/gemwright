import { expect, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

// A recipe that keeps working is its routine (done again unweighed, live.ts); one whose tries stop
// bringing what it expects is searched again (v3.md): three tries in a row with nothing, where it
// expected something, count as something that befell it. One empty try is luck, not a failure.
test('a routine whose tries keep bringing nothing is searched again', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 50, max: 50 } } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 3, kind: 'item', graphic: 0xe86, parent: 2, is: ['Pickaxe'] });
  const beliefs = (mind as unknown as { beliefs: import('../src/beliefs').Beliefs }).beliefs;
  for (let i = 0; i < 10; i++)
    beliefs.learn('double-click my Pickaxe', {}, { ...empty(), seconds: 2, gained: { IronOre: 2 } }, () => 0);
  mind.acting = true;
  const before = mind.disrupted;
  const dig = () => see('acted', { verb: 'double-click', serial: 3 });
  dig();
  dig();
  dig();
  expect(mind.disrupted).toBe(before);
  dig();
  expect(mind.disrupted).toBe(before + 1);
});
