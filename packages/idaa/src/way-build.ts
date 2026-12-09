import { TileFlag } from '@gemwright/common/assets/tiledata';

import type { WorldMap } from './world-map';

export const CELL = 32;
export const FACET = 1;
const WIDTH = 7168;
const HEIGHT = 4096;
const CELLS_Y = HEIGHT / CELL;
const STEPS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0]
];

export interface Spot {
  x: number;
  y: number;
  z: number;
}

export interface TeleporterLink {
  from: Spot;
  to: Spot;
}

/** A walkable area of one cell crossing into another's: its last spot and the first one past it. */
export interface Crossing {
  from: number;
  to: number;
  a: Spot;
  b: Spot;
}

export interface WayGraphData {
  /** Global id of each cell's first area; `cellBase[c + 1] - cellBase[c]` areas in cell `c`. */
  cellBase: Int32Array;
  crossings: Crossing[];
}

export const cellOf = (x: number, y: number) => Math.floor(x / CELL) * CELLS_Y + Math.floor(y / CELL);
const spotKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** The heights one can stand at on a tile, from its land and the surfaces built on it. */
export function standHeights(map: WorldMap, x: number, y: number): number[] {
  const tile = map.cell(FACET, x, y);
  if (!tile) return [];
  const heights = [tile.land.z];
  for (const s of tile.statics) {
    const info = map.itemTile(s.id);
    if (info.flags & TileFlag.Bridge) heights.push(s.z + Math.floor(info.height / 2));
    else if (info.flags & TileFlag.Surface) heights.push(s.z + info.height);
  }
  return [...new Set(heights)].filter((z) => {
    const step = map.stepTarget(FACET, z, x, y, undefined, false, true);
    return step.passable && step.z === z;
  });
}

/**
 * The walkable areas of one cell: each spot's area by its key, numbered in scan order. Teleporter
 * tiles join the area that walks onto them but lead nowhere further on foot.
 */
export function labelCell(map: WorldMap, cell: number, closed: ReadonlySet<number>): Map<string, number> {
  const x0 = Math.floor(cell / CELLS_Y) * CELL;
  const y0 = (cell % CELLS_Y) * CELL;
  const labels = new Map<string, number>();
  let next = 0;
  for (let x = x0; x < x0 + CELL; x++)
    for (let y = y0; y < y0 + CELL; y++) {
      if (closed.has(x * 4096 + y)) continue;
      for (const z of standHeights(map, x, y)) {
        if (labels.has(spotKey(x, y, z))) continue;
        const id = next++;
        labels.set(spotKey(x, y, z), id);
        const stack: Spot[] = [{ x, y, z }];
        while (stack.length > 0) {
          const at = stack.pop() as Spot;
          if (closed.has(at.x * 4096 + at.y)) continue;
          for (const [dx, dy] of STEPS) {
            const nx = at.x + dx;
            const ny = at.y + dy;
            if (nx < x0 || ny < y0 || nx >= x0 + CELL || ny >= y0 + CELL) continue;
            const step = map.stepTarget(FACET, at.z, nx, ny, undefined, false, true);
            if (!step.passable || labels.has(spotKey(nx, ny, step.z))) continue;
            labels.set(spotKey(nx, ny, step.z), id);
            stack.push({ x: nx, y: ny, z: step.z });
          }
        }
      }
    }
  return labels;
}

/** The area holding a spot, or the nearest standable one within 3 tiles, as a global id. */
export function areaOf(
  map: WorldMap,
  data: WayGraphData,
  spot: Spot,
  labelled: (cell: number) => Map<string, number>
): { area: number; spot: Spot } | undefined {
  for (let radius = 0; radius <= 3; radius++)
    for (let dx = -radius; dx <= radius; dx++)
      for (let dy = -radius; dy <= radius; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const x = spot.x + dx;
        const y = spot.y + dy;
        if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) continue;
        const heights = standHeights(map, x, y).sort((a, b) => Math.abs(a - spot.z) - Math.abs(b - spot.z));
        const cell = cellOf(x, y);
        const labels = labelled(cell);
        for (const z of heights) {
          const local = labels.get(spotKey(x, y, z));
          if (local !== undefined) return { area: (data.cellBase[cell] as number) + local, spot: { x, y, z } };
        }
      }
  return undefined;
}

