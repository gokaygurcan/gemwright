import type { Act } from './act';
import { actHuntMonster } from './act-hunt';
import { actLearnSkills } from './act-learn';
import { actAssessPack, sortPack } from './act-pack';
import { actSellGoods, actVisitBanker } from './act-town';
import {
  actAdminTravel,
  actExplore,
  actInspectSurroundings,
  actLootCorpse,
  actObserveAndRest,
  actRecoverRemains,
  actStaySafe
} from './act-way';
import { type JsonValue, noul } from './ai/types';
import { assessCombatTarget, decideCombatTactic } from './combat';
import { resolveAdminDirective } from './commands';
import { fighting } from './fighting';
import { goods } from './goods';
import { buildFor, keepLocks } from './growth';
import { deathTimes } from './insurance';
import { type ActiveIntent, chooseIntent, type IntentKind } from './intent';
import { live } from './live';
import { LoopBreaker } from './loop-breaker';
import { moving } from './moving';
import { captureWorldSnapshot, type WorldObservationSnapshot } from './observe';
import { chebyshevDistance, REACH } from './perception';
import { createResident, sleepAbortable, type WorldLoopOptions } from './resident';
import { revive } from './revive';
import { strikes } from './strikes';
import type { Strike } from './struck';
import { describeTrip, startTrip, tripStall, tripUnfinished } from './trip';
import { rathersUnload } from './unload';
import { wakeUp } from './wake';
import { findOwnedDeathRobes, shedDeathRobes } from './wardrobe';

/** What each intent does, by kind. */
const ACTS: Partial<Record<IntentKind, Act>> = {
  admin_travel: actAdminTravel,
  explore: actExplore,
  inspect_surroundings: actInspectSurroundings,
  loot_corpse: actLootCorpse,
  recover_remains: actRecoverRemains,
  learn_skills: actLearnSkills,
  stay_safe: actStaySafe,
  observe_and_rest: actObserveAndRest,
  assess_pack: actAssessPack,
  visit_banker: actVisitBanker,
  sell_goods: actSellGoods,
  hunt_monster: actHuntMonster
};

export type { ActiveIntent, IntentKind } from './intent';
export type { WorldLoopOptions } from './resident';

