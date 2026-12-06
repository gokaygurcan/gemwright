import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

import { TileFlag } from '@gemwright/common/assets/tiledata';
import { nameHash } from '@gemwright/common/assets/uop';
import { type LandKind, landKind, landKinds } from '@gemwright/common/game/land';

import { type GeometrySnapshot, houseBarriers } from './geometry';
import { teleporterTiles } from './links';
import { PathPool } from './path-pool';
import { RouteSearch, routeSeed } from './path-search';
import { WorkIndex } from './terrain-work';

// How tall a person stands (ServUO PlayerMobile and the client's 16).
const PERSON_HEIGHT = 16;

interface Tile {
  flags: number;
  height: number;
  // Item tiledata quality byte: the equipment layer for wearable items.
  layer: number;
  name: string;
}
export interface Point {
  x: number;
  y: number;
  z: number;
}
export type WorkTile = Point & { land?: number; id?: number };
const directions = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1]
] as const;

export interface TerrainBuffers {
  map: SharedArrayBuffer;
  index: SharedArrayBuffer;
  statics: SharedArrayBuffer;
  tiles: SharedArrayBuffer;
}
export class Terrain {
  private workIndex?: WorkIndex;
  readonly geometry?: GeometrySnapshot;
  private readonly tileCache = new Map<number, Tile>();
  private kinds?: Uint8Array;
  private localSearch?: RouteSearch;
  private shared?: TerrainBuffers;
  private readonly cacheKeys = new Uint32Array(32768);
  private cacheCursor = 0;
  private map: Buffer;
  private index: Buffer;
  private statics: Buffer;
  private tiles: Buffer;
  private readonly cache = new Map<number, { land: Point & { id: number }; statics: (Point & { id: number })[] }>();

  // The client map files are about 118 MB per facet and read-only once loaded, so every resident
  // in one process shares a single instance per asset directory and facet.
  private static readonly instances = new Map<string, Terrain>();
  static shared(directory: string, facet = 1, buffers?: TerrainBuffers): Terrain {
    const key = `${directory}:${facet}`;
    let terrain = Terrain.instances.get(key);
    if (!terrain) {
      terrain = new Terrain(directory, facet, buffers);
      Terrain.instances.set(key, terrain);
    }
    return terrain;
  }

  constructor(
    readonly directory: string,
    readonly facet = 1,
    buffers?: TerrainBuffers
  ) {
    if (buffers) {
      this.map = Buffer.from(buffers.map);
      this.index = Buffer.from(buffers.index);
      this.statics = Buffer.from(buffers.statics);
      this.tiles = Buffer.from(buffers.tiles);
      this.shared = buffers;
      return;
    }
    this.tiles = readFileSync(join(directory, 'tiledata.mul'));
    if (this.tiles.length !== 3188736) throw new Error('Terrain requires the modern 64-bit tiledata format');
    this.index = readFileSync(join(directory, `staidx${facet}.mul`));
    this.statics = readFileSync(join(directory, `statics${facet}.mul`));
    const expected = ((7168 * 4096) / 64) * 196;
    if (!existsSync(join(directory, `map${facet}LegacyMUL.uop`))) {
      // map1.mul holds the same blocks; the pre-expansion map is narrower and its missing east stays empty.
      const mul = readFileSync(join(directory, `map${facet}.mul`));
      if (mul.length > expected || mul.length % ((4096 / 8) * 196)) throw new Error('Unexpected map dimensions');
      this.map = Buffer.concat([mul, Buffer.alloc(expected - mul.length)]);
      return;
    }
    const uop = readFileSync(join(directory, `map${facet}LegacyMUL.uop`));
    if (uop.readUInt32LE(0) !== 0x0050594d) throw new Error('Invalid map UOP');
    const entries = new Map<bigint, Buffer>();
    const visited = new Set<number>();
    for (let block = Number(uop.readBigUInt64LE(12)); block !== 0; ) {
      if (visited.has(block)) throw new Error('Cyclic map UOP');
      visited.add(block);
      const count = uop.readUInt32LE(block);
      const next = Number(uop.readBigUInt64LE(block + 4));
      for (let i = 0; i < count; i++) {
        const at = block + 12 + i * 34;
        const offset = Number(uop.readBigUInt64LE(at));
        if (!offset) continue;
        const start = offset + uop.readUInt32LE(at + 8);
        const length = uop.readUInt32LE(at + 12);
        const bytes = uop.subarray(start, start + length);
        const value = uop.readUInt16LE(at + 32) === 1 ? inflateSync(bytes) : bytes;
        if (value.length !== uop.readUInt32LE(at + 16)) throw new Error('Truncated map chunk');
        entries.set(uop.readBigUInt64LE(at + 20), value);
      }
      block = next;
    }
    const chunks: Buffer[] = [];
    for (let i = 0; chunks.reduce((sum, chunk) => sum + chunk.length, 0) < expected; i++) {
      const chunk = entries.get(nameHash(`build/map${facet}legacymul/${String(i).padStart(8, '0')}.dat`));
      if (!chunk) throw new Error(`Missing map chunk ${i}`);
      chunks.push(chunk);
    }
    this.map = Buffer.concat(chunks);
    if (this.map.length !== expected) throw new Error('Unexpected map dimensions');
  }

