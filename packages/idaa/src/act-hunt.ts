import type { Turn, World } from './act';
import { assessCombatTarget, choosePrey, preyInReach } from './combat';
import { fightPrey } from './hunt-fight';
import { seekHuntingGround } from './hunt-ground';
import type { ActiveIntent } from './intent';
import type { WorldPerception } from './perception';

/** Hunting: picking prey and the ground to find it on, and fighting. */

/**
 * The creature it is already fighting, while in sight: one that struck it and it chose to answer,
 * else its combatant (ServUO keeps it while the creature flees). A fight is finished, not swapped.
 */
export function currentFoe(perception: WorldPerception, focusSerial: number | undefined, combatant: number | null) {
  const serial = focusSerial ?? combatant;
  return serial ? perception.nearbyMobiles.find((m) => m.serial === serial && m.position) : undefined;
}

export async function actHuntMonster(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const { session, logger } = r;
  const { unreachableSerials } = turn;
  const focus = currentFoe(perception, activeIntent.focusSerial, session.world.combatant);
  const pickedTarget = focus
    ? { target: focus, facts: assessCombatTarget(perception, focus, session.world.entities) }
    : perception.self.inGuardedZone !== true
      ? await choosePrey(
          r.provider,
          perception,
          preyInReach(perception, unreachableSerials, session.world.entities),
          r.creatureJudge.levels,
          (m) => logger.agent(m)
        )
      : null;
  const target = pickedTarget?.target;
  if (!target?.position && perception.huntingGrounds.length > 0 && perception.self.position) {
    return seekHuntingGround(r, activeIntent, perception, turn);
  } else if (!target?.position || !perception.self.position || !pickedTarget) {
    logger.agent('[WAY    ] No reachable beatable monsters nearby');
    activeIntent.remainingActions = 0;
  } else {
    return fightPrey(r, activeIntent, perception, turn, target, pickedTarget);
  }
}
