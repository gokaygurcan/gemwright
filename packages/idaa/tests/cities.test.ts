import { expect, test } from 'bun:test';

import { guardedAt, HUNTING_GROUNDS, homeCityAt } from '../src/knowledge';

// Run 2026-12-08: on Haven Island she went by moongate to Moonglow Graveyard over the undead of
// Old Haven; a player stays by the city it is in. Britain, Minoc and New Haven are its home cities.
test('the home city a place lies by: its town and the grounds about it', () => {
  expect(homeCityAt({ x: 3503, y: 2574 })).toBe('New Haven');
  expect(homeCityAt({ x: 3675, y: 2600 })).toBe('New Haven'); // Old Haven's undead, on Haven Island
  expect(homeCityAt({ x: 1380, y: 1495 })).toBe('Britain'); // Britain Graveyard
  expect(homeCityAt({ x: 2471, y: 564 })).toBe('Minoc');
  expect(homeCityAt({ x: 4545, y: 1320 })).toBeNull(); // Moonglow Graveyard
  expect(homeCityAt({ x: 2634, y: 2083 })).toBeNull(); // Buccaneer's Den
});

// Run 2026-12-08: she logged in at Buccaneer's Den believing herself guarded, from a belief left by
// an earlier session; the shard tells only changes, so that belief never got corrected.
test('whether a spot is under the town guards, as the shard draws its guarded regions', () => {
  expect(guardedAt({ x: 1434, y: 1699 })).toBe(true); // Britain
  expect(guardedAt({ x: 2701, y: 692 })).toBe(true); // Minoc moongate
  expect(guardedAt({ x: 2727, y: 2133 })).toBe(false); // Buccaneer's Den: a town without guards
  expect(guardedAt({ x: 2771, y: 866 })).toBe(false); // Vesper Graveyard
});

// The shard spawns Old Haven's undead about (3650,2509) (Spawns/trammel.xml: zombie/skeleton,
// up to 75 and 90); the catalog had the ground 90 tiles south, past them, at (3675,2600).
test("New Haven's undead ground is where the shard spawns them", () => {
  const ground = HUNTING_GROUNDS.find((g) => g.name === 'New Haven Old Haven');
  expect(Math.max(Math.abs((ground?.x ?? 0) - 3650), Math.abs((ground?.y ?? 0) - 2509))).toBeLessThanOrEqual(5);
});
