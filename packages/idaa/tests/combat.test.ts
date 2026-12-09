import { describe, expect, test } from 'bun:test';

import type { Entity } from '@gemwright/network';

import type { DecisionAnswers, DecisionProvider, DecisionQuestions } from '../src/ai/types';
import { assessCombatTarget, decideCombatTactic, findRetreatDestination, preyInReach } from '../src/combat';
import { assessCreature, type CreatureThreatLevel, lookupCreature } from '../src/knowledge';
import { dangersIn, type PerceivedMobile } from '../src/perception';
import { makePerception } from './perception-fixture';

function mob(
  serial: number,
  name: string,
  x: number,
  y: number,
  opts: { isThreat?: boolean; distance?: number } = {}
): PerceivedMobile {
  const graphic = opts.isThreat ? 0x000c : 0x0032;
  const type = lookupCreature(name, graphic)?.type;
  return {
    serial,
    serialHex: `0x${serial.toString(16).toUpperCase().padStart(8, '0')}`,
    name,
    graphic: 0x0032,
    position: { x, y, z: 0, direction: 0 },
    distance: opts.distance ?? Math.max(Math.abs(x - 100), Math.abs(y - 100)),
    notoriety: opts.isThreat ? 'enemy' : 'attackable',
    isThreat: opts.isThreat ?? false,
    isBanker: false,
    isHealer: false,
    inspected: true,
    creature: assessCreature(
      name,
      graphic,
      new Map<string, CreatureThreatLevel>(type ? [[type, opts.isThreat ? 'deadly' : 'beatable']] : [])
    )
  };
}

describe('tactical combat assessment, luring, and retreat', () => {
  test('preyInReach gives every reachable candidate with the facts of taking it on, nearest first', () => {
    const groupedA = mob(0x10, 'a skeleton', 105, 100);
    const groupedB = mob(0x11, 'a zombie', 106, 101);
    const nearDeadly = mob(0x12, 'a skeleton', 100, 104);
    const gazer = mob(0x13, 'a gazer', 100, 106, { isThreat: true });
    const isolated = mob(0x14, 'a skeleton', 90, 100);

    const perception = makePerception([groupedA, groupedB, nearDeadly, isolated], [gazer]);
    const entities = new Map<number, Entity>([
      [0x14, { serial: 0x14, kind: 'mobile', graphic: 0x0032, hits: 10, maxHits: 50 }]
    ]);

    const prey = preyInReach(perception, new Set([0x11]), entities);
    expect(prey.map((p) => p.target.serial)).toEqual([0x12, 0x10, 0x14]);
    const lone = prey.find((p) => p.target.serial === 0x14)?.facts;
    expect(lone?.nearbyAlliesCount).toBe(0);
    expect(lone?.targetFleeing).toBe(true); // 10/50 = 20% <= MONSTER_FLEE_HP_PERCENT
    expect(prey.find((p) => p.target.serial === 0x12)?.facts.deadlyNearTarget).toBe(true);
  });

  test('assessCombatTarget flags pack density, deadly proximity, and active attackers (ignoring idle mobs)', () => {
    const skel = mob(0x20, 'a skeleton', 103, 100);
    const ally1 = mob(0x21, 'a zombie', 105, 100);
    const ally2 = mob(0x22, 'a wraith', 104, 102);
    const dragon = mob(0x23, 'a dragon', 106, 100, { isThreat: true });
    const perception = makePerception([skel, ally1, ally2], [dragon], 24);
    // Only skel has war-mode flag (0x40); ally1 and ally2 are idle and should NOT count as active attackers.
    const entities = new Map<number, Entity>([
      [0x20, { serial: 0x20, kind: 'mobile', graphic: 0x0032, flags: 0x40 }],
      [0x21, { serial: 0x21, kind: 'mobile', graphic: 0x0003, flags: 0 }],
      [0x22, { serial: 0x22, kind: 'mobile', graphic: 0x001a, flags: 0 }]
    ]);

    const facts = assessCombatTarget(perception, skel, entities);
    expect(facts.healthPercent).toBe(32);
    expect(facts.activelyAttackingCount).toBe(1);
    expect(facts.nearbyAlliesCount).toBe(3); // ally1, ally2, dragon within 4 tiles of skel
    expect(facts.deadlyNearTarget).toBe(true);
  });

  test('findRetreatDestination picks the direction farthest from nearby hostiles', () => {
    const eastHostile = mob(0x30, 'a skeleton', 103, 100);
    const dest = findRetreatDestination(null, 1, { x: 100, y: 100, z: 0, direction: 0 }, [eastHostile], 14);
    expect(dest.x).toBeLessThan(100);
  });

  test('decideCombatTactic routes tactical reality through the decision provider', async () => {
    let seenQuestions = 0;
    const provider: DecisionProvider = {
      name: 'mock',
      defaultModel: 'mock',
      decide: async <Q extends DecisionQuestions>() => {
        seenQuestions++;
        return {
          provider: 'mock',
          model: 'mock',
          latencyMs: 1,
          answers: {
            tactic: {
              type: 'choice',
              choice: 'lure_single',
              confidence: 0.9,
              probabilities: { lure_single: 0.9 }
            }
          } as unknown as DecisionAnswers<Q>
        };
      }
    };

    const skel = mob(0x40, 'a skeleton', 106, 100);
    const ally = mob(0x41, 'a zombie', 107, 101);
    const facts = assessCombatTarget(makePerception([skel, ally]), skel, new Map());
    const result = await decideCombatTactic(provider, facts);
    expect(seenQuestions).toBe(1);
    expect(result.tactic).toBe('lure_single');
  });

  // Run 2026-12-08: an ogre the judge rated "risky" beat on her while she was a Young player: neither
  // prey nor threat, it was never counted. "Tactical retreat (33% HP, 0 attacking)", and she rested
  // where she stood until it killed her. Who struck her is in the packets.
  test('whoever struck the character counts as attacking it, whatever it was judged', () => {
    const troll = mob(10, 'troll', 101, 100);
    const ogre = { ...mob(11, 'ogre', 100, 101), struckMe: { secondsAgo: 2, damage: 38 } };
    const perception = { ...makePerception([troll], [], 32), nearbyMobiles: [troll, ogre], attackers: [ogre] };
    const facts = assessCombatTarget(perception, troll, new Map<number, Entity>());
    expect(facts.activelyAttackingCount).toBe(2);
    expect(facts.attackers).toEqual([
      { name: 'ogre', distance: 1, healthPercent: null, damageToCharacter: 38, secondsSinceLastBlow: 2 }
    ]);
  });

  // Run 2026-12-08: at 16% she set skeletons aside; the one chasing her was then neither prey nor
  // threat, nor had it struck in ten seconds, and she rested while it walked up and killed her.
  test('what to get away from is every creature in sight that could strike, however it was judged', () => {
    const chaser = mob(12, 'skeleton', 108, 100);
    const sheep = { ...mob(13, 'sheep', 103, 100), notoriety: 'innocent' as const };
    const perception = { ...makePerception([], [], 14), nearbyMobiles: [chaser, sheep] };
    expect(dangersIn(perception).map((m) => m.serial)).toEqual([12]);
  });
});
