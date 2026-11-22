import { expect, spyOn, test } from 'bun:test';

import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import type { Spawner } from '../src/spawns';
import { traitsOf } from '../src/traits';

const graveyard: Spawner = {
  name: 'britain graveyard',
  x: 1369,
  y: 1475,
  z: 0,
  map: 'Trammel',
  range: 20,
  max: 10,
  kinds: ['spectre', 'wraith', 'skeleton', 'zombie'],
  mx: { spectre: 2, wraith: 2, skeleton: 3, zombie: 3 },
  delay: [5, 10]
};

// A miner who can also swing a sword is still a miner: the graveyard is a fighter's work, not his.
// Mining is his living; he fights only what attacks him.
test('a miner does not go hunting, however well he could fight', () => {
  const sought = (trade: string[]) => {
    const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [graveyard], trade);
    mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    mind.observe({
      resident: 'r',
      at: Date.now(),
      kind: 'awake',
      data: {
        serial: 1,
        self: { health: { current: 100, max: 100 } },
        skills: { Mining: 80, Swords: 80, Tactics: 80 }
      },
      where: { x: 1432, y: 1688, z: 0, map: 1 }
    });
    mind.observe({
      resident: 'r',
      at: Date.now(),
      kind: 'gained',
      data: { serial: 50, parent: 1, layer: 1, is: ['Longsword'] }
    });
    const offered = spyOn(affordances, 'options').mockImplementation(() => []);
    try {
      return choices(mind, undefined, new Set(), { bankers: [], vendors: [] }).filter((o) => o.key.startsWith('go '));
    } finally {
      offered.mockRestore();
    }
  };
  expect(sought(['Mining'])).toEqual([]);
  expect(sought(['Swords', 'Tactics']).length).toBeGreaterThan(0);
});

// A miner with no pickaxe and no gold for one cannot mine, and cannot earn by mining: then fighting
// is his way back to his trade, until he can pay for the tool. With a pickaxe, or the gold for one, he
// mines and buys; he does not hunt.
test('a miner hunts only while he cannot pay for his pickaxe', () => {
  const sought = (setup: (mind: Mind) => void) => {
    const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [graveyard], ['Mining']);
    mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    mind.observe({
      resident: 'r',
      at: Date.now(),
      kind: 'awake',
      data: {
        serial: 1,
        self: { health: { current: 100, max: 100 } },
        skills: { Mining: 60, Swords: 60, Tactics: 60 }
      },
      where: { x: 1432, y: 1688, z: 0, map: 1 }
    });
    mind.observe({
      resident: 'r',
      at: Date.now(),
      kind: 'revealed',
      data: { serial: 2, parent: 1, layer: 21, is: ['Backpack'] }
    });
    mind.bankGold = 0;
    setup(mind);
    return choices(mind, undefined, new Set(), { bankers: [], vendors: [{ x: 1440, y: 1690, types: ['Miner'] }] }).some(
      (o) => o.key.startsWith('go ')
    );
  };
  const gain = (mind: Mind, serial: number, is: string[], amount = 1) =>
    mind.observe({ resident: 'r', at: Date.now(), kind: 'gained', data: { serial, parent: 2, is, amount } });
  expect(sought(() => {})).toBe(true);
  expect(sought((mind) => gain(mind, 60, ['Pickaxe']))).toBe(false);
  expect(sought((mind) => gain(mind, 61, ['Gold'], 5000))).toBe(false);
});
