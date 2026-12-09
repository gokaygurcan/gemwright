import type { Entity, Position } from '@gemwright/network';

import { choice, type DecisionProvider, noul } from './ai/types';
import { chebyshevDistance, DIRECTION_DELTAS, type PerceivedMobile, type WorldPerception } from './perception';
import type { WorldMap } from './world-map';

export type CombatTactic = 'engage' | 'lure_single' | 'retreat_and_recover' | 'avoid_and_relocate';

// ServUO BaseAI flees when Hits <= HitsMax * 0.20 (20%).
export const MONSTER_FLEE_HP_PERCENT = 20;
const MOBILE_FLAG_WAR_MODE = 0x40;

export interface TacticalFacts {
  healthPercent: number;
  staminaPercent: number;
  activelyAttackingCount: number;
  targetSerial: number;
  targetName: string;
  targetDistance: number;
  targetHealthPercent: number | null;
  targetFleeing: boolean;
  nearbyAlliesCount: number;
  deadlyNearTarget: boolean;
  /** Who has been striking the character lately, from the damage it took, the target or not. */
  attackers: {
    name: string;
    distance: number | null;
    healthPercent: number | null;
    damageToCharacter: number;
    secondsSinceLastBlow: number;
  }[];
}

/**
 * Assesses the live tactical situation around `target` using observed entity positions,
 * pack density, deadly threats, and ServUO's 20% HP monster flee threshold.
 */
export function assessCombatTarget(
  perception: WorldPerception,
  target: PerceivedMobile,
  entities: ReadonlyMap<number, Entity>
): TacticalFacts {
  const selfPos = perception.self.position;
  const hits = perception.self.hits ?? 0;
  const maxHits = perception.self.maxHits ?? 1;
  const stam = perception.self.stamina ?? 0;
  const maxStam = perception.self.maxStamina ?? 1;
  const healthPercent = maxHits > 0 ? Math.round((hits / maxHits) * 100) : 100;
  const staminaPercent = maxStam > 0 ? Math.round((stam / maxStam) * 100) : 100;

  const allHostiles: PerceivedMobile[] = [...perception.beatableTargets];
  for (const m of [...perception.threats, ...perception.attackers])
    if (!allHostiles.some((h) => h.serial === m.serial)) allHostiles.push(m);
  const healthOf = (serial: number) => {
    const e = entities.get(serial);
    return e?.hits !== undefined && e.maxHits ? Math.round((e.hits / e.maxHits) * 100) : null;
  };

  // Count only hostiles actively attacking the character (war mode flag within 4 tiles, or adjacent melee <= 1),
  // NOT idle monsters wandering around on screen.
  const activelyAttackingCount = selfPos
    ? allHostiles.filter((m) => {
        if (!m.position) return false;
        // It struck the character: attacking it, whatever else it looks like.
        if (m.struckMe) return true;
        const d = chebyshevDistance(selfPos, m.position);
        if (d <= 1) return true;
        if (d > 4) return false;
        const ent = entities.get(m.serial);
        return Boolean((ent?.flags ?? 0) & MOBILE_FLAG_WAR_MODE);
      }).length
    : 0;

  const targetPos = target.position;
  const nearbyAlliesCount = targetPos
    ? allHostiles.filter(
        (m) => m.serial !== target.serial && m.position && chebyshevDistance(targetPos, m.position) <= 4
      ).length
    : 0;

  const deadlyNearTarget = targetPos
    ? perception.threats.some(
        (t) => t.serial !== target.serial && t.position && chebyshevDistance(targetPos, t.position) <= 4
      )
    : false;

  const targetHealthPercent = healthOf(target.serial);

  return {
    healthPercent,
    staminaPercent,
    activelyAttackingCount,
    targetSerial: target.serial,
    targetName: target.name ?? target.creature?.type ?? target.serialHex,
    targetDistance: target.distance ?? 99,
    targetHealthPercent,
    targetFleeing: targetHealthPercent !== null && targetHealthPercent <= MONSTER_FLEE_HP_PERCENT,
    nearbyAlliesCount,
    deadlyNearTarget,
    attackers: perception.attackers.map((m) => ({
      name: m.name ?? m.creature?.type ?? m.serialHex,
      distance: m.distance,
      healthPercent: healthOf(m.serial),
      damageToCharacter: m.struckMe?.damage ?? 0,
      secondsSinceLastBlow: m.struckMe?.secondsAgo ?? 0
    }))
  };
}

