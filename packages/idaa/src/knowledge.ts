import { inRect, type Rect } from '@gemwright/common/game/regions';
import { creatures, graphicsOf, races } from '@gemwright/common/game/rules';
import { Bank } from '@gemwright/network/replies';

import groundsJson from '../catalogs/grounds.json';
import vendorCatalogJson from '../catalogs/vendors.json';
import worldCatalogJson from '../catalogs/world.json';
import type { VendorSpot } from './build-vendors';
import { DEFAULT_ALLOWED_CITIES } from './character';

export const DEFAULT_LIFE_GOAL = 'getting stronger, richer, through its trade, without dying';
export const CORPSE_GRAPHIC = 0x2006;
export const GOLD_GRAPHIC = 0x0eed;
export const RESURRECT_GUMP_CLILOC = '1011022';

export const GHOST_BODIES: ReadonlySet<number> = new Set(races.flatMap((r) => [r.maleGhost, r.femaleGhost]));
export const ANKH_GRAPHICS: ReadonlySet<number> = new Set([...graphicsOf('AnkhWest'), ...graphicsOf('AnkhNorth')]);

export function isGhostBody(graphic: number | null | undefined): boolean {
  return graphic !== null && graphic !== undefined && GHOST_BODIES.has(graphic);
}

export function isAnkhItem(graphic: number, name?: string | null): boolean {
  if (ANKH_GRAPHICS.has(graphic)) return true;
  return Boolean(name?.toLowerCase().includes('ankh'));
}

export function isHealerName(name?: string | null, properties?: readonly { arguments: string }[]): boolean {
  if (name?.toLowerCase().includes('healer')) return true;
  if (properties?.some((p) => p.arguments.toLowerCase().includes('healer'))) return true;
  return false;
}

export type CreatureThreatLevel = 'harmless' | 'beatable' | 'risky' | 'deadly' | 'unjudged';

export interface CreatureAssessment {
  type: string;
  hits: [number, number] | null;
  damage: [number, number] | null;
  tactics: number;
  wrestling: number;
  magery: number;
  poison: number;
  gold: number;
  aggressive: boolean;
  threatLevel: CreatureThreatLevel;
}

export interface KnownBank {
  name: string;
  city: string;
  x: number;
  y: number;
}

export interface CityCatalogEntry {
  name: string;
  /** The town and the grounds about it: the outermost region holding it (ServUO Data/Regions.xml; New Haven: Haven Island). */
  area: Rect[];
  banks: { name: string; x: number; y: number }[];
  healer?: { x: number; y: number };
  moongate?: { x: number; y: number };
}

/** A hunting ground (catalogs/grounds.json, scripts/grounds.ts): spawners of hostile creatures a short walk apart. */
export interface HuntingGroundEntry {
  name: string;
  x: number;
  y: number;
  z: number;
  /** How many of its creatures the shard keeps alive there at once. */
  atOnce: number;
  /** What lives there, the most numerous first. */
  creatures: string[];
}

export interface DungeonEntry {
  name: string;
  x: number;
  y: number;
  minSkill: number;
  creatures: string[];
}

export interface ShrineEntry {
  name: string;
  x: number;
  y: number;
}

export interface ResurrectionSource {
  kind: 'healer' | 'ankh';
  name: string;
  x: number;
  y: number;
  distance: number;
}

export interface WorldCatalog {
  schemaVersion: number;
  facet: string;
  cities: CityCatalogEntry[];
  /** Where the town guards keep the peace (ServUO Data/Regions.xml: its guarded regions in Trammel). */
  guarded: { name: string; area: Rect[] }[];
  dungeons: DungeonEntry[];
  shrines: ShrineEntry[];
}

