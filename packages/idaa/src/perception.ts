import { TileFlag } from '@gemwright/common/assets/tiledata';
import { titled } from '@gemwright/common/game/rules';
import { skillLabel } from '@gemwright/common/game/skills';
import { type Entity, type JournalEntry, Layer, type Position, type WorldView } from '@gemwright/network';

import type { JsonValue } from './ai/types';
import { type EquippedCombat, equippedCombat } from './combat-matchup';
import { heldWeapon, wearsAsGear } from './gear';
import {
  assessCreature,
  CORPSE_GRAPHIC,
  type CreatureAssessment,
  type CreatureThreatLevel,
  type HuntingGroundEntry,
  isAnkhItem,
  isGhostBody,
  isHealerName,
  type KnownBank,
  lookupCreature,
  nearestKnownBank,
  nearestResurrectionSources,
  RESURRECT_GUMP_CLILOC,
  type ResurrectionSource,
  rankedHuntingGrounds,
  type Travel,
  VENDOR_SPOTS
} from './knowledge';
import type { Lesson } from './lessons';
import { isEthereal } from './mount';
import { formatSerial } from './observe';
import { type Death, remainsNow } from './remains';
import type { BeliefRecord } from './store';
import { type HuntingIncome, parseTrip, type Trip } from './trip';
import type { WorldMap } from './world-map';

export const REACH = 2;
export const SIGHT = 18;

export const BELIEF_TTL_MS = {
  mobile_seen: 30_000,
  ground_item_seen: 90_000,
  threat_seen: 30_000,
  blocked_step: 300_000,
  npc_location: 86_400_000
} as const;

export const DIRECTION_NAMES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type DirectionName = (typeof DIRECTION_NAMES)[number];

export const DIRECTION_DELTAS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1]
];

export type NotorietyKind =
  | 'innocent'
  | 'ally'
  | 'attackable'
  | 'criminal'
  | 'enemy'
  | 'murderer'
  | 'invulnerable'
  | 'unknown';

export const ITEM_PLANS = ['keep', 'spare', 'deposit_at_bank', 'equip', 'sell', 'drop'] as const;
export type ItemPlan = (typeof ITEM_PLANS)[number];

/**
 * A stored plan as it holds now. "equip" was a choice against what was worn then, and a "keep" for
 * one piece of gear (keyed by serial) is from before pieces had to earn their place as the spare:
 * both are asked again.
 */
export function planOf(key: string, value: unknown): ItemPlan | null {
  const plan = (value as Record<string, unknown> | null)?.plan;
  if (!(ITEM_PLANS as readonly unknown[]).includes(plan) || plan === 'equip') return null;
  if (plan === 'keep' && !key.startsWith('graphic:')) return null;
  return plan as ItemPlan;
}

/**
 * The plan an item is under: its own, when it has one (null: to be judged again); else the plan for
 * its look, which holds for supplies alone: pieces of gear differ one from the next.
 */
export function planFor(
  plans: ReadonlyMap<string, ItemPlan | null>,
  serialHex: string,
  graphic: number,
  wearable: boolean
): ItemPlan | null {
  if (plans.has(serialHex)) return plans.get(serialHex) ?? null;
  return wearable ? null : (plans.get(`graphic:${graphic}`) ?? null);
}

/** A mobile to get away from: judged deadly, or striking the character. Its colour alone is no reason. */
export const isThreat = (creature: { threatLevel: string } | null, struck: boolean) =>
  struck || creature?.threatLevel === 'deadly';

/** What it may take on: beatable, or risky, weighed in the fight; never harmless or deadly. */
export const isPrey = (level: string) => level === 'beatable' || level === 'risky';

/** A creature that attacks on sight a human's hover names by its title ("Shawn the brigand": a brigand). */
export function creatureByTitle(hover: string | null) {
  const title = hover ? /\b(the [a-z][a-z ]*)$/i.exec(hover)?.[1]?.toLowerCase() : undefined;
  const type = title
    ? titled(title).find((t) => lookupCreature(t, -1)?.type === t && lookupCreature(t, -1)?.aggressive)
    : undefined;
  return type ? lookupCreature(type, -1) : null;
}

/**
 * What to get away from: every creature in sight that could strike, nearest first: threats, prey, the
 * kinds set aside and whatever struck it, however each was judged. Townsfolk and pets are not.
 */
