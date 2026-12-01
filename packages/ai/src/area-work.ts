import { logger } from './log';
import type { Terrain, WorkTile } from './terrain';

type Tiles = { land: number[]; statics: number[] };

// Every tile a tool works inside the cities residents are kept to, by the tiles that tool works:
// listed once at start, before anyone wakes (a whole-map scan each), and shared by every resident;
// filed by map cell so a resident looks at what is about it, not at every city's ground. A tile is
// kept as one number (its place, height and graphic), a million of them being too many objects.
const CELL = 16;
export interface AreaIndex {
  cells: Map<number, Float64Array>;
  // One tile of each kind there, by its graphic (what the most a kind can bring is worked out from).
  kinds: Map<number, WorkTile>;
  extent: { minX: number; maxX: number; minY: number; maxY: number };
}
const tables = new Map<string, AreaIndex>();
const keyOf = (tiles: Tiles) => JSON.stringify(tiles);
const cellOf = (x: number, y: number) => x * 1024 + y;
const GRAPHIC = 8589934592;
const graphicOf = (tile: Pick<WorkTile, 'id' | 'land'>) => (tile.id === undefined ? (tile.land ?? 0) : tile.id + 65536);
const pack = (tile: WorkTile) => tile.x + tile.y * 8192 + (tile.z + 128) * 33554432 + graphicOf(tile) * GRAPHIC;
const unpack = (packed: number): WorkTile => {
  const graphic = Math.floor(packed / GRAPHIC);
  const place = packed - graphic * GRAPHIC;
  return {
    x: place % 8192,
    y: Math.floor(place / 8192) % 4096,
    z: Math.floor(place / 33554432) - 128,
    ...(graphic >= 65536 ? { id: graphic - 65536 } : { land: graphic })
  };
};

export function indexArea(table: Iterable<WorkTile>): AreaIndex {
  const cells = new Map<number, number[]>();
  const kinds = new Map<number, WorkTile>();
  const extent = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const tile of table) {
    const cx = Math.floor(tile.x / CELL);
    const cy = Math.floor(tile.y / CELL);
    const key = cellOf(cx, cy);
    const cell = cells.get(key);
    if (cell) cell.push(pack(tile));
    else cells.set(key, [pack(tile)]);
    if (!kinds.has(graphicOf(tile))) kinds.set(graphicOf(tile), tile);
    extent.minX = Math.min(extent.minX, cx);
    extent.maxX = Math.max(extent.maxX, cx);
    extent.minY = Math.min(extent.minY, cy);
    extent.maxY = Math.max(extent.maxY, cy);
  }
  return { cells: new Map([...cells].map(([key, tiles]) => [key, new Float64Array(tiles)])), kinds, extent };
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
    for (const tile of terrain.findTiles(tiles, false))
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
  // A tile only weighed against the best of its kind stays a number: what a kind could bring from a
  // distance is asked once, and a tile is unpacked only to be scored.
  const bounds = new Map<number, number>();
  const most = (graphic: number, distance: number) => {
    const key = graphic * 8192 + distance;
    let value = bounds.get(key);
    if (value === undefined) {
      value = upper(area.kinds.get(graphic) as WorkTile, distance);
      bounds.set(key, value);
    }
    return value;
  };
  const best = new Map<number, { tile: WorkTile; value: number }>();
  const look = (x: number, y: number, onScreen: boolean) => {
    for (const packed of area.cells.get(cellOf(x, y)) ?? []) {
      const graphic = Math.floor(packed / GRAPHIC);
      const place = packed - graphic * GRAPHIC;
      const distance = Math.max(
        Math.abs((place % 8192) - here.x),
        Math.abs((Math.floor(place / 8192) % 4096) - here.y)
      );
      if (distance <= sight !== onScreen) continue;
      const found = best.get(graphic);
      if (found && most(graphic, distance) <= found.value) continue;
      const tile = unpack(packed);
      const value = score(tile);
      if (value > (found?.value ?? Number.NEGATIVE_INFINITY)) best.set(graphic, { tile, value });
    }
  };
  const cx = Math.floor(here.x / CELL);
  const cy = Math.floor(here.y / CELL);
  const reach = Math.ceil(sight / CELL);
  for (let x = cx - reach; x <= cx + reach; x++) for (let y = cy - reach; y <= cy + reach; y++) look(x, y, true);
  if ([...best.values()].some(({ value }) => value >= 0)) return [...best.values()].map(({ tile }) => tile);
  const { extent } = area;
  const rings = Math.max(cx - extent.minX, extent.maxX - cx, cy - extent.minY, extent.maxY - cy);
  for (let ring = 0; ring <= rings; ring++) {
    // No tile in this ring of cells or beyond lies nearer than this.
    const nearest = Math.max(0, (ring - 1) * CELL + 1);
    const settled = [...area.kinds.keys()].every((graphic) => {
      const bound = most(graphic, nearest);
      return bound <= -1 || bound <= (best.get(graphic)?.value ?? Number.NEGATIVE_INFINITY);
    });
    if (settled) break;
    // The ring's own cells, edge by edge in the order the square would be gone through.
    for (let x = cx - ring; x <= cx + ring; x++)
      if (Math.abs(x - cx) === ring) for (let y = cy - ring; y <= cy + ring; y++) look(x, y, false);
      else {
        look(x, cy - ring, false);
        if (ring) look(x, cy + ring, false);
      }
  }
  return [...best.values()].map(({ tile }) => tile);
}
