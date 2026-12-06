import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { Terrain } from '../src/terrain';

// The client's map files (files/), kept out of the repository.
const files = join(import.meta.dir, '../../../files');
const available = existsSync(join(files, 'statics1.mul'));

// Miners walked into the Britain inn by the starting point to dig the ground under its floor
// (1501,1621 under boards at 20, the storey at 40 and the roof at 60). Ground under a building is
// not there to work: nobody can reach it.
describe.skipIf(!available)('ground under a building', () => {
  test('is not listed as land to work', () => {
    const terrain = Terrain.shared(files, 1);
    const land = terrain.cell(1501, 1621).land.id;
    const near = [...terrain.findTiles({ land: [land], statics: [] }, false)].filter(
      (t) => t.x >= 1495 && t.x <= 1505 && t.y >= 1615 && t.y <= 1625
    );
    expect(near.some((t) => t.x === 1501 && t.y === 1621)).toBe(false);
  });
});
