import { expect, test } from 'bun:test';

import { Layer } from '@gemwright/network/layers';
import { Opcode } from '@gemwright/network/opcodes';
import { Actions } from '@gemwright/network/replies';
import type { PlayerSession } from '@gemwright/network/session';

import { Hands } from '../src/hands';

// Owen Ward at the New Haven carpenter: 329 of his backpack's 550 stones carried, 230 one-stone boards
// wanted. ServUO drops what the backpack cannot hold at the buyer's feet after taking the gold, so he
// buys only the 221 that fit.
test('a purchase never asks for more than the backpack can hold', async () => {
  const bought: number[] = [];
  const world = {
    serial: 1,
    position: { x: 10, y: 10, z: 0, direction: 0 },
    status: { weight: 329, maxWeight: 1000 },
    received: new Map<number, number>(),
    buyOffers: new Map<number, { serial: number; price: number; description: string }[]>(),
    journal: [],
    entities: new Map<number, object>([
      [
        2,
        {
          serial: 2,
          kind: 'item',
          graphic: 0xe75,
          parent: 1,
          layer: Layer.Backpack,
          properties: [{ cliloc: 1072241, arguments: '6\t125\t329\t550' }]
        }
      ],
      [9, { serial: 9, kind: 'mobile', position: { x: 11, y: 10, z: 0 } }],
      [20, { serial: 20, kind: 'item', graphic: 0x2af8, parent: 9 }],
      [
        30,
        {
          serial: 30,
          kind: 'item',
          graphic: 0x1bd7,
          amount: 999,
          parent: 20,
          properties: [{ cliloc: 1072788, arguments: '1' }]
        }
      ]
    ])
  };
  const session = {
    world,
    context: async () => [{ index: 0, cliloc: Actions.buy, flags: 0 }],
    selectContext: () => {
      world.buyOffers.set(20, [{ serial: 30, price: 2, description: 'board' }]);
      world.received.set(Opcode.vendorBuyList, 1);
    },
    inspectProperties: async () => {},
    purchaseItem: async (_vendor: number, _serial: number, _pack: number, amount: number) => {
      bought.push(amount);
    }
  } as unknown as PlayerSession;
  const hands = new Hands(session, undefined, undefined, (serial) => (serial === 9 ? 'Carpenter/Person' : undefined));
  expect(await hands.do({ verb: 'buy', graphic: 0x1bd7, price: 2, amount: 230, training: true }, () => true)).toBe(
    true
  );
  expect(bought).toEqual([221]);
});
