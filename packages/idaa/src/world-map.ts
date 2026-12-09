import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { FACET_SIZES } from '@gemwright/common/assets/facet';
import { TileFlag } from '@gemwright/common/assets/tiledata';
import { Uop } from '@gemwright/common/assets/uop';
import { type LandKind, landKind } from '@gemwright/common/game/land';
import type { Entity, Position } from '@gemwright/network';

const LAND_GROUPS = 512;
const LAND_RECORD_SIZE = 30;
const ITEMS_OFFSET = LAND_GROUPS * (4 + 32 * LAND_RECORD_SIZE);
const ITEM_RECORD_SIZE = 41;
const PERSON_HEIGHT = 16;
const STEP_HEIGHT = 16;
const SURFACE_STEP_UP = 4;
const ROOF_FLAG = 0x10000000;
const ELEVATED_WALL_DELTA = 15;

class MinHeap<T extends { f: number }> {
  private readonly items: T[] = [];

  get length(): number {
    return this.items.length;
  }

  push(item: T): void {
    const items = this.items;
    items.push(item);
    let idx = items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      const parentItem = items[parent];
      if (!parentItem || parentItem.f <= item.f) break;
      items[idx] = parentItem;
      idx = parent;
    }
    items[idx] = item;
  }

  pop(): T | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length > 0 && last !== undefined) {
      let idx = 0;
      const half = items.length >> 1;
      while (idx < half) {
        let child = (idx << 1) + 1;
        const right = child + 1;
        const leftItem = items[child];
        const rightItem = right < items.length ? items[right] : undefined;
        if (rightItem !== undefined && leftItem !== undefined && rightItem.f < leftItem.f) {
          child = right;
        }
        const childItem = items[child];
        if (!childItem || last.f <= childItem.f) break;
        items[idx] = childItem;
        idx = child;
      }
      items[idx] = last;
    }
    return top;
  }
}

const DIRECTIONS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1]
];

export interface TileInfo {
  flags: number;
  height: number;
  layer: number;
  name: string;
}

export interface LandTileInfo {
  flags: number;
  name: string;
}

export interface PathStep {
  x: number;
  y: number;
  z: number;
  dir: number;
}

interface FacetData {
  width: number;
  height: number;
  map: Buffer;
  index: Buffer;
  statics: Buffer;
}

export const DEFAULT_FILES_DIR = resolve(import.meta.dir, '../../../files');

export class WorldMap {
  private readonly tiles: Buffer;
  private readonly facets = new Map<number, FacetData>();
  private readonly itemCache = new Map<number, TileInfo>();
  private readonly landCache = new Map<number, LandTileInfo>();

  private static readonly shared = new Map<string, WorldMap | null>();

  static load(directory = DEFAULT_FILES_DIR): WorldMap | null {
    if (WorldMap.shared.has(directory)) return WorldMap.shared.get(directory) ?? null;
    if (!existsSync(join(directory, 'tiledata.mul'))) {
      WorldMap.shared.set(directory, null);
      return null;
    }
    const instance = new WorldMap(directory);
    WorldMap.shared.set(directory, instance);
    return instance;
  }

  constructor(readonly directory: string) {
    this.tiles = readFileSync(join(directory, 'tiledata.mul'));
  }

  landTile(id: number): LandTileInfo {
    const cached = this.landCache.get(id);
    if (cached) return cached;
    const at = (id >> 5) * (4 + 32 * LAND_RECORD_SIZE) + 4 + (id & 31) * LAND_RECORD_SIZE;
    if (at + LAND_RECORD_SIZE > ITEMS_OFFSET || at < 0) return { flags: 0, name: '' };
    const info: LandTileInfo = {
      flags: this.tiles.readUInt32LE(at),
      name:
        this.tiles
          .subarray(at + 10, at + 30)
          .toString('latin1')
          .split('\0', 1)[0] ?? ''
    };
    this.landCache.set(id, info);
    return info;
  }

