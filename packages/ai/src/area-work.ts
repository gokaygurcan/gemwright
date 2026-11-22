import { logger } from './log';
import type { Terrain, WorkTile } from './terrain';

type Tiles = { land: number[]; statics: number[] };

// Every tile a tool works inside the cities residents are kept to, by the tiles that tool works:
// listed once at start, before anyone wakes (a whole-map scan each), and shared by every resident;
// filed by map cell so a resident looks at what is about it, not at every city's ground.
const CELL = 16;
export interface AreaIndex {
  cells: Map<number, WorkTile[]>;
  // One tile of each kind there (what the most a kind can bring is worked out from).
  kinds: Map<string, WorkTile>;
  extent: { minX: number; maxX: number; minY: number; maxY: number };
}
const tables = new Map<string, AreaIndex>();
const keyOf = (tiles: Tiles) => JSON.stringify(tiles);
const kindOf = (tile: Pick<WorkTile, 'id' | 'land'>) => (tile.id === undefined ? `land${tile.land}` : `tile${tile.id}`);
const cellOf = (x: number, y: number) => x * 1024 + y;

export function indexArea(table: readonly WorkTile[]): AreaIndex {
  const cells = new Map<number, WorkTile[]>();
  const kinds = new Map<string, WorkTile>();
  const extent = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const tile of table) {
    const cx = Math.floor(tile.x / CELL);
    const cy = Math.floor(tile.y / CELL);
    const key = cellOf(cx, cy);
    const cell = cells.get(key);
    if (cell) cell.push(tile);
    else cells.set(key, [tile]);
    if (!kinds.has(kindOf(tile))) kinds.set(kindOf(tile), tile);
    extent.minX = Math.min(extent.minX, cx);
    extent.maxX = Math.max(extent.maxX, cx);
    extent.minY = Math.min(extent.minY, cy);
    extent.maxY = Math.max(extent.maxY, cy);
  }
  return { cells, kinds, extent };
}

export function prepareAreaWork(
  terrain: Terrain,
  allowed: (p: { x: number; y: number }) => boolean,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  kinds: readonly Tiles[]
) {
  for (const tiles of kinds) {
    const started = performance.now();
    const listed: WorkTile[] = [];
    for (const tile of terrain.findTiles(tiles))
      if (
        tile.x >= bounds.minX &&
        tile.x <= bounds.maxX &&
        tile.y >= bounds.minY &&
        tile.y <= bounds.maxY &&
        allowed(tile)
      )
        listed.push(tile);
    tables.set(keyOf(tiles), indexArea(listed));
    logger('mind').info(
      `[mind] work tiles in the cities: ${listed.length} in ${Math.round(performance.now() - started)} ms`
    );
  }
}

export const areaWork = (tiles: Tiles) => tables.get(keyOf(tiles));

// The best tile of each kind to work from here, as a player looks: what is on screen (`sight` tiles
// every way) first, taken if any of it is worth working; only then further out, nearer cells first,
// until no tile further off could be worth more than the best of its kind found (`upper`, the most a
// kind could bring at a distance) or more than nothing worth doing (-1, below which no spot is taken).
export function bestNear(
  area: AreaIndex,
  here: { x: number; y: number },
  score: (tile: WorkTile) => number,
  upper: (tile: Pick<WorkTile, 'id' | 'land'>, distance: number) => number,
  sight = 18
) {
  const away = (tile: WorkTile) => Math.max(Math.abs(tile.x - here.x), Math.abs(tile.y - here.y));
  const best = new Map<string, { tile: WorkTile; value: number }>();
  const consider = (tile: WorkTile) => {
    const kind = kindOf(tile);
    const found = best.get(kind);
    if (found && upper(tile, away(tile)) <= found.value) return;
    const value = score(tile);
    if (value > (found?.value ?? Number.NEGATIVE_INFINITY)) best.set(kind, { tile, value });
  };
  const cx = Math.floor(here.x / CELL);
  const cy = Math.floor(here.y / CELL);
  const reach = Math.ceil(sight / CELL);
  for (let x = cx - reach; x <= cx + reach; x++)
    for (let y = cy - reach; y <= cy + reach; y++)
      for (const tile of area.cells.get(cellOf(x, y)) ?? []) if (away(tile) <= sight) consider(tile);
  if ([...best.values()].some(({ value }) => value >= 0)) return [...best.values()].map(({ tile }) => tile);
  const { extent } = area;
  const rings = Math.max(cx - extent.minX, extent.maxX - cx, cy - extent.minY, extent.maxY - cy);
  for (let ring = 0; ring <= rings; ring++) {
    // No tile in this ring of cells or beyond lies nearer than this.
    const nearest = Math.max(0, (ring - 1) * CELL + 1);
    const settled = [...area.kinds].every(([kind, sample]) => {
      const most = upper(sample, nearest);
      return most <= -1 || most <= (best.get(kind)?.value ?? Number.NEGATIVE_INFINITY);
    });
    if (settled) break;
    for (let x = cx - ring; x <= cx + ring; x++)
      for (let y = cy - ring; y <= cy + ring; y++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== ring) continue;
        for (const tile of area.cells.get(cellOf(x, y)) ?? []) if (away(tile) > sight) consider(tile);
      }
  }
  return [...best.values()].map(({ tile }) => tile);
}
