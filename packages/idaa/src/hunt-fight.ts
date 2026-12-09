import type { Turn, World } from './act';
import { noul } from './ai/types';
import { assessCombatTarget, decideCombatTactic, findRetreatDestination, type TacticalFacts } from './combat';
import type { ActiveIntent } from './intent';
import type { WorldPerception } from './perception';
import { chebyshevDistance, type PerceivedMobile, REACH } from './perception';
import { sleepAbortable } from './resident';

/** Prey in sight: the model picks how to take it on, and the character does it. */
/** Who struck the character other than its target, not yet weighed in this fight; null when none. */
export function strayAttacker(
  strike: { attacker: number | null } | null,
  target: number,
  asked: ReadonlySet<number>
): number | null {
  const by = strike?.attacker ?? null;
  return by !== null && by !== target && !asked.has(by) ? by : null;
}

/** The last blow traded between the character and its target: dealt to it, or taken from it. */
export function lastBlowBetween(
  damage: ReadonlyMap<number, { at: number }>,
  struckBy: ReadonlyMap<number, { at: number }>,
  target: number
): number {
  return Math.max(damage.get(target)?.at ?? 0, struckBy.get(target)?.at ?? 0);
}

export async function fightPrey(
  r: World,
  activeIntent: ActiveIntent,
  perception: WorldPerception,
  turn: Turn,
  target: PerceivedMobile,
  pickedTarget: { target: PerceivedMobile; facts: TacticalFacts }
) {
  const {
    session,
    provider,
    logger,
    signal,
    worldMap,
    lootedCorpses,
    logFailure,
    markUnreachable,
    recordHuntingGroundOutcome,
    dynamicWorldItems,
    shouldContinue,
    noticeStrike,
    avoidCreature,
    emoteAction,
    currentPerception,
    runTowardGoal,
    lootCorpseBySerial,
    retreatAndRecover
  } = r;
  const { loopBreaker } = turn;
  // Taken on only from a known spot, at prey whose spot is known.
  if (!perception.self.position || !target.position) return;
  const tacticPick = await decideCombatTactic(provider, pickedTarget.facts);
  if (!shouldContinue()) return 'stop';
  const tactic = tacticPick.tactic;
  const label = pickedTarget.facts.targetName;

  if (tactic === 'retreat_and_recover') {
    logger.agent(
      `[WAY    ] Tactical retreat (${pickedTarget.facts.healthPercent}% HP, ${pickedTarget.facts.activelyAttackingCount} attacking)`
    );
    emoteAction('L2', 'retreating to recover');
    await retreatAndRecover(activeIntent);
  } else if (tactic === 'avoid_and_relocate') {
    logger.agent(`[WAY    ] Avoiding lethal pack near ${label}`);
    emoteAction('L2', `avoiding lethal pack near ${label}`);
    markUnreachable(target.serial);
    activeIntent.path = [];
    activeIntent.stuckCount = 0;
    const hostiles = [...perception.threats, ...perception.beatableTargets];
    const away = findRetreatDestination(
      worldMap,
      session.world.map ?? 1,
      perception.self.position,
      hostiles,
      14,
      dynamicWorldItems()
    );
    await runTowardGoal(activeIntent, {
      x: away.x,
      y: away.y,
      label: 'backing off from lethal pack',
      stopDistance: 2
    });
  } else if (tactic === 'lure_single') {
    logger.agent(`[WAY    ] Luring ${label} away from ${pickedTarget.facts.nearbyAlliesCount} nearby allies`);
    emoteAction('L2', `luring ${label} away from pack`);
    if (pickedTarget.facts.targetDistance > 8) {
      const approach = await runTowardGoal(activeIntent, {
        x: target.position.x,
        y: target.position.y,
        z: target.position.z,
        label: `to lure edge of ${label}`,
        stopDistance: 7,
        requireGoal: true,
        allowBuildings: true,
        requireLineOfSight: true
      });
      if (approach === 'blocked') {
        markUnreachable(target.serial);
        activeIntent.path = [];
        activeIntent.stuckCount = 0;
        return;
      }
    }
    try {
      session.setWarMode(true);
      await session.attack(target.serial);
    } catch (error) {
      logFailure('session.setWarMode')(error);
    }
    const hereNow = session.world.position;
    if (hereNow) {
      const hostiles = [...perception.threats, ...perception.beatableTargets];
      const pullBack = findRetreatDestination(
        worldMap,
        session.world.map ?? 1,
        hereNow,
        hostiles,
        9,
        dynamicWorldItems()
      );
      activeIntent.path = [];
      await runTowardGoal(activeIntent, {
        x: pullBack.x,
        y: pullBack.y,
        label: `pulling ${label} into open ground`,
        stopDistance: 2
      });
      await sleepAbortable(1200, signal, session.signal);
    }
  } else if (
    (target.distance ?? 99) > 1 ||
    (worldMap &&
      !worldMap.hasLineOfSight(session.world.map ?? 1, perception.self.position, target.position, dynamicWorldItems()))
  ) {
    emoteAction('L2', `approaching ${label}`);
    const status = await runTowardGoal(activeIntent, {
      x: target.position.x,
      y: target.position.y,
      z: target.position.z,
      label: `to hunt ${label}`,
      stopDistance: 1,
      requireGoal: true,
      allowBuildings: true,
      requireLineOfSight: true
    });
    if (status === 'blocked') {
      markUnreachable(target.serial);
      activeIntent.path = [];
      activeIntent.stuckCount = 0;
    }
  } else {
    logger.agent(`[WAY    ] Engaging ${label} (${target.serialHex}, ~${target.creature?.gold ?? 0}g loot)`);
    emoteAction('L2', `fighting ${label}`);
    // Fallen or gone between choosing it and striking: nothing left to fight.
    if (session.world.entities.get(target.serial)?.kind !== 'mobile') {
      logger.agent(`[WAY    ] ${label} is already gone`);
      return;
    }
    session.setWarMode(true);
    try {
      await session.attack(target.serial);
    } catch (error) {
      logFailure('session.attack')(error);
    }
    // A fight lasts while blows are traded; only 15 seconds with no blow either way end it.
    let fightDeadline = Date.now() + 15_000;
    const blowsSeen = () => lastBlowBetween(session.world.damage, r.struckBy, target.serial);
    let lastBlow = blowsSeen();
    // Others that struck it during this fight, already weighed against its foe.
    const weighed = new Set<number>();
    const startFacts = pickedTarget.facts;
    let fightSituation = `${startFacts.activelyAttackingCount}|${startFacts.deadlyNearTarget}|${startFacts.targetFleeing}|${startFacts.nearbyAlliesCount}`;
    while (shouldContinue()) {
      const blow = blowsSeen();
      if (blow > lastBlow) {
        lastBlow = blow;
        fightDeadline = Date.now() + 15_000;
      }
      if (Date.now() >= fightDeadline) {
        logger.agent(`[WAY    ] Gave up on ${label}: no blow traded for 15 seconds`);
        break;
      }
      const liveTarget = session.world.entities.get(target.serial);
      if (!liveTarget) {
        logger.agent(`[WAY    ] Defeated ${label} (${target.serialHex})`);
        loopBreaker.recordProgress();
        const nearGround = perception.huntingGrounds.find((g) => g.distance <= 60);
        if (nearGround) recordHuntingGroundOutcome(nearGround.name, 'kill');
        try {
          session.setWarMode(false);
        } catch (error) {
          logFailure('session.setWarMode')(error);
        }
        // Wait briefly for the defeated corpse to spawn and loot it if safe before completing the hunt.
        await sleepAbortable(500, signal, session.signal);
        const afterKill = currentPerception();
        const nearbyCorpse = afterKill.nearbyCorpses.find(
          (c) => !lootedCorpses.has(c.serial) && (c.distance ?? 99) <= 4
        );
        // Nothing beside it, and nothing still striking it.
        const safeToLoot =
          afterKill.threats.every((t) => (t.distance ?? 99) > 4) &&
          afterKill.beatableTargets.every((b) => (b.distance ?? 99) > 3) &&
          afterKill.attackers.length === 0;
        if (nearbyCorpse?.position && safeToLoot) {
          if ((nearbyCorpse.distance ?? 99) > REACH) {
            await runTowardGoal(activeIntent, {
              x: nearbyCorpse.position.x,
              y: nearbyCorpse.position.y,
              label: `to corpse ${nearbyCorpse.serialHex}`,
              stopDistance: REACH,
              requireGoal: true,
              allowBuildings: true
            });
          }
          if ((await lootCorpseBySerial(nearbyCorpse.serial)) > 0) {
            loopBreaker.recordProgress();
          }
        }
        activeIntent.remainingActions = 0;
        break;
      }
      const strike = noticeStrike();
      r.unansweredStrike = null;
      const livePerception = currentPerception();
      const liveFacts = assessCombatTarget(livePerception, target, session.world.entities);
      // Struck by another than its foe: keep at its foe, or turn on the one striking it. Getting away
      // is the tactic asked below, as the fight's shape changes.
      const strayBy = strayAttacker(strike, target.serial, weighed);
      const stray = strayBy === null ? undefined : livePerception.nearbyMobiles.find((m) => m.serial === strayBy);
      if (strayBy !== null) weighed.add(strayBy);
      if (stray?.position) {
        const strayFacts = assessCombatTarget(livePerception, stray, session.world.entities);
        const strayName = stray.name ?? 'the attacker';
        const answer = await provider.decide({
          state: {
            layer: 'judgement',
            character: { health: `${liveFacts.healthPercent}%` },
            fightingNow: {
              name: label,
              healthPercent: liveFacts.targetHealthPercent,
              distance: liveFacts.targetDistance
            },
            struckBy: {
              name: strayName,
              healthPercent: strayFacts.targetHealthPercent,
              distance: strayFacts.targetDistance,
              threat: stray.creature?.threatLevel ?? 'unjudged'
            }
          },
          questions: {
            turn: noul(`Should the character turn on ${strayName}, which just struck it, and leave ${label} for now?`, {
              true: `Yes: fight ${strayName} now`,
              false: `No: finish ${label} first`
            })
          }
        });
        if (!shouldContinue()) break;
        if (answer.answers.turn.noul >= 0.5) {
          logger.agent(`[WAY    ] Turning on ${strayName} (${stray.serialHex}), leaving ${label}`);
          activeIntent.focusSerial = stray.serial;
          if (!session.world.warMode) session.setWarMode(true);
          await session.attack(stray.serial).catch(logFailure('session.attack'));
          return;
        }
        logger.agent(`[WAY    ] Keeps at ${label}, struck by ${strayName}`);
      }
      // Reflex: too slow to ask when this close to dying.
      if (liveFacts.healthPercent <= 20) {
        logger.agent(`[WAY    ] Disengaging from ${label} (${liveFacts.healthPercent}% HP)`);
        avoidCreature(target.creature?.type, `fled at ${liveFacts.healthPercent}% HP`);
        break;
      }
      // The fight changed shape (more attackers, a deadly creature, a fleeing target among allies): reconsider.
      const situation = `${liveFacts.activelyAttackingCount}|${liveFacts.deadlyNearTarget}|${liveFacts.targetFleeing}|${liveFacts.nearbyAlliesCount}`;
      if (situation !== fightSituation) {
        fightSituation = situation;
        const again = await decideCombatTactic(provider, liveFacts);
        if (!shouldContinue()) break;
        if (again.tactic !== 'engage') {
          logger.agent(
            `[WAY    ] Disengaging from ${label} (${again.tactic}: ${liveFacts.healthPercent}% HP, attacking=${liveFacts.activelyAttackingCount}, allies=${liveFacts.nearbyAlliesCount})`
          );
          // What it decided is what it does, not only an end to the fight.
          if (again.tactic !== 'lure_single') {
            avoidCreature(target.creature?.type, `left a fight at ${liveFacts.healthPercent}% HP`);
          }
          if (again.tactic === 'retreat_and_recover') {
            await retreatAndRecover(activeIntent);
            activeIntent.remainingActions = 0;
          } else if (again.tactic === 'avoid_and_relocate') {
            markUnreachable(target.serial);
          }
          break;
        }
      }
      const here = session.world.position;
      // Its combatant lost (war mode toggled, a stray target): it strikes at its foe again.
      if (session.world.combatant !== target.serial) {
        if (!session.world.warMode) session.setWarMode(true);
        await session.attack(target.serial).catch(logFailure('session.attack'));
      }
      if (here && liveTarget.position) {
        const distNow = chebyshevDistance(here, liveTarget.position);
        const losNow =
          !worldMap || worldMap.hasLineOfSight(session.world.map ?? 1, here, liveTarget.position, dynamicWorldItems());
        if (!losNow || distNow > 1) {
          break;
        }
      }
      await sleepAbortable(500, signal, session.signal);
    }
    try {
      session.setWarMode(false);
    } catch (error) {
      logFailure('session.setWarMode')(error);
    }
  }
}
