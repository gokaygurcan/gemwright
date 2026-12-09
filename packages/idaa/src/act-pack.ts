import { TileFlag } from '@gemwright/common/assets/tiledata';

import type { Turn, World } from './act';
import { choice } from './ai/types';
import { describeGear, notForHer } from './gear';
import type { ActiveIntent } from './intent';
import { noteItem } from './loot';
import type { ItemPlan, WorldPerception } from './perception';
import { contestSpare, leftoverGear } from './spare';
import { itemFacts } from './trade';
import { characterFor, dressSlot, fitOf, inspected, judgeBetter } from './wear';

/** Sorting the backpack: what each new thing is for, and doing it. */

export async function actAssessPack(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const {
    session,
    provider,
    store,
    logger,
    characterId,
    shardKey,
    worldMap,
    logFailure,
    shouldContinue,
    emoteAction,
    takenOff,
    notWorn,
    wearInstead
  } = r;
  const { loopBreaker } = turn;
  // The hands first: a fighter with an empty hand and a weapon in the pack fights with it.
  const slots = r.emptySlots();
  const slot = slots.find((s) => s.layer === 1) ?? slots.find((s) => s.layer === 2) ?? slots[0];
  if (slot) {
    await dressSlot(r, slot, perception);
    loopBreaker.recordProgress();
    activeIntent.remainingActions--;
    return;
  }
  const pending = perception.backpackItems.find((i) => i.plan === 'drop');
  const candidate = pending ?? perception.backpackItems.find((i) => i.plan === null);
  if (!candidate) {
    logger.agent('[WAY    ] All backpack items assessed');
    activeIntent.remainingActions = 0;
  } else {
    const itemLabel = candidate.name ?? `item 0x${candidate.graphic.toString(16)}`;
    let plan = candidate.plan;
    if (plan === null) {
      await session.inspectProperties(candidate.serial).catch(logFailure('session.inspectProperties'));
      emoteAction('L2', `assessing ${itemLabel}`);
      const facts = itemFacts(candidate.graphic);
      const tile = worldMap?.itemTile(candidate.graphic);
      const wearLayer = tile && tile.flags & TileFlag.Wearable && tile.layer ? tile.layer : null;
      const selfSerial = session.world.serial;
      const wornBefore =
        wearLayer !== null && selfSerial !== null
          ? session.world.childrenOf(selfSerial).find((e) => e.layer === wearLayer)
          : undefined;
      const wornThere = wornBefore ? await inspected(session, wornBefore, logFailure) : undefined;
      const gearOf = (serial: number) => {
        const e = session.world.entities.get(serial);
        return e ? describeGear(e) : null;
      };
      const { weight, maxWeight } = perception.self;
      const wornName = wornThere ? (wornThere.name ?? worldMap?.itemName(wornThere.graphic) ?? 'item') : null;
      const character = characterFor(r, perception);
      // Something worn there already: first, whether the new piece suits the character better.
      let better: number | null = null;
      const newOne = session.world.entities.get(candidate.serial);
      // A weapon of another fighting skill, or a piece only another race wears: sold or dropped.
      const notHers = wearLayer !== null && !!newOne && notForHer(newOne, r.wearer());
      const mayWear = !notHers && !takenOff.has(candidate.serial) && !notWorn.has(candidate.serial);
      if (wearLayer !== null && wornThere && newOne && mayWear) {
        better = await judgeBetter(
          provider,
          character,
          [`new ${itemLabel}`, newOne],
          [`worn ${wornName}`, wornThere],
          fitOf(r, perception)
        );
        if (!shouldContinue()) return 'stop';
        logger.agent(`[WAY    ] Compared ${itemLabel} with worn ${wornName}: better=${Math.round(better * 100)}%`);
      }
      // Gear not worn earns its place as the spare; only supplies are simply kept.
      const spare =
        !notHers && (better === null || better < 0.5) && wearLayer !== null && newOne
          ? await contestSpare(r, perception, [itemLabel, newOne], wearLayer, character)
          : false;
      if (!shouldContinue()) return 'stop';
      const plans: Record<string, string> = {
        ...(wearLayer === null
          ? { keep: 'Keep it in the backpack: a tool, supply or reagent the character uses' }
          : {}),
        deposit_at_bank: 'Store it in the bank box: worth keeping but not worth carrying',
        drop: 'Drop it here: worth nothing to the character and only weighs it down'
      };
      if (facts.buyers.length > 0)
        plans.sell = `Sell it to a vendor that buys it (${facts.buyers.slice(0, 4).join(', ')})`;
      if (wearLayer !== null && !wornThere && mayWear) plans.equip = 'Wear it: nothing is worn there now';
      // Two of each piece and no more: worn, and the spare in the bank; the rest is sold or dropped.
      const planDecision =
        better !== null && better >= 0.5
          ? { answers: { plan: { choice: 'equip' } } }
          : spare
            ? { answers: { plan: { choice: 'spare' } } }
            : wearLayer !== null && (wornThere || !mayWear || notHers)
              ? { answers: { plan: { choice: leftoverGear(facts.buyers) } } }
              : await provider.decide({
                  state: {
                    layer: 'way',
                    intent: 'assess_pack',
                    character: {
                      ...character,
                      carriedWeight: weight !== null && maxWeight !== null ? `${weight}/${maxWeight} stones` : null
                    },
                    item: {
                      name: itemLabel,
                      amount: candidate.amount,
                      weightEach: facts.weight,
                      vendorsBuyingIt: facts.buyers.slice(0, 4),
                      goldEachFromAVendor: facts.pays,
                      properties: gearOf(candidate.serial)?.lines ?? [],
                      armorMeditation: gearOf(candidate.serial)?.meditation ?? null,
                      ...(better !== null ? { notBetterThanWorn: wornName } : {})
                    }
                  },
                  questions: {
                    plan: choice(`What should the character do with "${itemLabel}" (x${candidate.amount})?`, plans)
                  }
                });
      if (!shouldContinue()) return 'stop';
      plan = planDecision.answers.plan.choice as ItemPlan;
      logger.agent(`[WAY    ] Assessed "${itemLabel}" (${candidate.serialHex}) -> plan=${plan}`);
      // A plan holds for every item that looks the same; what can be worn differs piece by piece.
      // Wearing is a choice against what is worn now, so it is not kept as a plan for later.
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'item_behavior',
        key: wearLayer !== null ? candidate.serialHex : `graphic:${candidate.graphic}`,
        value: { name: itemLabel, graphic: candidate.graphic, plan: plan === 'equip' ? 'keep' : plan },
        confidence: 0.9,
        ttlMs: null
      });
    }
    if (plan === 'drop') {
      await session
        .dropAtFeet(candidate.serial)
        .then(() => {
          logger.agent(`[WAY    ] Dropped ${candidate.amount}x ${itemLabel}`);
          noteItem(r, candidate.graphic, itemLabel, 'dropped');
        })
        .catch(logFailure('session.dropAtFeet'));
    } else if (plan === 'equip') {
      await wearInstead(candidate.serial, itemLabel);
    }
    loopBreaker.recordProgress();
    activeIntent.remainingActions--;
  }
}

/**
 * Everything in the pack judged and done at once: each new thing's plan, and the empty places on
 * the body filled. After login and at an open bank box, so nothing waits to be judged one a turn.
 */
export async function sortPack(r: World, intent: ActiveIntent, turn: Turn): Promise<'stop' | undefined> {
  const sorting: ActiveIntent = { ...intent, kind: 'assess_pack', remainingActions: 1 };
  for (let n = 0; n < 60 && r.shouldContinue(); n++) {
    const now = r.currentPerception();
    if (!now.backpackItems.some((i) => i.plan === null || i.plan === 'drop') && !r.emptySlots().length) return;
    sorting.remainingActions = 1;
    if ((await actAssessPack(r, sorting, now, turn)) === 'stop') return 'stop';
    if (sorting.remainingActions === 0 && !r.emptySlots().length) return;
  }
}
