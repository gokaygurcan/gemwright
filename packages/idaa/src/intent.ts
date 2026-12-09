import { choice, type DecisionProvider, type JsonValue } from './ai/types';
import { DEFAULT_LIFE_GOAL, GOLD_GRAPHIC } from './knowledge';
import type { LoopBreaker, LoopCheck } from './loop-breaker';
import {
  DIRECTION_DELTAS,
  DIRECTION_NAMES,
  type DirectionName,
  deathCost,
  type KnownPlace,
  perceptionToState,
  REACH,
  SIGHT,
  type WorldPerception
} from './perception';
import { itemFacts } from './trade';
import type { Leg } from './transport';
import { goldPerMinute, STEPS_A_MINUTE } from './trip';
import { packBurden } from './unload';
import type { PathStep, WorldMap } from './world-map';

export type IntentKind =
  | 'resurrect'
  | 'admin_travel'
  | 'visit_banker'
  | 'sell_goods'
  | 'hunt_monster'
  | 'loot_corpse'
  | 'recover_remains'
  | 'learn_skills'
  | 'assess_pack'
  | 'stay_safe'
  | 'inspect_surroundings'
  | 'explore'
  | 'observe_and_rest';

export interface ActiveIntent {
  kind: IntentKind;
  goal?: { x: number; y: number; label: string; stopDistance: number; dir?: DirectionName };
  adminTravel?: { name: string; x: number; y: number };
  huntingGround?: { name: string; x: number; y: number; sweepPoints?: { x: number; y: number }[] };
  routeLegs?: Leg[];
  path: PathStep[];
  routeSeed?: number;
  /** Whether it tried to mount for this errand's way (mount.ts). */
  mountTried?: boolean;
  /** Where the bankers of a bank that did not answer stand, when it chose to walk there. */
  bankSpot?: { name: string; x: number; y: number };
  /** The shop chosen for this stop of a trip to town. */
  shopKey?: string;
  /** A creature that struck the character and that it chose to fight back. */
  focusSerial?: number;
  remainingActions: number;
  detourBudget: number;
  stuckCount: number;
}

