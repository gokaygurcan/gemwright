import { expect, test } from 'bun:test';

import { Hands } from '../src/hands';
import { Mind } from '../src/mind';
import { options } from '../src/options';
import { perceive } from '../src/perceive';
import { advance, choices } from '../src/planning';
import { traitsOf } from '../src/traits';
import { trainingShard } from './fixtures/training-shard';

const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

// A miner who practises Tinkering, its pack holding `count` of 125 items.
function miner(count: number) {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining'], ['Tinkering']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 10, y: 10, z: 0, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight: { current: 100, max: 390 } },
    skills: { Mining: 100, Tinkering: 49.5 }
  });
  see('revealed', {
    serial: 2,
    kind: 'item',
    graphic: 3701,
    parent: 1,
    layer: 21,
    is: ['Backpack'],
    properties: [{ cliloc: 1072241, arguments: `${count}\t125\t100\t550` }]
  });
  see('revealed', { serial: 5, kind: 'item', graphic: 2475, parent: 1, layer: 29, is: ['BankBox'] });
  see('revealed', { serial: 6, kind: 'item', graphic: 7864, parent: 2, is: ['TinkerTools'], properties: weighs(1) });
  see('revealed', {
    serial: 7,
    kind: 'item',
    graphic: 7154,
    amount: 50,
    parent: 2,
    is: ['IronIngot'],
    properties: weighs(5)
  });
  return mind;
}
const places = { bankers: [{ x: 10, y: 10 }], vendors: [{ x: 12, y: 10, types: ['Tinker'] }] };
const fills = (mind: Mind) =>
  choices(mind, undefined, new Set(), places).filter((c) =>
    c.steps.some((s) => s.verb === 'craft' || s.verb === 'buy' || s.verb === 'withdraw')
  );

test('a pack holding as many items as it can takes no craft, purchase or withdrawal', () => {
  expect(options(miner(10), undefined, new Set(), [], []).some((o) => o.key === 'practise Tinkering')).toBe(true);
  expect(fills(miner(10)).length).toBeGreaterThan(0);
  expect(fills(miner(125)).map((c) => c.key)).toEqual([]);
});

test('told its backpack can hold nothing else, it stops crafting until it has made room', async () => {
  const shard = trainingShard('Tinkering');
  // The tinker who sells the supplies, its title read as a shard's vendor's is.
  const tinker = shard.session.world.entities.get(20);
  if (tinker)
    shard.session.world.put({ ...tinker, properties: [{ cliloc: 1050045, arguments: ' \tGwen\t the tinker' }] });
  const mind = new Mind(
    'pupil',
    () => {},
    { ...traitsOf([], () => 0.5).traits, curiosity: 0, diligence: 1 },
    [],
    ['Mining'],
    ['Tinkering']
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
  const trainingPlaces = { bankers: [{ x: 10, y: 10 }], vendors: [{ x: 12, y: 10, types: ['Tinker'] }] };
  const refusals: number[] = [];
  try {
    for (let turn = 0; turn < 30 && !refusals.length; turn++) {
      const plan = choices(mind, undefined, new Set(), trainingPlaces)[0];
      if (!plan) break;
      let remaining = plan.source;
      let done = true;
      for (const step of plan.steps) {
        if (step.verb === 'craft') shard.fillPack(true);
        const started = Date.now();
        if (!(await hands.do(step, () => true))) {
          if (step.verb === 'craft') refusals.push(Date.now() - started);
          done = false;
          break;
        }
        remaining = advance(remaining);
      }
      mind.complete(plan.id, done);
    }
    expect(refusals.length).toBe(1);
    expect(refusals[0]).toBeLessThan(3000);
    expect(mind.packCapacity.count).toBe(mind.packCapacity.max);
    expect(
      choices(mind, undefined, new Set(), trainingPlaces).filter((c) => c.steps.some((s) => s.verb === 'craft'))
    ).toEqual([]);
  } finally {
    stop();
  }
}, 30_000);
