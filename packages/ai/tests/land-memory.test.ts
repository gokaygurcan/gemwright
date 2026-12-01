import { expect, test } from 'bun:test';

import { harvestTiles } from '@gemwright/common/game/rules';

import { bestNear, indexArea } from '../src/area-work';
import type { WorkTile } from '../src/terrain';
import { WorkIndex } from '../src/terrain-work';

const rock = harvestTiles.rock.land[0] as number;
const cached = (index: WorkIndex) => (index as unknown as { cached: Map<string, unknown> }).cached.size;

// The live AI on 26 Nov: the water, rock and trees of the whole map stayed indexed after the cities'
// tiles were listed from them at start (15.8 million points, 166 MB) though nothing looked there again.
test('a listing taken once at start keeps no index of the whole map', () => {
  const map = Buffer.alloc(512 * 196);
  map.writeUInt16LE(rock, 4);
  const index = new WorkIndex(map, Buffer.alloc(0), Buffer.alloc(0));
  const tiles = { land: [rock], statics: [] };
  expect([...index.find(tiles, false)]).toEqual([{ x: 0, y: 0, z: 0, land: rock }]);
  expect(cached(index)).toBe(0);
  expect([...index.find(tiles)]).toEqual([{ x: 0, y: 0, z: 0, land: rock }]);
  expect(cached(index)).toBe(1);
});

// The cities' 1.1 million work tiles were an object each (82 MB): kept as one number a tile, the
// same tiles come back from them.
test('the cities’ work tiles are kept as one number a tile and found as before', () => {
  const table: WorkTile[] = [
    { x: 1010, y: 1000, z: -5, land: rock },
    { x: 7000, y: 4000, z: 127, id: 0x3fff },
    { x: 0, y: 0, z: -128, land: 0 }
  ];
  const area = indexArea(table);
  expect([...area.cells.values()].every((cell) => cell instanceof Float64Array)).toBe(true);
  for (const tile of table)
    expect(
      bestNear(
        area,
        tile,
        (t) => (t.x === tile.x && t.y === tile.y ? 1 : 0),
        () => 1
      )
    ).toContainEqual(tile);
});
