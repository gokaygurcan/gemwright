import type { Turn, World } from './act';
import type { ActiveIntent } from './intent';
import { chooseExploreDestination } from './intent';
import type { WorldPerception } from './perception';
import { dangersIn, REACH } from './perception';
import { GATHERED_CLILOCS, isOwnRemains } from './remains';
import { sleepAbortable } from './resident';

/** Going where it is told or wants to, looking about, looting, fleeing and resting. */

export async function actAdminTravel(r: World, activeIntent: ActiveIntent, _perception: WorldPerception, _turn: Turn) {
  const { session, logger, logFailure, emoteAction, travelToward } = r;
  const dest = activeIntent.adminTravel;
  if (!dest) {
    activeIntent.remainingActions = 0;
  } else {
    emoteAction('L2', `traveling to ${dest.name}`);
    const status = await travelToward(activeIntent, dest, dest.name, 8, false);
    if (status === 'arrived') {
      logger.agent(`[CMD    ] Arrived at ${dest.name}`);
      try {
        session.say(`Arrived at ${dest.name}.`);
      } catch (error) {
        logFailure('session.say')(error);
      }
      activeIntent.remainingActions = 0;
    } else if (status === 'blocked') {
      logger.agent(`[CMD    ] Unable to reach ${dest.name}`);
      try {
        session.say(`Cannot reach ${dest.name}.`);
      } catch (error) {
        logFailure('session.say')(error);
      }
      activeIntent.remainingActions = 0;
    }
  }
}

export async function actExplore(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const { session, provider, logger, worldMap, shouldContinue, emoteAction, runTowardGoal } = r;
  const { loopBreaker, loopState } = turn;
  if (!activeIntent.goal) {
    const dest = await chooseExploreDestination(provider, perception, worldMap, loopBreaker, loopState);
    if (!shouldContinue()) return 'stop';
    if (!dest) {
      activeIntent.remainingActions = 0;
      return;
    }
    activeIntent.goal = dest;
    activeIntent.path = [];
    emoteAction('L2', `exploring ${dest.label}`);
  }
  const status = await runTowardGoal(activeIntent, activeIntent.goal);
  if (status === 'arrived') {
    logger.agent(`[WAY    ] Arrived near destination ${activeIntent.goal.label}`);
    activeIntent.goal = undefined;
    activeIntent.remainingActions--;
  } else if (status === 'blocked') {
    if (activeIntent.goal.dir && session.world.position) {
      loopBreaker.recordBlockedDirection(activeIntent.goal.dir, session.world.position);
    }
    activeIntent.goal = undefined;
  }
}

export async function actInspectSurroundings(
  r: World,
  activeIntent: ActiveIntent,
  perception: WorldPerception,
  turn: Turn
) {
  const { session, store, logger, characterId, shardKey, logFailure, markUnreachable, emoteAction, runTowardGoal } = r;
  const { unreachableSerials } = turn;
  const targetMobile = perception.nearbyMobiles.find((m) => !m.inspected && !unreachableSerials.has(m.serial));
  if (!targetMobile) {
    logger.agent('[WAY    ] No reachable uninspected mobiles nearby');
    activeIntent.remainingActions = 0;
  } else if (targetMobile.position && perception.self.position && (targetMobile.distance ?? 0) > REACH) {
    emoteAction('L2', `approaching ${targetMobile.name ?? targetMobile.serialHex}`);
    const status = await runTowardGoal(activeIntent, {
      x: targetMobile.position.x,
      y: targetMobile.position.y,
      label: `toward ${targetMobile.name ?? targetMobile.serialHex}`,
      stopDistance: REACH,
      requireGoal: true
    });
    if (status === 'blocked') {
      markUnreachable(targetMobile.serial);
      activeIntent.path = [];
      activeIntent.stuckCount = 0;
    }
  } else {
    await session.inspect(targetMobile.serial).catch(logFailure('session.inspect'));
    await session.inspectProperties(targetMobile.serial).catch(logFailure('session.inspectProperties'));
    const entity = session.world.entities.get(targetMobile.serial);
    logger.agent(
      `[WAY    ] Inspected ${targetMobile.serialHex} "${entity?.name ?? targetMobile.name ?? '?'}" (${entity?.properties?.length ?? 0} props)`
    );
    store.upsertBelief({
      characterId,
      shardKey,
      kind: 'action_lesson',
      key: `inspect:${targetMobile.serialHex}`,
      value: { name: entity?.name ?? targetMobile.name ?? null, props: entity?.properties?.length ?? 0 },
      confidence: 0.85,
      ttlMs: null
    });
    activeIntent.remainingActions--;
  }
}