export const dangersIn = (p: Pick<WorldPerception, 'nearbyMobiles'>): PerceivedMobile[] =>
  p.nearbyMobiles
    .filter(
      (m) =>
        m.struckMe ||
        m.isThreat ||
        (m.creature !== null && m.notoriety !== 'innocent' && m.notoriety !== 'invulnerable')
    )
    .sort((a, b) => (a.distance ?? 99) - (b.distance ?? 99));

/** What goes into the bank box: what was judged for it, and the spares, which wait there for need. */
/** What a death would take of what it carries: nothing for a young character (ServUO YoungDeathNotice). */
export const deathCost = (p: { self: { youngStatus: YoungStatus | null } }) =>
  p.self.youngStatus?.isYoung === true
    ? 'a young character keeps everything it carries when it dies'
    : 'whatever is carried is lost on death';

export const toBank = (plan: ItemPlan | null) => plan === 'deposit_at_bank' || plan === 'spare';

/** What a vendor offering to buy it may have: what was judged worth selling or nothing; not what is yet to be judged. */
export const forSale = (plan: ItemPlan | null) => plan === 'sell' || plan === 'drop';

export function classifyNotoriety(notoriety?: number): NotorietyKind {
  switch (notoriety) {
    case 1:
      return 'innocent';
    case 2:
      return 'ally';
    case 3:
      return 'attackable';
    case 4:
      return 'criminal';
    case 5:
      return 'enemy';
    case 6:
      return 'murderer';
    case 7:
      return 'invulnerable';
    default:
      return 'unknown';
  }
}

export interface YoungStatus {
  isYoung: boolean;
  hoursRemaining: number | null;
  endsWhen: string;
}

const KNOWN_CLILOCS = new Map<number, string>([
  [500112, 'You have entered the protection of the town guards.'],
  [500113, 'You have left the protection of the town guards.'],
  [502085, 'You are no longer considered a Young player.'],
  [1010018, 'What do you want to use this on?'],
  [1019067, 'You are in a Young player safe area.']
]);

export function formatJournalText(entry: JournalEntry): string {
  if (entry.text) return entry.text;
  if (entry.cliloc !== undefined) {
    return KNOWN_CLILOCS.get(entry.cliloc) ?? `cliloc:${entry.cliloc}`;
  }
  return '';
}

export function detectYoungStatusChange(
  entry: JournalEntry
): { isYoung: boolean; hoursRemaining: number | null } | null {
  if (entry.cliloc === 502085) return { isYoung: false, hoursRemaining: 0 };
  const text = (entry.text ?? '').toLowerCase();
  if (!text) return null;
  const hoursMatch = text.match(/young player for (\d+) more hours?/);
  if (hoursMatch) {
    const hours = Number.parseInt(hoursMatch[1] ?? '0', 10);
    return { isYoung: true, hoursRemaining: Number.isFinite(hours) ? hours : null };
  }
  if (text.includes('no longer') && text.includes('young')) {
    return { isYoung: false, hoursRemaining: 0 };
  }
  if (text.includes('renounced your') && text.includes('young')) {
    return { isYoung: false, hoursRemaining: 0 };
  }
  return null;
}

export function detectGuardedZoneChange(entry: JournalEntry): boolean | null {
  if (entry.cliloc === 500112) return true;
  if (entry.cliloc === 500113) return false;
  const text = (entry.text ?? '').toLowerCase();
  if (!text) return null;
  if (text.includes('entered the protection') || text.includes('under the protection of the town guards')) return true;
  if (text.includes('left the protection') || text.includes('no longer under the protection')) return false;
  return null;
}

export function isBankerEntity(entity: Entity): boolean {
  if (entity.kind !== 'mobile') return false;
  const name = (entity.name ?? '').toLowerCase();
  if (name.includes('banker') || name.includes('minter')) return true;
  if (entity.properties?.some((p) => p.arguments.toLowerCase().includes('banker'))) return true;
  return false;
}

export function chebyshevDistance(a: Position, b: Position): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function directionToward(from: Position, to: Position): number {
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  for (let dir = 0; dir < DIRECTION_DELTAS.length; dir++) {
    const delta = DIRECTION_DELTAS[dir];
    if (delta && delta[0] === dx && delta[1] === dy) return dir;
  }
  return from.direction & 7;
}