export const WORLD_CATALOG: WorldCatalog = worldCatalogJson as WorldCatalog;
/** Every Trammel hunting ground outside the dungeons. */
export const HUNTING_GROUNDS: readonly HuntingGroundEntry[] = groundsJson.grounds;
/** Where each kind of shopkeeper stands in Trammel, from ServUO's spawners (build-vendors.ts). */
export const VENDOR_SPOTS: readonly VendorSpot[] = vendorCatalogJson.vendors;

export const KNOWN_BANKS: readonly KnownBank[] = WORLD_CATALOG.cities.flatMap((city) =>
  city.banks.map((bank) => ({ name: bank.name, city: city.name, x: bank.x, y: bank.y }))
);

// The cities the character makes its home (Britain, Minoc, New Haven): where it is most likely
// found, never kept to. Each holds its grounds about it and a short walk out (as packages/ai's
// atlas.within reckons a city).
const HOME_CITIES = WORLD_CATALOG.cities.filter((city) =>
  (DEFAULT_ALLOWED_CITIES as readonly string[]).includes(city.name)
);
const HOME_REACH = 100;

/** The home city a spot lies by, if any. */
export const homeCityAt = (p: { x: number; y: number }) =>
  HOME_CITIES.find((city) =>
    city.area.some(
      (r) =>
        p.x >= r.x - HOME_REACH &&
        p.x < r.x + r.width + HOME_REACH &&
        p.y >= r.y - HOME_REACH &&
        p.y < r.y + r.height + HOME_REACH
    )
  )?.name ?? null;

/** Whether the town guards keep the peace on a spot. */
export const guardedAt = (p: { x: number; y: number }) =>
  WORLD_CATALOG.guarded.some((region) => region.area.some((rect) => inRect(rect, p)));

/** Where bankers stand around (ServUO's banker spawners, build-vendors.ts): what a player knows of a bank. */
export const BANKER_SPOTS: readonly { x: number; y: number; z: number; range: number }[] = vendorCatalogJson.bankers;

/**
 * Whether the banker answered "bank" with the box: ServUO labels the opened box over the character
 * ("Bank container has 2 items, 8 stones"). A box remembered from an earlier visit is no answer.
 */
export const bankOpened = (heard: readonly { text?: string }[]) =>
  heard.some((entry) => /^Bank container has \d+ items?/i.test(entry.text ?? ''));

/**
 * The balance a banker reported to "balance" (ServUO Banker.cs): 1042759 with one amount, or
 * with AccountGold 1155855 with platinum and gold, one platinum being 1,000,000,000 gold.
 */
export function reportedBankGold(cliloc: number | undefined, argumentsText: string | undefined): number | undefined {
  if ((cliloc !== Bank.balance && cliloc !== Bank.accountBalance) || argumentsText === undefined) return undefined;
  const amounts = argumentsText
    .split('\t')
    .map((f) => (/^\d[\d,]*$/.test(f) ? Number(f.replaceAll(',', '')) : Number.NaN));
  if (amounts.some((amount) => !Number.isSafeInteger(amount))) return undefined;
  if (cliloc === Bank.balance && amounts.length === 1) return amounts[0];
  if (cliloc === Bank.accountBalance && amounts.length === 2)
    return (amounts[0] ?? 0) * 1_000_000_000 + (amounts[1] ?? 0);
  return undefined;
}

/**
 * Steps of the way from where the character stands to a place: walking, moongates and teleporters
 * included (way.ts); null when no way there is known. Places are never measured in a straight line:
 * water, walls and mountains lie between most of them.
 */
export type Travel = (to: { x: number; y: number; z?: number }) => number | null;

const reachable = <T extends { x: number; y: number }>(places: readonly T[], travel: Travel) =>
  places
    .map((p) => ({ ...p, distance: travel(p) }))
    .filter((p): p is T & { distance: number } => p.distance !== null)
    .sort((a, b) => a.distance - b.distance);

export function nearestKnownBank(travel: Travel): (KnownBank & { distance: number }) | null {
  return reachable(KNOWN_BANKS, travel)[0] ?? null;
}

