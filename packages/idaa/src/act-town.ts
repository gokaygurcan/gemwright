import { TileFlag } from '@gemwright/common/assets/tiledata';
import { type Entity, Layer } from '@gemwright/network';

import type { Turn, World } from './act';
import { sortPack } from './act-pack';
import { choice } from './ai/types';
import { unsellable } from './goods';
import { buildFor } from './growth';
import { reviewInsurance } from './insurance';
import type { ActiveIntent } from './intent';
import { BANKER_SPOTS, bankOpened, KNOWN_BANKS, reportedBankGold } from './knowledge';
import { judgeLessons } from './lessons';
import { noteItem } from './loot';
import { formatSerial } from './observe';
import type { WorldPerception } from './perception';
import { chebyshevDistance, deathCost, forSale, REACH } from './perception';
import { sleepAbortable } from './resident';
import { chooseShop } from './shops';
import { sparesToTake } from './spare';
import { goldPerMinute, withStop } from './trip';

/** Business in town: the bank and the shops. */

export async function actVisitBanker(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const {
    session,
    store,
    logger,
    characterId,
    shardKey,
    signal,
    lastOutcomes,
    unreachableBanks,
    travel,
    setAside,
    shouldContinue,
    emoteAction,
    travelToward,
    saveTrip
  } = r;
  const { loopBreaker } = turn;
  // A bank where no banker answered is set aside for another one, as a player would.
  const selfAt = perception.self.position;
  const away = (p: { x: number; y: number }) => (selfAt ? (travel(p) ?? Number.POSITIVE_INFINITY) : 0);
  const banker = perception.bankers.find((b) => !setAside(b.name ?? b.serialHex));
  // Bankers wander: one remembered and in view now is where it stands now.
  const known = perception.knownBankers
    .filter((k) => !setAside(k.name))
    .map((k) => {
      const live = session.world.entities.get(Number.parseInt(k.key.split(':')[1] ?? '', 16))?.position;
      return live ? { ...k, position: { x: live.x, y: live.y, z: live.z } } : k;
    })
    .sort((a, b) => away(a.position) - away(b.position))[0];
  const fallbackBank = KNOWN_BANKS.filter((b) => !setAside(b.name) && Number.isFinite(away(b))).sort(
    (a, b) => away(a) - away(b)
  )[0];
  const spot = activeIntent.bankSpot;
  const targetPos = spot
    ? { x: spot.x, y: spot.y, z: 0 }
    : (banker?.position ?? known?.position ?? (fallbackBank ? { x: fallbackBank.x, y: fallbackBank.y, z: 0 } : null));
  const bankName = spot?.name ?? banker?.name ?? known?.name ?? fallbackBank?.name ?? 'bank';
  // A banker hears "bank" within 12 tiles (ServUO Banker.HandlesOnSpeech); one tile less absorbs its
  // steps between our look and the server's check. A catalog bank's banker is unseen.
  const hearing = spot ? 2 : banker || known ? 11 : 5;
  if (!targetPos || !perception.self.position) {
    logger.agent('[WAY    ] No bank target available; dropping intent');
    activeIntent.remainingActions = 0;
  } else {
    const selfPos = perception.self.position;
    const dist = chebyshevDistance(selfPos, { ...targetPos, direction: 0 });
    if (dist > hearing) {
      emoteAction('L2', `traveling to ${bankName}`);
      const status = await travelToward(activeIntent, targetPos, bankName, hearing);
      if (status === 'blocked') {
        lastOutcomes.set('visit_banker', `could not find a way to ${bankName}`);
        unreachableBanks.add(bankName);
        activeIntent.remainingActions = 0;
      }
    } else {
      emoteAction('L2', `banking at ${bankName}`);
      const heardFrom = session.world.heard;
      session.say('bank');
      logger.agent(`[WAY    ] Said "bank" at ${bankName}`);
      const selfSerial = session.world.serial;
      let bankBox: Entity | undefined;
      const bankDeadline = Date.now() + 1500;
      while (shouldContinue() && Date.now() < bankDeadline) {
        // Open only when the banker answers this "bank"; a box remembered from before is not open now.
        if (bankOpened(session.world.journalSince(heardFrom)))
          bankBox =
            selfSerial !== null ? session.world.childrenOf(selfSerial).find((e) => e.layer === Layer.Bank) : undefined;
        if (bankBox) break;
        await sleepAbortable(150, signal, session.signal);
      }
      if (bankBox) lastOutcomes.delete('visit_banker');
      let deposited = 0;
      // At the bank box, what is not yet judged is judged now: what is worth keeping goes in with the rest.
      let toBank = perception.itemsToBank;
      if (bankBox) {
        if ((await sortPack(r, activeIntent, turn)) === 'stop') return;
        toBank = r.currentPerception().itemsToBank;
      }
      if (bankBox && toBank.length > 0) {
        for (const item of toBank) {
          try {
            // A spare goes out of sight into the box: its hover goes with its plan, to meet new finds.
            if (item.plan === 'spare' && !session.world.entities.get(item.serial)?.properties?.length)
              await session.inspectProperties(item.serial).catch(r.logFailure('session.inspectProperties'));
            const hover = item.plan === 'spare' ? session.world.entities.get(item.serial)?.properties : undefined;
            if (hover?.length)
              r.store.upsertBelief({
                characterId: r.characterId,
                shardKey: r.shardKey,
                kind: 'item_behavior',
                key: item.serialHex,
                value: { name: item.name, graphic: item.graphic, plan: 'spare', properties: hover },
                confidence: 0.9,
                ttlMs: null
              });
            await session.moveItem(item.serial, bankBox.serial, item.amount);
            logger.agent(`[WAY    ] Deposited ${item.amount}x ${item.name ?? item.serialHex} into bank box`);
            deposited++;
            noteItem(r, item.graphic, item.name ?? 'item', 'banked');
            loopBreaker.recordProgress();
          } catch (err) {
            logger.agent(
              `[WAY    ] Could not deposit ${item.name ?? item.serialHex}: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }
      // A place left empty on the body (after a death, a piece broken) is filled from the spares kept here.
      const packSerial = r.findBackpackSerial();
      if (bankBox && selfSerial !== null && packSerial !== null && r.worldMap) {
        const map = r.worldMap;
        const plans = new Map(
          r.store
            .activeBeliefs(r.characterId, { kinds: ['item_behavior'], limit: 500 })
            .map((b) => [Number.parseInt(b.key, 16), (b.value as { plan?: string } | null)?.plan])
        );
        const inBox = session.world.childrenOf(bankBox.serial);
        // A spare outclassed by a better find comes out to be sold, or dropped.
        const outclassedSpares = inBox.filter((e) => plans.get(e.serial) === 'sell' || plans.get(e.serial) === 'drop');
        const taking = sparesToTake(
          inBox,
          new Set(session.world.childrenOf(selfSerial).map((e) => e.layer ?? -1)),
          (graphic) => {
            const tile = map.itemTile(graphic);
            return tile.flags & TileFlag.Wearable && tile.layer ? tile.layer : null;
          },
          (serial) => plans.get(serial) === 'spare'
        );
        for (const item of outclassedSpares) {
          try {
            await session.moveItem(item.serial, packSerial, item.amount);
            logger.agent(`[WAY    ] Took the outclassed spare ${item.name ?? map.itemName(item.graphic)} out to sell`);
          } catch (error) {
            r.logFailure('take outclassed spare')(error);
          }
        }
        for (const item of taking) {
          try {
            await session.moveItem(item.serial, packSerial, 1);
            const name = item.name ?? map.itemName(item.graphic) ?? 'piece';
            logger.agent(`[WAY    ] Took the spare ${name} out of the bank box`);
            // To be worn where nothing is: judged again, not banked again.
            r.store.upsertBelief({
              characterId: r.characterId,
              shardKey: r.shardKey,
              kind: 'item_behavior',
              key: formatSerial(item.serial),
              value: { name, graphic: item.graphic, plan: 'unassessed' },
              confidence: 0.9,
              ttlMs: null
            });
          } catch (error) {
            r.logFailure('take spare')(error);
          }
        }
      }
      if (deposited > 0 && r.trip)
        saveTrip(withStop(r.trip, { kind: 'banked', place: bankName, items: deposited, gold: 0, at: Date.now() }));
      if (bankBox) {
        // The banker tells the balance when asked ("balance"); with AccountGold, deposited coins leave the box.
        const heardBefore = session.world.heard;
        session.say('balance');
        let bankedGold: number | undefined;
        const balanceDeadline = Date.now() + 1500;
        while (bankedGold === undefined && shouldContinue() && Date.now() < balanceDeadline) {
          await sleepAbortable(150, signal, session.signal);
          for (const entry of session.world.journalSince(heardBefore)) {
            bankedGold ??= reportedBankGold(entry.cliloc, entry.arguments);
          }
        }
        if (bankedGold !== undefined) {
          store.upsertBelief({
            characterId,
            shardKey,
            kind: 'bank_balance',
            key: 'gold',
            value: { gold: bankedGold, updatedAt: new Date().toISOString() },
            confidence: 0.95,
            ttlMs: null
          });
          logger.agent(`[WAY    ] Bank balance: ${bankedGold} gold`);
        } else {
          logger.agent('[WAY    ] Asked for the bank balance but heard no answer');
        }
      } else if (!bankBox) {
        logger.agent(`[WAY    ] Bank box did not open at ${bankName}; no banker in speech range`);
        lastOutcomes.set('visit_banker', `said "bank" near ${bankName} but no bank box opened (no banker heard it)`);
        if ((await afterNoAnswer(r, activeIntent, perception, bankName)) === 'closer') return;
      }
      activeIntent.remainingActions = 0;
      if (bankBox) await afterBanking(r, activeIntent);
    }
  }
}

export async function actSellGoods(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const { session, logger, unsoldAt, noWay, lastOutcomes, emoteAction, travelToward, saveTrip, vendorAt, sellTo } = r;
  const { loopBreaker } = turn;
  const shop = await chooseShop(r, activeIntent, perception);
  if (!shop || !perception.self.position) {
    logger.agent('[WAY    ] No known vendor buys what is carried; dropping intent');
    activeIntent.remainingActions = 0;
  } else {
    const { vendor } = shop;
    const vendorSerial = vendorAt(vendor) ?? -1;
    const vendorSpot = session.world.entities.get(vendorSerial)?.position ?? vendor.position;
    const dist = chebyshevDistance(perception.self.position, { ...vendorSpot, direction: 0 });
    if (dist > REACH || !session.world.entities.has(vendorSerial)) {
      emoteAction('L2', `traveling to ${vendor.name}`);
      const status = await travelToward(activeIntent, vendorSpot, vendor.name, REACH, false, true);
      if (status === 'blocked') {
        lastOutcomes.set('sell_goods', `could not find a way to ${vendor.name}`);
        if (session.world.position) noWay.record(vendor.key, session.world.position);
        activeIntent.remainingActions = 0;
      } else if (status === 'arrived' && !session.world.entities.has(vendorSerial)) {
        // Where it was remembered, but not there now.
        lastOutcomes.set('sell_goods', `${vendor.name} was not where it was last seen`);
        unsoldAt.add(vendor.key);
        activeIntent.remainingActions = 0;
      }
    } else {
      emoteAction('L2', `selling to ${vendor.name}`);
      const goldBefore = session.world.status?.gold ?? 0;
      // What was judged for selling or nothing goes; spares, supplies, the bank's and the not yet judged stay.
      const forSaleHere = perception.backpackItems.filter((i) => forSale(i.plan));
      const { sold, listed } = await sellTo(vendorSerial, new Set(forSaleHere.map((i) => i.serial)));
      // Use, keep for later or sell: what a vendor of its kind will not buy is dropped.
      for (const serial of listed ? unsellable(forSaleHere, vendor.types ?? [], listed) : []) {
        const item = forSaleHere.find((i) => i.serial === serial);
        if (!item) continue;
        r.store.upsertBelief({
          characterId: r.characterId,
          shardKey: r.shardKey,
          kind: 'item_behavior',
          key: item.serialHex,
          value: { name: item.name, graphic: item.graphic, plan: 'drop' },
          confidence: 0.9,
          ttlMs: null
        });
        logger.agent(`[WAY    ] ${vendor.name} will not buy the ${item.name ?? item.serialHex}; dropping it`);
      }
      logger.agent(`[WAY    ] Sold ${sold} item(s) to ${vendor.name}`);
      if (sold > 0 && r.trip) {
        const gold = (session.world.status?.gold ?? goldBefore) - goldBefore;
        saveTrip(withStop(r.trip, { kind: 'sold', place: vendor.name, items: sold, gold, at: Date.now() }));
      }
      if (sold > 0) {
        lastOutcomes.delete('sell_goods');
        loopBreaker.recordProgress();
      } else {
        lastOutcomes.set('sell_goods', `${vendor.name} bought nothing that was offered`);
      }
      // What is left over is offered elsewhere.
      unsoldAt.add(vendor.key);
      activeIntent.remainingActions = 0;
    }
  }
}

/**
 * No banker answered "bank". A banker or minter in sight is walked up to, as anyone at a bank would.
 * With none in sight, what next is the model's call: where this bank's bankers stand and how far,
 * the next bank and the way there, or banking later.
 */
async function afterNoAnswer(r: World, intent: ActiveIntent, perception: WorldPerception, bankName: string) {
  const at = perception.self.position;
  const seen = at
    ? perception.bankers
        .flatMap((b) => (b.position ? [{ name: b.name, position: b.position }] : []))
        .sort((a, b) => chebyshevDistance(at, a.position) - chebyshevDistance(at, b.position))[0]
    : undefined;
  if (seen?.position) {
    r.logger.agent(`[WAY    ] No answer at ${bankName}; walking up to ${seen.name ?? 'the banker'} in sight`);
    intent.bankSpot = { name: bankName, x: seen.position.x, y: seen.position.y };
    return 'closer';
  }
  const bank = KNOWN_BANKS.find((b) => b.name === bankName);
  const stand = bank
    ? BANKER_SPOTS.map((b) => ({ ...b, d: Math.max(Math.abs(b.x - bank.x), Math.abs(b.y - bank.y)) }))
        .filter((b) => b.d <= 40)
        .sort((a, b) => a.d - b.d)[0]
    : undefined;
  const fromHere = stand && at ? Math.max(Math.abs(stand.x - at.x), Math.abs(stand.y - at.y)) : null;
  const other = KNOWN_BANKS.filter((b) => b.name !== bankName && !r.setAside(b.name))
    .map((b) => ({ ...b, steps: r.travel(b) }))
    .filter((b): b is typeof b & { steps: number } => b.steps !== null)
    .sort((a, b) => a.steps - b.steps)[0];
  const byGate =
    other &&
    at &&
    r.way?.route(at, { x: other.x, y: other.y, z: at.z }, 0, r.closedGates)?.legs.some((l) => l.kind === 'gate');
  const options: Record<string, string> = {};
  if (stand && fromHere !== null && fromHere > 2)
    options.closer = `Walk about ${fromHere} steps to where ${bankName}'s bankers stand, and say "bank" there`;
  if (other)
    options.other_bank = `Go to ${other.name} instead: about ${other.steps} steps${byGate ? ' by moongate, across the world' : ''}`;
  options.later = 'Leave banking for later and go back to work';
  const gold = perception.self.gold ?? 0;
  const next =
    Object.keys(options).length === 1
      ? 'later'
      : (
          await r.provider.decide({
            state: {
              layer: 'judgement',
              carrying: `${gold} gold to bank; ${deathCost(perception)}`,
              heard: 'a banker hears "bank" within 12 tiles of it',
              here:
                fromHere !== null
                  ? `${bankName}: its bankers stand around a spot ${fromHere} tiles from the character`
                  : `${bankName}: where its bankers stand is not known`
            },
            questions: {
              next: choice(
                `The character said "bank" at ${bankName} and no banker answered. What should it do now?`,
                options
              )
            }
          })
        ).answers.next.choice;
  r.logger.agent(`[WAY    ] No banker answered at ${bankName}: ${next.replaceAll('_', ' ')}`);
  if (next === 'closer' && stand) {
    intent.bankSpot = { name: bankName, x: stand.x, y: stand.y };
    return 'closer';
  }
  r.unansweredBanks.add(bankName);
  intent.bankSpot = undefined;
  if (next === 'other_bank') intent.remainingActions = 3;
  return next;
}

/**
 * With the balance just told: the worn pieces to insure, then lessons from a vendor when worth their
 * price. A yes to the lessons makes them the next errand, the gold taken out here.
 */
async function afterBanking(r: World, activeIntent: ActiveIntent) {
  await reviewInsurance(r, r.currentPerception());
  const now = r.currentPerception();
  const place = now.lessonPlaces?.[0];
  const build = buildFor(now.self.trade);
  if (!place || !build) return;
  const rate = goldPerMinute(now.huntingIncome);
  const p = await judgeLessons(r.provider, place.vendor.name, place.lessons, build, {
    bankedGold: now.self.bankedGold,
    huntingEarns: rate === null ? 'not measured yet' : `about ${Math.round(rate)} gold a minute`
  });
  r.logger.agent(`[WAY    ] Lessons from ${place.vendor.name}: ${Math.round(p * 100)}%`);
  if (p <= 0.5) return;
  activeIntent.kind = 'learn_skills';
  activeIntent.remainingActions = 1;
  activeIntent.path = [];
  activeIntent.routeLegs = undefined;
}