export function cellKey(map: number | null, pos: Position): string {
  return `${map ?? 0}:${Math.floor(pos.x / 8)},${Math.floor(pos.y / 8)}`;
}

export function blockedStepKey(map: number | null, pos: Position, dir: number): string {
  return `${map ?? 0}:${pos.x},${pos.y}:${dir & 7}`;
}

export interface PerceivedMobile {
  serial: number;
  serialHex: string;
  name: string | null;
  graphic: number;
  position: Position | null;
  distance: number | null;
  notoriety: NotorietyKind;
  isThreat: boolean;
  isBanker: boolean;
  isHealer: boolean;
  inspected: boolean;
  creature: CreatureAssessment | null;
  /** It struck the character lately (damage packets): how long ago, and how much all told. */
  struckMe?: { secondsAgo: number; damage: number } | null;
}

export interface PerceivedItem {
  serial: number;
  serialHex: string;
  name: string | null;
  graphic: number;
  position: Position | null;
  distance: number | null;
  amount: number;
  inBackpack: boolean;
  wornLayer: number | null;
  tried: boolean;
  plan: ItemPlan | null;
}

export interface KnownPlace {
  key: string;
  role: string;
  name: string;
  position: { x: number; y: number; z: number };
  /** A vendor's kinds (Armorer, Mage): what it buys follows from them. */
  types?: string[];
}

export interface WorldPerception {
  self: {
    serial: number | null;
    serialHex: string | null;
    name: string;
    trade: string | null;
    map: number | null;
    position: Position | null;
    groundKind: string | null;
    nearbyFeatures: string[];
    inGuardedZone: boolean | null;
    isDead: boolean;
    youngStatus: YoungStatus | null;
    wildernessDanger: boolean;
    hits: number | null;
    maxHits: number | null;
    mana: number | null;
    maxMana: number | null;
    stamina: number | null;
    maxStamina: number | null;
    canRun: boolean;
    gold: number | null;
    /** Gold counted in the bank box the last time it was open. */
    bankedGold: number | null;
    weight: number | null;
    maxWeight: number | null;
    warMode: boolean;
    equippedWeapon: PerceivedItem | null;
    combat?: EquippedCombat | null;
    topSkills: { id: number; name: string; value: number }[];
  };
  nearbyMobiles: PerceivedMobile[];
  beatableTargets: PerceivedMobile[];
  threats: PerceivedMobile[];
  /** Those in sight that struck the character lately, whatever they were judged. */
  attackers: PerceivedMobile[];
  bankers: PerceivedMobile[];
  healersInSight: PerceivedMobile[];
  ankhsInSight: PerceivedItem[];
  resurrectionSources: ResurrectionSource[];
  resurrectionGump: { key: string; serial: number; id: number } | null;
  knownBankers: KnownPlace[];
  knownVendors: KnownPlace[];
  /** The trip to town under way, and how the last one went, from memory. */
  trip: Trip | null;
  lastTrip: JsonValue | null;
  /** Vendors near it that can teach its build's skills, best first, while it trains with few (set by live.ts). */
  lessonPlaces?: { vendor: KnownPlace; steps: number | null; lessons: Lesson[] }[];
  /** Vendors it has taken lessons from in all. */
  trainersUsed?: number;
  /** Spares kept in its bank box for places now empty on its body, by name (set by live.ts). */
  sparesForEmptyPlaces?: string[];
  /** Its own remains where it last died, while they last: body or bones, and the steps there. */
  ownRemains: (NonNullable<ReturnType<typeof remainsNow>> & { steps: number | null }) | null;
  huntingIncome: HuntingIncome | null;
  nearestBank: (KnownBank & { distance: number }) | null;
  huntingGrounds: (HuntingGroundEntry & {
    distance: number;
    recentlyEmpty: boolean;
    kills: number;
    emptyVisits: number;
  })[];
  nearestHuntingGround:
    | (HuntingGroundEntry & { distance: number; recentlyEmpty: boolean; kills: number; emptyVisits: number })
    | null;
  nearbyItems: PerceivedItem[];
  nearbyCorpses: PerceivedItem[];
  backpackItems: PerceivedItem[];
  itemsToBank: PerceivedItem[];
  itemsToSell: PerceivedItem[];
  /** Empty places on the body the pack has something for (filled in by the loop). */
  openWearSlots: string[];
  openGumps: { key: string; serial: number; id: number }[];
  blockedDirectionsHere: DirectionName[];
  passableDirections: DirectionName[];
  unexploredDirections: DirectionName[];
  recentJournal: { name: string; text: string }[];
  lessons: { key: string; summary: string; confidence: number; count: number }[];
}

