import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { options } from '../src/options';
import { practice } from '../src/practice';
import { traitsOf } from '../src/traits';

const alchemist = () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining'], ['Alchemy']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 50, max: 50 }, weight: { current: 50, max: 400 } } });
  see('skill', { skill: 'Mining', value: 60, base: 60, cap: 100, lock: 0 });
  see('skill', { skill: 'Alchemy', value: 20, base: 20, cap: 100, lock: 0 });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 3, kind: 'item', graphic: 0xe9b, parent: 2, is: ['MortarPestle'] });
  return { mind, see };
};

// A mortar and pestle is a craft's tool like a tinker's tools (user, 5 Dec): practising Alchemy works
// its recipes, reagents and empty bottles first, as Tinkering works ingots.
test('Alchemy is practised through its recipes, as Tinkering is', () => {
  const { mind } = alchemist();
  const keys = practice(mind, { bankers: [{ x: 5, y: 5 }], vendors: [{ x: 6, y: 5, types: ['Alchemist'] }] }).map(
    (o) => o.key
  );
  // Its first step, as with any craft it has nothing for yet: seeing what it can spend on reagents.
  expect(keys).toContain('check funds for Alchemy');
});

// 5 Dec, locally: buttons of the craft menu pressed hundreds of times, each bringing nothing in a
// quarter second. A button its tries have shown brings nothing is no longer offered.
test('a menu button that has brought nothing is not pressed again', () => {
  const { mind, see } = alchemist();
  mind.acting = true;
  const key = 'double-click my MortarPestle > gump-response 2066278152:21';
  for (let i = 0; i < 5; i++) {
    see('acted', { verb: 'double-click', serial: 3 });
    see('gump', {
      key: `90${i}:2066278152`,
      value: { serial: 900 + i, id: 2066278152, layout: '{ button 0 0 1 1 1 0 21 }' }
    });
    see('acted', { verb: 'gump-response', serial: 900 + i, gump: 2066278152, button: 21 });
  }
  see('acted', { verb: 'walk', direction: 0 });
  expect(mind.knows(key)).toBe(true);
  expect(options(mind, undefined, new Set()).map((o) => o.key)).not.toContain(key);
});
