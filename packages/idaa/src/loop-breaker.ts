import { chebyshevDistance, DIRECTION_NAMES, type DirectionName } from './perception';

export interface LoopAnchor {
  x: number;
  y: number;
}

export interface LoopCheck {
  looping: boolean;
  reason: string | null;
  stagnantCycles: number;
  recentIntents: string[];
  recentDirections: DirectionName[];
  excludedIntents: ReadonlySet<string>;
  excludedDirections: ReadonlySet<DirectionName>;
}

const MAX_HISTORY = 8;

export function oppositeDirection(dir: DirectionName): DirectionName {
  const idx = DIRECTION_NAMES.indexOf(dir);
  if (idx < 0) return dir;
  return DIRECTION_NAMES[(idx + 4) & 7] ?? dir;
}

/**
 * Detects spatial oscillation, direction backtracking/blocking loops, intent ping-pong,
 * and stagnation, and computes temporary exclusions or a forced fresh direction to break them.
 */
export class LoopBreaker {
  private readonly anchors: LoopAnchor[] = [];
  private readonly intents: string[] = [];
  private readonly directions: DirectionName[] = [];
  private readonly recentlyBlockedDirs = new Map<DirectionName, { x: number; y: number; expiresAfter: number }>();
  private tick = 0;
  private stagnantTicks = 0;
  private lastAnchor: LoopAnchor | null = null;

  recordIntent(intent: string, pos: LoopAnchor | null): void {
    this.tick++;
    this.intents.push(intent);
    if (this.intents.length > MAX_HISTORY) this.intents.shift();

    if (pos) {
      if (
        this.lastAnchor &&
        chebyshevDistance({ ...this.lastAnchor, z: 0, direction: 0 }, { ...pos, z: 0, direction: 0 }) < 4
      ) {
        this.stagnantTicks++;
      } else {
        this.stagnantTicks = 0;
      }
      this.lastAnchor = { x: pos.x, y: pos.y };
      this.anchors.push({ x: pos.x, y: pos.y });
      if (this.anchors.length > MAX_HISTORY) this.anchors.shift();
    }

    for (const [dir, entry] of this.recentlyBlockedDirs.entries()) {
      if (this.tick >= entry.expiresAfter) this.recentlyBlockedDirs.delete(dir);
    }
  }

  recordProgress(): void {
    this.stagnantTicks = 0;
  }

  recordDirection(dir: DirectionName): void {
    this.directions.push(dir);
    if (this.directions.length > MAX_HISTORY) this.directions.shift();
  }

  recordBlockedDirection(dir: DirectionName, pos: LoopAnchor): void {
    this.recentlyBlockedDirs.set(dir, { x: pos.x, y: pos.y, expiresAfter: this.tick + 4 });
  }

  evaluate(pos: LoopAnchor | null): LoopCheck {
    const excludedIntents = new Set<string>();
    const excludedDirections = new Set<DirectionName>();
    let reason: string | null = null;

    // 1. Blocked directions near current position.
    if (pos) {
      for (const [dir, entry] of this.recentlyBlockedDirs.entries()) {
        if (chebyshevDistance({ ...entry, z: 0, direction: 0 }, { ...pos, z: 0, direction: 0 }) <= 4) {
          excludedDirections.add(dir);
        }
      }
    }

    // 2. Avoid immediate opposite-direction backtracking (e.g. N -> S).
    const lastDir = this.directions[this.directions.length - 1];
    if (lastDir) {
      excludedDirections.add(oppositeDirection(lastDir));
    }

    // 3. Spatial oscillation (A -> B -> A) or tight bounding box over recent anchors.
    if (this.anchors.length >= 4) {
      const recent = this.anchors.slice(-4);
      const latest = recent[recent.length - 1];
      const twoBack = recent[recent.length - 3];
      if (
        latest &&
        twoBack &&
        chebyshevDistance({ ...latest, z: 0, direction: 0 }, { ...twoBack, z: 0, direction: 0 }) <= 3
      ) {
        reason = 'spatial oscillation';
        for (const d of this.directions.slice(-3)) {
          excludedDirections.add(d);
          excludedDirections.add(oppositeDirection(d));
        }
      }
    }

    if (!reason && this.anchors.length >= 6) {
      const box = this.anchors.slice(-6);
      const xs = box.map((p) => p.x);
      const ys = box.map((p) => p.y);
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      if (span <= 36) {
        reason = `pacing same ${span}-tile area without net progress`;
        for (const d of this.directions.slice(-4)) excludedDirections.add(d);
      }
    }

    // 4. Intent repetition or A -> B -> A -> B ping-pong.
    const len = this.intents.length;
    if (len >= 2 && this.intents[len - 1] === 'observe_and_rest') {
      excludedIntents.add('observe_and_rest');
    }
    if (len >= 4) {
      const a = this.intents[len - 4];
      const b = this.intents[len - 3];
      const c = this.intents[len - 2];
      const d = this.intents[len - 1];
      if (a === c && b === d && a !== b && d) {
        reason = reason ?? `intent ping-pong (${a} <-> ${b})`;
        if (a && a !== 'explore') excludedIntents.add(a);
        if (b && b !== 'explore') excludedIntents.add(b);
      }
    }

    // 5. Stagnation across multiple intent cycles.
    if (this.stagnantTicks >= 3) {
      reason = reason ?? `stagnant for ${this.stagnantTicks} cycles`;
      const lastIntent = this.intents[len - 1];
      if (lastIntent && lastIntent !== 'explore') excludedIntents.add(lastIntent);
      for (const d of this.directions.slice(-3)) excludedDirections.add(d);
    }

    return {
      looping: reason !== null,
      reason,
      stagnantCycles: this.stagnantTicks,
      recentIntents: this.intents.slice(-5),
      recentDirections: this.directions.slice(-5),
      excludedIntents,
      excludedDirections
    };
  }

  /**
   * Picks a fresh passable direction outside the excluded set (preferring unexplored directions,
   * then least-recently used directions) when breaking a movement loop.
   */
  pickFreshDirection(
    passable: readonly DirectionName[],
    unexplored: readonly DirectionName[],
    excluded: ReadonlySet<DirectionName>
  ): DirectionName | null {
    const pool = passable.length > 0 ? passable : DIRECTION_NAMES;
    const unexploredSet = new Set(unexplored);
    const fresh = pool.filter((d) => !excluded.has(d));
    const candidates = fresh.length > 0 ? fresh : pool;

    const freshUnexplored = candidates.filter((d) => unexploredSet.has(d));
    const finalPool = freshUnexplored.length > 0 ? freshUnexplored : candidates;

    // Pick least-recently-used direction from finalPool.
    let best: DirectionName | null = null;
    let bestLastIdx = Number.POSITIVE_INFINITY;
    for (const dir of finalPool) {
      const idx = this.directions.lastIndexOf(dir);
      if (idx < bestLastIdx) {
        bestLastIdx = idx;
        best = dir;
      }
    }
    return best;
  }
}