export function buildPerception(options: {
  world: WorldView;
  characterName: string;
  trade?: string | null;
  beliefs: BeliefRecord[];
  inGuardedZone: boolean | null;
  youngInfo?: { isYoung: boolean; hoursRemaining: number | null } | null;
  worldMap?: WorldMap | null;
  creatureLevels?: ReadonlyMap<string, CreatureThreatLevel>;
  /** Creature kinds the character lost to and is not yet strong enough to fight again. */
  avoidTypes?: ReadonlySet<string>;
  /** Steps of the way to a place; without it, no place is known to be reachable. */
  travel?: Travel;
  /** Who struck the character lately, from the damage it took: when last, and how much all told. */
  struckBy?: ReadonlyMap<number, { at: number; damage: number }>;
}): WorldPerception {
  const {
    world,
    characterName,
    trade = null,
    beliefs,
    inGuardedZone,
    youngInfo,
    worldMap,
    creatureLevels,
    avoidTypes,
    travel = () => null,
    struckBy
  } = options;
  const selfSerial = world.serial;
  const selfPos = world.position ? { ...world.position } : null;

  const itemPlans = new Map<string, ItemPlan | null>();
  const exploredCells = new Set<string>();
  const blockedKeys = new Set<string>();
  const inspectedMobiles = new Set<string>();
  const emptyGroundNames = new Set<string>();
  const groundHistory = new Map<string, { kills: number; emptyVisits: number }>();
  const knownBankers: KnownPlace[] = [];
  const knownVendors: KnownPlace[] = [];
  let trip: Trip | null = null;
  let lastTrip: JsonValue | null = null;
  let death: Death | null = null;
  let huntingIncome: HuntingIncome | null = null;
  let bankedGold: number | null = null;
  const lessons: WorldPerception['lessons'] = [];

  for (const belief of beliefs) {
    if (belief.kind === 'item_behavior') {
      itemPlans.set(belief.key, planOf(belief.key, belief.value));
    } else if (belief.kind === 'explored_cell') {
      exploredCells.add(belief.key);
    } else if (belief.kind === 'blocked_step') {
      blockedKeys.add(belief.key);
    } else if (belief.kind === 'hunting_ground_empty') {
      emptyGroundNames.add(belief.key);
    } else if (belief.kind === 'hunting_income') {
      const v = belief.value as Partial<HuntingIncome> | null;
      if (typeof v?.gold === 'number' && typeof v.minutes === 'number')
        huntingIncome = { gold: v.gold, minutes: v.minutes };
    } else if (belief.kind === 'town_trip') {
      if (belief.key === 'current') trip = parseTrip(belief.value);
      else if (belief.key === 'last') lastTrip = (belief.value as JsonValue) ?? null;
    } else if (belief.kind === 'own_corpse') {
      const v = belief.value as Partial<Death> | null;
      if (typeof v?.x === 'number' && typeof v.y === 'number' && typeof v.diedAt === 'number')
        death = { x: v.x, y: v.y, z: v.z ?? 0, diedAt: v.diedAt };
    } else if (belief.kind === 'bank_balance') {
      const val = belief.value as { gold?: unknown } | null;
      if (typeof val?.gold === 'number') bankedGold = val.gold;
    } else if (belief.kind === 'hunting_ground_history') {
      const val = belief.value as Record<string, unknown> | null;
      const kills = typeof val?.kills === 'number' ? val.kills : 0;
      const emptyVisits = typeof val?.emptyVisits === 'number' ? val.emptyVisits : 0;
      groundHistory.set(belief.key, { kills, emptyVisits });
    } else if (belief.kind === 'npc_location') {
      const val = belief.value as Record<string, unknown> | null;
      const pos = val?.position as { x?: number; y?: number; z?: number } | undefined;
      if (
        val?.role === 'vendor' &&
        Array.isArray(val.types) &&
        pos &&
        typeof pos.x === 'number' &&
        typeof pos.y === 'number'
      ) {
        knownVendors.push({
          key: belief.key,
          role: 'vendor',
          name: typeof val.name === 'string' ? val.name : 'vendor',
          position: { x: pos.x, y: pos.y, z: typeof pos.z === 'number' ? pos.z : 0 },
          types: val.types.filter((t): t is string => typeof t === 'string')
        });
        continue;
      }
      if (val?.role === 'banker' && pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
        knownBankers.push({
          key: belief.key,
          role: 'banker',
          name: typeof val.name === 'string' ? val.name : 'Banker',
          position: { x: pos.x, y: pos.y, z: typeof pos.z === 'number' ? pos.z : 0 }
        });
      }
      lessons.push({
        key: belief.key,
        summary: typeof belief.value === 'string' ? belief.value : JSON.stringify(belief.value),
        confidence: Number(belief.confidence.toFixed(2)),
        count: belief.evidenceCount
      });
    } else if (belief.kind === 'action_lesson') {
      if (belief.key.startsWith('inspect:')) inspectedMobiles.add(belief.key.slice('inspect:'.length));
      lessons.push({
        key: belief.key,
        summary: typeof belief.value === 'string' ? belief.value : JSON.stringify(belief.value),
        confidence: Number(belief.confidence.toFixed(2)),
        count: belief.evidenceCount
      });
    }
  }

  const wornEntities = selfSerial !== null ? world.childrenOf(selfSerial) : [];
  const backpackEntity = wornEntities.find((e) => e.layer === Layer.Backpack);
  const backpackEntities = backpackEntity ? world.childrenOf(backpackEntity.serial) : [];

  const resolveItemName = (entity: Entity): string | null => {
    if (entity.name) return entity.name;
    const fromTiledata = worldMap?.itemName(entity.graphic);
    return fromTiledata || null;
  };

  const toItem = (entity: Entity, inBackpack: boolean, wornLayer: number | null): PerceivedItem => {
    const serialHex = formatSerial(entity.serial);
    const tried = itemPlans.has(serialHex) || itemPlans.has(`graphic:${entity.graphic}`);
    // Its own mount is kept, never judged as goods.
    const plan = isEthereal(entity.graphic)
      ? 'keep'
      : planFor(
          itemPlans,
          serialHex,
          entity.graphic,
          !!worldMap && !!(worldMap.itemTile(entity.graphic).flags & TileFlag.Wearable)
        );
    return {
      serial: entity.serial,
      serialHex,
      name: resolveItemName(entity),
      graphic: entity.graphic,
      position: entity.position ? { ...entity.position } : null,
      distance: selfPos && entity.position ? chebyshevDistance(selfPos, entity.position) : null,
      amount: entity.amount ?? 1,
      inBackpack,
      wornLayer,
      tried,
      plan
    };
  };

  // Shops a player knows from the wiki, after the vendors it has met itself.
  for (const spot of VENDOR_SPOTS)
    knownVendors.push({
      key: `spawn:${spot.type}@${spot.x},${spot.y}`,
      role: 'vendor',
      name: ((kind) => `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`)(
        spot.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
      ),
      position: { x: spot.x, y: spot.y, z: spot.z },
      types: [spot.type]
    });
  const weaponEntity = heldWeapon(wornEntities);
  const equippedWeapon = weaponEntity ? toItem(weaponEntity, false, weaponEntity.layer ?? null) : null;
  const backpackItems = backpackEntities.map((e) => toItem(e, true, null));
  const itemsToBank = backpackItems.filter((i) => toBank(i.plan));
  const itemsToSell = backpackItems.filter((i) => i.plan === 'sell');

  const nearbyMobiles: PerceivedMobile[] = [];
  const nearbyItems: PerceivedItem[] = [];
  const allWorldItems: Entity[] = [];

  for (const entity of world.entities.values()) {
    if (entity.serial === selfSerial) continue;
    if (entity.kind === 'item' && entity.parent === undefined && entity.position) {
      const dist = selfPos ? chebyshevDistance(selfPos, entity.position) : null;
      if (dist !== null && dist > SIGHT) continue;
      allWorldItems.push(entity);
    }
  }

  const canSee = (pos: Position | undefined): boolean => {
    if (!pos || !selfPos || !worldMap || world.map === null) return true;
    return worldMap.hasLineOfSight(world.map, selfPos, pos, allWorldItems);
  };

  for (const entity of world.entities.values()) {
    if (entity.serial === selfSerial) continue;
    if (entity.kind === 'mobile') {
      const dist = selfPos && entity.position ? chebyshevDistance(selfPos, entity.position) : null;
      // The client shows mobiles through walls within view range; reaching and striking need sight, not knowing.
      if (dist !== null && dist > SIGHT) continue;
      const propName = entity.properties?.[0]?.arguments?.replace(/\t+/g, ' ').trim() || null;
      const mobileName = entity.name ?? propName;
      const notoriety = classifyNotoriety(entity.notoriety);
      const creature =
        assessCreature(mobileName, entity.graphic, creatureLevels) ??
        assessCreature(creatureByTitle(propName)?.type, -1, creatureLevels);
      const threat = isThreat(creature, struckBy?.has(entity.serial) ?? false);
      const serialHex = formatSerial(entity.serial);
      nearbyMobiles.push({
        serial: entity.serial,
        serialHex,
        name: mobileName,
        graphic: entity.graphic,
        position: entity.position ? { ...entity.position } : null,
        distance: dist,
        notoriety,
        isThreat: threat,
        isBanker: isBankerEntity(entity),
        isHealer: isHealerName(entity.name, entity.properties),
        inspected: inspectedMobiles.has(serialHex) || Boolean(entity.name && entity.properties),
        creature,
        struckMe: ((blow) =>
          blow ? { secondsAgo: Math.round((Date.now() - blow.at) / 1000), damage: blow.damage } : null)(
          struckBy?.get(entity.serial)
        )
      });
    } else if (entity.parent === undefined && entity.position) {
      const dist = selfPos ? chebyshevDistance(selfPos, entity.position) : null;
      if (dist !== null && dist > SIGHT) continue;
      if (!canSee(entity.position)) continue;
      nearbyItems.push(toItem(entity, false, null));
    }
  }

  nearbyMobiles.sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));
  nearbyItems.sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));

  const terrainSummary =
    selfPos && world.map !== null && worldMap
      ? worldMap.summarizeSurroundings(world.map, selfPos, allWorldItems)
      : null;

  const passableSet = terrainSummary ? new Set(terrainSummary.passableDirections) : null;
  const blockedDirectionsHere: DirectionName[] = [];
  const passableDirections: DirectionName[] = [];
  const unexploredDirections: DirectionName[] = [];

  if (selfPos) {
    for (let dir = 0; dir < 8; dir++) {
      const name = DIRECTION_NAMES[dir];
      const delta = DIRECTION_DELTAS[dir];
      if (!name || !delta) continue;
      const tileBlocked = passableSet !== null && !passableSet.has(dir);
      const beliefBlocked = blockedKeys.has(blockedStepKey(world.map, selfPos, dir));
      if (tileBlocked || beliefBlocked) {
        blockedDirectionsHere.push(name);
      } else {
        passableDirections.push(name);
        const probe: Position = {
          x: selfPos.x + delta[0] * 10,
          y: selfPos.y + delta[1] * 10,
          z: selfPos.z,
          direction: dir
        };
        if (!exploredCells.has(cellKey(world.map, probe))) {
          unexploredDirections.push(name);
        }
      }
    }
  }

  const youngStatus: YoungStatus | null = youngInfo
    ? {
        isYoung: youngInfo.isYoung,
        hoursRemaining: youngInfo.hoursRemaining,
        endsWhen: youngInfo.isYoung
          ? 'Ends after 40 hours of game time, if renounced, or on gaining a murder count; skills never end it on this shard. While Young, monsters will not aggro unless attacked first.'
          : 'Young protection has ended; hostile monsters outside guarded zones will attack on sight.'
      }
    : null;

  const isProtectedYoung = youngStatus?.isYoung === true;
  const isWarMode = (serial: number) => Boolean((world.entities.get(serial)?.flags ?? 0) & 0x40);
  const nearbyHostiles = nearbyMobiles.filter(
    (m) =>
      m.notoriety === 'attackable' &&
      (m.distance ?? SIGHT + 1) <= SIGHT &&
      (m.creature?.aggressive === true || isWarMode(m.serial))
  );
  const wildernessDanger = inGuardedZone === false && !isProtectedYoung && nearbyHostiles.length > 0;
  const attackers = nearbyMobiles.filter((m) => m.struckMe);
  const threats = nearbyMobiles.filter(
    (m) => m.isThreat || (wildernessDanger && nearbyHostiles.includes(m) && m.creature?.threatLevel !== 'beatable')
  );

  const topSkills = [...world.skills.entries()]
    .filter(([, info]) => info.value > 0)
    .sort((a, b) => b[1].value - a[1].value)
    .slice(0, 6)
    .map(([id, info]) => ({
      id,
      name: skillLabel(id),
      value: info.value
    }));

  const recentJournal = world.journal.slice(-6).map((entry) => ({
    name: entry.name || 'system',
    text: formatJournalText(entry)
  }));

  const openGumps = [...world.gumps.entries()].map(([key, g]) => ({
    key,
    serial: g.serial,
    id: g.id,
    layout: g.layout
  }));
  const resurrectionGumpRaw = openGumps.find((g) => g.layout.includes(RESURRECT_GUMP_CLILOC)) ?? null;
  const resurrectionGump = resurrectionGumpRaw
    ? { key: resurrectionGumpRaw.key, serial: resurrectionGumpRaw.serial, id: resurrectionGumpRaw.id }
    : null;

  const st = world.status;
  const selfEntity = selfSerial !== null ? world.entities.get(selfSerial) : undefined;
  const isDead = (st !== null && st.hits === 0) || isGhostBody(selfEntity?.graphic);
  const canRun = isDead || (st && st.maxStamina > 0 ? st.stamina / st.maxStamina >= 0.05 : true);

  const beatableTargets = nearbyMobiles.filter(
    (m) =>
      !m.isBanker &&
      !m.isHealer &&
      (m.notoriety === 'attackable' || m.notoriety === 'criminal' || m.notoriety === 'murderer') &&
      !!m.creature &&
      isPrey(m.creature.threatLevel) &&
      !avoidTypes?.has(m.creature.type) &&
      ((m.creature.aggressive && m.creature.gold > 0) || isWarMode(m.serial))
  );
  const healersInSight = nearbyMobiles.filter((m) => m.isHealer);
  const ankhsInSight = nearbyItems.filter((i) => isAnkhItem(i.graphic, i.name));
  const resurrectionSources = selfPos ? nearestResurrectionSources(travel, 6) : [];
  const nearbyCorpses = nearbyItems.filter((i) => i.graphic === CORPSE_GRAPHIC);
  const nearestBank = selfPos ? nearestKnownBank(travel) : null;
  const huntingGrounds = selfPos
    ? rankedHuntingGrounds(travel).map((g) => {
        const hist = groundHistory.get(g.name);
        return {
          ...g,
          recentlyEmpty: emptyGroundNames.has(g.name),
          kills: hist?.kills ?? 0,
          emptyVisits: hist?.emptyVisits ?? 0
        };
      })
    : [];
  const huntingGround = huntingGrounds[0] ?? null;

  const remains = death ? remainsNow(death) : null;
  const ownRemains = remains ? { ...remains, steps: travel(remains) } : null;

  return {
    self: {
      serial: selfSerial,
      serialHex: selfSerial !== null ? formatSerial(selfSerial) : null,
      name: characterName,
      trade,
      map: world.map,
      position: selfPos,
      groundKind: terrainSummary?.groundKind ?? null,
      nearbyFeatures: terrainSummary?.nearbyFeatures ?? [],
      inGuardedZone,
      isDead,
      youngStatus,
      wildernessDanger,
      hits: st?.hits ?? null,
      maxHits: st?.maxHits ?? null,
      mana: st?.mana ?? null,
      maxMana: st?.maxMana ?? null,
      stamina: st?.stamina ?? null,
      maxStamina: st?.maxStamina ?? null,
      canRun,
      gold: st?.gold ?? null,
      bankedGold,
      weight: st?.weight ?? null,
      maxWeight: st?.maxWeight ?? null,
      warMode: world.warMode,
      equippedWeapon,
      combat: equippedCombat(
        world,
        wornEntities.filter((item) => item.layer && wearsAsGear(item.layer)),
        weaponEntity
      ),
      topSkills
    },
    nearbyMobiles,
    beatableTargets,
    threats,
    attackers,
    bankers: nearbyMobiles.filter((m) => m.isBanker),
    healersInSight,
    ankhsInSight,
    resurrectionSources,
    resurrectionGump,
    knownBankers,
    knownVendors,
    trip,
    lastTrip,
    ownRemains,
    huntingIncome,
    nearestBank,
    huntingGrounds,
    nearestHuntingGround: huntingGround,
    nearbyItems,
    nearbyCorpses,
    backpackItems,
    itemsToBank,
    itemsToSell,
    openWearSlots: [],
    openGumps: openGumps.map(({ key, serial, id }) => ({ key, serial, id })),
    blockedDirectionsHere,
    passableDirections,
    unexploredDirections,
    recentJournal,
    lessons: lessons.slice(0, 8)
  };
}

