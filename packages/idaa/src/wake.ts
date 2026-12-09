import type { World } from './act';
import { sleepAbortable } from './resident';
import { findOwnedDeathRobes, shedDeathRobes } from './wardrobe';

/**
 * Coming into the world: a death robe worn at login goes first, then the pack is opened, status and
 * skills are asked for. Returns how it opens its pack again later; what it wears is its own choice.
 */
export async function wakeUp(r: World) {
  const { session, logger, signal, observeMs, isGhostNow, shouldContinue, findBackpackSerial, logFailure } = r;

  // Hardcore rule: if alive and wearing a death robe on login, drop it onto the floor BEFORE opening pack or moving.
  if (!isGhostNow() && findOwnedDeathRobes(session).length > 0) {
    await shedDeathRobes(session, shouldContinue, logger, signal);
  }

  const backpackSerial = findBackpackSerial();
  if (!isGhostNow() && backpackSerial !== null) {
    try {
      session.use(backpackSerial);
    } catch (error) {
      logFailure('session.use')(error);
    }
  }

  const queryBudget = observeMs !== undefined ? Math.min(250, observeMs) : 500;
  await Promise.allSettled([
    Promise.race([session.refreshStatus(), sleepAbortable(queryBudget, signal, session.signal)]),
    Promise.race([session.refreshSkills(), sleepAbortable(queryBudget, signal, session.signal)])
  ]);

  const openBackpack = async (openPack = true) => {
    // Just resurrected, its body is told a moment after: its pack is opened once it lives.
    if (!(await untilAlive(isGhostNow))) return;
    if (openPack) {
      const bp = findBackpackSerial();
      if (bp !== null) {
        try {
          session.use(bp);
          await sleepAbortable(300, signal, session.signal);
        } catch (error) {
          logFailure('session.use')(error);
        }
      }
    }
    if (findOwnedDeathRobes(session).length > 0) {
      await shedDeathRobes(session, shouldContinue, logger, signal);
    }
  };

  await openBackpack(false);
  return openBackpack;
}

/** Whether it lives again within the wait: the shard tells its living body a moment after a resurrection. */
export async function untilAlive(isGhost: () => boolean, waitMs = 3000) {
  const end = Date.now() + waitMs;
  while (isGhost() && Date.now() < end) await Bun.sleep(100);
  return !isGhost();
}
