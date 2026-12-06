import { expect, test } from 'bun:test';

import type { PlayerSession } from '@gemwright/network/session';

import { Hands } from '../src/hands';

// Standing at 10,10 with a bank box remembered from an earlier visit, which the shard has not shown
// open since its last step.
function standing(people: [serial: number, x: number, call: string][] = []) {
  const entities = new Map<number, object>([
    [2, { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21 }],
    [5, { serial: 5, kind: 'item', graphic: 2475, parent: 1, layer: 29 }],
    [9, { serial: 9, kind: 'item', graphic: 7154, parent: 2, amount: 10 }],
    ...people.map(([serial, x]) => [serial, { serial, kind: 'mobile', position: { x, y: 10, z: 0 } }] as const)
  ]);
  const world = { serial: 1, position: { x: 10, y: 10, z: 0 }, entities, shown: new Set<number>(), journal: [] };
  const said: string[] = [];
  const moved: number[] = [];
  const session = {
    world,
    say: (text: string) => {
      said.push(text);
      if (people.some(([, x, call]) => call.includes('Banker') && Math.abs(x - 10) <= 12)) world.shown.add(5);
    },
    moveItem: async (serial: number, to: number) => {
      moved.push(serial);
      const item = entities.get(serial) as { parent?: number } | undefined;
      if (item) item.parent = to;
    },
    inspectProperties: async () => {}
  } as unknown as PlayerSession;
  const calls = new Map(people.map(([serial, , call]) => [serial, call]));
  const hands = new Hands(session, undefined, undefined, (serial) => calls.get(serial));
  return { hands, said, moved, world };
}

test('"bank" is said only with a banker or minter in hearing, and a remembered box is not an open one', async () => {
  const alone = standing([[20, 14, 'Tinker/Person']]);
  expect(await alone.hands.do({ verb: 'say', text: 'bank' }, () => true)).toBe(false);
  expect(alone.said).toEqual([]);
  const minter = standing([[21, 18, 'Minter/Banker/Person']]);
  expect(await minter.hands.do({ verb: 'say', text: 'bank' }, () => true)).toBe(true);
  expect(minter.said).toEqual(['bank']);
});

test('nothing is put into a bank box the shard has not shown open', async () => {
  const c = standing([[20, 12, 'Banker/Person']]);
  expect(await c.hands.do({ verb: 'deposit', items: [9] }, () => true)).toBe(false);
  expect(c.moved).toEqual([]);
});

// Dunstan Miller at the Britain East bank, ~90 gold in his pack: he opened his box and walked off
// with the gold. Whatever plan opens the box, what goes to the bank goes in at once.
test('an opened bank box takes what goes to the bank, whatever plan opened it', async () => {
  const c = standing([[20, 12, 'Banker/Person']]);
  c.hands.toBank = () => [9];
  expect(await c.hands.do({ verb: 'say', text: 'bank' }, () => true)).toBe(true);
  expect(c.moved).toEqual([9]);
});

test('a deposit plan does not count as missing what its opened box already took', async () => {
  const c = standing([[20, 12, 'Banker/Person']]);
  c.hands.toBank = () => [9];
  expect(await c.hands.do({ verb: 'say', text: 'bank' }, () => true)).toBe(true);
  c.world.entities.delete(9);
  expect(await c.hands.do({ verb: 'deposit', items: [9] }, () => true)).toBe(true);
});
