import type { Fighting } from './fighting';
import type { Goods } from './goods';
import type { ActiveIntent } from './intent';
import type { Live } from './live';
import type { LoopBreaker, LoopCheck } from './loop-breaker';
import type { Moving } from './moving';
import type { WorldPerception } from './perception';
import type { Resident } from './resident';
import type { Revive } from './revive';
import type { Strikes } from './strikes';

/** Everything a resident knows and can do during a run. */
export type World = Resident & Strikes & Live & Revive & Moving & Goods & Fighting;

/** What one run of the loop keeps between turns, and what this turn measured. */
export interface Turn {
  openBackpack: (openPack?: boolean) => Promise<void>;
  loopBreaker: LoopBreaker;
  failedResurrectSources: Map<string, number>;
  loopState: LoopCheck;
  unreachableSerials: ReadonlySet<number>;
}

/** One intent's doing for a turn; resolving to 'stop' ends the run. */
export type Act = (r: World, intent: ActiveIntent, perception: WorldPerception, turn: Turn) => Promise<unknown>;
