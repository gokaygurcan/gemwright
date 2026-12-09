import { TileFlag } from '@gemwright/common/assets/tiledata';
import { skillLabel } from '@gemwright/common/game/skills';
import type { Entity } from '@gemwright/network';
import { ACTION_GAP_MS } from '@gemwright/network';
import { Actions } from '@gemwright/network/replies';

import { type JsonValue, noul } from './ai/types';
import { describeGear, handsClash } from './gear';
import { isInsured, toggleInsurance } from './insurance';
import type { IntentKind, SellTrip } from './intent';
import { GOLD_GRAPHIC, goldAKill } from './knowledge';
import type { Live } from './live';
import { fitsLoad } from './load';
import { noteItem, openContainer, worthTaking } from './loot';
import type { Moving } from './moving';
import { formatSerial } from './observe';
import { chebyshevDistance, deathCost, type KnownPlace, type WorldPerception } from './perception';
import type { Resident } from './resident';
import { sleepAbortable } from './resident';
import type { Revive } from './revive';
import type { Strikes } from './strikes';
import { buysItem, itemFacts, vendorTypes } from './trade';
import { addHunting, goldPerMinute, type HuntingIncome, type Trip, type TripLeft } from './trip';

/** What it carries: hunting income, the trip to town, shops, wearing, selling, looting and making room. */
/**
 * What a vendor would buy by its kind yet left off its sell list (ServUO lists all it buys): no
 * vendor buys those, so they are dropped rather than carried from shop to shop.
 */
export function unsellable(
  offered: readonly { serial: number; graphic: number }[],
  vendorKinds: readonly string[],
  listed: ReadonlySet<number>
): number[] {
  return offered
    .filter((i) => buysItem(vendorKinds, itemFacts(i.graphic)) && !listed.has(i.serial))
    .map((i) => i.serial);
}

