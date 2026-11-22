import { expect, spyOn, test } from 'bun:test';

import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import type { Spawner } from '../src/spawns';
import { traitsOf } from '../src/traits';

// Britain's graveyard spawner as Spawns/trammel.xml has it, and the west bank's banker at 1432,1688:
// 213 tiles apart.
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

// A swordsman strong enough for the graveyard, at the west bank with nothing on screen: a player
// runs to the graveyard and fights there. Of all it could do, that comes first.
test('a fighter at the west Britain bank goes to the graveyard', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [graveyard], ['Swords', 'Tactics']);
  mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: {
      serial: 1,
      self: { health: { current: 100, max: 100 } },
      skills: { Swords: 80, Tactics: 80, Anatomy: 60, Healing: 60 }
    },
    where: { x: 1432, y: 1688, z: 0, map: 1 }
  });
  // His longsword in hand, and blows of his own seen landing: a swing every 3.5 s for 15 or so.
  const at = (n: number) => Date.now() - 60_000 + n * 3500;
  mind.observe({
    resident: 'r',
    at: at(0),
    kind: 'gained',
    data: { serial: 50, parent: 1, layer: 1, is: ['Longsword'] }
  });
  mind.observe({ resident: 'r', at: at(0), kind: 'screen', data: { key: 'combatant', value: 900 } });
  for (let n = 0; n < 6; n++) {
    mind.observe({ resident: 'r', at: at(n), kind: 'animated', data: { serial: 1, type: 0, action: 0 } });
    mind.observe({ resident: 'r', at: at(n) + 100, kind: 'damage', data: { key: '900', value: { amount: 15 } } });
  }
  const deposit = {
    key: 'deposit',
    id: 'deposit 1432,1688',
    value: -2,
    seconds: 2,
    steps: [{ verb: 'say' as const, text: 'bank' }]
  };
  const offered = spyOn(affordances, 'options').mockImplementation(() => [deposit]);
  try {
    const valued = choices(mind, undefined, new Set(), { bankers: [], vendors: [] });
    console.log(
      valued
        .map(
          (o) =>
            `${o.rate.toFixed(3).padStart(8)} ${o.value.toFixed(1).padStart(8)} ${o.seconds.toFixed(0).padStart(5)}s  ${o.key}`
        )
        .join('\n')
    );
    expect(valued[0]?.key).toMatch(/^go 1369,1475: attack /);
    expect(valued[0]?.rate ?? -1).toBeGreaterThan(0);
  } finally {
    offered.mockRestore();
  }
});
