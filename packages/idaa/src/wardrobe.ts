import { isDeathRobe } from '@gemwright/common/game/items';
import { CommandRejected, type Entity, Layer, type PlayerSession } from '@gemwright/network';

import { isGhostBody } from './knowledge';
import type { IdaaLogger } from './logger';

// ServUO Mobile.ActionDelay (500ms) + margin; cliloc 500119 = "You must wait to perform another action."
export const ACTION_DELAY_MS = 750;
const MUST_WAIT_CLILOC = 500119;

function formatSerial(serial: number): string {
  return `0x${serial.toString(16).toUpperCase().padStart(8, '0')}`;
}

async function sleepAbortable(ms: number, ...signals: (AbortSignal | undefined)[]): Promise<void> {
  const active = signals.filter((s): s is AbortSignal => s !== undefined);
  if (active.some((s) => s.aborted)) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve();
    };
    const cleanup = () => {
      for (const s of active) s.removeEventListener('abort', onAbort);
    };
    for (const s of active) s.addEventListener('abort', onAbort, { once: true });
  });
}

function isDead(session: PlayerSession): boolean {
  const st = session.world.status;
  const selfEnt = session.world.serial !== null ? session.world.entities.get(session.world.serial) : undefined;
  return (st !== null && st.hits === 0) || isGhostBody(selfEnt?.graphic);
}

/**
 * Returns every DeathRobe currently worn, carried in the backpack, or visible in an open bank box.
 */
export function findOwnedDeathRobes(session: PlayerSession): Entity[] {
  const selfSerial = session.world.serial;
  if (selfSerial === null) return [];
  const worn = session.world.childrenOf(selfSerial);
  const backpack = worn.find((e) => e.layer === Layer.Backpack);
  const bank = worn.find((e) => e.layer === Layer.Bank);
  const packItems = backpack ? session.world.childrenOf(backpack.serial) : [];
  const bankItems = bank ? session.world.childrenOf(bank.serial) : [];
  return [...worn, ...packItems, ...bankItems].filter((item) => item.kind === 'item' && isDeathRobe(item));
}

/**
 * Hardcore rule: immediately upon being alive (especially right after resurrection), every death robe
 * worn or carried is removed and dropped onto the first available floor tile around the character
 * before any step or other action is taken. Returns true when zero death robes remain.
 */
export async function shedDeathRobes(
  session: PlayerSession,
  shouldContinue: () => boolean,
  logger: IdaaLogger,
  signal?: AbortSignal
): Promise<boolean> {
  if (isDead(session)) return false;
  let robes = findOwnedDeathRobes(session);
  if (robes.length === 0) return true;

  let tries = 0;
  while (robes.length > 0 && shouldContinue() && !isDead(session)) {
    const robe = robes[0];
    if (!robe) break;
    tries++;
    logger.agent(`[WARDROBE] Dropping death robe ${formatSerial(robe.serial)} onto floor (try ${tries})`);
    const heardBefore = session.world.heard;
    await sleepAbortable(ACTION_DELAY_MS, signal, session.signal);
    if (!shouldContinue() || isDead(session)) break;

    // Resync server position (0x22 -> 0x20) so the floor drop uses the shard's exact (x, y, z).
    const synced = await session.resyncPosition().catch((error: unknown) => {
      logger.error(`session.resyncPosition failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    });
    if (!synced) {
      robes = findOwnedDeathRobes(session);
      continue;
    }

    try {
      await session.dropAtFeet(robe.serial);
      logger.agent(`[WARDROBE] Dropped death robe ${formatSerial(robe.serial)} onto floor`);
    } catch (error) {
      if (!(error instanceof CommandRejected) && !(error instanceof Error && /lift/i.test(error.message))) {
        throw error;
      }
      logger.agent(
        `[WARDROBE] Death robe drop retry needed: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const sawWait = session.world.journalSince(heardBefore).some((e) => e.cliloc === MUST_WAIT_CLILOC);
    if (sawWait) {
      await sleepAbortable(ACTION_DELAY_MS, signal, session.signal);
    }
    robes = findOwnedDeathRobes(session);
  }

  return findOwnedDeathRobes(session).length === 0;
}