export async function chooseIntent(
  provider: DecisionProvider,
  perception: WorldPerception,
  unreachableSerials: ReadonlySet<number>,
  lootedCorpses: ReadonlySet<number>,
  loopState: LoopCheck,
  lastOutcomes: ReadonlyMap<IntentKind, string> = new Map(),
  /** The nearest known vendor buying what the character means to sell, when there is one. */
  sellTrip: SellTrip | null = null,
  /** The trip to town under way, as the model reads it (trip.ts describeTrip). */
  trip: JsonValue | null = null,
  /** Only these intents are offered, when the choice is narrowed. */
  only: readonly IntentKind[] | null = null
): Promise<{ intent: ActiveIntent; provider: string; model: string; state: JsonValue; decision: unknown }> {
  const criteria: Record<string, string> = {};

  const { hits, maxHits } = perception.self;
  const hpRatio = hits !== null && maxHits !== null && maxHits > 0 ? hits / maxHits : 1;
  const hpPct = Math.round(hpRatio * 100);
  if (hpRatio <= 0.2 || perception.threats.length > 0 || perception.self.wildernessDanger) {
    criteria.stay_safe =
      perception.self.inGuardedZone === true
        ? 'Call guards in this guarded zone against a nearby threat'
        : `Flee immediately (${hpPct}% HP, ${perception.threats.length} deadly threat(s) in sight) to avoid dying (${deathCost(perception)})`;
  }

  // What the load means for work that adds to it: said where it matters, in the options it affects.
  const pack = packBurden(perception);
  const burden = pack ? `the pack is at ${pack}` : null;
  const weighs = (items: readonly { graphic: number; amount: number }[]) =>
    Math.round(items.reduce((sum, i) => sum + (itemFacts(i.graphic).weight ?? 0) * i.amount, 0));

  const regear = perception.sparesForEmptyPlaces ?? [];
  if (perception.itemsToBank.length > 0 || regear.length > 0) {
    const bankLabel =
      perception.bankers[0]?.name ?? perception.knownBankers[0]?.name ?? perception.nearestBank?.name ?? 'bank';
    const gold = perception.self.gold ?? 0;
    const others = perception.itemsToBank.filter((i) => i.graphic !== GOLD_GRAPHIC);
    const where = perception.bankers[0]
      ? ` (in sight, ${perception.bankers[0].distance} tiles)`
      : perception.nearestBank
        ? ` (~${perception.nearestBank.distance} steps away)`
        : '';
    const owned = perception.self.bankedGold !== null ? `; ${perception.self.bankedGold} gold already banked` : '';
    const risk = deathCost(perception);
    // What the trip costs: the hunting it gives up, there and back.
    const rate = goldPerMinute(perception.huntingIncome);
    const steps = perception.bankers[0] ? 0 : (perception.nearestBank?.distance ?? null);
    const cost =
      rate !== null && steps
        ? `; there and back is about ${Math.max(1, Math.round((steps * 2) / STEPS_A_MINUTE))} minute(s), about ${Math.round(((steps * 2) / STEPS_A_MINUTE) * rate)} gold of hunting at ~${Math.round(rate)} gold a minute`
        : '';
    criteria.visit_banker = `${regear.length ? `Take its spare ${regear.join(', ')} out of the bank box at ${bankLabel}${where} for what is missing on its body, and bank` : 'Bank'} ${gold} carried gold${others.length ? ` and ${others.length} item(s)` : ''}${regear.length ? '' : ` at ${bankLabel}${where}`}${owned}; ${risk}${cost}${others.length ? `; frees about ${weighs(others)} stones` : ''}`;
  }

  if (sellTrip) {
    const sellable = perception.itemsToSell.filter((i) => itemFacts(i.graphic).buyers.length > 0);
    criteria.sell_goods = `Sell ${sellTrip.items} item(s) for about ${sellTrip.gold} gold at ${sellTrip.vendor.name} (~${sellTrip.steps} steps away), the nearest of the shops buying ${sellable.length} carried item(s); what is sold frees about ${weighs(sellable)} stones`;
  }

  const unlootedCorpses = perception.nearbyCorpses.filter(
    (c) => !lootedCorpses.has(c.serial) && !unreachableSerials.has(c.serial)
  );
  if (unlootedCorpses.length > 0) {
    criteria.loot_corpse = `Loot gold and gear from ${unlootedCorpses.length} unlooted corpse(s) nearby before moving on${burden ? `; but ${burden}` : ''}`;
  }

  const remains = perception.ownRemains;
  // A young character's things go to its backpack on death (ServUO YoungDeathNotice): nothing lies there.
  if (remains && !perception.self.isDead && perception.self.youngStatus?.isYoung !== true) {
    criteria.recover_remains = `Go back to its own ${remains.form === 'body' ? 'body' : 'bones'} where it died ${remains.minutesAgo} minute(s) ago (${remains.steps === null ? 'no known way there' : `~${remains.steps} steps away`}), and gather back everything it wore and carried at once: a body lasts 7 minutes, then its bones 7 more, then it is gone`;
  }

  const reachableBeatable = perception.beatableTargets.filter((m) => !unreachableSerials.has(m.serial));
  const weaponLabel = perception.self.equippedWeapon?.name ?? 'bare hands';
  if (reachableBeatable.length > 0 && perception.self.inGuardedZone !== true) {
    const sample = reachableBeatable
      .slice(0, 2)
      .map((m) => `${m.name ?? m.creature?.type ?? 'monster'} (~${m.creature?.gold ?? 0}g)`)
      .join(', ');
    criteria.hunt_monster = `Fight a nearby beatable monster (${sample}) with the ${weaponLabel}: the work of its trade, for combat skill and loot${burden ? `; but ${burden}` : ''}`;
  } else {
    const hg = perception.huntingGrounds.find((g) => !g.recentlyEmpty) ?? perception.nearestHuntingGround;
    criteria.hunt_monster = `${
      hg
        ? `Travel to ${hg.name} (~${hg.distance} steps away, ${hg.creatures.slice(0, 3).join('/')}) to fight monsters with the ${weaponLabel}`
        : `Hunt monsters with the ${weaponLabel}`
    }: the work of its trade, for combat skill and loot${burden ? `; but ${burden}` : ''}`;
  }

  // Always open: going somewhere it has not been instead of the work it knows. Also keeps every
  // choice a real one (System One rejects a choice with fewer than two options).
  criteria.explore = 'Explore somewhere new nearby instead of the places it already knows';

  if (hits !== null && maxHits !== null && hits < maxHits) {
    criteria.observe_and_rest = `Rest out of harm's way until health comes back (${hits}/${maxHits} hits now)`;
  }

  const unjudged = perception.backpackItems.some((i) => i.plan === null || i.plan === 'drop');
  const open = perception.openWearSlots.length
    ? `Nothing is worn on ${perception.openWearSlots.length} place(s) the pack has something for (${perception.openWearSlots.join('; ')}): wear one there`
    : null;
  const judge =
    'decide what to do with each new item in the backpack (keep, bank, equip, sell or drop) and do it where it can be done here';
  if (open || unjudged)
    criteria.assess_pack = open
      ? `${open}${unjudged ? `; then ${judge}` : ''}`
      : `${judge[0]?.toUpperCase()}${judge.slice(1)}`;

  if (only && Object.keys(criteria).some((key) => only.includes(key as IntentKind)))
    for (const key of Object.keys(criteria)) if (!only.includes(key as IntentKind)) delete criteria[key];

  for (const [key, outcome] of lastOutcomes) {
    if (criteria[key]) criteria[key] = `${criteria[key]} (last time: ${outcome})`;
  }

  // Annotate any intent flagged in a detected loop so the model has explicit feedback.
  for (const key of loopState.excludedIntents) {
    if (criteria[key])
      criteria[key] = `${criteria[key]} (recently repeated without progress — prefer a different action)`;
  }

  const state: JsonValue = {
    layer: 'intent',
    lifeGoal: DEFAULT_LIFE_GOAL,
    loopContext: {
      looping: loopState.looping,
      reason: loopState.reason,
      stagnantCycles: loopState.stagnantCycles,
      lastIntent: loopState.recentIntents[loopState.recentIntents.length - 1] ?? null
    },
    lastOutcomes: Object.fromEntries(lastOutcomes),
    ...(trip ? { tripToTown: trip } : {}),
    ...(perception.lastTrip ? { lastTripToTown: perception.lastTrip } : {}),
    perception: perceptionToState(perception)
  };

  // One way left is no choice to ask about.
  const offered = Object.keys(criteria);
  const result =
    offered.length === 1
      ? { provider: 'none', model: 'none', answers: { intent: { choice: offered[0] as string } } }
      : await provider.decide({
          state,
          questions: {
            intent: choice(`Given life goal "${DEFAULT_LIFE_GOAL}", what should the character do right now?`, criteria)
          }
        });

  const kind = result.answers.intent.choice as IntentKind;
  return {
    intent: {
      kind,
      path: [],
      remainingActions: kind === 'explore' || kind === 'observe_and_rest' ? 1 : 3,
      detourBudget: 2,
      stuckCount: 0
    },
    provider: result.provider,
    model: result.model,
    state,
    decision: result.answers
  };
}

