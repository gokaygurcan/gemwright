import { expect, test } from 'bun:test';

import { bestNear, indexArea } from '../src/area-work';
import type { WorkTile } from '../src/terrain';

// The whole-table search options.ts used before (every tile sorted by distance, scored nearest
// first while it could still beat its kind's best): the reference for what lies off screen.
function bestInArea(
  table: readonly WorkTile[],
  here: { x: number; y: number },
  score: (tile: WorkTile) => number,
  upper: (tile: WorkTile, distance: number) => number
) {
  const away = (tile: WorkTile) => Math.max(Math.abs(tile.x - here.x), Math.abs(tile.y - here.y));
  const best = new Map<string, { tile: WorkTile; value: number }>();
  for (const { tile, distance } of table
    .map((tile) => ({ tile, distance: away(tile) }))
    .sort((a, b) => a.distance - b.distance)) {
    const kind = tile.id === undefined ? `land${tile.land}` : `tile${tile.id}`;
    const found = best.get(kind);
    if (found && upper(tile, distance) <= found.value) continue;
    const value = score(tile);
    if (value > (found?.value ?? Number.NEGATIVE_INFINITY)) best.set(kind, { tile, value });
  }
  return [...best.values()].map(({ tile }) => tile);
}

const here = { x: 1000, y: 1000 };
const away = (t: { x: number; y: number }) => Math.max(Math.abs(t.x - here.x), Math.abs(t.y - here.y));
// Worth by kind, less the walk: as options.ts rates a spot, a tile further off is worth less.
const worth: Record<number, number> = { 220: 4, 221: 6, 222: 9 };
const rated = (t: Pick<WorkTile, 'land'>, distance: number) => (worth[t.land ?? 0] ?? 0) - distance / 10;
const tile = (x: number, y: number, land: number): WorkTile => ({ x, y, z: 0, land });

// What it can see (18 tiles every way) is worked first, as a player works the seam in front of them.
test('ground worth working on screen is taken before better ground off screen', () => {
  const table = [tile(1010, 1000, 220), tile(1030, 1000, 220)];
  const score = (t: WorkTile) => rated(t, away(t)) + (t.x === 1030 ? 5 : 0);
  const spots = bestNear(indexArea(table), here, score, (t, d) => Math.max(-1, rated(t, d) + 5));
  expect(spots).toEqual([tile(1010, 1000, 220)]);
});

// With nothing on screen worth it, it looks further, nearest first, and comes to what the whole
// table's search does.
test('with nothing worth working on screen, it finds what the whole search finds', () => {
  let seed = 11;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let n = 0; n < 300; n++) {
    const table = Array.from({ length: 400 }, () => {
      const r = 19 + random() * 400;
      const angle = random() * 2 * Math.PI;
      return tile(
        Math.round(here.x + r * Math.cos(angle)),
        Math.round(here.y + r * Math.sin(angle)),
        220 + Math.floor(random() * 3)
      );
    }).filter((t) => away(t) > 18);
    const key = (t: WorkTile) => `${t.x},${t.y},${t.land}`;
    const spent = new Set(table.filter(() => random() < 0.3).map(key));
    const score = (t: WorkTile) => (spent.has(key(t)) ? Number.NEGATIVE_INFINITY : rated(t, away(t)));
    const upper = (t: Pick<WorkTile, 'land'>, d: number) => Math.max(-1, rated(t, d));
    const value = (spots: WorkTile[]) =>
      Object.fromEntries(spots.map((t) => [t.land, score(t)]).filter(([, v]) => (v as number) > -1));
    expect(value(bestNear(indexArea(table), here, score, upper))).toEqual(value(bestInArea(table, here, score, upper)));
  }
});

// It looks at what is near: a table the size of a city's fishing water is not gone through.
test('it scores what is near, not the whole table', () => {
  const table: WorkTile[] = [];
  for (let x = 0; x < 600; x++) for (let y = 0; y < 500; y++) table.push(tile(700 + x, 750 + y, 220));
  let scored = 0;
  const score = (t: WorkTile) => {
    scored++;
    return rated(t, away(t));
  };
  const spots = bestNear(indexArea(table), here, score, (t, d) => Math.max(-1, rated(t, d)));
  expect(spots.length).toBe(1);
  expect(scored).toBeLessThan(1400);
});
