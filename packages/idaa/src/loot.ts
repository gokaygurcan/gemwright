import type { Entity } from '@gemwright/network';

import { noul } from './ai/types';
import { describeGear } from './gear';
import { GOLD_GRAPHIC, VENDOR_SPOTS } from './knowledge';
import type { Resident } from './resident';
import { itemFacts } from './trade';

/** What became of the things of one look it picked up: its own experience with them. */
export interface ItemHistory {
  name: string;
  taken: number;
  dropped: number;
  sold: number;
  soldGold: number;
  banked: number;
}

// Lines every piece of its kind shows; anything else makes a find magic, and judged apart.
const PLAIN = /resist|durability|weight|strength requirement|weapon (damage|speed)|range|handed weapon|skill required/;
const isMagic = (item: Entity) => describeGear(item).lines.some((l) => !PLAIN.test(l.property));
// A verdict on a look is reconsidered after a while, by then with more experience behind it.
const VERDICT_TTL_MS = 6 * 3_600_000;

const historyOf = (r: Resident, graphic: number): ItemHistory | null => {
  const found = r.store
    .activeBeliefs(r.characterId, { kinds: ['item_history'], limit: 1000 })
    .find((b) => b.key === `graphic:${graphic}`);
  return (found?.value as ItemHistory | undefined) ?? null;
};

/** Remembers what happened to things of this look: taken, dropped, sold for how much, or banked. */
export function noteItem(
  r: Resident,
  graphic: number,
  name: string,
  event: 'taken' | 'dropped' | 'sold' | 'banked',
  count = 1,
  gold = 0
) {
  const was = historyOf(r, graphic) ?? { name, taken: 0, dropped: 0, sold: 0, soldGold: 0, banked: 0 };
  const now = { ...was, name, [event]: was[event] + count, soldGold: was.soldGold + gold };
  r.logger.agent(`[LEARN  ] ${name} ${event}${gold ? ` for ${gold} gold` : ''}: ${describeHistory(now)}`);
  r.store.upsertBelief({
    characterId: r.characterId,
    shardKey: r.shardKey,
    kind: 'item_history',
    key: `graphic:${graphic}`,
    value: now,
    confidence: 1,
    ttlMs: null
  });
}

export function describeHistory(h: ItemHistory | null) {
  if (!h || h.taken === 0) return 'never picked up before';
  const parts = [`picked up ${h.taken} time(s) before`, `dropped ${h.dropped}`, `sold ${h.sold}`];
  if (h.sold) parts.push(`for ${h.soldGold} gold in all`);
  parts.push(`banked ${h.banked}`);
  return parts.join(', ');
}

/** The nearest shop that buys things of this look, by the steps of the way there. */
export function nearestBuyer(r: Resident, graphic: number) {
  const { buyers } = itemFacts(graphic);
  let best: { type: string; steps: number } | null = null;
  for (const spot of VENDOR_SPOTS) {
    if (!buyers.includes(spot.type)) continue;
    const steps = r.travel(spot);
    if (steps !== null && (!best || steps < best.steps)) best = { type: spot.type, steps };
  }
  return best;
}

/**
 * Whether a find on a corpse is worth picking up: the model judges a look it has no recent verdict
 * on from what the find is, who buys it and how far, the load, and what became of such finds before.
 */
export async function worthTaking(r: Resident, item: Entity, itemName: string): Promise<boolean> {
  await r.session.inspectProperties(item.serial).catch(r.logFailure('session.inspectProperties'));
  const seen = r.session.world.entities.get(item.serial) ?? item;
  const key = `graphic:${item.graphic}:${isMagic(seen) ? 'magic' : 'plain'}`;
  const known = r.store
    .activeBeliefs(r.characterId, { kinds: ['loot_choice'], limit: 1000 })
    .find((b) => b.key === key);
  const verdict = (known?.value as { take?: unknown } | undefined)?.take;
  if (typeof verdict === 'boolean') return verdict;

  const facts = itemFacts(item.graphic);
  const buyer = nearestBuyer(r, item.graphic);
  const { weight, maxWeight } = r.session.world.status ?? {};
  const history = historyOf(r, item.graphic);
  const answer = await r.provider.decide({
    state: {
      layer: 'judgement',
      find: {
        name: itemName,
        amount: item.amount ?? 1,
        weightEach: facts.weight,
        ...(item.graphic === GOLD_GRAPHIC
          ? { worth: `money: ${item.amount ?? 1} gold, banked or spent as it is` }
          : {
              goldEachFromAVendor: facts.pays,
              nearestBuyer: buyer ? `${buyer.type}, ~${buyer.steps} steps away` : 'no shop buys it'
            }),
        properties: describeGear(seen).lines.map((l) => `${l.property}${l.value ? ` ${l.value}` : ''}`)
      },
      before: describeHistory(history),
      pack: typeof weight === 'number' && typeof maxWeight === 'number' ? `${weight}/${maxWeight} stones` : null
    },
    questions: {
      take: noul(`Is the ${itemName} worth picking up from the corpse?`, {
        true: 'Yes: it is worth its weight: it sells, it is of use, or it may be worn',
        false: 'No: leave it; it is not worth carrying'
      })
    }
  });
  const take = answer.answers.take.noul >= 0.5;
  r.logger.agent(
    `[WAY    ] Worth picking up ${itemName}? ${Math.round(answer.answers.take.noul * 100)}% (${describeHistory(history)})`
  );
  r.store.upsertBelief({
    characterId: r.characterId,
    shardKey: r.shardKey,
    kind: 'loot_choice',
    key,
    value: { name: itemName, take },
    confidence: 1,
    ttlMs: VERDICT_TTL_MS
  });
  return take;
}

// ServUO: "You must wait to perform another action."
const MUST_WAIT_CLILOC = 500119;

/**
 * Opens a container (a corpse) by using it. Inside its action delay the shard refuses with "You
 * must wait to perform another action" and opens nothing; it is used again once the delay is over.
 * Whether it opened.
 */
export async function openContainer(
  session: {
    world: { heard: number; journalSince: (mark: number) => { cliloc?: number }[] };
    use: (serial: number) => void;
  },
  serial: number,
  options: { waitMs: number; tries?: number; signal?: AbortSignal }
): Promise<boolean> {
  for (let tries = options.tries ?? 3; tries > 0 && !options.signal?.aborted; tries--) {
    const mark = session.world.heard;
    session.use(serial);
    await Bun.sleep(options.waitMs);
    if (!session.world.journalSince(mark).some((e) => e.cliloc === MUST_WAIT_CLILOC)) return true;
  }
  return false;
}
