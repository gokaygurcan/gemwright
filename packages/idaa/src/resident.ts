import { TileFlag } from '@gemwright/common/assets/tiledata';
import { races } from '@gemwright/common/game/rules';
import { skillLabel } from '@gemwright/common/game/skills';
import { Layer, type PlayerSession } from '@gemwright/network';

import type { DecisionProvider } from './ai/types';
import { CreatureJudge } from './creature-judge';
import { notForHer, offeredForEmpty, openSlots, whoWears } from './gear';
import type { IntentKind } from './intent';
import { guardedAt, HUNTING_GROUNDS, KNOWN_BANKS, type Travel, VENDOR_SPOTS, WORLD_CATALOG } from './knowledge';
import type { IdaaLogger } from './logger';
import { NoWay } from './shops';
import type { BeliefKind, IdaaStore } from './store';
import type { Strike } from './struck';
import { loadTeleporters, loadWay } from './transport';
import type { Trip } from './trip';
import { aimAt } from './way';
import { WorldMap } from './world-map';

export interface PendingDetourEvent {
  kind: 'threat' | 'mobile_appeared' | 'speech';
  serial?: number;
  summary: string;
}

export interface WorldLoopOptions {
  session: PlayerSession;
  provider: DecisionProvider;
  store: IdaaStore;
  logger: IdaaLogger;
  accountId: number;
  characterId: number;
  characterName: string;
  trade?: string | null;
  shardKey: string;
  worldMap?: WorldMap | null;
  signal?: AbortSignal;
  observeMs?: number;
}

export const CORE_BELIEF_KINDS: BeliefKind[] = [
  'guarded_zone',
  'young_status',
  'npc_location',
  'item_behavior',
  'action_lesson',
  'hunting_ground_empty',
  'hunting_ground_history',
  'bank_balance',
  'town_trip',
  'hunting_income',
  'own_corpse'
];

export function sleepAbortable(ms: number, signal?: AbortSignal, sessionSignal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted || sessionSignal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      sessionSignal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    sessionSignal?.addEventListener('abort', done, { once: true });
  });
}