/** The beatable creatures in reach, each with the facts of taking it on. */
export function preyInReach(
  perception: WorldPerception,
  unreachableSerials: ReadonlySet<number>,
  entities: ReadonlyMap<number, Entity>
): { target: PerceivedMobile; facts: TacticalFacts }[] {
  return perception.beatableTargets
    .filter((m) => m.position && !unreachableSerials.has(m.serial))
    .map((target) => ({ target, facts: assessCombatTarget(perception, target, entities) }))
    .sort((a, b) => a.facts.targetDistance - b.facts.targetDistance);
}

const LEVEL_MEANS: Record<string, string> = {
  harmless: 'no danger to the character',
  beatable: 'the character should beat it',
  risky: 'it may well beat the character',
  deadly: 'it would likely kill the character'
};

/** A creature in reach, as the model weighs it: each fact said with what it means for the fight. */
function preyFacts(
  perception: WorldPerception,
  p: { target: PerceivedMobile; facts: TacticalFacts },
  levels: ReadonlyMap<string, string>
): string[] {
  const level = p.target.creature ? levels.get(p.target.creature.type) : undefined;
  const at = p.target.position;
  const deadly = at
    ? perception.threats.find(
        (t) => t.serial !== p.target.serial && t.position && chebyshevDistance(at, t.position) <= 4
      )
    : undefined;
  const allies = p.facts.nearbyAlliesCount;
  return [
    level ? `judged ${level}${LEVEL_MEANS[level] ? `: ${LEVEL_MEANS[level]}` : ''}` : null,
    `${p.facts.targetDistance} tiles away`,
    p.facts.targetHealthPercent !== null && p.facts.targetHealthPercent < 100
      ? `at ${p.facts.targetHealthPercent}% health`
      : null,
    allies
      ? `${allies} other monster(s) beside it: they join the fight, several at once`
      : 'alone: a fight with it alone',
    deadly
      ? `${deadly.name ?? 'a creature'} stands beside it, a creature judged deadly to this character: fighting there likely gets the character killed`
      : null,
    p.target.creature?.gold ? `carries ~${p.target.creature.gold} gold` : null
  ].filter((f): f is string => f !== null);
}

/**
 * Which of the creatures in reach to go for. The nearest of each group meet two at a time, each
 * pair asked both ways round so the weak model's lean toward whichever it is asked about cancels out.
 */
export async function choosePrey(
  provider: DecisionProvider,
  perception: WorldPerception,
  prey: readonly { target: PerceivedMobile; facts: TacticalFacts }[],
  levels: ReadonlyMap<string, string>,
  log: (message: string) => void = () => {}
): Promise<{ target: PerceivedMobile; facts: TacticalFacts } | null> {
  // Creatures standing together are one choice: whichever of them it goes for, the rest join in.
  const pool: (typeof prey)[number][] = [];
  for (const p of prey) {
    const at = p.target.position;
    const grouped = at && pool.some((q) => q.target.position && chebyshevDistance(at, q.target.position) <= 4);
    if (!grouped) pool.push(p);
    if (pool.length === 3) break;
  }
  let best = pool[0];
  if (!best) return null;
  const { hits, maxHits, stamina, maxStamina } = perception.self;
  const character = {
    trade: perception.self.trade ?? 'adventurer',
    health: hits !== null && maxHits ? `${hits}/${maxHits} (${Math.round((hits / maxHits) * 100)}%)` : null,
    stamina: stamina !== null && maxStamina ? `${stamina}/${maxStamina}` : null
  };
  const label = (p: { facts: TacticalFacts }, other: { facts: TacticalFacts }) =>
    p.facts.targetName === other.facts.targetName
      ? `${p.facts.targetName} ${p.facts.targetDistance} tiles away`
      : p.facts.targetName;
  for (const next of pool.slice(1)) {
    const ask = async (x: typeof next, y: typeof next) => {
      const [nx, ny] = [label(x, y), label(y, x)];
      const answer = await provider.decide({
        state: {
          layer: 'judgement',
          character,
          [nx]: preyFacts(perception, x, levels),
          [ny]: preyFacts(perception, y, levels)
        },
        questions: {
          first: noul(`Should the character go for the ${nx} rather than the ${ny}?`, {
            true: `Yes: the ${nx} is the better one to take on now`,
            false: `No: the ${ny} is the better one to take on now`
          })
        }
      });
      return answer.answers.first.noul;
    };
    const forward = await ask(next, best);
    const backward = await ask(best, next);
    const p = (forward + 1 - backward) / 2;
    log(`[WAY    ] Prey: ${label(next, best)} over ${label(best, next)} ${Math.round(p * 100)}%`);
    if (p > 0.5) best = next;
  }
  if (pool.length > 1) log(`[WAY    ] Prey chosen: ${best.facts.targetName}, ${best.facts.targetDistance} tiles away`);
  return best;
}