  itemTile(graphic: number): TileInfo {
    const id = graphic & 0xffff;
    const cached = this.itemCache.get(id);
    if (cached) return cached;
    const at = ITEMS_OFFSET + (id >> 5) * (4 + 32 * ITEM_RECORD_SIZE) + 4 + (id & 31) * ITEM_RECORD_SIZE;
    if (at + ITEM_RECORD_SIZE > this.tiles.length || at < ITEMS_OFFSET) {
      return { flags: 0, height: 0, layer: 0, name: '' };
    }
    const info: TileInfo = {
      flags: this.tiles.readUInt32LE(at),
      layer: this.tiles.readUInt8(at + 9),
      height: this.tiles.readUInt8(at + 20),
      name:
        this.tiles
          .subarray(at + 21, at + 41)
          .toString('latin1')
          .split('\0', 1)[0] ?? ''
    };
    this.itemCache.set(id, info);
    return info;
  }

  /** An item's tiledata name in the singular: "Bone%s%" is "Bone", "lea%ves/f%" is "leaf". */
  itemName(graphic: number): string {
    return this.itemTile(graphic)
      .name.replace(/%[^%/]*\/([^%]*)%/g, '$1')
      .replace(/%[^%]*(%|$)/g, '')
      .trim();
  }

  private facet(id: number): FacetData | null {
    const cached = this.facets.get(id);
    if (cached) return cached;
    const size = FACET_SIZES[id];
    if (!size) return null;
    const [width, height] = size;
    const expected = ((width * height) / 64) * 196;
    const uopPath = join(this.directory, `map${id}LegacyMUL.uop`);
    const mulPath = join(this.directory, `map${id}.mul`);

    let map: Buffer;
    if (existsSync(uopPath)) {
      const uop = new Uop(uopPath);
      const chunks: Buffer[] = [];
      for (let i = 0, total = 0; total < expected; i++) {
        const chunk = uop.read(`build/map${id}legacymul/${String(i).padStart(8, '0')}.dat`);
        if (!chunk) return null;
        chunks.push(chunk);
        total += chunk.length;
      }
      map = Buffer.concat(chunks);
    } else if (existsSync(mulPath)) {
      const raw = readFileSync(mulPath);
      map = raw.length < expected ? Buffer.concat([raw, Buffer.alloc(expected - raw.length)]) : raw;
    } else {
      return null;
    }

    const staidxPath = join(this.directory, `staidx${id}.mul`);
    const staticsPath = join(this.directory, `statics${id}.mul`);
    const index = existsSync(staidxPath) ? readFileSync(staidxPath) : Buffer.alloc(0);
    const statics = existsSync(staticsPath) ? readFileSync(staticsPath) : Buffer.alloc(0);

    const data: FacetData = { width, height, map, index, statics };
    this.facets.set(id, data);
    return data;
  }

  cell(
    facetId: number,
    x: number,
    y: number
  ): {
    land: { id: number; z: number; kind: LandKind; flags: number; name: string };
    statics: { id: number; z: number }[];
  } | null {
    const f = this.facet(facetId);
    if (!f || x < 0 || y < 0 || x >= f.width || y >= f.height) return null;
    const bx = x >> 3;
    const by = y >> 3;
    const blockIndex = bx * (f.height >> 3) + by;
    const offset = blockIndex * 196 + 4 + ((y & 7) * 8 + (x & 7)) * 3;
    const landId = f.map.readUInt16LE(offset);
    const landZ = f.map.readInt8(offset + 2);
    const lTile = this.landTile(landId);

    const statics: { id: number; z: number }[] = [];
    const idxOffset = blockIndex * 12;
    if (idxOffset + 12 <= f.index.length) {
      const start = f.index.readInt32LE(idxOffset);
      const length = f.index.readInt32LE(idxOffset + 4);
      if (start >= 0 && length > 0 && start + length <= f.statics.length) {
        const lx = x & 7;
        const ly = y & 7;
        for (let at = start; at + 7 <= start + length; at += 7) {
          if (f.statics.readUInt8(at + 2) === lx && f.statics.readUInt8(at + 3) === ly) {
            statics.push({
              id: f.statics.readUInt16LE(at),
              z: f.statics.readInt8(at + 4)
            });
          }
        }
      }
    }

    return {
      land: {
        id: landId,
        z: landZ,
        kind: landKind(landId, lTile),
        flags: lTile.flags,
        name: lTile.name
      },
      statics
    };
  }

