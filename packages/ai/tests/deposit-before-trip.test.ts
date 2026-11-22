import { expect, spyOn, test } from 'bun:test';

import { empty } from '../src/beliefs';
import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';

const event = (kind: string, data: object) => ({ resident: 'r', at: Date.now(), kind, data });

// Rel'Ahm at the Moonglow bank, 23:48 on 21 Nov, gold in his pack: under the guards, banking it came
// to nothing, so he set off to hunt; past the guards' line it was worth his while, so he turned back.
// What he stands to lose is weighed against where he is going, not against the tile he stands on.
test('under the guards, banking is weighed against the hunt it is about to go on', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  mind.observe(event('awake', { serial: 1, self: { health: { current: 100, max: 100 } } }));
  mind.observe(event('gained', { serial: 10, parent: 2, is: ['Gold'], amount: 1000 }));
  mind.observe(event('heard', { cliloc: 500112 }));
  const deposit = {
    key: 'deposit',
    id: 'deposit 4471,1157 10',
    consumes: [10],
    value: mind.deposit([10], 0) - 2,
    seconds: 2,
    steps: [{ verb: 'say' as const, text: 'bank' }]
  };
  const hunt = {
    key: 'attack Mongbat',
    id: 'hunt',
    foresight: { ...empty(), gained: { Gold: 25 }, killed: 1, died: 0.3, seconds: 20 },
    steps: [{ verb: 'say' as const, text: 'hunt' }]
  };
  const offered = spyOn(affordances, 'options').mockImplementation(() => [deposit, hunt]);
  try {
    const banked = choices(mind, undefined, new Set(), { bankers: [], vendors: [] }).find((o) => o.key === 'deposit');
    expect(banked?.value).toBe(mind.deposit([10], 0.3) - 2);
    expect(banked?.value ?? 0).toBeGreaterThan(0);
  } finally {
    offered.mockRestore();
  }
});