/** How much of everything the character owns in gold it carries, as a percentage; null until the bank was seen. */
export function wealthShare(carried: number, banked: number | null): number | null {
  if (banked === null) return null;
  const total = carried + banked;
  return total > 0 ? Math.round((carried / total) * 100) : 0;
}

export function perceptionToState(p: WorldPerception): JsonValue {
  const hpPct =
    p.self.hits !== null && p.self.maxHits !== null && p.self.maxHits > 0
      ? Math.round((p.self.hits / p.self.maxHits) * 100)
      : 100;
  const stamPct =
    p.self.stamina !== null && p.self.maxStamina !== null && p.self.maxStamina > 0
      ? Math.round((p.self.stamina / p.self.maxStamina) * 100)
      : 100;
  const healthStatus = hpPct <= 20 ? 'critical_danger_of_dying' : hpPct < 75 ? 'injured' : 'healthy';

  return {
    identity: {
      name: p.self.name,
      trade: p.self.trade ?? 'adventurer'
    },
    skills: p.self.topSkills.map((s) => `${s.name}: ${s.value}`),
    items: {
      equippedWeapon: p.self.equippedWeapon?.name ?? null,
      carriedGold: p.self.gold ?? 0,
      onDeath: deathCost(p),
      bankedGold: p.self.bankedGold,
      carriedShareOfAllGold: wealthShare(p.self.gold ?? 0, p.self.bankedGold),
      hasUnbankedValuablesToDeposit: p.itemsToBank.length > 0,
      itemsToBank: p.itemsToBank.map((i) => `${i.name ?? `0x${i.graphic.toString(16)}`} x${i.amount}`),
      itemsToSell: p.itemsToSell.map((i) => `${i.name ?? `0x${i.graphic.toString(16)}`} x${i.amount}`),
      carriedWeight:
        p.self.weight !== null && p.self.maxWeight !== null ? `${p.self.weight}/${p.self.maxWeight} stones` : null,
      unassessedBackpackItems: p.backpackItems.filter((i) => i.plan === null).length
    },
    condition: {
      healthStatus,
      healthPercent: hpPct,
      staminaPercent: stamPct,
      hits: p.self.hits !== null && p.self.maxHits !== null ? `${p.self.hits}/${p.self.maxHits}` : null,
      stamina: p.self.stamina !== null && p.self.maxStamina !== null ? `${p.self.stamina}/${p.self.maxStamina}` : null,
      inGuardedTown: p.self.inGuardedZone,
      youngProtected: p.self.youngStatus?.isYoung ?? null,
      deadlyThreatNearby: p.threats.length > 0 || p.self.wildernessDanger
    },
    surroundings: {
      beatableMonstersInSight: p.beatableTargets.slice(0, 4).map((m) => ({
        name: m.name ?? m.creature?.type ?? m.serialHex,
        distance: m.distance,
        hits: m.creature?.hits ?? null,
        probableGold: m.creature?.gold ?? 0
      })),
      corpsesInSight: p.nearbyCorpses.length,
      threatsInSight: p.threats.slice(0, 3).map((m) => ({
        name: m.name ?? m.serialHex,
        distance: m.distance,
        threat: m.creature?.threatLevel ?? m.notoriety
      })),
      bankersInSight: p.bankers.length
    },
    knownPlaces: {
      nearestBank: p.nearestBank ? { name: p.nearestBank.name, distance: p.nearestBank.distance } : null,
      nearestHuntingGround: p.nearestHuntingGround
        ? { name: p.nearestHuntingGround.name, steps: p.nearestHuntingGround.distance }
        : null
    }
  };
}