  /**
   * Computes whether a character at `from` can step onto `(tx, ty)` and the resulting Z coordinate.
   * Mirrors ServUO's land + static + dynamic item surface/impassable/headroom checks.
   */
  stepTarget(
    facetId: number,
    fromZ: number,
    tx: number,
    ty: number,
    dynamicItems?: readonly Entity[],
    ghost = false,
    openDoors = false
  ): { passable: boolean; z: number; door?: Entity } {
    const tile = this.cell(facetId, tx, ty);
    if (!tile) return { passable: false, z: fromZ };

    const items: { flags: number; z: number; height: number; entity?: Entity }[] = [];
    for (const s of tile.statics) {
      const info = this.itemTile(s.id);
      items.push({ flags: info.flags, z: s.z, height: info.height });
    }
    if (dynamicItems) {
      for (const e of dynamicItems) {
        if (e.kind !== 'item' || e.parent !== undefined || !e.position) continue;
        if (e.position.x !== tx || e.position.y !== ty) continue;
        const info = this.itemTile(e.graphic);
        items.push({ flags: info.flags, z: e.position.z, height: info.height, entity: e });
      }
    }

    const candidates: { z: number; stepTop: number; isLand: boolean }[] = [];
    const landImpassable = Boolean(tile.land.flags & (TileFlag.Impassable | TileFlag.Wet));
    if (!landImpassable && tile.land.id !== 2) {
      candidates.push({ z: tile.land.z, stepTop: tile.land.z, isLand: true });
    }

    for (const item of items) {
      const isSurface = Boolean(item.flags & (TileFlag.Surface | TileFlag.Bridge));
      const isBlocking = Boolean(item.flags & (TileFlag.Impassable | TileFlag.Wall));
      if (isSurface && (!isBlocking || Boolean(item.flags & TileFlag.Bridge))) {
        const isBridge = Boolean(item.flags & TileFlag.Bridge);
        const calcHeight = isBridge ? Math.floor(item.height / 2) : item.height;
        const stepTop = isBridge ? item.z : item.z + item.height;
        candidates.push({ z: item.z + calcHeight, stepTop, isLand: false });
      }
    }

    let bestZ: number | null = null;
    let blockingDoor: Entity | undefined;

    for (const cand of candidates) {
      const candZ = cand.z;
      if (cand.isLand) {
        if (candZ - fromZ > STEP_HEIGHT || candZ < fromZ - STEP_HEIGHT) continue;
      } else {
        if (cand.stepTop > fromZ + SURFACE_STEP_UP || candZ < fromZ - STEP_HEIGHT) continue;
      }
      let blocked = false;
      for (const item of items) {
        const isDoor = Boolean(item.flags & TileFlag.Door);
        if ((ghost || openDoors) && isDoor) continue;
        const isHardBlock = Boolean(item.flags & (TileFlag.Impassable | TileFlag.Wall | TileFlag.Door));
        const isSurfaceBlock = Boolean(item.flags & TileFlag.Surface);
        if (!isHardBlock && !isSurfaceBlock) continue;
        const calcHeight = item.flags & TileFlag.Bridge ? Math.floor(item.height / 2) : item.height;
        const top = item.z + (isHardBlock ? Math.max(1, calcHeight) : calcHeight);
        if (top > candZ && item.z < candZ + PERSON_HEIGHT) {
          if (item.entity && isDoor) {
            blockingDoor = item.entity;
          }
          blocked = true;
          break;
        }
      }
      if (!blocked && (bestZ === null || Math.abs(candZ - fromZ) < Math.abs(bestZ - fromZ))) {
        bestZ = candZ;
      }
    }

    if (bestZ !== null) return { passable: true, z: bestZ };
    return { passable: false, z: fromZ, door: blockingDoor };
  }

