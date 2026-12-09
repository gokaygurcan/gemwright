import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { moongateList } from '@gemwright/common/game/rules';

import {
  areaOf,
  buildWayGraph,
  type Crossing,
  decodeWayGraph,
  encodeWayGraph,
  labelCell,
  type Spot,
  type TeleporterLink,
  type WayGraphData
} from './way-build';
import type { WorldMap } from './world-map';

export type { Spot, TeleporterLink };

/** One leg of a route: walking to a spot, stepping onto a teleporter there, or taking the moongate there. */
export type Leg =
  | { kind: 'walk'; x: number; y: number; z: number }
  | { kind: 'teleport'; x: number; y: number; z: number }
  | { kind: 'gate'; x: number; y: number; z: number; from: string; to: string };

export interface Route {
  steps: number;
  legs: Leg[];
}

/** Bump when the graph's build or encoding changes, so cached graphs are rebuilt. */
const WAY_VERSION = 1;
const GATE_STEPS = 5;
const MAP_FILES = ['tiledata.mul', 'map1LegacyMUL.uop', 'map1.mul', 'staidx1.mul', 'statics1.mul'];
export const DEFAULT_DATA_DIR = resolve(import.meta.dir, '../data');
export const TELEPORTERS_CATALOG = resolve(import.meta.dir, '../catalogs/teleporters.json');

const cheb = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

export function loadTeleporters(path = TELEPORTERS_CATALOG): TeleporterLink[] {
  return JSON.parse(readFileSync(path, 'utf8')) as TeleporterLink[];
}

/** The cache file a map directory and teleporter list build into: named by a hash of every input. */
export function wayGraphFile(mapDir: string, teleporters: readonly TeleporterLink[], dataDir = DEFAULT_DATA_DIR) {
  const hash = createHash('sha256').update(`way-v${WAY_VERSION}\n${JSON.stringify(teleporters)}\n`);
  for (const name of MAP_FILES) {
    const path = join(mapDir, name);
    if (existsSync(path)) hash.update(name).update(readFileSync(path));
  }
  return join(dataDir, `way-${hash.digest('hex').slice(0, 16)}.bin`);
}

/** Reads the way graph for these inputs, building and saving it first when it is missing. */
export function useWayGraph(
  map: WorldMap,
  teleporters: readonly TeleporterLink[],
  dataDir = DEFAULT_DATA_DIR,
  onProgress?: (done: number, total: number) => void
): WayGraphData {
  const file = wayGraphFile(map.directory, teleporters, dataDir);
  if (existsSync(file)) return decodeWayGraph(new Uint8Array(readFileSync(file)));
  const data = buildWayGraph(map, teleporters, onProgress);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, encodeWayGraph(data));
  return data;
}

interface Exit {
  kind: 'walk' | 'teleport' | 'gate';
  at: Spot;
  /** A gate's own name. */
  name?: string;
  /** Where it leads: the spot past it and its area; a gate leads to every other gate. */
  leads: { area: number; spot: Spot; gate?: string }[];
}

/** A spot as one number: its x, y and height (z within -128..127). */
const spotKey = (s: Spot) => (s.x * 4096 + s.y) * 256 + (s.z + 128);

/** Where to aim for a place: its own height when known (a floor, a hillside), else the character's. */
export const aimAt = (target: { x: number; y: number; z?: number }, from: { z: number }) => ({
  x: target.x,
  y: target.y,
  z: target.z ?? from.z
});

/** The key a teleporter that did not take the character is closed under, beside the moongates. */
export const teleporterKey = (at: { x: number; y: number }) => `teleporter ${at.x},${at.y}`;

const closed = (exit: Exit, lead: { gate?: string }, closedGates: ReadonlySet<string>) =>
  exit.kind === 'gate'
    ? closedGates.has(exit.name ?? '') || closedGates.has(lead.gate ?? '')
    : exit.kind === 'teleport' && closedGates.has(teleporterKey(exit.at));

/** Trammel routes on foot, by teleporter and by public moongate, over the way graph. */
export class Way {
  private readonly closed: ReadonlySet<number>;
  private readonly exits = new Map<number, Exit[]>();
  private readonly labels = new Map<number, Map<string, number>>();

