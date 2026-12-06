import { craftSystemOf, isA, listsOf, sells, weightOf } from '@gemwright/common/game/rules';

import { TRAINING } from './bank-rules';
import { bankBatch, bankSteps, byWay } from './banking';
import { isAnyKind } from './knowledge';
import type { Mind } from './mind';
import type { Option, Step } from './options';
import type { Places } from './planning';
import { practiceWorth } from './practice-worth';

// What a practice needs, by what things are (their hover): any of `kinds`, of a craft `system`.
export interface Supply {
  kinds: readonly string[];
  amount: number;
  plain?: boolean;
  system?: string;
  scroll?: { circle: number; graphic: number };
}

export function prepareTraining(mind: Mind, skill: string, needs: readonly Supply[], places: Places) {
  const here = mind.position;
  if (!here) return;
  const owned = [...mind.belongings()];
  const carried: number[] = [];
  const requested: { serial: number; amount: number }[] = [];
  const buying: { need: Supply; amount: number }[] = [];
  for (const need of needs) {
    let missing = need.amount;
    const matches = (id: number) => {
      const name = mind.belongings().get(id)?.name;
      return (
        isAnyKind(name, need.kinds) &&
        (!need.system || !!name?.split('/').every((type) => craftSystemOf(type) === need.system)) &&
        (!need.plain || !(mind.sight(id)?.hue ?? 0))
      );
    };
    for (const [id, item] of owned) {
      if (!mind.carrying(id) || !matches(id)) continue;
      missing -= Math.min(missing, item.amount);
      carried.push(id);
    }
    for (const [id, item] of owned) {
      if (missing <= 0 || !mind.banked(id) || !matches(id)) continue;
      const amount = Math.min(missing, item.amount);
      requested.push({ serial: id, amount });
      missing -= amount;
    }
    if (missing > 0) buying.push({ need, amount: missing });
  }
  const steps: Step[] = [];
  const batch = requested.length ? bankBatch(mind, requested) : undefined;
  if (requested.length) {
    const taking = batch && bankSteps(mind, places.bankers, batch.batch);
    if (!taking) return;
    steps.push(...taking);
  }
  const seen = [...mind.sights()].flatMap((e) =>
    e.kind === 'mobile' && e.position ? [{ ...e.position, types: (mind.call(e.serial) ?? '').split('/') }] : []
  );
  const sellers = [...places.vendors, ...seen].filter((p) => mind.allowed(p) && mind.reachable(p));
  let cost = 0;
  let bought = 0;
  for (const { need, amount } of buying) {
    const offers = byWay(mind.steps, here, here.map, sellers).flatMap((vendor) => {
      const goods = vendor.types
        .flatMap((type) => sells(type))
        .filter(
          (o) => need.kinds.some((kind) => isA(o.type, kind)) && (!need.system || craftSystemOf(o.type) === need.system)
        );
      // SBMage's first three circles are generated in a loop, outside the static vendor table.
      if (need.scroll && need.scroll.circle <= 3 && vendor.types.some((t) => listsOf(t).includes('SBMage')))
        goods.push({
          type: 'SpellScroll',
          graphic: need.scroll.graphic,
          price: 12 + (need.scroll.circle - 1) * 10
        });
      return goods.map((offer) => ({ vendor, offer }));
    });
    const pick = offers[0];
    if (!pick) return;
    cost += pick.offer.price * amount;
    bought += (weightOf(pick.offer.type) ?? 0) * amount;
    steps.push(
      { verb: 'walk', x: pick.vendor.x, y: pick.vendor.y, range: 2 },
      {
        verb: 'buy',
        graphic: pick.offer.graphic,
        item: pick.offer.type,
        price: pick.offer.price,
        amount,
        training: true,
        types: pick.vendor.types,
        at: { x: pick.vendor.x, y: pick.vendor.y }
      }
    );
  }
  if (
    cost &&
    (mind.funds() - cost < TRAINING.reserve ||
      mind.care.trainingSpent() + cost > Math.max(TRAINING.perHour, mind.funds() * TRAINING.share))
  ) {
    if (mind.bankGold === undefined && places.bankers.length) {
      const bank = byWay(mind.steps, here, here.map, places.bankers)[0];
      if (bank)
        return {
          ready: false,
          consumes: carried,
          option: {
            key: `check funds for ${skill}`,
            value: mind.temper.curiosity,
            seconds: 3,
            steps: [{ verb: 'walk', ...bank, range: 3 }, { verb: 'balance' }]
          } satisfies Option
        };
    }
    return;
  }
  const consumes = [...carried, ...requested.map((r) => r.serial)];
  if (!steps.length) return { ready: true, consumes };
  return {
    ready: false,
    consumes,
    option: {
      key: `prepare practice ${skill}`,
      requiresGold: cost,
      loads: (batch?.weight ?? 0) + bought,
      consumes,
      value: practiceWorth(mind, skill, 3).value,
      seconds: 3 * steps.length,
      steps
    } satisfies Option
  };
}