  /**
   * ServUO-compatible single-step check: diagonal steps also require both adjacent cardinal tiles
   * to be passable so the character does not attempt illegal corner-cutting moves.
   */
  canStep(
    facetId: number,
    fromX: number,
    fromY: number,
    fromZ: number,
    dir: number,
    dynamicItems?: readonly Entity[],
    ghost = false,
    openDoors = false
  ): { passable: boolean; z: number; door?: Entity } {
    const delta = DIRECTIONS[dir & 7];
    if (!delta) return { passable: false, z: fromZ };
    const [dx, dy] = delta;
    const target = this.stepTarget(facetId, fromZ, fromX + dx, fromY + dy, dynamicItems, ghost, openDoors);
    if (!target.passable) return target;
    if (dx !== 0 && dy !== 0) {
      const sideA = this.stepTarget(facetId, fromZ, fromX + dx, fromY, dynamicItems, ghost, openDoors);
      if (!sideA.passable) return { passable: false, z: fromZ };
      const sideB = this.stepTarget(facetId, fromZ, fromX, fromY + dy, dynamicItems, ghost, openDoors);
      if (!sideB.passable) return { passable: false, z: fromZ };
    }
    return target;
  }

  /**
   * ServUO-compatible Line of Sight check between two positions.
   * Rejects walls, impassable statics/land, windows, no-shoot blockers, storey floors,
   * and diagonal corner-cutting across blocked walls.
   */
  hasLineOfSight(
    facetId: number,
    from: { x: number; y: number; z?: number },
    to: { x: number; y: number; z?: number },
    dynamicItems?: readonly Entity[]
  ): boolean {
    const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
    const fromZ = from.z ?? 0;
    const toZ = to.z ?? fromZ;
    const low = Math.min(fromZ, toZ);
    const high = Math.max(fromZ, toZ);
    const upper = fromZ >= toZ ? from : to;

    const EYE_OFFSET = 14;
    const blocksSight = (x: number, y: number, z: number): boolean => {
      const tile = this.cell(facetId, x, y);
      if (!tile) return true;
      if (tile.land.flags & (TileFlag.Wall | TileFlag.Impassable)) return true;
      const eyeZ = z + EYE_OFFSET;
      const itemBlocks = (itemZ: number, info: TileInfo): boolean => {
        if (info.flags & TileFlag.Door) return false;
        if (!info.height && info.flags & TileFlag.Surface) return false;
        const top = itemZ + Math.max(1, info.height);
        if (info.flags & (TileFlag.Wall | TileFlag.Window)) {
          return itemZ <= eyeZ && top >= z + 2;
        }
        if (info.flags & (TileFlag.NoShoot | TileFlag.Impassable)) {
          return itemZ <= eyeZ && itemZ + info.height >= eyeZ;
        }
        return false;
      };
      for (const s of tile.statics) {
        if (itemBlocks(s.z, this.itemTile(s.id))) return true;
      }
      if (dynamicItems) {
        for (const e of dynamicItems) {
          if (e.kind !== 'item' || e.parent !== undefined || !e.position) continue;
          if (e.position.x !== x || e.position.y !== y) continue;
          if (itemBlocks(e.position.z, this.itemTile(e.graphic))) return true;
        }
      }
      return false;
    };

    if (high - low >= PERSON_HEIGHT) {
      for (let step = 0; step <= steps; step++) {
        const x = Math.round(from.x + (steps ? ((to.x - from.x) * step) / steps : 0));
        const y = Math.round(from.y + (steps ? ((to.y - from.y) * step) / steps : 0));
        const tile = this.cell(facetId, x, y);
        if (!tile) return false;
        for (const s of tile.statics) {
          if (
            s.z >= low + PERSON_HEIGHT &&
            s.z <= high &&
            !(x === upper.x && y === upper.y && s.z === high) &&
            this.itemTile(s.id).flags & TileFlag.Surface
          ) {
            return false;
          }
        }
      }
    }

    if (steps === 1 && from.x !== to.x && from.y !== to.y) {
      const midZ = Math.round((fromZ + toZ) / 2);
      if (blocksSight(to.x, from.y, midZ) && blocksSight(from.x, to.y, midZ)) return false;
    }

    for (let step = 1; step < steps; step++) {
      const x = Math.round(from.x + ((to.x - from.x) * step) / steps);
      const y = Math.round(from.y + ((to.y - from.y) * step) / steps);
      const z = fromZ + ((toZ - fromZ) * step) / steps;
      if (blocksSight(x, y, z)) return false;
    }
    return true;
  }

