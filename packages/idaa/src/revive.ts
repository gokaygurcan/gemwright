import type { Position } from '@gemwright/network';

import { isGhostBody, RESURRECT_GUMP_CLILOC } from './knowledge';
import type { Live } from './live';
import type { Resident } from './resident';
import { sleepAbortable } from './resident';
import type { Strikes } from './strikes';
import type { WorldMap } from './world-map';

/** Death and coming back: whether it is a ghost, the resurrection offer, and stepping out of a healer's way. */
export function revive(r: Resident & Strikes & Live) {
  const { session, logger, signal, logFailure, dynamicWorldItems, shouldContinue } = r;
  const isGhostNow = () => {
    const st = session.world.status;
    const selfEnt = session.world.serial !== null ? session.world.entities.get(session.world.serial) : undefined;
    return (st !== null && st.hits === 0) || isGhostBody(selfEnt?.graphic);
  };

  const findResurrectionGump = () => {
    for (const g of session.world.gumps.values()) {
      if (g.layout.includes(RESURRECT_GUMP_CLILOC)) return g;
    }
    return null;
  };

  const stepOutSpot = (map: WorldMap, from: Position, healerAt: { x: number; y: number }) => {
    let best: { x: number; y: number; steps: number } | null = null;
    for (let r = 3; r <= 4 && !best; r++)
      for (let dx = -r; dx <= r; dx++)
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const spot = { x: healerAt.x + dx, y: healerAt.y + dy };
          const path = map.findPath(session.world.map ?? 1, from, spot, {
            stopDistance: 0,
            maxExpanded: 600,
            dynamicItems: dynamicWorldItems(),
            ghost: true,
            allowBuildings: true
          });
          const end = path[path.length - 1];
          if (!end || end.x !== spot.x || end.y !== spot.y) continue;
          if (!best || path.length < best.steps) best = { ...spot, steps: path.length };
        }
    return best;
  };

  const acceptResurrectionIfOffered = async (waitMs = 0): Promise<boolean> => {
    const end = Date.now() + waitMs;
    while (shouldContinue()) {
      const gump = findResurrectionGump();
      if (gump) {
        try {
          session.replyGump(gump.serial, gump.id, 1, []);
          logger.agent('[WAY    ] Accepted resurrection offer');
          await sleepAbortable(1500, signal, session.signal);
          await session.refreshStatus().catch(logFailure('session.refreshStatus'));
          return true;
        } catch (error) {
          logFailure('session.replyGump')(error);
          return false;
        }
      }
      if (Date.now() >= end) break;
      await sleepAbortable(200, signal, session.signal);
    }
    return false;
  };

  return { isGhostNow, findResurrectionGump, stepOutSpot, acceptResurrectionIfOffered };
}

export type Revive = ReturnType<typeof revive>;