  sharedBuffers(): TerrainBuffers {
    if (!this.shared) {
      const copy = (bytes: Buffer) => {
        const memory = new SharedArrayBuffer(bytes.length);
        new Uint8Array(memory).set(bytes);
        return memory;
      };
      this.shared = {
        map: copy(this.map),
        index: copy(this.index),
        statics: copy(this.statics),
        tiles: copy(this.tiles)
      };
      this.map = Buffer.from(this.shared.map);
      this.index = Buffer.from(this.shared.index);
      this.statics = Buffer.from(this.shared.statics);
      this.tiles = Buffer.from(this.shared.tiles);
    }
    return this.shared;
  }

  // Every item graphic whose tiledata name is this: what the client shows when one is hovered.
  named(name: string): ReadonlySet<number> {
    const known = this.names.get(name);
    if (known) return known;
    const count = Math.floor((this.tiles.length - 493568) / (4 + 32 * 41)) * 32;
    const found = new Set<number>();
    for (let id = 0; id < count; id++) if (this.tile(id, true).name === name) found.add(id);
    this.names.set(name, found);
    return found;
  }
  private readonly names = new Map<string, ReadonlySet<number>>();

  tile(id: number, item = false): Tile {
    const key = id + (item ? 0x10000 : 0);
    const cached = this.tileCache.get(key);
    if (cached) return cached;
    const base = item ? 493568 : 0;
    const size = item ? 41 : 30;
    const offset = base + (id >> 5) * (4 + 32 * size) + 4 + (id & 31) * size;
    const value = {
      flags: this.tiles.readUInt32LE(offset),
      height: item ? this.tiles.readUInt8(offset + 20) : 0,
      layer: item ? this.tiles.readUInt8(offset + 9) : 0,
      name:
        this.tiles
          .subarray(offset + (item ? 21 : 10), offset + size)
          .toString('latin1')
          .split('\0')[0] ?? ''
    };
    this.tileCache.set(key, value);
    return value;
  }

  // What a land tile is (common land.ts), worked out once per map for all its residents.
  landKind(id: number): LandKind {
    if (!this.kinds) {
      const kinds = new Uint8Array(0x4000);
      for (let tile = 0; tile < kinds.length; tile++) kinds[tile] = landKinds.indexOf(landKind(tile, this.tile(tile)));
      this.kinds = kinds;
    }
    return landKinds[this.kinds[id & 0x3fff] ?? 0] ?? 'unknown';
  }
  kind(x: number, y: number): LandKind {
    return this.landKind(this.cell(x, y).land.id);
  }

  findTiles(tiles: { land: number[]; statics: number[] }, keep = true): Iterable<WorkTile> {
    this.workIndex ??= new WorkIndex(this.map, this.index, this.statics, (id) => this.tile(id, true).flags);
    return this.workIndex.find(tiles, keep);
  }

  bestTiles(
    tiles: { land: number[]; statics: number[] },
    origin: Point,
    score: (point: WorkTile) => number,
    upper: (kind: Pick<WorkTile, 'id' | 'land'>, distance: number) => number
  ): WorkTile[] {
    this.workIndex ??= new WorkIndex(this.map, this.index, this.statics, (id) => this.tile(id, true).flags);
    return this.workIndex.best(tiles, origin, score, upper);
  }

  findStatics(ids: ReadonlySet<number>, origin: Point, radius: number): (Point & { id: number })[] {
    const matches: (Point & { id: number })[] = [];
    const minX = Math.max(0, (origin.x - radius) >> 3);
    const maxX = Math.min(895, (origin.x + radius) >> 3);
    const minY = Math.max(0, (origin.y - radius) >> 3);
    const maxY = Math.min(511, (origin.y + radius) >> 3);
    for (let bx = minX; bx <= maxX; bx++)
      for (let by = minY; by <= maxY; by++) {
        const block = bx * 512 + by;
        const start = this.index.readInt32LE(block * 12);
        const length = this.index.readInt32LE(block * 12 + 4);
        if (start < 0 || length <= 0) continue;
        for (let offset = start; offset < start + length; offset += 7) {
          const id = this.statics.readUInt16LE(offset);
          if (!ids.has(id)) continue;
          const x = bx * 8 + this.statics.readUInt8(offset + 2);
          const y = by * 8 + this.statics.readUInt8(offset + 3);
          if (Math.max(Math.abs(x - origin.x), Math.abs(y - origin.y)) <= radius)
            matches.push({ id, x, y, z: this.statics.readInt8(offset + 4) });
        }
      }
    return matches.sort(
      (a, b) =>
        Math.max(Math.abs(a.x - origin.x), Math.abs(a.y - origin.y)) -
        Math.max(Math.abs(b.x - origin.x), Math.abs(b.y - origin.y))
    );
  }

