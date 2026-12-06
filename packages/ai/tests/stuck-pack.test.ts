import { expect, test } from 'bun:test';

import { Actions } from '@gemwright/network/replies';
import type { PlayerSession } from '@gemwright/network/session';

import { Hands } from '../src/hands';
import { Mind } from '../src/mind';
import { options } from '../src/options';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';

const tinker = [{ x: 12, y: 10, types: ['Tinker'] }];
const weighs = (stones: number) => [{ cliloc: 1072789, arguments: String(stones) }];

// A miner who practises Tinkering, standing at 10,10 with its pack and bank box known.
function miner(packCount = 10, weight = { current: 100, max: 390 }, supporting = ['Tinkering']) {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining'], supporting);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 10, y: 10, z: 0, map: 1 } });
  see('awake', {
    serial: 1,
    self: { health: { current: 100, max: 100 }, weight },
    skills: { Mining: 100, Tinkering: 49.5 }
  });
  see('revealed', {
    serial: 2,
    kind: 'item',
    graphic: 3701,
    parent: 1,
    layer: 21,
    is: ['Backpack'],
    properties: [{ cliloc: 1073841, arguments: `${packCount}\t125\t${weight.current}` }]
  });
  see('revealed', { serial: 5, kind: 'item', graphic: 2475, parent: 1, layer: 29, is: ['BankBox'] });
  see('revealed', { serial: 6, kind: 'item', graphic: 7864, parent: 2, is: ['TinkerTools'], properties: weighs(1) });
  const item = (serial: number, parent: number, graphic: number, type: string, amount = 1, stones = amount) =>
    see('revealed', { serial, kind: 'item', graphic, amount, parent, is: [type], properties: weighs(stones) });
  return { mind, see, item };
}

test('crafted tools beyond the one it works with are sold to a vendor who buys them', () => {
  const r = miner();
  for (let serial = 20; serial < 25; serial++) r.item(serial, 2, 4148, 'Saw');
  const sold = options(r.mind, undefined, new Set(), [], tinker)
    .filter((o) => o.steps.some((s) => s.verb === 'sell-to'))
    .flatMap((o) => o.consumes ?? []);
  expect(sold).toEqual(expect.arrayContaining([20, 21, 22, 23, 24]));
  expect(sold).not.toContain(6);
});

test('goods in the pack are sold without a withdrawal the pack has no room for', () => {
  const r = miner(120);
  for (let serial = 30; serial < 33; serial++) r.item(serial, 2, 3999, 'Scissors');
  for (let serial = 40; serial < 51; serial++) r.item(serial, 5, 3999, 'Scissors');
  const sale = options(r.mind, undefined, new Set(), [{ x: 10, y: 10 }], tinker).find(
    (o) => o.steps.some((s) => s.verb === 'sell-to') && [30, 31, 32].every((id) => o.consumes?.includes(id))
  );
  expect(sale).toBeDefined();
  const withdrawn = sale?.steps.flatMap((s) => (s.verb === 'withdraw' ? s.items : [])) ?? [];
  expect(withdrawn.length).toBeLessThanOrEqual(125 - 120);
});

test('overweight within a banker’s hearing, it returns the excess to its bank box instead of the ground', () => {
  const r = miner(10, { current: 600, max: 390 });
  r.item(10, 2, 7154, 'IronIngot', 1800, 180);
  r.item(11, 2, 6585, 'IronOre', 30, 360);
  const best = choices(r.mind, undefined, new Set(), { bankers: [{ x: 18, y: 10 }], vendors: [] })[0];
  expect(best?.key).toBe('return excess to bank');
});

// Crafting goes on until the pack will take no more (v3.md, a recipe's stop), not less and less as
// unsold pieces pile up: what is made is sold as the follow-up once the pack is full.
test('practising a craft stops being offered once its pack is full', () => {
  const r = miner();
  r.item(10, 2, 7154, 'IronIngot', 50, 5);
  const practice = () => options(r.mind, undefined, new Set(), [], tinker).some((o) => o.key === 'practise Tinkering');
  expect(practice()).toBe(true);
  for (let serial = 60; serial < 60 + r.mind.packCapacity.max; serial++) r.item(serial, 2, 5372, 'Lockpick');
  expect(practice()).toBe(false);
});