/** Builds the Trammel way graph: every cell's walkable areas and where each crosses into the next. */
export function buildWayGraph(
  map: WorldMap,
  teleporters: readonly TeleporterLink[],
  onProgress?: (done: number, total: number) => void
): WayGraphData {
  const closed = new Set(teleporters.map((l) => l.from.x * 4096 + l.from.y));
  const total = (WIDTH / CELL) * CELLS_Y;
  const cache = new Map<number, Map<string, number>>();
  const labelled = (cell: number) => {
    let labels = cache.get(cell);
    if (!labels) {
      labels = labelCell(map, cell, closed);
      cache.set(cell, labels);
    }
    return labels;
  };
  const counts = new Int32Array(total);
  const found: { fromCell: number; from: number; toCell: number; to: number; a: Spot; b: Spot }[] = [];

  for (let cx = 0; cx < WIDTH / CELL; cx++) {
    for (const cell of cache.keys()) if (Math.floor(cell / CELLS_Y) < cx - 1) cache.delete(cell);
    for (let cy = 0; cy < CELLS_Y; cy++) {
      const cell = cx * CELLS_Y + cy;
      const labels = labelled(cell);
      counts[cell] = new Set(labels.values()).size;
      const pairs = new Map<string, { a: Spot; b: Spot; toCell: number; from: number; to: number }[]>();
      for (const [key, from] of labels) {
        const [x, y, z] = key.split(',').map(Number) as [number, number, number];
        if (closed.has(x * 4096 + y)) continue;
        for (const [dx, dy] of STEPS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= WIDTH || ny >= HEIGHT) continue;
          const toCell = cellOf(nx, ny);
          if (toCell === cell) continue;
          const step = map.stepTarget(FACET, z, nx, ny, undefined, false, true);
          if (!step.passable) continue;
          const to = labelled(toCell).get(spotKey(nx, ny, step.z));
          if (to === undefined) continue;
          const pair = `${from}>${toCell}:${to}`;
          const list = pairs.get(pair) ?? [];
          list.push({ a: { x, y, z }, b: { x: nx, y: ny, z: step.z }, toCell, from, to });
          pairs.set(pair, list);
        }
      }
      // One crossing per pair of areas: the middle of the border they share.
      for (const list of [...pairs.keys()].sort().map((k) => pairs.get(k) ?? [])) {
        list.sort((p, q) => p.a.x - q.a.x || p.a.y - q.a.y || p.a.z - q.a.z);
        const mid = list[Math.floor(list.length / 2)];
        if (mid) found.push({ fromCell: cell, ...mid });
      }
      onProgress?.(cell + 1, total);
    }
  }

  const cellBase = new Int32Array(total + 1);
  for (let c = 0; c < total; c++) cellBase[c + 1] = (cellBase[c] as number) + (counts[c] as number);
  const crossings = found.map((f) => ({
    from: (cellBase[f.fromCell] as number) + f.from,
    to: (cellBase[f.toCell] as number) + f.to,
    a: f.a,
    b: f.b
  }));
  return { cellBase, crossings };
}

export function encodeWayGraph(data: WayGraphData): Uint8Array {
  const ints = new Int32Array(2 + data.cellBase.length + data.crossings.length * 8);
  ints[0] = data.cellBase.length;
  ints[1] = data.crossings.length;
  ints.set(data.cellBase, 2);
  let at = 2 + data.cellBase.length;
  for (const c of data.crossings) {
    ints.set([c.from, c.to, c.a.x, c.a.y, c.a.z, c.b.x, c.b.y, c.b.z], at);
    at += 8;
  }
  return new Uint8Array(ints.buffer);
}

export function decodeWayGraph(bytes: Uint8Array): WayGraphData {
  const ints = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const cells = ints[0] as number;
  const count = ints[1] as number;
  const cellBase = ints.slice(2, 2 + cells);
  const crossings: Crossing[] = [];
  for (let i = 0, at = 2 + cells; i < count; i++, at += 8) {
    const v = ints.subarray(at, at + 8);
    crossings.push({
      from: v[0] as number,
      to: v[1] as number,
      a: { x: v[2] as number, y: v[3] as number, z: v[4] as number },
      b: { x: v[5] as number, y: v[6] as number, z: v[7] as number }
    });
  }
  return { cellBase, crossings };
}
