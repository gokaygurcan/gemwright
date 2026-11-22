import { expect, test } from 'bun:test';

import { Actions } from '@gemwright/network/replies';
import type { PlayerSession } from '@gemwright/network/session';

import { sales } from '../src/commerce';
import { Hands } from '../src/hands';
import { Mind } from '../src/mind';
import { traitsOf } from '../src/traits';

type Thing = { serial: number; kind: string; graphic: number; parent?: number; layer?: number; position?: object };
const nothing = 'You have nothing I would be interested in.';

// A carpenter who buys, as ServUO's BaseVendor.VendorSell does, only containers with nothing inside.
function carpenter(things: Thing[], refuses = false) {
  const entities = new Map<number, Thing>([
    [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21 }],
    [9071, { serial: 9071, kind: 'mobile', graphic: 400, position: { x: 11, y: 10, z: 0 } }],
    ...things.map((t): [number, Thing] => [t.serial, t])
  ]);
  const world = {
    serial: 1,
    position: { x: 10, y: 10, z: 0 },
    entities,
    journal: [] as { serial: number; name: string; text: string; at: string }[],
    sellOffers: new Map<number, { serial: number; price: number; amount: number }[]>()
  };
  const sold: number[] = [];
  const contexts: number[] = [];
  const session = {
    world,
    walk: async () => true,
    context: async (serial: number) => {
      contexts.push(serial);
      return [{ index: 1, cliloc: Actions.sell, flags: 0 }];
    },
    selectContext: (serial: number) => {
      const offers = [...entities.values()]
        .filter(
          (e) => e.parent === 2 && e.graphic === 3647 && ![...entities.values()].some((c) => c.parent === e.serial)
        )
        .map((e) => ({ serial: e.serial, price: 6, amount: 1 }));
      if (offers.length && !refuses) world.sellOffers.set(serial, offers);
      else world.journal.push({ serial, name: 'Corrine', text: nothing, at: new Date().toISOString() });
    },
    moveItem: async (serial: number, parent: number) => {
      const item = entities.get(serial);
      if (item) item.parent = parent;
    },
    sell: async (_vendor: number, offers: { serial: number }[]) => {
      for (const o of offers) {
        sold.push(o.serial);
        entities.delete(o.serial);
      }
    }
  } as unknown as PlayerSession;
  const calls: Record<number, string> = { 9071: 'Carpenter/Person', 11: 'my MediumCrate', 12: 'my Key' };
  const hands = new Hands(session, undefined, undefined, (serial) => calls[serial]);
  const sell = () =>
    hands.do({ verb: 'sell-to', x: 11, y: 10, types: ['Carpenter'], names: ['MediumCrate'] }, () => true);
  return { hands, sell, sold, contexts, entities };
}

test('a crate with its key inside is emptied before the carpenter is offered it', async () => {
  const shop = carpenter([
    { serial: 11, kind: 'item', graphic: 3647, parent: 2 },
    { serial: 12, kind: 'item', graphic: 4110, parent: 11 }
  ]);
  expect(await shop.sell()).toBe(true);
  expect(shop.sold).toEqual([11]);
  expect(shop.entities.get(12)?.parent).toBe(2);
});

test('a vendor saying it wants nothing it has ends the sale, and those goods are not offered to it again soon', async () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Carpentry'], []);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: Date.now() + at++, kind, data, where: { x: 10, y: 10, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Carpentry: 60 } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 11, kind: 'item', graphic: 3647, parent: 2, is: ['MediumCrate'] });
  const vendors = [{ x: 11, y: 10, types: ['Carpenter'] }];
  const offered = () => sales(mind, vendors).some((o) => o.consumes?.includes(11));
  expect(offered()).toBe(true);

  // The shard turns it down (something inside this client never saw): the vendor says so.
  const refusing = carpenter([{ serial: 11, kind: 'item', graphic: 3647, parent: 2 }], true);
  refusing.hands.notice = (kind, data) => mind.notice(kind, data);
  const started = Date.now();
  expect(await refusing.sell()).toBe(false);
  expect(Date.now() - started).toBeLessThan(1500);
  expect(offered()).toBe(false);
});

test('a quest giver titled after a trade (Lowel the carpenter) is not taken for a vendor of it', async () => {
  const { identify } = await import('../src/knowledge');
  const title = (name: string) => ({ cliloc: 1050045, arguments: ` \t${name}\t the carpenter` });
  const corrine = { kind: 'mobile' as const, graphic: 401, properties: [title('Corrine')] };
  const lowel = {
    kind: 'mobile' as const,
    graphic: 400,
    properties: [title('Lowel'), { cliloc: 1072269, arguments: '' }]
  };
  expect(identify(corrine)).toContain('Carpenter');
  expect(identify(lowel)).toEqual(['Person']);
});
