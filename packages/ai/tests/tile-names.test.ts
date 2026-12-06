import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { Terrain } from '../src/terrain';

// The client's map files (files/), kept out of the repository.
const files = join(import.meta.dir, '../../../files');
const available = existsSync(join(files, 'tiledata.mul'));

// A forge on the map hovers as "forge" (its tiledata name); the bellows beside it hover as "bellows".
describe.skipIf(!available)('a tile is what its hover names it', () => {
  test('forges are the tiles named forge, not their bellows', () => {
    const forges = Terrain.shared(files, 1).named('forge');
    expect(forges.has(4017)).toBe(true);
    expect(forges.has(6530)).toBe(true);
    expect(forges.has(6522)).toBe(false);
  });
});