  /** Returns true if the tile is inside a roofed building (not an outdoor street, bridge, or city gate archway). */
  isBuildingTile(facetId: number, x: number, y: number, z: number): boolean {
    const tile = this.cell(facetId, x, y);
    if (!tile) return false;
    // Outdoor cobblestone/flagstone streets stay outdoor even under overhanging eaves.
    if (tile.land.kind === 'road') return false;
    for (const s of tile.statics) {
      if (s.z < z + PERSON_HEIGHT) continue;
      const info = this.itemTile(s.id);
      if (info.flags & ROOF_FLAG || info.name.toLowerCase().includes('roof')) {
        return true;
      }
    }
    return false;
  }

  private isElevatedStructure(tile: NonNullable<ReturnType<WorldMap['cell']>>, z: number): boolean {
    if (tile.land.kind === 'water' || tile.land.kind === 'void') return false;
    // Bridges over canals have a Wet water static underneath the bridge surface.
    if (tile.statics.some((s) => Boolean(this.itemTile(s.id).flags & TileFlag.Wet))) return false;
    return z >= tile.land.z + ELEVATED_WALL_DELTA;
  }

  private terrainCost(tile: NonNullable<ReturnType<WorldMap['cell']>>): number {
    const kind = tile.land.kind;
    if (
      kind === 'road' ||
      kind === 'dirt' ||
      tile.statics.some((s) => Boolean(this.itemTile(s.id).flags & TileFlag.Bridge))
    ) {
      return 0.75;
    }
    if (kind === 'forest' || kind === 'jungle' || kind === 'rock' || kind === 'cave') return 1.75;
    return 1.15;
  }

