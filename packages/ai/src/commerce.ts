import { buys, isA } from '@gemwright/common/game/rules';

import { bankBatch, bankSteps } from './banking';
import { equipmentToKeep, toolsInUse } from './inventory';
import { foreseeTrade, trades } from './knowledge';
import type { Mind } from './mind';
import type { Option, Step } from './options';
import type { Terrain } from './terrain';

export function sales(
  mind: Mind,
  vendors: readonly { x: number; y: number; range?: number; types: string[] }[],
  bankers: readonly { x: number; y: number }[] = [],
  terrain?: Terrain,
  reserved: ReadonlySet<number> = new Set(),
  short = false
): Option[] {
  const seen = [...mind.sights()].flatMap((e) =>
    e.kind === 'mobile' && e.position ? [{ x: e.position.x, y: e.position.y, types: trades(mind.call(e.serial)) }] : []
  );
  const sellers = new Map([...vendors, ...seen].map((v) => [`${v.x},${v.y}:${v.types.join('/')}`, v]));
  const keep = new Set([...equipmentToKeep(mind, terrain, true), ...toolsInUse(mind)]);
  const carried = [...mind.belongings()].filter(
    ([serial, item]) =>
      (mind.sight(serial) !== undefined || mind.banked(serial)) &&
      !keep.has(serial) &&
      !reserved.has(serial) &&
      (mind.care.cooldowns.get(`sell ${serial}`) ?? 0) <= Date.now() &&
      item.name !== 'DeathRobe' &&
      !mind.deathRobe(serial) &&
      mind.sight(serial)?.parent !== mind.serial
  );
  const found: Option[] = [];
  for (const vendor of sellers.values()) {
    const name = vendor.types.join('/');
    const bought = new Set(vendor.types.flatMap((type) => buys(type).map((g) => g.type)));
    if (!bought.size) continue;
    let items = carried.filter(([, item]) => item.name.split('/').some((type) => bought.has(type)));
    // Ore and ingots kept in its bank are not taken out only to be sold: only to pay for what it
    // needs and cannot afford.
    const resource = (name: string) => name.split('/').some((type) => isA(type, 'BaseOre') || isA(type, 'BaseIngot'));
    items = items.filter(([serial, item]) => !mind.banked(serial) || short || !resource(item.name));
    const banked = items
      .filter(([serial]) => mind.banked(serial))
      .map(([serial, item]) => ({ serial, amount: item.amount }));
    const batch = banked.length ? bankBatch(mind, banked, true) : undefined;
    const withdrawal = batch ? bankSteps(mind, bankers, batch.batch) : undefined;
    if (banked.length) {
      const amounts = new Map(withdrawal ? batch?.batch.map((r) => [r.serial, r.amount]) : []);
      items = items.flatMap(([serial, item]) =>
        !mind.banked(serial)
          ? [[serial, item] as const]
          : amounts.has(serial)
            ? [[serial, { ...item, amount: amounts.get(serial) as number }] as const]
            : []
      );
    }
    const goods = items.map(([, item]) => ({ ...item }));
    const sold = foreseeTrade('sell', name, goods);
    // What it made is given up for nothing: it was made to be sold.
    const made = new Set(items.filter(([id]) => mind.madeIt(id)).map(([, item]) => item.name));
    const foresight = sold && {
      ...sold,
      lost: Object.fromEntries(Object.entries(sold.lost ?? {}).filter(([item]) => !made.has(item)))
    };
    const selling = (names: string[]): Step => {
      const except = [...keep].filter((serial) =>
        names.some((name) =>
          name.split('/').some((type) => mind.belongings().get(serial)?.name.split('/').includes(type))
        )
      );
      return { verb: 'sell-to', ...vendor, names, ...(except.length ? { except } : {}) };
    };
    if (items.length && foresight)
      found.push({
        key: `sell ${name}: ${goods
          .map((g) => `${g.amount} ${g.name}`)
          .sort()
          .join(', ')}`,
        id: `sell ${name} ${vendor.x},${vendor.y} ${items.map(([id]) => id).join(',')}`,
        foresight: { ...foresight, seconds: 3 },
        frees:
          items.reduce((sum, [id]) => sum + (mind.banked(id) ? 0 : (mind.described(id)?.weight ?? 0)), 0) -
          (foresight.gained.Gold ?? 0) * (mind.unitWeight('Gold') ?? 0),
        loads: batch?.weight,
        consumes: items.map(([id]) => id),
        steps: [...(withdrawal ?? []), selling(items.map(([, item]) => item.name))]
      });
  }
  return found;
}
