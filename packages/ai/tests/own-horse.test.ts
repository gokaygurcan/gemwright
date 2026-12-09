import { expect, test } from 'bun:test';

import { Layer } from '@gemwright/network/layers';
import type { PlayerSession } from '@gemwright/network/session';

import { Hands } from '../src/hands';

// Nolan Frost's horse has followed him since he logged in at Minoc, but he never got off it in front of
// his own eyes, so he did not know it for his. Before a long walk he tries the horse beside him, as a
// player does: his own takes him; one that refuses him (another's) he leaves be after that.
const world = (horses: number[]) => ({
  serial: 1,
  position: { x: 10, y: 10, z: 0, direction: 0 },
  journal: [] as { cliloc?: number }[],
  get heard() {
    return this.journal.length;
  },
  journalSince(mark: number) {
    return this.journal.slice(mark);
  },
  entities: new Map<number, object>(
    horses.map((serial, i) => [serial, { serial, kind: 'mobile', graphic: 0xe4, position: { x: 11 + i, y: 10, z: 0 } }])
  )
});

test('before a long walk it rides the horse beside it when that horse is its own', async () => {
  const screen = world([62579]);
  const used: number[] = [];
  const session = {
    world: screen,
    use: (serial: number) => {
      used.push(serial);
      screen.entities.delete(serial);
      screen.entities.set(99, { serial: 99, kind: 'item', parent: 1, layer: Layer.Mount });
    },
    walk: async () => true
  } as unknown as PlayerSession;
  const hands = new Hands(session, undefined);
  await (hands as unknown as { ride: (g: object, going: () => boolean) => Promise<void> }).ride(
    { x: 80, y: 10, range: 1 },
    () => true
  );
  expect(used).toEqual([62579]);
  expect([...screen.entities.values()].some((e) => (e as { layer?: number }).layer === Layer.Mount)).toBe(true);
});

test("a horse that refuses it is another's, and is not tried again", async () => {
  const screen = world([500]);
  const used: number[] = [];
  const session = {
    world: screen,
    use: (serial: number) => {
      used.push(serial);
      screen.journal.push({ cliloc: 501264 });
    },
    walk: async () => true
  } as unknown as PlayerSession;
  const hands = new Hands(session, undefined);
  const ride = (hands as unknown as { ride: (g: object, going: () => boolean) => Promise<void> }).ride.bind(hands);
  await ride({ x: 80, y: 10, range: 1 }, () => true);
  await ride({ x: 80, y: 10, range: 1 }, () => true);
  expect(used).toEqual([500]);
});