  /**
   * Bounded A* pathfinder over passable tiles on the facet.
   * Returns a sequence of steps to reach within `stopDistance` of `goal`.
   */
  findPath(
    facetId: number,
    from: Position,
    goal: { x: number; y: number; z?: number },
    options: {
      stopDistance?: number;
      maxExpanded?: number;
      dynamicItems?: readonly Entity[];
      blockedKeys?: ReadonlySet<string>;
      /** Tile coordinates (`"x,y"`) to avoid stepping onto unless they are the destination (e.g. teleporters). */
      avoidTiles?: ReadonlySet<string>;
      ghost?: boolean;
      openDoors?: boolean;
      allowBuildings?: boolean;
      requireLineOfSight?: boolean;
      /** Per-trip seed for subtle organic route variation on open ground and roads (0 = deterministic). */
      seed?: number;
    } = {}
  ): PathStep[] {
    const stopDistance = options.stopDistance ?? 0;
    const totalDist = Math.max(Math.abs(goal.x - from.x), Math.abs(goal.y - from.y));
    const maxExpanded = options.maxExpanded ?? (totalDist > 40 ? 24000 : 6000);
    const allowBuildings = options.allowBuildings ?? false;
    const openDoors = options.openDoors ?? true;
    const seed = options.seed ?? 0;
    const hWeight = totalDist > 40 ? 1.35 : 1;
    const startDx = goal.x - from.x;
    const startDy = goal.y - from.y;
    const tileDistance = (x: number, y: number) => Math.max(Math.abs(x - goal.x), Math.abs(y - goal.y));
    const octileDistance = (x: number, y: number) => {
      const dx = Math.abs(x - goal.x);
      const dy = Math.abs(y - goal.y);
      return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
    };
    const heuristic = (x: number, y: number) => octileDistance(x, y) * (options.ghost ? 1 : 0.75);
    const goalSatisfied = (x: number, y: number, z: number) =>
      tileDistance(x, y) <= stopDistance &&
      (!options.requireLineOfSight ||
        this.hasLineOfSight(facetId, { x, y, z }, { x: goal.x, y: goal.y, z: goal.z ?? z }, options.dynamicItems));
    const tieBreaker = (x: number, y: number) => {
      const dx = goal.x - x;
      const dy = goal.y - y;
      const cross = Math.abs(dx * startDy - dy * startDx);
      return Math.hypot(dx, dy) * 1e-4 + cross * 1e-5;
    };

    const stepCost = (x: number, y: number, z: number, dir: number, indoor: boolean): number => {
      const distFactor = dir % 2 === 1 ? Math.SQRT2 : 1;
      if (options.ghost) return distFactor;
      const tile = this.cell(facetId, x, y);
      if (!tile) return distFactor;
      let cost = this.terrainCost(tile) * distFactor;
      if (indoor && !allowBuildings) {
        cost += 16;
      }
      if (!allowBuildings && this.isElevatedStructure(tile, z)) {
        cost += 6;
      }
      // Subtle organic jitter per trip so repeated journeys vary across road lanes and open ground.
      if (seed !== 0) {
        const hash = (((x * 374761393 + y * 668265263 + seed * 1442695041) ^ 0x5bd1e995) >>> 0) % 100;
        cost += hash * 0.004;
      }
      return cost;
    };

    if (goalSatisfied(from.x, from.y, from.z)) return [];

    interface Node {
      x: number;
      y: number;
      z: number;
      g: number;
      f: number;
      dir: number;
      indoor: boolean;
      parent: Node | null;
    }

    const start: Node = {
      x: from.x,
      y: from.y,
      z: from.z,
      g: 0,
      f: heuristic(from.x, from.y),
      dir: from.direction,
      indoor: !options.ghost && this.isBuildingTile(facetId, from.x, from.y, from.z),
      parent: null
    };
    const open = new MinHeap<Node>();
    open.push(start);
    const visited = new Map<number, number>();
    const keyOf = (x: number, y: number) => x * 8192 + y;
    visited.set(keyOf(from.x, from.y), 0);

    let bestNode = start;
    let bestH = start.f;
    let expanded = 0;
    let reachedGoal = false;

    while (open.length > 0 && expanded < maxExpanded) {
      const current = open.pop();
      if (!current) break;
      expanded++;

      const h = heuristic(current.x, current.y);
      if (h < bestH) {
        bestH = h;
        bestNode = current;
      }
      if (goalSatisfied(current.x, current.y, current.z)) {
        bestNode = current;
        reachedGoal = true;
        break;
      }

      for (let dir = 0; dir < 8; dir++) {
        const delta = DIRECTIONS[dir];
        if (!delta) continue;
        const nx = current.x + delta[0];
        const ny = current.y + delta[1];
        if (options.blockedKeys?.has(`${facetId}:${current.x},${current.y}:${dir}`)) continue;
        if (options.avoidTiles?.has(`${nx},${ny}`) && !(nx === goal.x && ny === goal.y)) continue;

        const step = this.canStep(
          facetId,
          current.x,
          current.y,
          current.z,
          dir,
          options.dynamicItems,
          options.ghost,
          openDoors
        );
        if (!step.passable) continue;

        const nextIndoor = !options.ghost && this.isBuildingTile(facetId, nx, ny, step.z);
        if (!options.ghost) {
          const curTile = this.cell(facetId, current.x, current.y);
          const curElevated = curTile ? this.isElevatedStructure(curTile, current.z) : false;
          // Never climb from ground up onto second floors, rooftops, or city-wall battlements
          // unless the goal itself is explicitly at that elevation.
          const nextTile = this.cell(facetId, nx, ny);
          if (
            !curElevated &&
            nextTile &&
            step.z > current.z &&
            this.isElevatedStructure(nextTile, step.z) &&
            (goal.z === undefined || goal.z < nextTile.land.z + ELEVATED_WALL_DELTA)
          ) {
            continue;
          }
        }

        const ng = current.g + stepCost(nx, ny, step.z, dir, nextIndoor);
        const k = keyOf(nx, ny);
        const prevG = visited.get(k);
        if (prevG !== undefined && prevG <= ng) continue;
        visited.set(k, ng);

        open.push({
          x: nx,
          y: ny,
          z: step.z,
          g: ng,
          f: ng + heuristic(nx, ny) * hWeight + tieBreaker(nx, ny),
          dir,
          indoor: nextIndoor,
          parent: current
        });
      }
    }

    // When the expansion budget ran out before reaching the goal, follow the active open frontier
    // node with the smallest remaining heuristic `h` (closest to goal on the live frontier — never
    // a closed dead-end pocket, and never a low-g node behind `start`).
    if (!reachedGoal && open.length > 0) {
      let frontierBest: Node | null = null;
      let frontierH = Number.POSITIVE_INFINITY;
      while (open.length > 0) {
        const candidate = open.pop();
        if (!candidate) break;
        const ch = heuristic(candidate.x, candidate.y);
        if (ch < frontierH || (ch === frontierH && candidate.f < (frontierBest?.f ?? Number.POSITIVE_INFINITY))) {
          frontierH = ch;
          frontierBest = candidate;
        }
      }
      if (frontierBest) bestNode = frontierBest;
    }

    const steps: PathStep[] = [];
    let cursor: Node | null = bestNode;
    while (cursor?.parent) {
      steps.push({ x: cursor.x, y: cursor.y, z: cursor.z, dir: cursor.dir });
      cursor = cursor.parent;
    }
    steps.reverse();
    return steps;
  }

