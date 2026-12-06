// Failed execution and completed-but-unproductive work have separate, bounded budgets.
export class LoopBreaker {
  private readonly attempts = new Map<string, { failures: number; empty: number; until: number; at: number }>();
  private turns = 0;
  private random = false;
  private since: number;
  // How long it may go without progress: at least two minutes, longer while a long plan is under way.
  private window = 120_000;

  constructor(now = Date.now()) {
    this.since = now;
  }

  get looping() {
    return this.random;
  }

  allows(key: string, now = Date.now()) {
    const past = this.attempts.get(key);
    if (!past) return true;
    if (past.until && past.until <= now) {
      this.attempts.delete(key);
      return true;
    }
    return !past.until;
  }

  finish(key: string, completed: boolean, productive: boolean, now = Date.now()) {
    return this.ended(key, { completed, productive, interrupted: false }, now);
  }

  // A plan ended: completed, refused or broken off for another. The same one three times without
  // progress, however it ended, is a loop: it is not taken again for a while, and the next choice is
  // a random other one. True when this end broke it.
  ended(
    key: string,
    { completed, productive, interrupted }: { completed: boolean; productive: boolean; interrupted: boolean },
    now = Date.now()
  ) {
    if (productive) {
      this.attempts.delete(key);
      this.turns = 0;
      this.since = now;
      this.window = 120_000;
      return false;
    }
    for (const [id, entry] of this.attempts) {
      if (now - entry.at >= 300_000) this.attempts.delete(id);
    }
    if (!interrupted) this.turns++;
    const past = this.attempts.get(key) ?? { failures: 0, empty: 0, until: 0, at: now };
    past.at = now;
    past.empty++;
    if (!completed) past.failures++;
    this.attempts.set(key, past);
    if (past.until || past.empty < 3) return false;
    past.until = now + 300_000;
    this.random = true;
    return true;
  }

  // What to do next of what it weighed: what is urgent first; of the best and those rated nearly as
  // well after it (as near as its curiosity takes as alike), one by chance, the better more often;
  // right after a loop, any other worth doing at random.
  pick<T extends { id: string; rate: number; urgent?: boolean }>(
    valued: readonly T[],
    now = Date.now(),
    random = Math.random,
    curiosity = 0
  ) {
    const allowed = valued.filter((option) => this.allows(option.id, now));
    const best = allowed[0];
    if (!best || best.urgent) return best;
    if (!this.random) {
      if (best.rate <= 0) return best;
      const near: T[] = [];
      for (const option of allowed) {
        if (option.urgent || option.rate < best.rate * (1 - curiosity)) break;
        near.push(option);
      }
      let left = random() * near.reduce((sum, option) => sum + option.rate, 0);
      for (const option of near) {
        left -= option.rate;
        if (left < 0) return option;
      }
      return best;
    }
    this.random = false;
    // Any other work worth doing, never a loss or a walk across the map; with none, the best left.
    const worthwhile = allowed.filter((option) => option.rate > 0);
    return worthwhile[Math.floor(random() * worthwhile.length)] ?? allowed[0];
  }

  stalled(now = Date.now()) {
    return this.turns >= 12 || now - this.since >= this.window;
  }

  // A plan expected to take `ms` is under way: no progress until it ends is not a stall.
  started(ms: number, now = Date.now()) {
    this.window = Math.max(120_000, now - this.since + ms);
  }

  relocated(now = Date.now()) {
    this.turns = 0;
    this.since = now;
    this.window = 120_000;
  }
}

// How long a plan may run before it is given up: as long as it is expected to take (the walk there
// included), stretched by the resident's patience; never under a minute.
export const planBudget = (seconds: number, patience: number) => Math.max(60_000, seconds * 1000 * (1 + patience));

// Whether a plan moved it on: its progress grew, or, for an urgent plan or while it mends after
// death, its health came back (or its poison went).
export function progressed({
  progress,
  health,
  poison,
  urgent,
  mending
}: {
  progress: readonly [number, number];
  health: readonly [number | undefined, number | undefined];
  poison: readonly [number | null | undefined, number | null | undefined];
  urgent: boolean;
  mending: boolean;
}) {
  const [before, after] = health;
  return (
    progress[1] > progress[0] ||
    ((urgent || mending) &&
      ((before !== undefined && (after ?? before) > before) || ((poison[0] ?? 0) > 0 && poison[1] === 0)))
  );
}