  constructor(
    private readonly map: WorldMap,
    private readonly data: WayGraphData,
    teleporters: readonly TeleporterLink[]
  ) {
    this.closed = new Set(teleporters.map((l) => l.from.x * 4096 + l.from.y));
    for (const c of data.crossings) this.addExit(c.from, crossingExit(c));
    for (const link of teleporters) {
      const from = this.locate(link.from);
      const to = this.locate(link.to);
      if (from && to) this.addExit(from.area, { kind: 'teleport', at: link.from, leads: [to] });
    }
    const gates = Object.entries(moongateList)
      .map(([name, g]) => ({ name, found: this.locate(g) }))
      .filter((g): g is { name: string; found: { area: number; spot: Spot } } => g.found !== undefined);
    for (const gate of gates)
      this.addExit(gate.found.area, {
        kind: 'gate',
        name: gate.name,
        at: gate.found.spot,
        leads: gates.filter((g) => g !== gate).map((g) => ({ ...g.found, gate: g.name }))
      });
  }

  private lands?: Int32Array;

  /**
   * Whether two spots are on one piece of land: joined on foot, not only by a teleporter or a moongate
   * (the mainland, an island; as packages/ai's atlas reckons its lands).
   */
  sameLand(a: Spot, b: Spot) {
    const lands = this.landsOf();
    const from = this.locate(a);
    const to = this.locate(b);
    return !!from && !!to && lands[from.area] === lands[to.area];
  }

  private landsOf() {
    if (this.lands) return this.lands;
    const parent = new Int32Array(this.data.cellBase.at(-1) ?? 0).map((_, i) => i);
    const root = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i] as number] as number;
        i = parent[i] as number;
      }
      return i;
    };
    for (const c of this.data.crossings) parent[root(c.from)] = root(c.to);
    this.lands = parent.map((_, i) => root(i));
    return this.lands;
  }

  // Each spot's area, as found: the map does not change, so a spot is located once.
  private readonly located = new Map<number, { area: number; spot: Spot } | undefined>();

  /** The area a spot stands in, or the nearest standable spot within 3 tiles. */
  locate(spot: Spot) {
    const key = spotKey(spot);
    if (this.located.has(key)) return this.located.get(key);
    const found = this.findArea(spot);
    // Its own steps are new spots each time: the store is kept to a size, places refilled at need.
    if (this.located.size > 20_000) this.located.clear();
    this.located.set(key, found);
    return found;
  }

  private findArea(spot: Spot) {
    return areaOf(this.map, this.data, spot, (cell) => {
      let labels = this.labels.get(cell);
      if (!labels) {
        if (this.labels.size > 256) this.labels.clear();
        labels = labelCell(this.map, cell, this.closed);
        this.labels.set(cell, labels);
      }
      return labels;
    });
  }

  /**
   * The way from one spot to another, or nothing when none is known. `seed` makes each walk up to
   * a quarter longer, the same for one trip and different for another, so near-equal ways vary.
   */
  route(from: Spot, to: Spot, seed = 0, closedGates: ReadonlySet<string> = new Set()): Route | undefined {
    const start = this.locate(from);
    const goal = this.locate(to);
    if (!start || !goal) return undefined;
    const stretch = (s: Spot) => {
      if (!seed) return 1;
      const h = Math.imul(seed ^ (s.x * 73856093) ^ (s.y * 19349663), 2654435761) >>> 0;
      return 1 + (h % 1000) / 4000;
    };

    type Node = { area: number; spot: Spot; cost: number; prev?: Node; leg?: Leg };
    const best = new Map<string, number>();
    const open = new Heap<Node>((n) => n.cost + cheb(n.spot, goal.spot) * 0.5);
    open.push({ ...start, cost: 0 });
    for (let node = open.pop(); node; node = open.pop()) {
      if (node.area === -1) return finish(node);
      if ((best.get(`${node.area}:${node.spot.x},${node.spot.y},${node.spot.z}`) ?? node.cost) < node.cost) continue;
      if (node.area === goal.area) {
        open.push({
          area: -1,
          spot: goal.spot,
          cost: node.cost + cheb(node.spot, goal.spot) * stretch(node.spot),
          prev: node,
          leg: { kind: 'walk', ...goal.spot }
        });
      }
      for (const exit of this.exits.get(node.area) ?? []) {
        const walk = cheb(node.spot, exit.at) * stretch(exit.at);
        for (const lead of exit.leads) {
          if (closed(exit, lead, closedGates)) continue;
          const cost = node.cost + walk + (exit.kind === 'gate' ? GATE_STEPS : 1);
          const key = `${lead.area}:${lead.spot.x},${lead.spot.y},${lead.spot.z}`;
          if ((best.get(key) ?? Number.POSITIVE_INFINITY) <= cost) continue;
          best.set(key, cost);
          const leg: Leg =
            exit.kind === 'gate'
              ? { kind: 'gate', ...exit.at, from: exit.name ?? '', to: lead.gate ?? '' }
              : { kind: exit.kind, ...exit.at };
          open.push({ area: lead.area, spot: lead.spot, cost, prev: node, leg });
        }
      }
    }
    return undefined;

    function finish(end: Node): Route {
      const legs: Leg[] = [];
      for (let n: Node | undefined = end; n?.leg; n = n.prev) legs.unshift(n.leg);
      return { steps: Math.round(end.cost), legs };
    }
  }

  /**
   * The steps of the way to each of many places, in one search: null for a place with no known way.
   * The search spreads from `from` in order of steps until every reachable place is settled.
   */
  steps(from: Spot, places: readonly Spot[], closedGates: ReadonlySet<string> = new Set()): (number | null)[] {
    const start = this.locate(from);
    const result: (number | null)[] = places.map(() => null);
    if (!start) return result;
    const goals = new Map<number, { index: number; spot: Spot }[]>();
    places.forEach((place, index) => {
      const found = this.locate(place);
      if (!found) return;
      const list = goals.get(found.area) ?? [];
      list.push({ index, spot: found.spot });
      goals.set(found.area, list);
    });
    let unsettled = [...goals.values()].reduce((n, list) => n + list.length, 0);
    // Places reached so far, cheapest first: one is settled once no node left could reach it cheaper.
    const reached = new Heap<{ index: number; cost: number }>((g) => g.cost);
    const settled = new Set<number>();

    type Node = { area: number; spot: Spot; cost: number };
    const best = new Map<number, number>();
    const open = new Heap<Node>((n) => n.cost);
    open.push({ ...start, cost: 0 });
    for (let node = open.pop(); node && unsettled > 0; node = open.pop()) {
      if ((best.get(spotKey(node.spot)) ?? node.cost) < node.cost) continue;
      for (let next = reached.peek(); next && next.cost <= node.cost; next = reached.peek()) {
        reached.pop();
        if (settled.has(next.index) || result[next.index] !== next.cost) continue;
        settled.add(next.index);
        unsettled--;
      }
      for (const goal of goals.get(node.area) ?? []) {
        if (settled.has(goal.index)) continue;
        const cost = node.cost + cheb(node.spot, goal.spot);
        const known = result[goal.index];
        if (known === null || known === undefined || cost < known) {
          result[goal.index] = cost;
          reached.push({ index: goal.index, cost });
        }
      }
      for (const exit of this.exits.get(node.area) ?? []) {
        const walk = cheb(node.spot, exit.at);
        for (const lead of exit.leads) {
          if (closed(exit, lead, closedGates)) continue;
          const cost = node.cost + walk + (exit.kind === 'gate' ? GATE_STEPS : 1);
          const key = spotKey(lead.spot);
          if ((best.get(key) ?? Number.POSITIVE_INFINITY) <= cost) continue;
          best.set(key, cost);
          open.push({ area: lead.area, spot: lead.spot, cost });
        }
      }
    }
    return result.map((r) => (r === null || r === undefined ? null : Math.round(r)));
  }

  private addExit(area: number, exit: Exit) {
    const list = this.exits.get(area) ?? [];
    list.push(exit);
    this.exits.set(area, list);
  }
}

