import { expect, test } from 'bun:test';

import { Hands } from '../src/hands';
import { Mind } from '../src/mind';
import { perceive } from '../src/perceive';
import { advance, choices } from '../src/planning';
import { traitsOf } from '../src/traits';
import { trainingShard } from './fixtures/training-shard';

for (const [skill, coloured] of [
  ['Tinkering', 1044023],
  ['Carpentry', 1072644]
] as const)
  test(`${skill}: a craft menu left on a coloured material is set back to the plain one it carries`, async () => {
    const shard = trainingShard(skill);
    shard.selectMaterial(coloured);
    const mind = new Mind(
      'pupil',
      () => {},
      { ...traitsOf([], () => 0.5).traits, curiosity: 0, diligence: 1 },
      [],
      ['Mining'],
      [skill]
    );
    mind.acting = true;
    const stop = perceive(shard.session, 'pupil', (e) => mind.observe(e));
    const hands = new Hands(
      shard.session,
      undefined,
      () => mind.mount,
      (id) => mind.call(id)
    );
    hands.notice = (kind, data) => mind.notice(kind, data);
    const places = { bankers: [{ x: 10, y: 10 }], vendors: [{ x: 12, y: 10, types: ['Tinker', 'Carpenter'] }] };
    const refused: string[] = [];
    try {
      for (let turn = 0; turn < 30 && !shard.crafts.length && !refused.length; turn++) {
        const plan = choices(mind, undefined, new Set(), places)[0];
        if (!plan) break;
        let remaining = plan.source;
        let done = true;
        for (const step of plan.steps) {
          if (!(await hands.do(step, () => true))) {
            if (step.verb === 'craft') refused.push(plan.key);
            done = false;
            break;
          }
          remaining = advance(remaining);
        }
        mind.complete(plan.id, done);
      }
      expect(refused).toEqual([]);
      expect(shard.crafts.length).toBeGreaterThan(0);
    } finally {
      stop();
    }
  }, 30_000);