export async function actLootCorpse(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const { lootedCorpses, markUnreachable, findBackpackSerial, emoteAction, runTowardGoal, lootCorpseBySerial } = r;
  const { loopBreaker, unreachableSerials } = turn;
  const corpse = perception.nearbyCorpses.find(
    (c) => !lootedCorpses.has(c.serial) && !unreachableSerials.has(c.serial)
  );
  const bpSerial = findBackpackSerial();
  if (!corpse?.position || !perception.self.position || bpSerial === null) {
    activeIntent.remainingActions = 0;
  } else if ((corpse.distance ?? 99) > REACH) {
    emoteAction('L2', `approaching corpse ${corpse.serialHex}`);
    const status = await runTowardGoal(activeIntent, {
      x: corpse.position.x,
      y: corpse.position.y,
      label: `to corpse ${corpse.serialHex}`,
      stopDistance: REACH,
      requireGoal: true,
      allowBuildings: true
    });
    if (status === 'blocked') {
      markUnreachable(corpse.serial);
      activeIntent.path = [];
      activeIntent.stuckCount = 0;
    }
  } else {
    if ((await lootCorpseBySerial(corpse.serial)) > 0) {
      loopBreaker.recordProgress();
    }
    activeIntent.remainingActions = 0;
  }
}

export async function actStaySafe(r: World, activeIntent: ActiveIntent, perception: WorldPerception, _turn: Turn) {
  const { session, logger, signal, emoteAction, retreatAndRecover } = r;
  const threat = perception.threats[0];
  // Fleeing keeps away from every creature that could strike, whatever it was judged.
  const allHostiles = dangersIn(perception);
  const nearestHostile = allHostiles[0];
  const hpRatio =
    perception.self.hits !== null && perception.self.maxHits ? perception.self.hits / perception.self.maxHits : 1;
  if (threat && perception.self.inGuardedZone !== false) {
    emoteAction('L2', `calling guards on ${threat.name ?? threat.serialHex}`);
    session.say('guards');
    logger.agent(`[WAY    ] Called "guards" on ${threat.name ?? threat.serialHex}`);
    activeIntent.remainingActions = 0;
  } else if (nearestHostile?.position && perception.self.position && (threat || hpRatio < 0.5)) {
    emoteAction('L2', `retreating from ${nearestHostile.name ?? nearestHostile.serialHex}`);
    await retreatAndRecover(activeIntent);
    activeIntent.remainingActions = 0;
  } else {
    emoteAction('L2', 'resting to recover');
    logger.agent('[WAY    ] Already in a safe spot; resting to recover health');
    await sleepAbortable(3000, signal, session.signal);
    activeIntent.remainingActions = 0;
  }
}

export async function actObserveAndRest(
  r: World,
  activeIntent: ActiveIntent,
  _perception: WorldPerception,
  _turn: Turn
) {
  const { emoteAction, retreatAndRecover } = r;
  emoteAction('L2', 'resting to recover');
  await retreatAndRecover(activeIntent);
  activeIntent.remainingActions = 0;
}

/**
 * Back to its own remains where it died, and gathering everything back by opening them (ServUO: the
 * owner within 2 tiles takes all at once, body or bones). Remains not there when it arrives are gone.
 */
export async function actRecoverRemains(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const { session, store, logger, characterId, shardKey, characterName, emoteAction, travelToward } = r;
  const remains = perception.ownRemains;
  const forget = () =>
    store.upsertBelief({
      characterId,
      shardKey,
      kind: 'own_corpse',
      key: 'current',
      value: null,
      confidence: 1,
      ttlMs: 0
    });
  activeIntent.remainingActions = 0;
  if (!remains || !perception.self.position) return;
  const here = perception.self.position;
  if (Math.max(Math.abs(here.x - remains.x), Math.abs(here.y - remains.y)) > 1) {
    emoteAction('L2', `going back to its ${remains.form}`);
    const status = await travelToward(activeIntent, remains, `its ${remains.form}`, 1, false, true);
    if (status !== 'arrived') {
      if (status === 'blocked') logger.agent(`[WAY    ] No way back to its ${remains.form}`);
      activeIntent.remainingActions = status === 'blocked' ? 0 : 1;
      return;
    }
  }
  const own = [...session.world.entities.values()].find((e) => isOwnRemains(e, characterName, remains));
  if (!own) {
    logger.agent(`[WAY    ] Its ${remains.form} is gone from where it died`);
    forget();
    return;
  }
  const heard = session.world.heard;
  const gathered = () =>
    session.world.journalSince(heard).some((e) => (GATHERED_CLILOCS as readonly number[]).includes(e.cliloc ?? 0));
  session.use(own.serial);
  const end = Date.now() + 3000;
  while (Date.now() < end && !gathered()) await sleepAbortable(150, r.signal, session.signal);
  if (gathered()) {
    logger.agent(`[WAY    ] Gathered its belongings back from its ${remains.form}`);
    turn.loopBreaker.recordProgress();
    forget();
  } else {
    logger.agent(`[WAY    ] Its ${remains.form} gave nothing back`);
    activeIntent.remainingActions = 1;
  }
}