/**
 * Layer 2 tactical combat decision routed through the AI decision provider, from the facts of the
 * fight alone: the options carry no verdicts of their own.
 */
export async function decideCombatTactic(
  provider: DecisionProvider,
  facts: TacticalFacts
): Promise<{ tactic: CombatTactic; provider: string; model: string }> {
  const result = await provider.decide({
    state: {
      layer: 'way',
      intent: 'hunt_monster',
      healthPercent: facts.healthPercent,
      staminaPercent: facts.staminaPercent,
      activelyAttackingCount: facts.activelyAttackingCount,
      targetName: facts.targetName,
      targetDistance: facts.targetDistance,
      targetHealthPercent: facts.targetHealthPercent,
      targetFleeing: facts.targetFleeing,
      nearbyAlliesCount: facts.nearbyAlliesCount,
      deadlyNearTarget: facts.deadlyNearTarget,
      attackingTheCharacter: facts.attackers
    },
    questions: {
      tactic: choice(`What should the character do about ${facts.targetName} right now?`, {
        engage: `Fight ${facts.targetName} in melee now`,
        lure_single: `Draw only ${facts.targetName} away from the creatures around it and fight it alone`,
        retreat_and_recover: 'Back off to a safe distance, recover health, then come back',
        avoid_and_relocate: `Leave ${facts.targetName} and the creatures around it and hunt somewhere else`
      })
    }
  });

  return {
    tactic: result.answers.tactic.choice as CombatTactic,
    provider: result.provider,
    model: result.model
  };
}

/**
 * Finds a passable retreat point `distance` tiles away from all nearby hostiles.
 */
export function findRetreatDestination(
  worldMap: WorldMap | null,
  facetId: number,
  selfPos: Position,
  hostiles: readonly PerceivedMobile[],
  distance = 14,
  dynamicItems?: readonly Entity[]
): { x: number; y: number } {
  const hostilePositions = hostiles.map((h) => h.position).filter((p): p is Position => p !== null);
  const scorePoint = (x: number, y: number): number => {
    if (hostilePositions.length === 0) return 0;
    let minDist = Infinity;
    for (const hp of hostilePositions) {
      const d = Math.hypot(x - hp.x, y - hp.y);
      if (d < minDist) minDist = d;
    }
    return minDist;
  };

  const candidates = DIRECTION_DELTAS.map(([dx, dy]) => {
    const x = selfPos.x + dx * distance;
    const y = selfPos.y + dy * distance;
    return { x, y, score: scorePoint(x, y) };
  }).sort((a, b) => b.score - a.score);

  if (worldMap) {
    for (const c of candidates) {
      const path = worldMap.findPath(facetId, selfPos, c, {
        stopDistance: 2,
        maxExpanded: 1200,
        dynamicItems
      });
      const end = path[path.length - 1];
      if (end && chebyshevDistance(selfPos, { ...end, direction: 0 }) >= Math.min(6, distance - 2)) {
        return { x: end.x, y: end.y };
      }
    }
  }

  const best = candidates[0];
  return best ? { x: best.x, y: best.y } : { x: selfPos.x, y: selfPos.y - distance };
}