export function goods(r: Resident & Strikes & Live & Revive & Moving) {
  const {
    session,
    provider,
    store,
    logger,
    characterId,
    shardKey,
    signal,
    worldMap,
    unsoldAt,
    noWay,
    unreachableBanks,
    lootedCorpses,
    travel,
    logFailure,
    findBackpackSerial,
    shouldContinue,
    emoteAction,
    takenOff,
    notWorn
  } = r;
  // What hunting earns, measured: gold looted against the minutes spent hunting and looting.
  let income: HuntingIncome | null | undefined;
  let lootedGold = 0;
  let huntingSince: number | null = null;
  const tallyHunting = (perception: WorldPerception, nextKind: IntentKind) => {
    if (income === undefined) income = perception.huntingIncome;
    if (huntingSince !== null) {
      const minutes = (Date.now() - huntingSince) / 60_000;
      income = addHunting(income, lootedGold, minutes);
      const rate = goldPerMinute(income);
      logger.agent(
        `[WAY    ] Hunted ${minutes.toFixed(1)} min for ${lootedGold} gold; hunting earns ${rate === null ? 'not measured yet' : `~${Math.round(rate)} gold a minute`}`
      );
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'hunting_income',
        key: 'all',
        value: income,
        confidence: 1,
        ttlMs: null
      });
    }
    lootedGold = 0;
    huntingSince = nextKind === 'hunt_monster' || nextKind === 'loot_corpse' ? Date.now() : null;
  };
  const saveTrip = (next: Trip | null, summary?: JsonValue) => {
    r.trip = next;
    store.upsertBelief({
      characterId,
      shardKey,
      kind: 'town_trip',
      key: 'current',
      value: next,
      confidence: 1,
      ttlMs: next ? 3 * 3_600_000 : 1
    });
    if (summary)
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'town_trip',
        key: 'last',
        value: summary,
        confidence: 1,
        ttlMs: null
      });
  };
  const tripLeftNow = (perception: WorldPerception): TripLeft => {
    const next = sellTripFor(perception);
    const sellable = perception.itemsToSell.filter((i) => itemFacts(i.graphic).buyers.length > 0);
    const { weight, maxWeight } = perception.self;
    return {
      weight,
      maxWeight,
      huntingGoldPerMinute: goldPerMinute(income ?? perception.huntingIncome),
      huntingGoldAKill: ((ground) => {
        const gold = ground ? goldAKill(ground) : null;
        return ground && gold !== null ? { ground: ground.name, gold } : null;
      })(perception.nearestHuntingGround),
      unsoldItems: sellable.length,
      unsoldGold: sellable.reduce((sum, i) => sum + itemFacts(i.graphic).pays * i.amount, 0),
      nearestBuyerSteps: next?.steps ?? null,
      toBank: perception.itemsToBank.filter((i) => i.graphic !== GOLD_GRAPHIC).length,
      carriedGold: perception.self.gold ?? 0,
      onDeath: deathCost(perception),
      bankSteps: unreachableBanks.size ? null : (perception.nearestBank?.distance ?? null),
      regear: perception.sparesForEmptyPlaces ?? []
    };
  };
  const vendorAt = (vendor: KnownPlace): number | null => {
    if (vendor.key.startsWith('vendor:')) return Number.parseInt(vendor.key.slice(7), 16);
    const near = [...session.world.entities.values()].filter(
      (e) =>
        e.kind === 'mobile' &&
        e.position &&
        chebyshevDistance(e.position, { ...vendor.position, direction: 0 }) <= 12 &&
        vendorTypes(e).some((t) => vendor.types?.includes(t))
    );
    return near[0]?.serial ?? null;
  };
  /** Every shop in reach that buys something carried for sale, nearest first. */
  const shopsFor = (perception: WorldPerception): SellTrip[] => {
    if (perception.itemsToSell.length === 0) return [];
    const shops: SellTrip[] = [];
    for (const known of perception.knownVendors) {
      if (unsoldAt.has(known.key) || noWay.blocks(known.key, perception.self.position)) continue;
      const live = session.world.entities.get(vendorAt(known) ?? -1)?.position;
      const vendor = live ? { ...known, position: { x: live.x, y: live.y, z: live.z } } : known;
      const wanted = perception.itemsToSell.filter((i) => buysItem(vendor.types ?? [], itemFacts(i.graphic)));
      if (wanted.length === 0) continue;
      const steps = travel(vendor.position);
      if (steps === null) continue;
      const gold = wanted.reduce((sum, i) => sum + itemFacts(i.graphic).pays * i.amount, 0);
      shops.push({ vendor, steps, items: wanted.length, gold, names: wanted.map((i) => i.name ?? 'item') });
    }
    return shops.sort((a, b) => a.steps - b.steps);
  };
  /** The nearest shop buying something carried for sale: what the character knows of selling. */
  const sellTripFor = (perception: WorldPerception): SellTrip | null => shopsFor(perception)[0] ?? null;
  /** Wears an item from the pack, taking off into the pack whatever is worn in its place. */
  const wearInstead = async (serial: number, label: string): Promise<boolean> => {
    const item = session.world.entities.get(serial);
    const tile = item && worldMap ? worldMap.itemTile(item.graphic) : null;
    const selfSerial = session.world.serial;
    const bpSerial = findBackpackSerial();
    if (!item || !tile || !(tile.flags & TileFlag.Wearable) || !tile.layer || selfSerial === null || bpSerial === null)
      return false;
    try {
      const onBody = session.world.childrenOf(selfSerial);
      const worn = onBody.find((e) => e.layer === tile.layer);
      // Both hands: a two-handed weapon alone, or a one-handed weapon with a shield. Hers to weigh.
      const clash = handsClash(item.graphic, tile.layer, onBody);
      if (clash) {
        const nameOf = (e: Entity) => e.name ?? worldMap?.itemName(e.graphic) ?? formatSerial(e.serial);
        const now = onBody.filter((e) => e.layer === 1 || e.layer === 2);
        const skills = [...session.world.skills.entries()]
          .filter(([, v]) => v.value > 0)
          .map(([id, v]) => `${skillLabel(id)}: ${v.value}`);
        const answer = await provider.decide({
          state: {
            layer: 'judgement',
            skills,
            inHand: now.map((e) => ({ name: nameOf(e), properties: describeGear(e).lines })),
            instead: { name: label, properties: describeGear(item).lines }
          },
          questions: {
            hands: noul(
              `Should the character hold the ${label} instead of the ${now.map(nameOf).join(' and ')}? Both cannot be held together.`
            )
          }
        });
        if (answer.answers.hands.noul < 0.5) {
          logger.agent(`[WARDROBE] Keeps the ${now.map(nameOf).join(' and ')} over the ${label}`);
          notWorn.add(serial);
          return false;
        }
        await session.moveItem(clash.serial, bpSerial);
        takenOff.add(clash.serial);
      }
      if (worn) {
        await session.moveItem(worn.serial, bpSerial);
        takenOff.add(worn.serial);
        // Insurance paid on what is no longer worn is cancelled: the better piece may take it up.
        if (isInsured(worn))
          logger.agent(
            `[WAY    ] Insurance on the ${worn.name ?? 'piece'} taken off: ${await toggleInsurance(session, worn.serial).catch(() => 'no_answer')}`
          );
        // What came off is judged again: kept, banked, sold or dropped.
        store.upsertBelief({
          characterId,
          shardKey,
          kind: 'item_behavior',
          key: formatSerial(worn.serial),
          value: { name: worn.name ?? null, graphic: worn.graphic, plan: 'unassessed' },
          confidence: 0.9,
          ttlMs: null
        });
      }
      await session.equipItem(serial, tile.layer);
      const wornName = worn ? (worn.name ?? worldMap?.itemName(worn.graphic) ?? formatSerial(worn.serial)) : '';
      logger.agent(`[WARDROBE] Wore ${label}${worn ? ` instead of ${wornName}` : ''}`);
      return true;
    } catch (error) {
      logFailure('wear')(error);
      notWorn.add(serial);
      // Not wearable by her after all: judged as any other piece in the pack.
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'item_behavior',
        key: formatSerial(serial),
        value: { name: label, graphic: item.graphic, plan: 'unassessed' },
        confidence: 0.9,
        ttlMs: null
      });
      return false;
    }
  };

  /**
   * Sells to a vendor what it offers to buy of these items, through its context menu's Sell list
   * (ServUO BaseVendor: a sell list shows only what that vendor buys). How many were sold.
   */
  const sellTo = async (
    vendor: number,
    wanted: ReadonlySet<number>
  ): Promise<{ sold: number; listed: ReadonlySet<number> | null }> => {
    try {
      const entry = (await session.context(vendor)).find((e) => e.cliloc === Actions.sell && !(e.flags & 1));
      if (!entry) return { sold: 0, listed: null };
      session.world.sellOffers.delete(vendor);
      session.selectContext(vendor, entry.index);
      const deadline = Date.now() + 2500;
      while (!session.world.sellOffers.has(vendor) && shouldContinue() && Date.now() < deadline)
        await sleepAbortable(150, signal, session.signal);
      // A vendor names what it would buy by a cliloc number ("1027945"); the look names it plainly.
      const list = session.world.sellOffers.get(vendor);
      // No list at all is no answer, not a refusal.
      const listed = list ? new Set(list.filter((o) => o.price > 0).map((o) => o.serial)) : null;
      const offers = (list ?? [])
        .filter((o) => wanted.has(o.serial) && o.price > 0)
        .slice(0, 99)
        .map((o) => (/^#?\d+$/.test(o.name.trim()) ? { ...o, name: worldMap?.itemName(o.graphic) ?? o.name } : o));
      if (offers.length === 0) return { sold: 0, listed };
      const goldBefore = session.world.status?.gold ?? 0;
      await session.sell(
        vendor,
        offers.map((o) => ({ serial: o.serial, amount: o.amount }))
      );
      const earned = await goldAfter(session.world, goldBefore);
      logger.agent(
        `[WAY    ] Sold ${offers.map((o) => `${o.amount}x ${o.name}`).join(', ')} (gold ${goldBefore} -> ${goldBefore + earned})`
      );
      for (const o of offers) noteItem(r, o.graphic, o.name, 'sold', 1, o.price * o.amount);
      return { sold: offers.length, listed };
    } catch (error) {
      logFailure('sell')(error);
      return { sold: 0, listed: null };
    }
  };

  /**
   * A find that would leave the character too heavy to move: the model weighs it against carried
   * things whose weight would make room, and either leaves it or drops one of them for it.
   */
  const makeRoomFor = async (item: Entity, itemName: string): Promise<boolean> => {
    const st = session.world.status;
    const facts = itemFacts(item.graphic);
    if (!st || typeof st.weight !== 'number' || typeof st.maxWeight !== 'number' || facts.weight === null) return false;
    const needed = st.weight + facts.weight * (item.amount ?? 1) - st.maxWeight;
    const describe = (graphic: number, amount: number, serial: number) => {
      const f = itemFacts(graphic);
      const e = session.world.entities.get(serial);
      return {
        stones: (f.weight ?? 0) * amount,
        goldFromAVendor: f.pays * amount,
        properties: e ? describeGear(e).lines.map((l) => `${l.property}${l.value ? ` ${l.value}` : ''}`) : []
      };
    };
    const bp = findBackpackSerial();
    const value = (i: Entity) => itemFacts(i.graphic).pays / Math.max(1, itemFacts(i.graphic).weight ?? 1);
    const room = (bp === null ? [] : session.world.childrenOf(bp))
      .filter((i) => i.graphic !== GOLD_GRAPHIC && (itemFacts(i.graphic).weight ?? 0) * (i.amount ?? 1) >= needed)
      .sort((a, b) => value(a) - value(b))
      .map((i) => ({ entity: i, label: `${i.name ?? worldMap?.itemName(i.graphic) ?? 'item'} x${i.amount ?? 1}` }))
      .slice(0, 5);
    if (!room.length) return false;
    const find = { name: itemName, amount: item.amount ?? 1, ...describe(item.graphic, item.amount ?? 1, item.serial) };
    let dropped: (typeof room)[number] | undefined;
    for (const r of room.slice(0, 3)) {
      const answer = await provider.decide({
        state: {
          layer: 'judgement',
          carriedWeight: `${st.weight}/${st.maxWeight} stones`,
          problem: 'one of the two must stay behind: carrying both leaves the character too heavy to move',
          find,
          carried: { name: r.label, ...describe(r.entity.graphic, r.entity.amount ?? 1, r.entity.serial) }
        },
        questions: { worth: noul(`Is the ${itemName} worth more to this character than the carried ${r.label}?`) }
      });
      if (answer.answers.worth.noul >= 0.5) {
        dropped = r;
        break;
      }
    }
    if (!dropped) return false;
    try {
      await session.dropAtFeet(dropped.entity.serial);
      logger.agent(`[WAY    ] Dropped ${dropped.label} to make room for ${itemName}`);
      noteItem(r, dropped.entity.graphic, dropped.label, 'dropped');
      return true;
    } catch (error) {
      logFailure('session.dropAtFeet')(error);
      return false;
    }
  };

  const lootCorpseBySerial = async (corpseSerial: number): Promise<number> => {
    const bpSerial = findBackpackSerial();
    if (bpSerial === null) return 0;
    const serialHex = formatSerial(corpseSerial);
    emoteAction('L2', `looting corpse ${serialHex}`);
    let looted = 0;
    try {
      if (!(await openContainer(session, corpseSerial, { waitMs: ACTION_GAP_MS + 700, signal }))) {
        // Not taken for looted: it is opened again on the next look.
        logger.agent(`[WAY    ] Corpse ${serialHex} would not open`);
        return 0;
      }
      const contents = session.world.childrenOf(corpseSerial);
      for (const item of contents) {
        const itemName = item.name ?? worldMap?.itemName(item.graphic) ?? formatSerial(item.serial);
        if (!(await worthTaking(r, item, itemName))) {
          logger.agent(`[WAY    ] Left ${item.amount ?? 1}x ${itemName} in corpse ${serialHex}: not worth carrying`);
          continue;
        }
        if (!fitsLoad(session.world.status, itemFacts(item.graphic).weight, item.amount ?? 1)) {
          const room = await makeRoomFor(item, itemName);
          if (!room) {
            logger.agent(`[WAY    ] Left ${item.amount ?? 1}x ${itemName} in corpse ${serialHex}: too heavy to carry`);
            continue;
          }
        }
        try {
          await session.moveItem(item.serial, bpSerial, item.amount);
          logger.agent(`[WAY    ] Looted ${item.amount ?? 1}x ${itemName} from corpse ${serialHex}`);
          noteItem(r, item.graphic, itemName, 'taken');
          if (item.graphic === GOLD_GRAPHIC) lootedGold += item.amount ?? 1;
          looted++;
        } catch (error) {
          logFailure('session.moveItem')(error);
        }
      }
    } catch (error) {
      logFailure('session.use')(error);
    }
    lootedCorpses.add(corpseSerial);
    return looted;
  };

  return {
    tallyHunting,
    saveTrip,
    tripLeftNow,
    vendorAt,
    shopsFor,
    sellTripFor,
    wearInstead,
    sellTo,
    makeRoomFor,
    lootCorpseBySerial
  };
}

export type Goods = ReturnType<typeof goods>;

/**
 * The gold a sale brought: the shard ends the sale (0x3B) and tells the new gold (0x11) a moment
 * later, so the gold is read once it has changed, or the wait is over (no change: none came).
 */
export async function goldAfter(world: { status: { gold: number } | null }, before: number, waitMs = 1500) {
  const end = Date.now() + waitMs;
  while (Date.now() < end && (world.status?.gold ?? before) === before) await Bun.sleep(25);
  return (world.status?.gold ?? before) - before;
}