/** Every hunting ground there is a way to, with the steps of that way, nearest first. */
export function rankedHuntingGrounds(travel: Travel): (HuntingGroundEntry & { distance: number })[] {
  return reachable(HUNTING_GROUNDS, travel);
}

export function nearestHuntingGround(
  travel: Travel,
  excludeNames?: ReadonlySet<string>
): (HuntingGroundEntry & { distance: number }) | null {
  return rankedHuntingGrounds(travel).find((g) => !excludeNames?.has(g.name)) ?? null;
}

export function nearestResurrectionSources(travel: Travel, limit = 6): ResurrectionSource[] {
  const sources: Omit<ResurrectionSource, 'distance'>[] = [];
  for (const city of WORLD_CATALOG.cities) {
    if (city.healer) sources.push({ kind: 'healer', name: `${city.name} Healer`, x: city.healer.x, y: city.healer.y });
  }
  for (const shrine of WORLD_CATALOG.shrines ?? []) {
    sources.push({ kind: 'ankh', name: shrine.name, x: shrine.x, y: shrine.y });
  }
  return reachable(sources, travel).slice(0, limit) as ResurrectionSource[];
}

type CreatureEntry = (typeof creatures)[number];

const creaturesByName = new Map<string, CreatureEntry>();
const creaturesByBody = new Map<number, CreatureEntry[]>();

function normalizeCreatureName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^(an?|the)\s+/, '');
}

for (const c of creatures) {
  if (c.name) {
    const key = normalizeCreatureName(c.name);
    if (!creaturesByName.has(key)) creaturesByName.set(key, c);
  }
  const typeKey = c.type.toLowerCase();
  if (!creaturesByName.has(typeKey)) creaturesByName.set(typeKey, c);
  for (const body of c.bodies) {
    const list = creaturesByBody.get(body) ?? [];
    list.push(c);
    creaturesByBody.set(body, list);
  }
}

export function lookupCreature(name: string | null | undefined, graphic: number): CreatureEntry | null {
  if (name) {
    const byName = creaturesByName.get(normalizeCreatureName(name));
    if (byName) return byName;
  }
  const byBody = creaturesByBody.get(graphic);
  if (!byBody || byBody.length === 0) return null;
  // A body several creatures share says nothing without a name: unknown until its name arrives.
  return byBody.length === 1 ? (byBody[0] ?? null) : null;
}

/**
 * A mobile's ServUO creature facts, and how dangerous the character judged that kind of creature
 * (`creature-judge.ts`); `unjudged` until it has.
 */
export function assessCreature(
  name: string | null | undefined,
  graphic: number,
  levels: ReadonlyMap<string, CreatureThreatLevel> = new Map()
): CreatureAssessment | null {
  const entry = lookupCreature(name, graphic);
  if (!entry) return null;

  const hits: [number, number] | null =
    entry.hits && entry.hits.length >= 2 ? [entry.hits[0] ?? 0, entry.hits[1] ?? 0] : null;
  const damage: [number, number] | null =
    entry.damage && entry.damage.length >= 2 ? [entry.damage[0] ?? 0, entry.damage[1] ?? 0] : null;
  const threatLevel = levels.get(entry.type) ?? 'unjudged';

  return {
    type: entry.type,
    hits,
    damage,
    tactics: entry.tactics,
    wrestling: entry.wrestling,
    magery: entry.magery,
    poison: entry.poison,
    gold: entry.gold,
    aggressive: entry.aggressive,
    threatLevel
  };
}

/** What one kill at a hunting ground drops, its creatures' loot gold averaged; null with none known. */
export function goldAKill(ground: { creatures: readonly string[] }): number | null {
  const golds = ground.creatures.flatMap((name) => {
    const gold = lookupCreature(name, -1)?.gold;
    return gold ? [gold] : [];
  });
  return golds.length ? Math.round(golds.reduce((a, b) => a + b, 0) / golds.length) : null;
}
