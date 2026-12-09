import type { World } from './act';
import { noul } from './ai/types';
import { GOLD_GRAPHIC } from './knowledge';
import { overloaded } from './load';
import { deathCost, type WorldPerception } from './perception';
import { itemFacts } from './trade';

/** How full the pack is, as the model reads it, when that bears on adding to it; null when it does not. */
export function packBurden(perception: WorldPerception): string | null {
  const { weight, maxWeight } = perception.self;
  if (weight === null || !maxWeight) return null;
  if (overloaded(perception.self))
    return `${weight}/${maxWeight} stones: over its limit: it can only walk, every step costs stamina, and nothing more it loots can be carried`;
  if (weight >= maxWeight * 0.9) return `${weight}/${maxWeight} stones: nearly full: little room for loot`;
  return null;
}

/**
 * Work that adds to a pack with no room left, while there is something to sell or bank: the model
 * weighs that work against going to unload, two options asked both ways round. True to unload.
 */
export async function rathersUnload(r: World, perception: WorldPerception, work: string): Promise<boolean> {
  const pack = packBurden(perception);
  if (!pack) return false;
  const shop = r.sellTripFor(perception);
  const sellable = perception.itemsToSell.filter((i) => itemFacts(i.graphic).buyers.length > 0);
  const gold = perception.self.gold ?? 0;
  const toBank = perception.itemsToBank.filter((i) => i.graphic !== GOLD_GRAPHIC);
  if (!shop && gold === 0 && toBank.length === 0) return false;
  const stones = Math.round(
    [...sellable, ...toBank].reduce((sum, i) => sum + (itemFacts(i.graphic).weight ?? 0) * i.amount, 0)
  );
  const worth = sellable.reduce((sum, i) => sum + itemFacts(i.graphic).pays * i.amount, 0);
  const unload: [string, string[]] = [
    'go unload in town',
    [
      shop
        ? `sell ${sellable.length} carried item(s) for about ${worth} gold, the nearest shop ~${shop.steps} steps away`
        : null,
      gold || toBank.length
        ? `bank ${gold} carried gold${toBank.length ? ` and ${toBank.length} item(s)` : ''}${perception.nearestBank ? `, ~${perception.nearestBank.distance} steps away` : ''}; ${deathCost(perception)}`
        : null,
      `frees about ${stones} stones`
    ].filter((f): f is string => f !== null)
  ];
  const doing: [string, string[]] = [work, [`${work}, for combat skill and loot`, 'more loot needs room in the pack']];
  const ask = async (x: [string, string[]], y: [string, string[]]) =>
    (
      await r.provider.decide({
        state: { layer: 'judgement', pack, [x[0]]: x[1], [y[0]]: y[1] },
        questions: {
          first: noul(`Should the character ${x[0]} now rather than ${y[0]}?`, {
            true: `Yes: ${x[0]} first`,
            false: `No: ${y[0]} first`
          })
        }
      })
    ).answers.first.noul;
  const p = ((await ask(doing, unload)) + 1 - (await ask(unload, doing))) / 2;
  r.logger.agent(
    `[INTENT ] ${work} with the pack at ${pack.split(':')[0]}, rather than unloading? ${Math.round(p * 100)}%`
  );
  return p < 0.5;
}