export interface SellTrip {
  vendor: KnownPlace;
  steps: number;
  items: number;
  gold: number;
  /** What of the goods it buys. */
  names?: string[];
}

const FULL_DIRECTION_NAMES: Record<string, string> = {
  N: 'North',
  NE: 'Northeast (diagonal)',
  E: 'East',
  SE: 'Southeast (diagonal)',
  S: 'South',
  SW: 'Southwest (diagonal)',
  W: 'West',
  NW: 'Northwest (diagonal)'
};

export async function chooseExploreDestination(
  provider: DecisionProvider,
  perception: WorldPerception,
  worldMap: WorldMap | null,
  loopBreaker: LoopBreaker,
  loopState: LoopCheck
): Promise<{ x: number; y: number; label: string; stopDistance: number; dir: DirectionName } | null> {
  const selfPos = perception.self.position;
  if (!selfPos) return null;

  const facet = perception.self.map ?? 1;
  const pool = perception.passableDirections.length >= 2 ? perception.passableDirections : [...DIRECTION_NAMES];
  const unexplored = new Set(perception.unexploredDirections);
  const dirCriteria: Record<string, string> = {};
  for (const dir of pool) {
    const idx = DIRECTION_NAMES.indexOf(dir);
    const terrain = idx >= 0 && worldMap ? worldMap.describeDirection(facet, selfPos, idx, SIGHT) : null;
    const status = unexplored.has(dir) ? 'unexplored' : 'visited';
    const fullName = FULL_DIRECTION_NAMES[dir] ?? dir;
    const note = loopState.excludedDirections.has(dir) ? ', recently tried/blocked — avoid backtracking' : '';
    dirCriteria[dir] = terrain ? `${fullName} — ${status}, ${terrain} ahead${note}` : `${fullName} — ${status}${note}`;
  }

  const result = await provider.decide({
    state: {
      layer: 'way',
      intent: 'explore',
      position: { x: selfPos.x, y: selfPos.y, z: selfPos.z },
      ground: perception.self.groundKind,
      nearbyTerrain: perception.self.nearbyFeatures,
      passableDirections: pool,
      unexploredDirections: perception.unexploredDirections,
      recentDirections: loopState.recentDirections,
      avoidDirections: [...loopState.excludedDirections]
    },
    questions: {
      direction: choice(
        'Which of the 8 passable compass directions (cardinal or diagonal) should the character head toward?',
        dirCriteria
      )
    }
  });
  const dirName = (result.answers.direction.choice as DirectionName) ?? pool[0] ?? 'N';

  const dirIndex = Math.max(DIRECTION_NAMES.indexOf(dirName), 0);
  const delta = DIRECTION_DELTAS[dirIndex] ?? [0, -1];
  loopBreaker.recordDirection(dirName);

  // Pick a loose destination at the edge of sight (18 tiles), pulling back if unwalkable.
  let targetX = selfPos.x + delta[0] * SIGHT;
  let targetY = selfPos.y + delta[1] * SIGHT;
  if (worldMap) {
    for (let dist = SIGHT; dist >= REACH * 2; dist -= 2) {
      const cx = selfPos.x + delta[0] * dist;
      const cy = selfPos.y + delta[1] * dist;
      if (worldMap.stepTarget(facet, selfPos.z, cx, cy).passable) {
        targetX = cx;
        targetY = cy;
        break;
      }
    }
  }

  return { x: targetX, y: targetY, label: `${dirName} toward (${targetX},${targetY})`, stopDistance: 1, dir: dirName };
}