  // Whether a straight line between two points crosses no wall, window or other sight blocker:
  // the client's own rule, read from tiledata flags (Wall 0x10, Impassable 0x40, Window 0x2000,
  // NoShoot 0x4000). Land cliffs and static walls both count, with a height window so a roof above
  // the line does not hide the street. Perception uses it so a monster behind a building is not
  // treated as standing on the road (which made residents wait for it to move).
  sight(from: { x: number; y: number; z?: number }, to: { x: number; y: number; z?: number }): boolean {
    const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
    const fromZ = from.z ?? 0;
    const toZ = to.z ?? fromZ;
    // A floor between two storeys: a surface over the lower one's head (a person stands 16 high) and
    // up to the upper one's feet, on any tile of the line, its ends too.
    const low = Math.min(fromZ, toZ);
    const high = Math.max(fromZ, toZ);
    // The one standing higher stands on its own floor: that one hides nothing (ServUO's end tile).
    const upper = fromZ >= toZ ? from : to;
    if (high - low >= PERSON_HEIGHT)
      for (let step = 0; step <= steps; step++) {
        const x = Math.round(from.x + (steps ? ((to.x - from.x) * step) / steps : 0));
        const y = Math.round(from.y + (steps ? ((to.y - from.y) * step) / steps : 0));
        for (const staticTile of this.cell(x, y).statics)
          if (
            staticTile.z >= low + PERSON_HEIGHT &&
            staticTile.z <= high &&
            !(x === upper.x && y === upper.y && staticTile.z === high) &&
            this.tile(staticTile.id, true).flags & TileFlag.Surface
          )
            return false;
      }
    for (let step = 1; step < steps; step++) {
      const x = Math.round(from.x + ((to.x - from.x) * step) / steps);
      const y = Math.round(from.y + ((to.y - from.y) * step) / steps);
      const z = fromZ + ((toZ - fromZ) * step) / steps;
      const { land, statics } = this.cell(x, y);
      if (this.tile(land.id).flags & (TileFlag.Wall | TileFlag.Impassable)) return false;
      for (const staticTile of statics) {
        if (staticTile.z > z + 16 || staticTile.z + 20 < z - 4) continue;
        const tile = this.tile(staticTile.id, true);
        // A flat floor has no height for a line across it to pass through (ServUO LineOfSight).
        if (!tile.height && tile.flags & TileFlag.Surface) continue;
        if (tile.flags & (TileFlag.Wall | TileFlag.Impassable | TileFlag.Window | TileFlag.NoShoot)) return false;
      }
    }
    return true;
  }

  cell(x: number, y: number) {
    if (x < 0 || x >= 7167 || y < 0 || y >= 4095) throw new Error('Terrain coordinate outside supported facet');
    const key = x * 4096 + y;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const block = (x >> 3) * 512 + (y >> 3);
    const at = block * 196 + 4 + ((y & 7) * 8 + (x & 7)) * 3;
    const land = { x, y, id: this.map.readUInt16LE(at) & 0x3fff, z: this.map.readInt8(at + 2) };
    const statics: (Point & { id: number })[] = [];
    const offset = this.index.readInt32LE(block * 12);
    const length = this.index.readInt32LE(block * 12 + 4);
    if (offset >= 0 && length > 0)
      for (let i = offset; i < offset + length; i += 7) {
        if (this.statics[i + 2] === (x & 7) && this.statics[i + 3] === (y & 7))
          statics.push({ x, y, id: this.statics.readUInt16LE(i), z: this.statics.readInt8(i + 4) });
      }
    const value = { land, statics };
    const slot = this.cacheCursor++ & 32767;
    const evicted = this.cacheKeys[slot];
    if (this.cache.size >= 32768 && evicted !== undefined) this.cache.delete(evicted);
    this.cacheKeys[slot] = key;
    this.cache.set(key, value);
    return value;
  }

  stand(x: number, y: number, fromZ: number, from?: Point): Point | null {
    const z = this.standingZ(x, y, fromZ, from);
    return z === undefined ? null : { x, y, z };
  }