class Heap<T> {
  private readonly items: { key: number; value: T }[] = [];

  constructor(private readonly keyOf: (value: T) => number) {}

  push(value: T) {
    const items = this.items;
    items.push({ key: this.keyOf(value), value });
    for (let i = items.length - 1; i > 0; ) {
      const up = (i - 1) >> 1;
      if ((items[up] as { key: number }).key <= (items[i] as { key: number }).key) break;
      [items[up], items[i]] = [items[i] as { key: number; value: T }, items[up] as { key: number; value: T }];
      i = up;
    }
  }

  peek(): T | undefined {
    return this.items[0]?.value;
  }

  pop(): T | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (!top || !last || items.length === 0) return top?.value;
    items[0] = last;
    for (let i = 0; ; ) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < items.length && (items[l] as { key: number }).key < (items[m] as { key: number }).key) m = l;
      if (r < items.length && (items[r] as { key: number }).key < (items[m] as { key: number }).key) m = r;
      if (m === i) break;
      [items[m], items[i]] = [items[i] as { key: number; value: T }, items[m] as { key: number; value: T }];
      i = m;
    }
    return top.value;
  }
}

const crossingExit = (c: Crossing): Exit => ({ kind: 'walk', at: c.a, leads: [{ area: c.to, spot: c.b }] });