test('at a vendor’s spot it sells to the titled trader nearby, not the townsperson whose title names another trade', async () => {
  const titled = (title: string) => [{ cliloc: 1050045, arguments: ` \tName\t the ${title}` }];
  const world = {
    serial: 1,
    position: { x: 3446, y: 2637, z: 0 },
    entities: new Map<number, object>([
      [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21 }],
      [11, { serial: 11, kind: 'item', graphic: 4148, parent: 2 }],
      [2064, { serial: 2064, kind: 'mobile', position: { x: 3444, y: 2637, z: 0 }, properties: titled('lumberjack') }],
      [9071, { serial: 9071, kind: 'mobile', position: { x: 3443, y: 2640, z: 0 }, properties: titled('carpenter') }]
    ]),
    sellOffers: new Map<number, { serial: number; price: number; amount: number }[]>(),
    journal: []
  };
  const asked: number[] = [];
  const session = {
    world,
    walk: async () => {
      world.position.x--;
      world.position.y++;
      return true;
    },
    context: async (serial: number) => {
      asked.push(serial);
      return [{ index: 1, cliloc: Actions.sell, flags: 0 }];
    },
    selectContext: (serial: number) => world.sellOffers.set(serial, [{ serial: 11, price: 7, amount: 1 }]),
    sell: async () => {}
  } as unknown as PlayerSession;
  const terrain = {
    pathAsync: async () => [{ x: 3445, y: 2638, z: 0 }]
  } as unknown as import('../src/terrain').Terrain;
  const calls: Record<number, string> = { 2064: 'Person', 9071: 'Carpenter/Person', 11: 'my Saw' };
  const hands = new Hands(session, terrain, undefined, (serial) => calls[serial]);
  await hands.do({ verb: 'sell-to', x: 3444, y: 2637, types: ['Carpenter'], names: ['Saw'] }, () => true);
  expect(asked).toEqual([9071]);
});

test('a withdrawal that merges into a carried stack and leaves it overweight puts that part back in the bank', async () => {
  type Thing = { serial: number; kind: string; graphic: number; parent: number; layer?: number; amount?: number };
  const entities = new Map<number, Thing & { properties?: { cliloc: number; arguments: string }[] }>([
    [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21 }],
    [5, { serial: 5, kind: 'item', graphic: 2475, parent: 1, layer: 29 }],
    [13, { serial: 13, kind: 'item', graphic: 7154, parent: 2, amount: 32 }],
    [10, { serial: 10, kind: 'item', graphic: 7154, parent: 5, amount: 1809, properties: weighs(181) }]
  ]);
  const world = { serial: 1, entities, status: { weight: 300, maxWeight: 390 }, journal: [] };
  const session = {
    world,
    // The shard stacks what is dropped onto a like stack in the container.
    moveItem: async (serial: number, container: number, amount?: number) => {
      const item = entities.get(serial) as Thing;
      const moved = amount ?? item.amount ?? 1;
      const into = [...entities.values()].find(
        (e) => e.parent === container && e.graphic === item.graphic && e.serial !== serial
      );
      if (into) into.amount = (into.amount ?? 1) + moved;
      else entities.set(99, { ...item, serial: 99, parent: container, amount: moved });
      item.amount = (item.amount ?? 1) - moved;
      if (!item.amount) entities.delete(serial);
    },
    inspectProperties: async () => {},
    // The status it planned with was behind: the shard counts more than it believed.
    refreshStatus: async () => {
      world.status.weight = 360 + ((entities.get(13)?.amount ?? 0) - 32) / 10;
    }
  } as unknown as PlayerSession;
  await new Hands(session, undefined).do({ verb: 'withdraw', items: [10] }, () => true);
  expect(entities.get(13)?.amount).toBe(32);
  expect(world.status.weight).toBeLessThanOrEqual(world.status.maxWeight);
});

test('a townsperson whose title it once read is still known by that trade after leaving its view', () => {
  const r = miner();
  const lyle = { serial: 12139, kind: 'mobile', graphic: 400, x: 3460, y: 2532, z: 48 };
  r.see('seen', { ...lyle, is: ['Person'] });
  r.see('changed', {
    serial: 12139,
    properties: [{ cliloc: 1050045, arguments: ' \tLyle\t the tinker' }],
    is: ['Tinker', 'Person']
  });
  r.see('gone', { serial: 12139 });
  r.see('seen', { ...lyle, is: ['Person'] });
  expect(r.mind.call(12139)?.split('/')).toContain('Tinker');
});

test('ingots it smelted go to the bank, though practice could use some of them', () => {
  const r = miner(10, { current: 380, max: 390 });
  r.item(10, 2, 7154, 'IronIngot', 3000, 300);
  const found = options(r.mind, undefined, new Set(), [{ x: 10, y: 10 }], tinker);
  expect(found.some((o) => o.key === 'practise Tinkering')).toBe(true);
  expect(found.some((o) => o.key === 'deposit' && o.consumes?.includes(10))).toBe(true);
});

test('ingots in the bank stay there when it has gold enough for what it wants', () => {
  const r = miner(10, { current: 100, max: 450 }, []);
  r.item(10, 5, 7154, 'IronIngot', 3428, 343);
  r.see('heard', { cliloc: 1042759, arguments: '23000' });
  const found = options(r.mind, undefined, new Set(), [{ x: 10, y: 10 }], [{ x: 12, y: 10, types: ['Blacksmith'] }]);
  const sale = (o: (typeof found)[number]) => o.steps.some((s) => s.verb === 'sell-to');
  expect(found.some((o) => sale(o) && o.steps.some((s) => s.verb === 'withdraw' && s.items.includes(10)))).toBe(false);
});