/** One resident's world and memory for a run: its session and stores, and what it keeps track of. */
export function createResident(options: WorldLoopOptions) {
  const {
    session,
    provider,
    store,
    logger,
    accountId,
    characterId,
    characterName,
    trade,
    shardKey,
    signal,
    observeMs
  } = options;
  // What changes as it lives, shared by everything it does.
  const r = {
    travelFrom: '',
    trip: undefined as Trip | null | undefined,
    lastStrikeSeen: Date.now(),
    unansweredStrike: null as Strike | null,
    // Who struck the character lately, from the damage it took (strikes.ts): when last, how much all told.
    struckBy: new Map<number, { at: number; damage: number }>(),
    // The stat and skill arrows already set toward its build (growth.ts).
    locksSent: new Map<string, number>(),
    keptGround: null as { name: string; x: number; y: number } | null,
    adminStopped: false,
    pendingAdminOrder: null as string | null,
    currentActivity: 'waking up',
    journalReader: { heard: 0 },
    loggedStatus: false,
    loggedSkills: false,
    inGuardedZone: null as boolean | null,
    youngInfo: null as { isYoung: boolean; hoursRemaining: number | null } | null,
    pendingDetour: null as PendingDetourEvent | null,
    lastDetourAt: 0
  };
  const worldMap = options.worldMap !== undefined ? options.worldMap : WorldMap.load();
  const teleporters = loadTeleporters();
  const way = worldMap ? loadWay(worldMap, teleporters.links) : null;
  // Steps of the way to each place, measured again once the character has moved to another cell.
  const travelCache = new Map<string, number | null>();
  const travel: Travel = (to) => {
    const at = session.world.position;
    if (!at || !way || (session.world.map ?? 1) !== 1) return null;
    const cell = `${at.x >> 5},${at.y >> 5}`;
    if (cell !== r.travelFrom) {
      // Every place it knows, measured in one search from here.
      travelCache.clear();
      r.travelFrom = cell;
      const places = [
        ...KNOWN_BANKS,
        ...HUNTING_GROUNDS,
        ...VENDOR_SPOTS,
        ...WORLD_CATALOG.cities.flatMap((c) => (c.healer ? [c.healer] : [])),
        ...(WORLD_CATALOG.shrines ?? [])
      ].map((p) => aimAt(p, at));
      way.steps(at, places, closedGates).forEach((steps, i) => {
        const p = places[i];
        if (p) travelCache.set(`${p.x},${p.y}`, steps);
      });
    }
    const key = `${to.x},${to.y}`;
    if (!travelCache.has(key)) {
      travelCache.set(key, way.route(at, aimAt(to, at), 0, closedGates)?.steps ?? null);
    }
    return travelCache.get(key) ?? null;
  };
  // Vendors that bought none of what was offered on this errand.
  const unsoldAt = new Set<string>();
  // Vendors that taught nothing when asked, this session.
  const untaught = new Set<string>();
  const noWay = new NoWay();
  // The trip to town under way, kept in memory so each step of it is chosen knowing the rest.
  const TOWN_WORK: readonly IntentKind[] = [
    'sell_goods',
    'visit_banker',
    'assess_pack',
    'loot_corpse',
    'learn_skills',
    'stay_safe',
    'observe_and_rest'
  ];
  /** The vendor where what she means to sell fetches the most for the fewest steps, with its live spot when in view. */
  /**
   * The mobile serving as this vendor: the one met, or for a shop known from the catalog, a
   * townsperson of that kind in sight near its spawner.
   */
  const creatureJudge = new CreatureJudge();
  // Blows taken, logged as they land; the latest one not yet answered.
  // What became of each kind of intent the last time it ended without getting done, told to the model.
  const lastOutcomes = new Map<IntentKind, string>();
  const unansweredBanks = new Set<string>();
  const groundAnswers = new Map<string, string>();
  // Banks no way was found to on this errand; tried again once she has been doing something else.
  const unreachableBanks = new Set<string>();
  const setAside = (name: string) => unansweredBanks.has(name) || unreachableBanks.has(name);
  // Moongates that failed to take the resident anywhere this session.
  const closedGates = new Set<string>();
  const logFailure = (what: string) => (error: unknown) =>
    logger.error(`${what} failed: ${error instanceof Error ? error.message : String(error)}`);
  const started = performance.now();
  const deadline = observeMs !== undefined ? started + observeMs : Number.POSITIVE_INFINITY;

  if (worldMap) {
    logger.agent(`Loaded game files from ${worldMap.directory}`);
  }

  const requestedNames = new Set<number>();
  const requestedProps = new Set<number>();
  const loggedEntities = new Map<number, string>();
  const loggedGumps = new Set<string>();
  const detouredSerials = new Set<number>();
  const unreachableTargets = new Map<number, { until: number; x: number; y: number }>();
  const UNREACHABLE_TTL_MS = 30_000;
  const markUnreachable = (serial: number) => {
    const p = session.world.position;
    unreachableTargets.set(serial, { until: Date.now() + UNREACHABLE_TTL_MS, x: p?.x ?? 0, y: p?.y ?? 0 });
  };
  const currentUnreachableSet = (): ReadonlySet<number> => {
    const now = Date.now();
    const p = session.world.position;
    const active = new Set<number>();
    for (const [serial, entry] of unreachableTargets) {
      const movedAway = p ? Math.max(Math.abs(p.x - entry.x), Math.abs(p.y - entry.y)) >= 8 : false;
      if (now >= entry.until || movedAway) {
        unreachableTargets.delete(serial);
      } else {
        active.add(serial);
      }
    }
    return active;
  };
  const lootedCorpses = new Set<number>();
  const recordHuntingGroundOutcome = (hgName: string, outcome: 'kill' | 'empty') => {
    const existing = store
      .activeBeliefs(characterId, { kinds: ['hunting_ground_history'], limit: 50 })
      .find((b) => b.key === hgName);
    const prev = (existing?.value as { kills?: number; emptyVisits?: number } | null) ?? {};
    const kills = (typeof prev.kills === 'number' ? prev.kills : 0) + (outcome === 'kill' ? 1 : 0);
    const emptyVisits = (typeof prev.emptyVisits === 'number' ? prev.emptyVisits : 0) + (outcome === 'empty' ? 1 : 0);
    store.upsertBelief({
      characterId,
      shardKey,
      kind: 'hunting_ground_history',
      key: hgName,
      value: { kills, emptyVisits, updatedAt: new Date().toISOString() },
      confidence: 0.95,
      ttlMs: null
    });
  };

  // The shard tells only when the guards' protection changes, so what was believed last session may
  // be stale: where she stands now says whether the guards keep the peace there.
  const at = session.world.position;
  if (at && (session.world.map ?? 1) === 1) r.inGuardedZone = guardedAt(at);
  const existingYoungBelief = store.activeBeliefs(characterId, { kinds: ['young_status'], limit: 1 })[0];
  if (existingYoungBelief?.value && typeof existingYoungBelief.value === 'object') {
    const val = existingYoungBelief.value as { isYoung?: unknown; hoursRemaining?: unknown };
    if (typeof val.isYoung === 'boolean') {
      r.youngInfo = {
        isYoung: val.isYoung,
        hoursRemaining: typeof val.hoursRemaining === 'number' ? val.hoursRemaining : null
      };
    }
  }

  const findBackpackSerial = () => {
    const selfSerial = session.world.serial;
    if (selfSerial === null) return null;
    return session.world.childrenOf(selfSerial).find((e) => e.layer === Layer.Backpack)?.serial ?? null;
  };

  const dynamicWorldItems = () =>
    [...session.world.entities.values()].filter((e) => e.kind === 'item' && e.parent === undefined);

  const recordedVendors = new Set<number>();
  // Pieces taken off for another: never offered again against a worn piece this run, so no set of
  // pieces can be swapped around in a circle; a place left empty still takes them.
  const takenOff = new Set<number>();
  // Pieces it chose not to wear in an empty place, or that would not go on.
  const notWorn = new Set<number>();
  // Pieces that lost their place as the spare to a better one: judged as goods from then on.
  const outclassed = new Set<number>();
  /** Who it is to its gear: its fighting skill and its race (gear.ts notForHer). */
  const wearer = () =>
    whoWears(
      [...session.world.skills].map(([id, info]) => ({ name: skillLabel(id), value: info.value })),
      session.world.serial !== null ? session.world.entities.get(session.world.serial)?.graphic : undefined,
      races
    );
  /** Empty places on the body the pack has something for, as news to judge. */
  const emptySlots = () => {
    const self = session.world.serial;
    const pack = findBackpackSerial();
    if (!worldMap || self === null || pack === null) return [];
    return openSlots(
      session.world.childrenOf(self),
      session.world.childrenOf(pack).filter((e) => e.kind === 'item'),
      (graphic) => {
        const tile = worldMap.itemTile(graphic);
        return tile.flags & TileFlag.Wearable && tile.layer ? tile.layer : null;
      },
      (item) => !offeredForEmpty(item, { notWorn }) || notForHer(item, wearer()),
      (worn) => notForHer(worn, wearer())
    );
  };
  const shouldContinue = () =>
    !signal?.aborted && !session.signal.aborted && session.phase === 'ready' && performance.now() < deadline;

  return Object.assign(r, {
    takenOff,
    notWorn,
    outclassed,
    wearer,
    emptySlots,
    session,
    provider,
    store,
    logger,
    accountId,
    characterId,
    characterName,
    trade,
    shardKey,
    signal,
    observeMs,
    worldMap,
    teleporters,
    way,
    travelCache,
    unsoldAt,
    untaught,
    noWay,
    TOWN_WORK,
    creatureJudge,
    lastOutcomes,
    unansweredBanks,
    groundAnswers,
    unreachableBanks,
    closedGates,
    started,
    deadline,
    requestedNames,
    requestedProps,
    loggedEntities,
    loggedGumps,
    detouredSerials,
    unreachableTargets,
    UNREACHABLE_TTL_MS,
    lootedCorpses,
    recordedVendors,
    travel,
    setAside,
    logFailure,
    markUnreachable,
    currentUnreachableSet,
    recordHuntingGroundOutcome,
    findBackpackSerial,
    dynamicWorldItems,
    shouldContinue
  });
}

export type Resident = ReturnType<typeof createResident>;
