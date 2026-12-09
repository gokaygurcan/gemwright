import { type JsonValue, noul } from './ai/types';
import { findRetreatDestination } from './combat';
import type { Goods } from './goods';
import type { ActiveIntent } from './intent';
import type { Live } from './live';
import type { Moving } from './moving';
import { formatSerial } from './observe';
import { dangersIn, type WorldPerception } from './perception';
import type { Resident } from './resident';
import { sleepAbortable } from './resident';
import type { Revive } from './revive';
import type { Strikes } from './strikes';

/** Getting out of trouble and spontaneous detours. */
export function fighting(r: Resident & Strikes & Live & Revive & Moving & Goods) {
  const {
    session,
    provider,
    store,
    logger,
    accountId,
    characterId,
    shardKey,
    signal,
    worldMap,
    detouredSerials,
    logFailure,
    dynamicWorldItems,
    shouldContinue,
    emoteAction,
    currentPerception,
    runTowardGoal,
    noticeStrike
  } = r;
  // Struck while getting away: what to do is asked again with the blow known (loop.ts).
  const struckAgain = () => {
    const strike = noticeStrike();
    if (strike) r.unansweredStrike = strike;
    return strike !== null;
  };
  const retreatAndRecover = async (intent: ActiveIntent): Promise<void> => {
    try {
      session.setWarMode(false);
    } catch (error) {
      logFailure('session.setWarMode')(error);
    }
    const facet = session.world.map ?? 1;
    // Step 1: actively run away until no hostile is within 10 tiles (up to 3 bursts).
    for (let burst = 0; burst < 3 && shouldContinue(); burst++) {
      const live = currentPerception();
      const here = live.self.position;
      if (!here) break;
      const hostiles = dangersIn(live);
      const nearestHostileDist = hostiles.reduce((min, h) => Math.min(min, h.distance ?? 99), 99);
      if (nearestHostileDist >= 10) break;
      if (burst > 0 && struckAgain()) return;
      const dest = findRetreatDestination(worldMap, facet, here, hostiles, 14, dynamicWorldItems());
      intent.path = [];
      await runTowardGoal(intent, {
        x: dest.x,
        y: dest.y,
        label: 'retreating to safety',
        stopDistance: 2
      });
    }
    // Step 2: rest safely until recovered to >= 80% HP, kiting again if any hostile closes in.
    for (let wait = 0; wait < 15 && shouldContinue(); wait++) {
      const st = session.world.status;
      if (st && st.maxHits > 0 && st.hits / st.maxHits >= 0.8) {
        logger.agent(`[WAY    ] Recovered health (${st.hits}/${st.maxHits}); ready to fight again`);
        break;
      }
      const live = currentPerception();
      const here = live.self.position;
      const hostiles = dangersIn(live);
      const nearestHostileDist = hostiles.reduce((min, h) => Math.min(min, h.distance ?? 99), 99);
      if (here && nearestHostileDist < 8) {
        const dest = findRetreatDestination(worldMap, facet, here, hostiles, 12, dynamicWorldItems());
        intent.path = [];
        await runTowardGoal(intent, {
          x: dest.x,
          y: dest.y,
          label: 'kiting away while recovering',
          stopDistance: 2
        });
        continue;
      }
      await sleepAbortable(2000, signal, session.signal);
      if (struckAgain()) return;
    }
  };

  const handleDetour = async (intent: ActiveIntent, perception: WorldPerception): Promise<void> => {
    if (!r.pendingDetour || intent.detourBudget <= 0) {
      r.pendingDetour = null;
      return;
    }
    if (Date.now() - r.lastDetourAt < 4000 && r.pendingDetour.kind !== 'threat') {
      r.pendingDetour = null;
      return;
    }

    const event = r.pendingDetour;
    r.pendingDetour = null;
    r.lastDetourAt = Date.now();
    if (event.serial !== undefined) detouredSerials.add(event.serial);

    const detourState: JsonValue = {
      layer: 'detour',
      currentIntent: intent.kind,
      event: event.summary,
      inGuardedZone: perception.self.inGuardedZone,
      threats: perception.threats.length
    };

    const decision = await provider.decide({
      state: detourState,
      questions: {
        detour: noul('Is this immediate on-screen event worth a brief spontaneous detour from the current intent?', {
          true: 'Take a brief detour right now (e.g., call guards on a threat, or inspect the newcomer)',
          false: 'Ignore it and continue running toward the destination'
        })
      }
    });

    if (decision.answers.detour.noul < 0.55) return;

    intent.detourBudget--;
    logger.agent(`[DETOUR ] Responding to: ${event.summary}`);
    emoteAction('L3', event.summary);

    if (event.kind === 'threat' && perception.self.inGuardedZone !== false) {
      session.say('guards');
      logger.agent('[DETOUR ] Called "guards" in guarded zone');
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'action_lesson',
        key: 'call_guards',
        value: { trigger: event.summary, outcome: 'called_guards' },
        confidence: 0.85,
        ttlMs: null
      });
    } else if (event.serial !== undefined && session.world.entities.has(event.serial)) {
      await session.inspect(event.serial).catch(logFailure('session.inspect'));
      await session.inspectProperties(event.serial).catch(logFailure('session.inspectProperties'));
      const inspected = session.world.entities.get(event.serial);
      logger.agent(
        `[DETOUR ] Inspected ${formatSerial(event.serial)} "${inspected?.name ?? '?'}" (${inspected?.properties?.length ?? 0} props)`
      );
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'action_lesson',
        key: `inspect:${formatSerial(event.serial)}`,
        value: { name: inspected?.name ?? null, properties: inspected?.properties?.length ?? 0 },
        confidence: 0.85,
        ttlMs: null
      });
    }

    store.recordExperience({
      accountId,
      shardKey,
      phase: 'detour',
      intent: event.kind,
      provider: decision.provider,
      model: decision.model,
      state: detourState,
      decision: decision.answers,
      outcome: `detoured:${event.summary}`
    });
  };

  return { retreatAndRecover, handleDetour };
}

export type Fighting = ReturnType<typeof fighting>;