/** Lives in the world until stopped: perceives, keeps itself alive, chooses what to do and does it. */
export async function runWorldLoop(options: WorldLoopOptions): Promise<WorldObservationSnapshot> {
  const resident = createResident(options);
  const withStrikes = Object.assign(resident, strikes(resident));
  const withLive = Object.assign(withStrikes, live(withStrikes));
  const withRevive = Object.assign(withLive, revive(withLive));
  const withMoving = Object.assign(withRevive, moving(withRevive));
  const withGoods = Object.assign(withMoving, goods(withMoving));
  const withFighting = Object.assign(withGoods, fighting(withGoods));
  const r = withFighting;
  const {
    session,
    provider,
    store,
    logger,
    accountId,
    characterId,
    characterName,
    shardKey,
    signal,
    worldMap,
    unsoldAt,
    TOWN_WORK,
    creatureJudge,
    lastOutcomes,
    unreachableBanks,
    started,
    lootedCorpses,
    logFailure,
    currentUnreachableSet,
    shouldContinue,
    describe,
    noticeStrike,
    flushStreams,
    requestMissingNames,
    unsubscribe,
    emoteAction,
    currentPerception,
    isGhostNow,
    stepOutSpot,
    acceptResurrectionIfOffered,
    runTowardGoal,
    travelToward,
    tallyHunting,
    saveTrip,
    tripLeftNow,
    sellTripFor,
    retreatAndRecover,
    handleDetour
  } = r;

  try {
    const openBackpack = await wakeUp(r);

    flushStreams(false);
    requestMissingNames();

    const loopBreaker = new LoopBreaker();
    const failedResurrectSources = new Map<string, number>();
    let activeIntent: ActiveIntent | null = null;

    // After each login the whole pack is judged and the body dressed before anything else.
    let sorted: 'stop' | undefined;
    if (!isGhostNow()) {
      logger.agent('[WAY    ] Sorting the backpack after login');
      sorted = await sortPack(
        r,
        { kind: 'assess_pack', path: [], remainingActions: 1, detourBudget: 0, stuckCount: 0 },
        {
          openBackpack,
          loopBreaker,
          failedResurrectSources,
          loopState: loopBreaker.evaluate(null),
          unreachableSerials: new Set()
        }
      );
    }

    while (sorted !== 'stop' && shouldContinue()) {
      if (r.adminStopped) {
        activeIntent = null;
        await sleepAbortable(250, signal, session.signal);
        continue;
      }

      if (r.pendingAdminOrder !== null) {
        const order = r.pendingAdminOrder;
        r.pendingAdminOrder = null;
        const directive = await resolveAdminDirective(order, provider);
        if (!shouldContinue()) break;
        if (directive.kind === 'travel') {
          activeIntent = {
            kind: 'admin_travel',
            adminTravel: directive.place,
            path: [],
            remainingActions: 1,
            detourBudget: 0,
            stuckCount: 0
          };
          emoteAction('L1', `going to ${directive.place.name}`);
          try {
            session.say(`Going to ${directive.place.name}.`);
          } catch (error) {
            logFailure('session.say')(error);
          }
        } else if (directive.kind === 'hunt') {
          activeIntent = {
            kind: 'hunt_monster',
            huntingGround: directive.place
              ? { name: directive.place.name, x: directive.place.x, y: directive.place.y }
              : undefined,
            path: [],
            remainingActions: 2,
            detourBudget: 0,
            stuckCount: 0
          };
          emoteAction('L1', directive.place ? `hunting at ${directive.place.name}` : 'hunting');
          try {
            session.say(directive.place ? `Hunting at ${directive.place.name}.` : 'Hunting.');
          } catch (error) {
            logFailure('session.say')(error);
          }
        } else if (directive.kind === 'bank') {
          activeIntent = {
            kind: 'visit_banker',
            path: [],
            remainingActions: 1,
            detourBudget: 0,
            stuckCount: 0
          };
          emoteAction('L1', 'visiting bank');
          try {
            session.say('Going to the bank.');
          } catch (error) {
            logFailure('session.say')(error);
          }
        } else if (directive.kind === 'loot') {
          activeIntent = {
            kind: 'loot_corpse',
            path: [],
            remainingActions: 1,
            detourBudget: 0,
            stuckCount: 0
          };
          emoteAction('L1', 'looting');
          try {
            session.say('Looting.');
          } catch (error) {
            logFailure('session.say')(error);
          }
        } else {
          activeIntent = {
            kind: 'stay_safe',
            path: [],
            remainingActions: 1,
            detourBudget: 0,
            stuckCount: 0
          };
          emoteAction('L1', 'staying safe');
          try {
            session.say('Staying safe.');
          } catch (error) {
            logFailure('session.say')(error);
          }
        }
      }

      requestMissingNames();
      let perception = currentPerception();
      if (await creatureJudge.judgeInSight(provider, perception).catch(logFailure('creature judgement'))) {
        perception = currentPerception();
      }
      const loopState = loopBreaker.evaluate(perception.self.position);

      // Break out of spatial oscillation instead of pacing back and forth inside Layer 2 forever.
      if (loopState.looping && activeIntent && activeIntent.kind !== 'resurrect' && loopState.stagnantCycles >= 3) {
        logger.agent(`[WAY    ] Spatial loop (${loopState.reason ?? 'stagnant'}); reconsidering intent`);
        activeIntent = null;
      }

      // While dead (ghost), the ONLY objective is getting resurrected as soon as possible.
      if (perception.self.isDead) {
        if (activeIntent?.kind !== 'resurrect') {
          // Where it fell, the first moment it is a ghost: its body lies there with all it had.
          // A young character loses nothing to its body: there is nothing to go back for.
          const at = perception.self.position;
          if (at && !perception.ownRemains && r.youngInfo?.isYoung !== true)
            store.upsertBelief({
              characterId,
              shardKey,
              kind: 'own_corpse',
              key: 'current',
              value: { x: at.x, y: at.y, z: at.z, diedAt: Date.now() },
              confidence: 1,
              // Body and bones last 14 minutes in all (remains.ts).
              ttlMs: 14 * 60_000
            });
          if (at && !perception.ownRemains) {
            const before = store.activeBeliefs(characterId, { kinds: ['deaths'], limit: 1 })[0];
            store.upsertBelief({
              characterId,
              shardKey,
              kind: 'deaths',
              key: 'log',
              value: { times: [...deathTimes(before?.value), Date.now()].slice(-20) },
              confidence: 1,
              ttlMs: null
            });
          }
          // The blows that killed it are behind it: none is answered after it lives again.
          r.lastStrikeSeen = Date.now();
          r.struckBy.clear();
          r.unansweredStrike = null;
          activeIntent = { kind: 'resurrect', path: [], remainingActions: 1, detourBudget: 0, stuckCount: 0 };
          logger.agent('[INTENT ] resurrect (ghost — sole objective is resurrection)');
          emoteAction('L1', 'resurrect');
        }
        // A ghost manifests (war mode) to be seen by those who would resurrect it.
        if (!session.world.warMode) {
          try {
            session.setWarMode(true);
          } catch (error) {
            logFailure('session.setWarMode')(error);
          }
        }
        if (await acceptResurrectionIfOffered(0)) {
          activeIntent = null;
          await shedDeathRobes(session, shouldContinue, logger, signal);
          await openBackpack();
          continue;
        }
        const selfPos = perception.self.position;
        if (!selfPos) {
          await session.resyncPosition().catch(logFailure('session.resyncPosition'));
          continue;
        }

        // 1. Healer vendor or wandering healer in sight.
        const healer = perception.healersInSight[0];
        if (healer?.position) {
          const dist = chebyshevDistance(selfPos, healer.position);
          if (dist > REACH) {
            emoteAction('L2', `approaching healer ${healer.name ?? healer.serialHex}`);
            await runTowardGoal(activeIntent, {
              x: healer.position.x,
              y: healer.position.y,
              label: `to healer ${healer.name ?? healer.serialHex}`,
              stopDistance: REACH
            });
          } else {
            if (await acceptResurrectionIfOffered(1500)) {
              activeIntent = null;
              await shedDeathRobes(session, shouldContinue, logger, signal);
              await openBackpack();
              continue;
            }
            // ServUO BaseHealer.OnMovement offers only to a ghost entering 2 tiles from farther away: leave
            // to the nearest spot she can actually reach at least 3 tiles out, then come back.
            const out = worldMap ? stepOutSpot(worldMap, selfPos, healer.position) : null;
            if (!out) {
              logger.agent(`[WAY    ] No spot to step out from healer ${healer.name ?? healer.serialHex}`);
              await sleepAbortable(1000, signal, session.signal);
              continue;
            }
            await runTowardGoal(activeIntent, {
              x: out.x,
              y: out.y,
              label: 'step out to re-trigger healer',
              stopDistance: 0,
              requireGoal: true,
              allowBuildings: true
            });
          }
          continue;
        }

        // 2. Shrine or individual ankh in sight.
        const ankh = perception.ankhsInSight[0];
        if (ankh?.position) {
          const dist = chebyshevDistance(selfPos, ankh.position);
          if (dist > REACH) {
            emoteAction('L2', `approaching ankh ${ankh.name ?? ankh.serialHex}`);
            await runTowardGoal(activeIntent, {
              x: ankh.position.x,
              y: ankh.position.y,
              label: `to ankh ${ankh.name ?? ankh.serialHex}`,
              stopDistance: REACH
            });
          } else {
            try {
              session.use(ankh.serial);
              logger.agent(`[WAY    ] Used ankh ${ankh.serialHex} for resurrection`);
            } catch (error) {
              logFailure('session.use')(error);
            }
            if (await acceptResurrectionIfOffered(2000)) {
              activeIntent = null;
              await shedDeathRobes(session, shouldContinue, logger, signal);
              await openBackpack();
            }
          }
          continue;
        }

        // 3. Travel overland (passing through closed doors) to nearest known city healer or shrine ankh.
        const source = [...perception.resurrectionSources].sort(
          (a, b) =>
            (failedResurrectSources.get(a.name) ?? 0) - (failedResurrectSources.get(b.name) ?? 0) ||
            a.distance - b.distance
        )[0];
        if (!source) {
          await sleepAbortable(1000, signal, session.signal);
          continue;
        }
        emoteAction('L2', `traveling to ${source.name}`);
        const status = await travelToward(activeIntent, { x: source.x, y: source.y }, source.name, 2, false, true);
        if (status === 'arrived') {
          if (await acceptResurrectionIfOffered(2000)) {
            activeIntent = null;
            await shedDeathRobes(session, shouldContinue, logger, signal);
            await openBackpack();
          } else {
            failedResurrectSources.set(source.name, (failedResurrectSources.get(source.name) ?? 0) + 1);
            activeIntent.path = [];
          }
        } else if (status === 'blocked') {
          failedResurrectSources.set(source.name, (failedResurrectSources.get(source.name) ?? 0) + 1);
          activeIntent.path = [];
        }
        continue;
      }

      if (activeIntent?.kind === 'resurrect') {
        activeIntent = null;
      }

      // Hardcore rule: never wear or carry a death robe while alive — drop it on the floor before anything else.
      if (findOwnedDeathRobes(session).length > 0) {
        await shedDeathRobes(session, shouldContinue, logger, signal);
        await openBackpack();
        continue;
      }

      const unreachableSerials = currentUnreachableSet();

      // Reflex: too close to dying to finish anything else or wait for a decision.
      const liveStatus = session.world.status;
      if (
        !isGhostNow() &&
        liveStatus &&
        liveStatus.maxHits > 0 &&
        liveStatus.hits / liveStatus.maxHits <= 0.2 &&
        activeIntent?.kind !== 'stay_safe' &&
        activeIntent?.kind !== 'resurrect'
      ) {
        logger.agent(
          `[INTENT ] stay_safe (reflex at ${liveStatus.hits}/${liveStatus.maxHits} HP, dropping ${activeIntent?.kind ?? 'nothing'})`
        );
        activeIntent = { kind: 'stay_safe', path: [], remainingActions: 1, detourBudget: 0, stuckCount: 0 };
      }

      // The arrows on its status and skills windows, set toward its build.
      const build = buildFor(perception.self.trade);
      if (build && !perception.self.isDead) keepLocks(session, build, r.locksSent);

      // Struck by something it is not already fighting: fight back, or get away; never just bear it.
      noticeStrike();
      const strike = r.unansweredStrike as Strike | null;
      r.unansweredStrike = null;
      if (
        strike?.attacker != null &&
        !isGhostNow() &&
        activeIntent?.kind !== 'stay_safe' &&
        activeIntent?.focusSerial !== strike.attacker
      ) {
        const attacker = perception.nearbyMobiles.find((m) => m.serial === strike.attacker);
        if (attacker?.position) {
          const facts = assessCombatTarget(perception, attacker, session.world.entities);
          const answer = await decideCombatTactic(provider, {
            ...facts,
            activelyAttackingCount: Math.max(1, facts.activelyAttackingCount)
          });
          if (!shouldContinue()) break;
          logger.agent(`[STRUCK ] Answering ${describe(strike.attacker)}: ${answer.tactic}`);
          if (answer.tactic === 'engage' || answer.tactic === 'lure_single') {
            activeIntent = {
              kind: 'hunt_monster',
              focusSerial: attacker.serial,
              path: [],
              remainingActions: 3,
              detourBudget: 0,
              stuckCount: 0
            };
          } else {
            activeIntent = { kind: 'stay_safe', path: [], remainingActions: 1, detourBudget: 0, stuckCount: 0 };
            await retreatAndRecover(activeIntent);
            activeIntent = null;
            continue;
          }
        }
      }

      // Layer 1: Intent (Motivation)
      if (!activeIntent || activeIntent.remainingActions <= 0 || activeIntent.stuckCount >= 3) {
        if (loopState.looping) {
          logger.agent(`[LOOP   ] Noted ${loopState.reason}; passing loop context to decision model`);
        }
        if (r.trip === undefined) r.trip = perception.trip;
        const ask = (only: readonly IntentKind[] | null = null) =>
          chooseIntent(
            provider,
            perception,
            unreachableSerials,
            lootedCorpses,
            loopState,
            lastOutcomes,
            sellTripFor(perception),
            r.trip ? describeTrip(r.trip, tripLeftNow(perception)) : null,
            only
          );
        let picked = await ask();
        if (r.trip && !TOWN_WORK.includes(picked.intent.kind)) {
          const left = tripLeftNow(perception);
          // Leaving with the trip half done is the model's call too, asked with what would be left undone.
          if (tripUnfinished(left)) {
            const stall = tripStall(loopState, lastOutcomes.get('sell_goods') ?? lastOutcomes.get('visit_banker'));
            const check = await provider.decide({
              // What the trip has left beside what the work it wants pays: the weak model weighs two rates side by side.
              state: (() => {
                const { done, left: still, huntingEarns } = describeTrip(r.trip, left) as Record<string, JsonValue>;
                return {
                  layer: 'judgement',
                  tripToTown: { done: done ?? null, left: still ?? null },
                  wantsTo: picked.intent.kind,
                  huntingEarns: huntingEarns ?? null
                };
              })(),
              questions: {
                leave: noul(
                  `${stall ? `The character's trip to town to sell and bank is stuck: ${stall}.` : 'The character is partway through a trip to town to sell and bank.'} Is going to ${picked.intent.kind.replaceAll('_', ' ')} now, with the rest of the trip undone, better than finishing it first?`,
                  {
                    true: 'Yes: what is left earns less than hunting would in that time, or the trip is stuck; go now',
                    false:
                      'No: the trip is getting on; finish selling and banking, then go back to work with room in the pack'
                  }
                )
              }
            });
            logger.agent(
              `[INTENT ] Leave town for ${picked.intent.kind} with the trip unfinished? ${Math.round(check.answers.leave.noul * 100)}%`
            );
            if (check.answers.leave.noul < 0.5) picked = await ask(['sell_goods', 'visit_banker']);
          }
          if (!TOWN_WORK.includes(picked.intent.kind)) {
            logger.agent(`[INTENT ] Trip to town over after ${r.trip.stops.length} stop(s)`);
            saveTrip(null, describeTrip(r.trip, left));
          }
        }
        // Adding to a pack with no room left is weighed against going to unload first.
        if (
          (picked.intent.kind === 'hunt_monster' || picked.intent.kind === 'loot_corpse') &&
          (await rathersUnload(r, perception, picked.intent.kind === 'hunt_monster' ? 'hunt' : 'loot corpses'))
        )
          picked = await ask(['sell_goods', 'visit_banker']);
        tallyHunting(perception, picked.intent.kind);
        if (!r.trip && (picked.intent.kind === 'sell_goods' || picked.intent.kind === 'visit_banker')) {
          saveTrip(startTrip(r.keptGround?.name ?? loopState.recentIntents.at(-1) ?? null));
          logger.agent(`[INTENT ] Trip to town begins (${picked.intent.kind.replaceAll('_', ' ')})`);
        }
        if (!shouldContinue()) break;
        activeIntent = picked.intent;
        if (activeIntent.kind !== 'visit_banker') unreachableBanks.clear();
        if (activeIntent.kind !== 'sell_goods') unsoldAt.clear();
        loopBreaker.recordIntent(activeIntent.kind, perception.self.position);
        logger.agent(
          `[INTENT ] ${activeIntent.kind} (actions=${activeIntent.remainingActions}, detourBudget=${activeIntent.detourBudget})`
        );
        emoteAction('L1', activeIntent.kind.replaceAll('_', ' '));
        store.recordExperience({
          accountId,
          shardKey,
          phase: 'intent',
          intent: activeIntent.kind,
          provider: picked.provider,
          model: picked.model,
          state: picked.state,
          decision: picked.decision,
          outcome: `selected:${activeIntent.kind}`
        });
      }

      // Layer 3: Detour (Spontaneity)
      if (r.pendingDetour && shouldContinue()) {
        await handleDetour(activeIntent, perception);
        if (!shouldContinue()) break;
      }

      // Layer 2: Way (Preference)
      const act = ACTS[activeIntent.kind];
      if (act) {
        const turn = {
          openBackpack,
          loopBreaker,
          failedResurrectSources,
          loopState,
          unreachableSerials
        };
        if ((await act(r, activeIntent, perception, turn)) === 'stop') break;
      } else {
        emoteAction('L2', 'observing surroundings');
        logger.agent('[WAY    ] Observing surroundings briefly...');
        await sleepAbortable(1500, signal, session.signal);
        activeIntent.remainingActions--;
      }
    }
  } finally {
    unsubscribe();
    store.pruneExpiredBeliefs(characterId);
    if (session.failureReason) {
      logger.error(`Shard session failed: ${session.failureReason}`);
    }
  }

  return captureWorldSnapshot(session.world, Math.round(performance.now() - started), characterName);
}
