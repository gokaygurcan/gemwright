import { expect, test } from 'bun:test';

import { Hands } from '../src/hands';
import { Mind } from '../src/mind';
import { perceive } from '../src/perceive';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';
import { bankShard } from './fixtures/bank-shard';

// Ingots kept in the bank are no reason to go back and forth to a vendor: with nothing it needs and
// cannot afford, it leaves them there (selling them to pay for a need: options.test.ts).
test('ingots in the bank are not taken out and sold for the sake of selling', async () => {
  const shard = bankShard();
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  mind.acting = true;
  const stop = perceive(shard.session, 'r', (e) => mind.observe(e));
  const hands = new Hands(
    shard.session,
    undefined,
    () => undefined,
    (id) => mind.call(id)
  );
  const places = { bankers: [{ x: 10, y: 10 }], vendors: [{ x: 12, y: 10, types: ['Blacksmith'] }] };
  try {
    for (let turn = 0; turn < 20; turn++) {
      const best = choices(mind, undefined, new Set(), places)[0];
      if (!best) break;
      expect(best.steps.some((s) => s.verb === 'withdraw' && s.items.includes(10))).toBe(false);
      for (const step of best.steps) if (!(await hands.do(step, () => true))) break;
      mind.complete(best.id, true);
      expect(shard.world.status?.weight).toBeLessThanOrEqual(150);
    }
    expect(shard.state().sold).toBe(0);
    expect(shard.items.get(10)).toMatchObject({ amount: 3000, parent: 5 });
  } finally {
    stop();
  }
});
