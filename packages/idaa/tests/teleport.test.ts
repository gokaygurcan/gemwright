import { describe, expect, test } from 'bun:test';

import { takeTeleporter } from '../src/transport';

// The Buccaneer's Den tunnel: each end is the other's teleporter (catalogs/teleporters.json).
const link = { from: { x: 2727, y: 2133, z: 5 }, to: { x: 2618, y: 977, z: 5 } };
const standingAt = (x: number, y: number) => ({ world: { position: { x, y, z: 5, direction: 0 } } });

describe('teleporter', () => {
  test('standing on a teleporter already, the character steps off it: it fires only on entering', async () => {
    const session = standingAt(2727, 2133);
    let walkedOnto = false;
    const result = await takeTeleporter(session, link, {
      onto: async () => {
        walkedOnto = true;
        return 'arrived';
      },
      off: async () => true
    });
    expect(result).toBe('stepped_off');
    expect(walkedOnto).toBe(false);
  });

  test('reaching the tile is not taking it: done only once the shard moves the character', async () => {
    const session = standingAt(2726, 2132);
    const onto = async () => {
      session.world.position = { x: 2727, y: 2133, z: 5, direction: 0 };
      return 'arrived' as const;
    };
    expect(await takeTeleporter(session, link, { onto, off: async () => true }, 200)).toBe('blocked');

    session.world.position = { x: 2726, y: 2132, z: 5, direction: 0 };
    const warping = async () => {
      setTimeout(() => {
        session.world.position = { x: 2618, y: 977, z: 5, direction: 0 };
      }, 50);
      return 'arrived' as const;
    };
    expect(await takeTeleporter(session, link, { onto: warping, off: async () => true }, 1000)).toBe('warped');
  });
});