  summarizeSurroundings(
    facetId: number,
    pos: Position,
    dynamicItems?: readonly Entity[]
  ): {
    groundKind: LandKind;
    passableDirections: number[];
    nearbyFeatures: string[];
  } | null {
    const here = this.cell(facetId, pos.x, pos.y);
    if (!here) return null;

    const passableDirections: number[] = [];
    const features = new Set<string>();

    for (let dir = 0; dir < 8; dir++) {
      const check = this.canStep(facetId, pos.x, pos.y, pos.z, dir, dynamicItems);
      if (check.passable) passableDirections.push(dir);
    }

    for (let dy = -18; dy <= 18; dy += 6) {
      for (let dx = -18; dx <= 18; dx += 6) {
        const c = this.cell(facetId, pos.x + dx, pos.y + dy);
        if (!c) continue;
        if (c.land.kind === 'road') features.add('road');
        else if (c.land.kind === 'rock' || c.land.kind === 'cave') features.add('mineable_rock');
        else if (c.land.kind === 'forest' || c.land.kind === 'jungle') features.add('forest');
        else if (c.land.kind === 'water') features.add('water');
        else if (c.land.kind === 'floor') features.add('building');
      }
    }

    return {
      groundKind: here.land.kind,
      passableDirections,
      nearbyFeatures: [...features]
    };
  }

  describeDirection(facetId: number, pos: Position, dir: number, range = 18): string | null {
    const delta = DIRECTIONS[dir];
    if (!delta) return null;
    const seen = new Set<string>();
    for (let dist = 6; dist <= range; dist += 6) {
      const c = this.cell(facetId, pos.x + delta[0] * dist, pos.y + delta[1] * dist);
      if (!c) continue;
      if (c.land.kind === 'road') seen.add('road');
      else if (c.land.kind === 'rock' || c.land.kind === 'cave') seen.add('rock');
      else if (c.land.kind === 'water') seen.add('water');
      else if (c.land.kind === 'floor') seen.add('building');
      else if (c.land.kind === 'forest' || c.land.kind === 'jungle') seen.add('forest');
      else if (c.land.kind === 'grass') seen.add('grass');
    }
    return seen.size > 0 ? [...seen].join('/') : null;
  }
}
