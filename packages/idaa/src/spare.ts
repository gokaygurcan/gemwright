import type { Entity } from '@gemwright/network';

import type { World } from './act';
import { type JsonValue, noul } from './ai/types';
import { describeGear, fitFor, isWeapon, notForHer, placeName } from './gear';
import { formatSerial } from './observe';
import type { WorldPerception } from './perception';
import { itemFacts } from './trade';
import { fitOf, inspected, judgeBetter } from './wear';

/** Gear neither worn nor the spare: sold where a vendor buys it, else dropped. */
export const leftoverGear = (buyers: readonly string[]): 'sell' | 'drop' => (buyers.length > 0 ? 'sell' : 'drop');

/**
 * The spares in the bank box to take back out: one for each place left empty on the body (any weapon
 * for the hand that holds one), the first found for each.
 */
export function sparesToTake<T extends { serial: number; graphic: number }>(
  inBox: readonly T[],
  wornLayers: ReadonlySet<number>,
  layerOf: (graphic: number) => number | null,
  isSpare: (serial: number) => boolean
): T[] {
  const handFull = [...wornLayers].some((l) => l === 1 || l === 2);
  const taken = new Set<number | 'weapon'>();
  return inBox.filter((item) => {
    const layer = layerOf(item.graphic);
    if (layer === null || !isSpare(item.serial)) return false;
    const spot = isWeapon(item.graphic) ? 'weapon' : layer;
    if (taken.has(spot) || (spot === 'weapon' ? handFull : wornLayers.has(layer))) return false;
    taken.add(spot);
    return true;
  });
}

/**
 * The spares put away in the bank box, each as its hover was when it was judged: what a new find
 * meets there (one put away unseen has no hover kept). Not those still in the pack (`carried`).
 */
export function bankedSpares(
  beliefs: readonly { key: string; value: unknown }[],
  carried: ReadonlySet<number>
): { name: string; entity: Entity }[] {
  return beliefs.flatMap(({ key, value }) => {
    const v = value as { name?: string; graphic?: number; plan?: string; properties?: Entity['properties'] } | null;
    const serial = Number.parseInt(key, 16);
    if (v?.plan !== 'spare' || !key.startsWith('0x') || carried.has(serial)) return [];
    return [
      {
        name: v.name ?? 'piece',
        entity: { serial, kind: 'item', graphic: v.graphic ?? 0, properties: v.properties ?? [] } as Entity
      }
    ];
  });
}

/**
 * Gear not worn earns its place as the one spare for its place on the body, kept in the bank box. A new
 * piece meets the spare there and the better stays; with no spare yet, it is weighed against
 * carrying nothing spare there. Finds keep coming, so the spares only get better and stay few.
 * Whether the piece became the spare.
 */
export async function contestSpare(
  r: World,
  perception: WorldPerception,
  piece: readonly [string, Entity],
  layer: number,
  character: JsonValue
): Promise<boolean> {
  const { session, provider, logger, worldMap, store, characterId, shardKey, logFailure, outclassed } = r;
  if (outclassed.has(piece[1].serial) || notForHer(piece[1], r.wearer())) return false;
  // Weapons, one-handed or two, are one place: the weapon in hand.
  const spotOf = (graphic: number, at: number | undefined) => (isWeapon(graphic) ? 'weapon' : at);
  const spot = spotOf(piece[1].graphic, layer);
  const place = spot === 'weapon' ? 'weapon hand' : placeName(layer);
  const keep = (e: Entity, label: string, plan: 'spare' | 'sell' | 'drop') =>
    store.upsertBelief({
      characterId,
      shardKey,
      kind: 'item_behavior',
      key: formatSerial(e.serial),
      // A spare's hover is kept with it: in the bank box it is out of sight, and still meets new finds.
      value: { name: label, graphic: e.graphic, plan, ...(plan === 'spare' ? { properties: e.properties ?? [] } : {}) },
      confidence: 0.9,
      ttlMs: null
    });
  const rivalItem = perception.backpackItems.find(
    (i) =>
      i.plan === 'spare' &&
      i.serial !== piece[1].serial &&
      spotOf(i.graphic, worldMap?.itemTile(i.graphic).layer) === spot
  );
  const rivalBefore = rivalItem ? session.world.entities.get(rivalItem.serial) : undefined;
  const carriedRival = rivalBefore ? await inspected(session, rivalBefore, logFailure) : undefined;
  const banked = carriedRival
    ? undefined
    : bankedSpares(
        store.activeBeliefs(characterId, { kinds: ['item_behavior'], limit: 500 }),
        new Set(perception.backpackItems.map((i) => i.serial))
      ).find(
        (b) =>
          b.entity.serial !== piece[1].serial &&
          // Met only as its hover was kept: one put away unseen is not weighed against.
          (b.entity.properties?.length ?? 0) > 0 &&
          !outclassed.has(b.entity.serial) &&
          spotOf(b.entity.graphic, worldMap?.itemTile(b.entity.graphic).layer) === spot
      );
  const rival = carriedRival ?? banked?.entity;
  const rivalName = rivalItem?.name ?? banked?.name;
  let won: boolean;
  if (rival) {
    const label = `spare ${rivalName ?? 'piece'}`;
    const p = await judgeBetter(
      provider,
      character,
      [`new ${piece[0]}`, piece[1]],
      [label, rival],
      fitOf(r, perception)
    );
    won = p > 0.5;
    logger.agent(`[WAY    ] Spare ${place}: ${piece[0]} over ${label} ${Math.round(p * 100)}%`);
    if (won) {
      outclassed.add(rival.serial);
      keep(rival, rivalName ?? 'piece', leftoverGear(itemFacts(rival.graphic).buyers));
    }
  } else {
    const gear = describeGear(piece[1]);
    const state = {
      layer: 'judgement',
      character,
      place,
      piece: piece[0],
      whetherTheCharacterCanUseIt: fitFor(
        gear.lines,
        perception.self.topSkills,
        session.world.status?.strength ?? null
      ),
      properties: gear.lines,
      goldFromAVendor: itemFacts(piece[1].graphic).pays
    };
    const ask = async (question: string, yes: string, no: string) =>
      (await provider.decide({ state, questions: { q: noul(question, { true: yes, false: no }) } })).answers.q.noul;
    const carry = await ask(
      `Can the character use the ${piece[0]}, and is it worth keeping in the bank box as the one spare for the ${place}, for when what is worn there breaks or is lost?`,
      'Yes: the character can use it, and it is worth keeping',
      'No: it is better sold or left'
    );
    const letGo = await ask(
      `Is the ${piece[0]} better sold or left than kept in the bank box as the one spare for the ${place}?`,
      'Yes: the character cannot use it, or it is not worth keeping',
      'No: it is worth keeping as the spare'
    );
    const p = (carry + (1 - letGo)) / 2;
    won = p > 0.5;
    logger.agent(`[WAY    ] Spare ${place}: ${piece[0]} ${won ? 'carried' : 'let go'} ${Math.round(p * 100)}%`);
  }
  if (won) keep(piece[1], piece[0], 'spare');
  else outclassed.add(piece[1].serial);
  return won;
}
