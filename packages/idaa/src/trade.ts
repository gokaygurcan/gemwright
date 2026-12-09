import { buys, npcTypes, shopPrices, titled, typesLooking, weightOf } from '@gemwright/common/game/rules';
import type { Entity } from '@gemwright/network';

/** What a player who read the wiki knows of an item by its look: who buys it, for how much, how heavy it is. */
export interface ItemFacts {
  types: string[];
  buyers: string[];
  pays: number;
  weight: number | null;
}

const buyersOf = new Map<string, string[]>();
const vendorsBuying = (type: string) => {
  let found = buyersOf.get(type);
  if (!found) {
    found = npcTypes.filter((npc) => buys(npc).some((offer) => offer.type === type));
    buyersOf.set(type, found);
  }
  return found;
};

export function itemFacts(graphic: number): ItemFacts {
  const types = [...typesLooking(graphic)];
  const bought = types.filter((type) => vendorsBuying(type).length > 0);
  const weights = types.map((type) => weightOf(type)).filter((w): w is number => typeof w === 'number');
  return {
    types,
    buyers: [...new Set(bought.flatMap(vendorsBuying))],
    pays: Math.max(0, ...bought.map((type) => shopPrices(type).pays)),
    weight: weights.length ? Math.max(...weights) : null
  };
}

/** The vendor kinds a townsperson's title names ("Lukina the tinker": Tinker), from its name or properties. */
export function vendorTypes(entity: Entity): string[] {
  if (entity.kind !== 'mobile') return [];
  const texts = [entity.name ?? '', ...(entity.properties ?? []).map((p) => p.arguments.replace(/\t+/g, ' '))];
  for (const text of texts) {
    const title = /\b(the [a-z' ]+?)\s*$/i.exec(text.trim())?.[1];
    if (!title) continue;
    const types = titled(title).filter((type) => npcTypes.includes(type) && buys(type).length > 0);
    if (types.length) return types;
  }
  return [];
}

/** Whether a vendor of these kinds buys an item that looks like this. */
export const buysItem = (vendor: readonly string[], facts: ItemFacts) => facts.buyers.some((b) => vendor.includes(b));