  standingZ(x: number, y: number, fromZ: number, from?: Point): number | undefined {
    const cell = this.cell(x, y);
    const a = cell.land.z,
      b = this.cell(x + 1, y).land.z,
      c = this.cell(x, y + 1).land.z,
      d = this.cell(x + 1, y + 1).land.z;
    const landZ = Math.floor(Math.abs(a - d) > Math.abs(b - c) ? (b + c) / 2 : (a + d) / 2);
    let startTop = fromZ;
    if (from) {
      const a = this.cell(from.x, from.y).land.z,
        b = this.cell(from.x + 1, from.y).land.z;
      const c = this.cell(from.x, from.y + 1).land.z,
        d = this.cell(from.x + 1, from.y + 1).land.z;
      const average = Math.floor(Math.abs(a - d) > Math.abs(b - c) ? (b + c) / 2 : (a + d) / 2);
      if (fromZ >= average && !(this.tile(this.cell(from.x, from.y).land.id).flags & 0xc0))
        startTop = Math.max(fromZ, a, b, c, d);
      for (const item of this.cell(from.x, from.y).statics) {
        const tile = this.tile(item.id, true);
        const top = item.z + (tile.flags & 0x400 ? Math.floor(tile.height / 2) : tile.height);
        if (tile.flags & TileFlag.Surface && top <= fromZ) startTop = Math.max(startTop, item.z + tile.height);
      }
    }
    let best: number | undefined;
    let delta = Infinity;
    const landAllowed = !(this.tile(cell.land.id).flags & 0xc0);
    for (let index = landAllowed ? -1 : 0; index < cell.statics.length; index++) {
      let z: number;
      let stepTop: number;
      if (index < 0) {
        z = landZ;
        stepTop = Math.min(a, b, c, d);
      } else {
        const item = cell.statics[index];
        if (!item) continue;
        const tile = this.tile(item.id, true);
        if ((tile.flags & 0x240) !== 0x200) continue;
        z = item.z + (tile.flags & 0x400 ? Math.floor(tile.height / 2) : tile.height);
        stepTop = item.z + (tile.flags & 0x400 ? 0 : tile.height);
      }
      if (stepTop > startTop + 2 || z < fromZ - 16 || Math.abs(z - fromZ) >= delta) continue;
      let clear = true;
      for (const item of cell.statics) {
        const tile = this.tile(item.id, true);
        const height = tile.flags & 0x400 ? Math.floor(tile.height / 2) : tile.height;
        if (tile.flags & 0x240 && item.z < z + 16 && item.z + height > z) {
          clear = false;
          break;
        }
      }
      if (clear) {
        best = z;
        delta = Math.abs(z - fromZ);
      }
    }
    return best;
  }

  path(
    start: Point,
    goal: { x: number; y: number },
    range = 0,
    blocked = new Set<string>(),
    targetZ?: number
  ): Point[] | null {
    this.localSearch ??= new RouteSearch();
    return this.localSearch.run(this, {
      start,
      goal,
      range,
      blocked: [...blocked, ...houseBarriers(this.geometry, start, goal)],
      targetZ
    }).path;
  }

  async pathAsync(
    start: Point,
    goal: { x: number; y: number },
    range = 0,
    blocked = new Set<string>(),
    targetZ?: number,
    signal?: AbortSignal,
    partial = false,
    // A ghost: no roads to favour, no trouble or danger to pay for.
    ghost = false
  ): Promise<Point[] | null> {
    const request = (wide: boolean) =>
      PathPool.get(this.directory, this.facet, this.sharedBuffers()).run(
        {
          geometry: this.geometry,
          start,
          goal,
          range,
          // Teleporter tiles only when one is the goal: never stepped on by accident (links.ts).
          blocked: [
            ...blocked,
            ...houseBarriers(this.geometry, start, goal),
            ...[...teleporterTiles].filter((tile) => tile !== `${goal.x},${goal.y}`)
          ],
          targetZ,
          partial,
          wide,
          seed: routeSeed(goal),
          ghost
        },
        signal
      );
    let result = await request(false);
    // A near goal whose way runs far round (the small budget ran out): once more with the full one.
    const end = result.path?.at(-1);
    const short = !end || Math.max(Math.abs(end.x - goal.x), Math.abs(end.y - goal.y)) > range;
    if (short && result.exhausted && result.expanded >= 8192 && !signal?.aborted) {
      const wide = await request(true);
      if (wide.path) result = wide;
    }
    return result.path;
  }
}

export function directionTo(from: Point, to: Point): number {
  return directions.findIndex(([x, y]) => x === Math.sign(to.x - from.x) && y === Math.sign(to.y - from.y));
}
