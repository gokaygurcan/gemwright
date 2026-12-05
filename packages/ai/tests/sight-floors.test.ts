import { expect, test } from 'bun:test';

import { Terrain } from '../src/terrain';

// Haven Island at 3563,2451-2453: a floor at 35 (0x49C) over a floor at 15 (0x361A), the land at 10.
// One standing above sees nothing of what stands on the floor below, a tile over or not: ServUO
// refuses the attack (Mobile.CheckAttack, InLOS) and the floor between is why.
const cells = new Map(
  [2451, 2452, 2453].map((y) => [
    `3563,${y}`,
    {
      land: { x: 3563, y, id: 3, z: 10 },
      statics: [
        { x: 3563, y, id: 0x49c, z: 35 },
        { x: 3563, y, id: 0x361a, z: 15 }
      ]
    }
  ])
);
const flags: Record<number, number> = { 3: 0, 1180: 0x6201, 13850: 0x2201 };
const terrain = Object.assign(Object.create(Terrain.prototype) as Terrain, {
  cell: (x: number, y: number) => cells.get(`${x},${y}`) ?? { land: { x, y, id: 3, z: 10 }, statics: [] },
  tile: (id: number) => ({ flags: flags[id] ?? 0, height: 0 })
});

test('a floor between two storeys hides one from the other, even a tile apart', () => {
  expect(terrain.sight({ x: 3563, y: 2452, z: 35 }, { x: 3563, y: 2453, z: 15 })).toBe(false);
  expect(terrain.sight({ x: 3563, y: 2451, z: 35 }, { x: 3563, y: 2453, z: 15 })).toBe(false);
  expect(terrain.sight({ x: 3563, y: 2451, z: 15 }, { x: 3563, y: 2453, z: 15 })).toBe(true);
  expect(terrain.sight({ x: 3563, y: 2451, z: 35 }, { x: 3563, y: 2453, z: 35 })).toBe(true);
});

// One on a raised platform a tile over (its floor at 35 on its own tile, nothing between) is seen
// from the ground: the floor it stands on hides nothing.
test('one on a platform beside it is seen', () => {
  const platform = Object.assign(Object.create(Terrain.prototype) as Terrain, {
    cell: (x: number, y: number) => ({
      land: { x, y, id: 3, z: 15 },
      statics: x === 10 && y === 11 ? [{ x, y, id: 0x49c, z: 35 }] : []
    }),
    tile: (id: number) => ({ flags: flags[id] ?? 0, height: 0 })
  });
  expect(platform.sight({ x: 10, y: 10, z: 15 }, { x: 10, y: 11, z: 35 })).toBe(true);
  expect(platform.sight({ x: 10, y: 11, z: 35 }, { x: 10, y: 10, z: 15 })).toBe(true);
});
