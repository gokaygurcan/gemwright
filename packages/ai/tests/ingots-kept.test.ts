import { expect, spyOn, test } from 'bun:test';

import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';

// A blacksmith's iron ingots fetch 4 gold apiece from a vendor; made into goods first they fetch far
// more. Ingots are sold only as a last resort: while crafting them pays, the goods are sold instead.
function smith() {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining', 'Blacksmith']);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 10, y: 10, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Mining: 100, Blacksmith: 80 } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 10, kind: 'item', graphic: 7154, amount: 200, parent: 2, is: ['IronIngot'] });
  return mind;
}

const sell = {
  key: 'sell Blacksmith: 200 IronIngot',
  id: 'sell Blacksmith 12,10 10',
  consumes: [10],
  value: 40,
  seconds: 3,
  steps: [{ verb: 'sell-to' as const, x: 10, y: 10, types: ['Blacksmith'], names: ['IronIngot'] }]
};
const craft = (value: number) => ({
  key: 'double-click my Tongs > gump-response 1:2',
  id: 'interact 12 1:2',
  consumes: [10],
  value,
  seconds: 3,
  steps: [
    { verb: 'use' as const, serial: 12 },
    { verb: 'gump-response' as const, gump: 1, button: 2 }
  ]
});

const offered = (value: number) => {
  const spy = spyOn(affordances, 'options').mockImplementation(() => [sell, craft(value)]);
  try {
    return choices(smith(), undefined, new Set(), { bankers: [], vendors: [] }).map((o) => o.id);
  } finally {
    spy.mockRestore();
  }
};

test('while crafting its ingots pays, a smith does not sell them', () => {
  expect(offered(20)).not.toContain(sell.id);
});

test('with nothing worth crafting, a smith sells its iron ingots as a last resort', () => {
  expect(offered(-20)).toContain(sell.id);
});
