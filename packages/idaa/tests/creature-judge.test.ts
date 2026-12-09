import { expect, test } from 'bun:test';

import { Layer, WorldView } from '@gemwright/network';

import type { DecisionAnswers, DecisionProvider, DecisionQuestions, DecisionRequest } from '../src/ai/types';
import { meleeMatchup } from '../src/combat-matchup';
import { CreatureJudge } from '../src/creature-judge';
import { lookupCreature } from '../src/knowledge';
import { buildPerception } from '../src/perception';

test('equipped Rowan can take a troll and an ettin without a model danger vote', async () => {
  const world = new WorldView();
  world.serial = 1;
  world.position = { x: 100, y: 100, z: 0, direction: 0 };
  world.status = {
    hits: 100,
    maxHits: 100,
    stamina: 102,
    maxStamina: 103,
    mana: 72,
    maxMana: 72,
    gold: 142,
    strength: 101,
    dexterity: 87,
    intelligence: 56,
    armor: 32,
    weight: 165,
    maxWeight: 453,
    resists: { fire: 32, cold: 48, poison: 48, energy: 48 },
    damage: { min: 41, max: 53 }
  };
  world.skills.set(40, { value: 100, base: 100, cap: 100, lock: 0 });
  world.skills.set(5, { value: 25.5, base: 25.5, cap: 100, lock: 0 });
  world.entities.set(2, {
    serial: 2,
    kind: 'item',
    parent: 1,
    graphic: 0x13b9,
    layer: Layer.OneHanded,
    properties: [
      { cliloc: 1061167, arguments: '3.75s' },
      { cliloc: 1060408, arguments: '12' },
      { cliloc: 1060403, arguments: '100' }
    ]
  });
  world.entities.set(3, {
    serial: 3,
    kind: 'item',
    parent: 1,
    graphic: 0x1b72,
    layer: Layer.TwoHanded,
    properties: []
  });
  world.entities.set(4, {
    serial: 4,
    kind: 'mobile',
    graphic: 0x35,
    name: 'a troll',
    notoriety: 3,
    position: { x: 101, y: 100, z: 0, direction: 0 }
  });
  const judge = new CreatureJudge();
  const perceive = () =>
    buildPerception({
      world,
      characterName: 'Rowan Thorn',
      beliefs: [],
      inGuardedZone: false,
      creatureLevels: judge.levels
    });
  const troll = lookupCreature('Troll', -1);
  if (!troll) throw new Error('Troll missing from the creature catalog');
  const matchup = meleeMatchup(perceive().self.combat, troll);
  expect(matchup?.typical.secondsToKill).toBeCloseTo(16.3, 1);
  expect(matchup?.typical.hpLost).toBeCloseTo(15.1, 1);
  expect(matchup?.tough.hpLost).toBeCloseTo(36.6, 1);
  let calls = 0;
  const provider: DecisionProvider = {
    name: 'stub',
    defaultModel: 'stub',
    async decide<Q extends DecisionQuestions>(request: DecisionRequest<Q>) {
      calls++;
      expect(request.state).toMatchObject({
        creatures: { creature_0: { type: 'Gazer', meleeEstimate: { typical: { hpLost: expect.any(Number) } } } }
      });
      return {
        provider: 'stub',
        model: 'stub',
        latencyMs: 1,
        answers: {
          creature_0: { type: 'choice', choice: 'risky', confidence: 1, probabilities: { risky: 1 } }
        } as DecisionAnswers<Q>
      };
    }
  };
  await judge.judge(provider, perceive(), ['Troll', 'Ettin', 'Zombie']);
  expect([...judge.levels]).toEqual([
    ['Troll', 'beatable'],
    ['Ettin', 'beatable'],
    ['Zombie', 'beatable']
  ]);
  expect(calls).toBe(0);
  expect(perceive().beatableTargets.map((m) => m.name)).toEqual(['a troll']);

  await judge.judge(provider, perceive(), ['Gazer']);
  expect(judge.levels.get('Gazer')).toBe('risky');
  expect(calls).toBe(1);

  world.status.hits = 10;
  await judge.judge(provider, perceive(), ['Troll']);
  expect(judge.levels.get('Troll')).toBe('deadly');
});
