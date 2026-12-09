import type { Position } from '@gemwright/network';

import type { ActiveIntent } from './intent';
import type { Live } from './live';
import { overloaded, stepStamina } from './load';
import { etherealIn, mountEthereal, riding } from './mount';
import { formatSerial } from './observe';
import {
  BELIEF_TTL_MS,
  blockedStepKey,
  cellKey,
  chebyshevDistance,
  DIRECTION_DELTAS,
  DIRECTION_NAMES,
  directionToward
} from './perception';
import type { Resident } from './resident';
import { sleepAbortable } from './resident';
import type { Revive } from './revive';
import type { Strikes } from './strikes';
import { activateMoongate, takeTeleporter } from './transport';
import { aimAt, teleporterKey } from './way';

/** Getting places: each step and what it teaches, a run along a path, and travel by way, gate and teleporter. */
export function moving(r: Resident & Strikes & Live & Revive) {
  const {
    session,
    store,
    logger,
    characterId,
    shardKey,
    signal,
    worldMap,
    teleporters,
    way,
    closedGates,
    logFailure,
    currentUnreachableSet,
    dynamicWorldItems,
    shouldContinue,
    noticeStrike,
    requestMissingNames,
    emoteAction,
    currentPerception,
    isGhostNow,
    findResurrectionGump
  } = r;
  const stepAndLearn = async (
    direction: number,
    expectedZ: number | undefined,
    running: boolean
  ): Promise<'moved' | 'turned' | 'blocked'> => {
    // Overloaded, every step costs stamina and running costs twice as much; at none the server
    // refuses the step, so the character walks, and catches its breath before a step it cannot pay.
    if (overloaded(session.world.status)) {
      running = false;
      const cost = stepStamina(session.world.status, false);
      const restUntil = Date.now() + 60_000;
      if ((session.world.status?.stamina ?? 0) <= cost) {
        logger.agent(
          `[WAY    ] Too heavy to keep going; resting for stamina (${session.world.status?.stamina}/${session.world.status?.maxStamina})`
        );
        const enough = Math.max(cost + 1, Math.floor((session.world.status?.maxStamina ?? 0) / 2));
        while ((session.world.status?.stamina ?? 0) < enough && Date.now() < restUntil && shouldContinue())
          await sleepAbortable(1000, signal, session.signal);
      }
    }
    const before = session.world.position ? { ...session.world.position } : null;
    const dirName = DIRECTION_NAMES[direction & 7] ?? '?';

    // Living characters open closed doors (target or diagonal corner); ghosts walk straight through them.
    if (worldMap && before && session.world.map !== null && !isGhostNow()) {
      const delta = DIRECTION_DELTAS[direction & 7];
      if (delta) {
        const dyn = dynamicWorldItems();
        const tilesToCheck: [number, number][] = [[before.x + delta[0], before.y + delta[1]]];
        if (delta[0] !== 0 && delta[1] !== 0) {
          tilesToCheck.push([before.x + delta[0], before.y], [before.x, before.y + delta[1]]);
        }
        let opened = false;
        for (const [tx, ty] of tilesToCheck) {
          const check = worldMap.stepTarget(session.world.map, before.z, tx, ty, dyn);
          if (!check.passable && check.door) {
            try {
              session.use(check.door.serial);
              logger.agent(`[WAY    ] Opening door ${formatSerial(check.door.serial)}`);
              opened = true;
            } catch (error) {
              logFailure('session.use')(error);
            }
          }
        }
        if (opened) {
          await sleepAbortable(300, signal, session.signal);
        }
      }
    }

    const ok = await session.walk(direction & 7, expectedZ, running);
    const after = session.world.position;
    if (ok && after) {
      if (before !== null && before.x === after.x && before.y === after.y) {
        return 'turned';
      }
      logger.agent(`[WAY    ] ${running ? 'Ran' : 'Walked'} ${dirName} -> (${after.x},${after.y},${after.z})`);
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'explored_cell',
        key: cellKey(session.world.map, after),
        value: { x: after.x, y: after.y, z: after.z },
        confidence: 0.85,
        ttlMs: null
      });
      requestMissingNames();
      return 'moved';
    }
    // Overloaded, the server refuses every step: the way is not blocked, the character is.
    if (before && !overloaded(session.world.status)) {
      logger.agent(`[WAY    ] Step ${dirName} blocked at (${before.x},${before.y},${before.z})`);
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'blocked_step',
        key: blockedStepKey(session.world.map, before, direction),
        value: { from: before, direction: dirName },
        confidence: 0.8,
        ttlMs: BELIEF_TTL_MS.blocked_step
      });
    }
    return 'blocked';
  };

  /** One step off a teleporter's tile, onto ground that is not another teleporter. */
  const stepOff = async (at: { x: number; y: number }) => {
    for (let direction = 0; direction < 8; direction++) {
      const [dx = 0, dy = 0] = DIRECTION_DELTAS[direction] ?? [];
      if (teleporters.tiles.has(`${at.x + dx},${at.y + dy}`)) continue;
      for (let tries = 0; tries < 2; tries++) {
        const step = await stepAndLearn(direction, undefined, false);
        if (step === 'moved') return true;
        if (step === 'blocked') break;
      }
    }
    return false;
  };

  /**
   * Runs continuously along an A* path toward `goal` without artificial waits between tiles,
   * stopping only on arrival, a detour event, cancellation, or a blocked step.
   */
  const runTowardGoal = async (
    intent: ActiveIntent,
    goal: {
      x: number;
      y: number;
      z?: number;
      label: string;
      stopDistance: number;
      requireGoal?: boolean;
      requireLineOfSight?: boolean;
      allowBuildings?: boolean;
      interruptOnTarget?: boolean;
      maxExpanded?: number;
    }
  ): Promise<'arrived' | 'detour' | 'blocked' | 'stopped'> => {
    const pos = session.world.position;
    if (!pos) return 'stopped';
    const facet = session.world.map ?? 1;
    const isAtGoal = (p: { x: number; y: number; z: number }) =>
      chebyshevDistance(
        { x: p.x, y: p.y, z: p.z, direction: 0 },
        { x: goal.x, y: goal.y, z: goal.z ?? p.z, direction: 0 }
      ) <= goal.stopDistance &&
      (!goal.requireLineOfSight ||
        !worldMap ||
        worldMap.hasLineOfSight(facet, p, { x: goal.x, y: goal.y, z: goal.z ?? p.z }, dynamicWorldItems()));

    if (isAtGoal(pos)) {
      return 'arrived';
    }

    const blockedSet = new Set(
      store.activeBeliefs(characterId, { kinds: ['blocked_step'], limit: 200 }).map((b) => b.key)
    );

    const ghost = isGhostNow();
    intent.routeSeed ??= (Math.random() * 1_000_000) | 0 || 1;
    const planPath = (fromPos: Position): boolean => {
      if (!worldMap) return true;
      const planned = worldMap.findPath(facet, fromPos, goal, {
        stopDistance: goal.stopDistance,
        maxExpanded: goal.maxExpanded,
        dynamicItems: dynamicWorldItems(),
        blockedKeys: blockedSet,
        avoidTiles: teleporters.tiles,
        ghost,
        allowBuildings: goal.allowBuildings,
        requireLineOfSight: goal.requireLineOfSight,
        seed: intent.routeSeed
      });
      const lastStep = planned[planned.length - 1];
      const reachedGoal = lastStep !== undefined && isAtGoal(lastStep);
      if (planned.length === 0 || (goal.requireGoal && !reachedGoal)) {
        return false;
      }
      intent.path = planned;
      logger.agent(`[WAY    ] Plotted ${intent.path.length}-step path ${goal.label}`);
      return true;
    };

    if (intent.path.length === 0 && !planPath(pos)) {
      logger.agent(`[WAY    ] No path ${goal.label} from (${pos.x},${pos.y},${pos.z})`);
      intent.stuckCount++;
      await sleepAbortable(100, signal, session.signal);
      return 'blocked';
    }

    const maxBurst = 24;
    let replans = 0;
    for (let i = 0; i < maxBurst && shouldContinue(); i++) {
      const strike = ghost ? null : noticeStrike();
      if (strike && strike.attacker !== intent.focusSerial) {
        intent.path = [];
        return 'stopped';
      }
      if (r.adminStopped || r.pendingAdminOrder !== null) {
        intent.path = [];
        return 'stopped';
      }
      if (ghost && findResurrectionGump()) return 'arrived';
      if (!ghost && r.pendingDetour && intent.detourBudget > 0) return 'detour';
      if (!ghost && i > 0 && i % 3 === 0 && goal.interruptOnTarget && r.inGuardedZone !== true) {
        const liveUnreachable = currentUnreachableSet();
        if (currentPerception().beatableTargets.some((m) => !liveUnreachable.has(m.serial))) {
          intent.path = [];
          return 'stopped';
        }
      }

      const here: Position | null = session.world.position;
      if (!here) return 'stopped';
      if (isAtGoal(here)) {
        intent.path = [];
        return 'arrived';
      }

      // If cached path is exhausted or out of sync with current tile, replan on WorldMap instead of blind stepping.
      if (worldMap && intent.path.length === 0) {
        if (replans >= 3 || !planPath(here)) {
          intent.stuckCount++;
          return 'blocked';
        }
        replans++;
      }

      const st = session.world.status;
      const running = ghost || (st && st.maxStamina > 0 ? st.stamina / st.maxStamina >= 0.05 : true);

      // Peek rather than shift: in UO, changing direction first turns in place without advancing a tile.
      const nextStep = intent.path[0];
      const dir = nextStep ? nextStep.dir : directionToward(here, { x: goal.x, y: goal.y, z: here.z, direction: 0 });
      const expectedZ = nextStep?.z;

      const outcome = await stepAndLearn(dir, expectedZ, running);
      if (outcome === 'turned') continue;
      if (outcome === 'blocked') {
        intent.path = [];
        blockedSet.add(blockedStepKey(facet, here, dir));
        if (worldMap && replans < 3 && planPath(here)) {
          replans++;
          continue;
        }
        intent.stuckCount++;
        return 'blocked';
      }
      if (nextStep) intent.path.shift();
      intent.stuckCount = 0;
    }

    const after = session.world.position;
    if (after && isAtGoal(after)) {
      return 'arrived';
    }
    return 'stopped';
  };

  /**
   * Overland travel over the way graph (`way.ts`: reachability across walls, rivers, teleporters
   * and public moongates) plus road-first tile-level pathing between crossings.
   */
  const travelToward = async (
    intent: ActiveIntent,
    targetPos: { x: number; y: number; z?: number },
    label: string,
    finalStopDistance: number,
    interruptOnTarget = false,
    allowBuildings = false
  ): Promise<'arrived' | 'detour' | 'blocked' | 'stopped'> => {
    const selfPos = session.world.position;
    if (!selfPos) return 'stopped';
    const dist = chebyshevDistance(selfPos, { x: targetPos.x, y: targetPos.y, z: selfPos.z, direction: 0 });
    if (dist <= finalStopDistance) {
      intent.routeLegs = undefined;
      return 'arrived';
    }

    const facet = session.world.map ?? 1;
    const ghost = isGhostNow();

    if (way && facet === 1) {
      intent.routeSeed ??= (Math.random() * 1_000_000) | 0 || 1;
      // Setting out, it rides its ethereal: once an errand, never while anything strikes it.
      const self = session.world.serial;
      const pack = r.findBackpackSerial();
      if (!ghost && !intent.mountTried && self !== null && pack !== null && r.struckLately().size === 0) {
        intent.mountTried = true;
        if (!riding(session.world.childrenOf(self)) && etherealIn(session.world.childrenOf(pack)))
          logger.agent(
            `[WAY    ] Mounting its ethereal: ${(await mountEthereal(session, pack)) ? 'riding' : 'not mounted'}`
          );
      }
      if (!intent.routeLegs || intent.routeLegs.length === 0) {
        const planned = way.route(selfPos, aimAt(targetPos, selfPos), intent.routeSeed, closedGates);
        if (!planned) {
          logger.agent(`[WAY    ] Unreachable destination: ${label}`);
          return 'blocked';
        }
        // Walking legs from the first one within the stop distance on are not needed (a bank heard from outside).
        const near = planned.legs.findIndex(
          (l) =>
            l.kind === 'walk' &&
            chebyshevDistance({ ...l, direction: 0 }, { x: targetPos.x, y: targetPos.y, z: l.z, direction: 0 }) <=
              finalStopDistance
        );
        intent.routeLegs = near === -1 ? [...planned.legs] : planned.legs.slice(0, near);
      }

      while (
        intent.routeLegs.length > 0 &&
        intent.routeLegs[0]?.kind === 'walk' &&
        chebyshevDistance(selfPos, { ...intent.routeLegs[0], direction: 0 }) <= 4
      ) {
        intent.routeLegs.shift();
      }

      const leg = intent.routeLegs[0];
      if (!leg) {
        return runTowardGoal(intent, {
          x: targetPos.x,
          y: targetPos.y,
          label: `to ${label}`,
          stopDistance: finalStopDistance,
          requireGoal: true,
          interruptOnTarget,
          allowBuildings
        });
      }

      if (leg.kind === 'gate') {
        const distToGate = chebyshevDistance(selfPos, { ...leg, direction: 0 });
        if (distToGate > 1) {
          return runTowardGoal(intent, {
            x: leg.x,
            y: leg.y,
            z: leg.z,
            label: `to moongate (-> ${leg.to})`,
            stopDistance: ghost ? 0 : 1,
            requireGoal: true,
            interruptOnTarget,
            allowBuildings
          });
        }
        if (ghost && distToGate > 0) {
          await runTowardGoal(intent, { x: leg.x, y: leg.y, z: leg.z, label: 'onto moongate', stopDistance: 0 });
        }
        logger.agent(`[WAY    ] Using moongate toward ${leg.to}`);
        emoteAction('L2', `taking moongate to ${leg.to}`);
        const warped = await activateMoongate(session, leg, { ghost, signal });
        intent.path = [];
        if (warped) {
          intent.routeLegs.shift();
          logger.agent(`[WAY    ] Arrived at ${leg.to} moongate`);
          return 'stopped';
        }
        logger.agent(`[WAY    ] The ${leg.from} moongate did not take us to ${leg.to}; going another way`);
        closedGates.add(leg.from);
        r.travelFrom = '';
        intent.routeLegs = undefined;
        return 'blocked';
      }

      if (leg.kind === 'teleport') {
        const link = teleporters.links.find((l) => l.from.x === leg.x && l.from.y === leg.y);
        const status = link
          ? await takeTeleporter(session, link, {
              onto: () =>
                runTowardGoal(intent, {
                  x: leg.x,
                  y: leg.y,
                  z: leg.z,
                  label: `to teleporter (${leg.x},${leg.y})`,
                  stopDistance: 0,
                  requireGoal: true,
                  interruptOnTarget,
                  allowBuildings
                }),
              off: () => stepOff(leg)
            })
          : 'blocked';
        intent.path = [];
        if (status === 'warped') {
          intent.routeLegs.shift();
          logger.agent(`[WAY    ] Teleported to (${link?.to.x},${link?.to.y})`);
          return 'stopped';
        }
        if (status === 'stepped_off') return 'stopped';
        if (status === 'blocked') {
          logger.agent(`[WAY    ] The teleporter at (${leg.x},${leg.y}) did not take us; going another way`);
          closedGates.add(teleporterKey(leg));
          intent.routeLegs = undefined;
        }
        return status;
      }

      // Walk leg: advance to the next cell crossing of the way graph (~32 tiles, connected).
      const isFinalLeg = intent.routeLegs.length === 1;
      const goalX = isFinalLeg ? targetPos.x : leg.x;
      const goalY = isFinalLeg ? targetPos.y : leg.y;
      const status = await runTowardGoal(intent, {
        x: goalX,
        y: goalY,
        // A leg's height matters on bridges and upper floors: the same x,y at ground level may be water.
        z: isFinalLeg ? undefined : leg.z,
        label: `to ${label}`,
        stopDistance: isFinalLeg ? finalStopDistance : 4,
        requireGoal: true,
        interruptOnTarget,
        allowBuildings
      });
      if (status === 'arrived') {
        intent.routeLegs.shift();
        intent.path = [];
        return isFinalLeg ? 'arrived' : 'stopped';
      }
      if (status === 'blocked') {
        intent.routeLegs = undefined;
        intent.path = [];
      }
      return status;
    }

    return runTowardGoal(intent, {
      x: targetPos.x,
      y: targetPos.y,
      label: `to ${label}`,
      stopDistance: finalStopDistance,
      interruptOnTarget,
      allowBuildings
    });
  };

  return { stepAndLearn, runTowardGoal, travelToward };
}

export type Moving = ReturnType<typeof moving>;
