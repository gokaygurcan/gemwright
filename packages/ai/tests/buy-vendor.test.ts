import { expect, test } from 'bun:test';

import { Layer } from '@gemwright/network/layers';
import { Opcode } from '@gemwright/network/opcodes';
import { Actions } from '@gemwright/network/replies';
import type { PlayerSession } from '@gemwright/network/session';

import { Hands } from '../src/hands';

// Nolan Frost at the Moonglow smith: another resident stands nearer than the blacksmith and walks off
// screen as he is asked. The buy goes to the blacksmith the plan walked to, never to passers-by.
test('a purchase asks only a vendor of the kind it walked to', async () => {
  const asked: number[] = [];
  const bought: number[] = [];
  const world = {
    serial: 1,
    position: { x: 10, y: 10, z: 0, direction: 0 },
    status: { weight: 10, maxWeight: 1000 },
    received: new Map<number, number>(),
    buyOffers: new Map<number, { serial: number; price: number; description: string }[]>(),
    journal: [],
    entities: new Map<number, object>([
      [2, { serial: 2, kind: 'item', graphic: 0xe75, parent: 1, layer: Layer.Backpack, properties: [] }],
      [8, { serial: 8, kind: 'mobile', position: { x: 11, y: 10, z: 0 } }],
      [9, { serial: 9, kind: 'mobile', position: { x: 12, y: 10, z: 0 } }],
      [7, { serial: 7, kind: 'mobile', position: { x: 11, y: 11, z: 0 } }],
      [20, { serial: 20, kind: 'item', graphic: 0x2af8, parent: 9 }],
      [30, { serial: 30, kind: 'item', graphic: 0xe86, amount: 5, parent: 20, properties: [] }]
    ])
  };
  const session = {
    world,
    context: async (serial: number) => {
      asked.push(serial);
      if (serial === 8) {
        world.entities.delete(8);
        throw new Error('Context target is not observed');
      }
      return [{ index: 0, cliloc: Actions.buy, flags: 0 }];
    },
    selectContext: () => {
      world.buyOffers.set(20, [{ serial: 30, price: 25, description: 'pickaxe' }]);
      world.received.set(Opcode.vendorBuyList, 1);
    },
    purchaseItem: async (vendor: number) => {
      bought.push(vendor);
    }
  } as unknown as PlayerSession;
  // A carpenter beside it too, nearer than the blacksmith, who sells no pickaxe.
  const call = (serial: number) =>
    serial === 9 ? 'Blacksmith/Person' : serial === 7 ? 'Carpenter/Person' : serial === 8 ? 'Person' : undefined;
  const hands = new Hands(session, undefined, undefined, call);
  expect(await hands.do({ verb: 'buy', graphic: 0xe86, price: 25, types: ['Blacksmith', 'Miner'] }, () => true)).toBe(
    true
  );
  expect(asked).toEqual([9]);
  expect(bought).toEqual([9]);
});
