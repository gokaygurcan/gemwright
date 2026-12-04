import { dirname, join } from 'node:path';

import type { PlayerSession } from '@gemwright/network/session';

import { type ActivityReading, activityReading, loopLag } from './activity';
import { connectionAdmission } from './connection-admission';
import { openLifeJournal } from './life-journal';
import { logger } from './log';
import { RuntimeOwnership } from './ownership';
import { PathPool } from './path-pool';
import { openPersistence } from './persistence';
import type { ResidentOptions, RuntimeShared } from './run-session';
import { ResidentStore } from './store';
import { configureTelemetry, registerActor } from './telemetry';
import { startRuntimeHealth } from './telemetry-health';

// The runtime sizes its heap by the whole machine's memory, not knowing the shard and the rest share
// it: left alone it let garbage pile up to 2.7 GB while its minds and land held 0.7 GB, and was
// killed for memory every few minutes (26 Nov). A full collection every half minute keeps the garbage
// to what half a minute makes (a replay of the residents' own events: 1.6 GB at most, 68 ms each).
export function collectGarbage(everyMs = 30_000) {
  const timer = setInterval(() => Bun.gc(true), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

// What the runtime's own thread offers the residents it runs, and what runs them on other threads needs.
export interface RuntimeHost extends RuntimeShared {
  store: ResidentStore;
  ownership: RuntimeOwnership;
  // Where the five-minute activity save reads its residents from: this thread's sessions unless replaced.
  useActivity: (
    source: () => Promise<{ readings: ReadonlyMap<string, ActivityReading>; lag: typeof loopLag }>
  ) => () => void;
  collectActivity: (residentId: string, reading: ActivityReading) => void;
}

// Opens the store, takes the single shard lease, and closes every tracked session on SIGINT,
// SIGTERM, or a lost lease. One runtime process may drive one or many residents.
export async function withRuntime<T>(
  options: Pick<ResidentOptions, 'population' | 'connection' | 'dbPath'>,
  body: (shared: RuntimeHost) => Promise<T>
): Promise<T | { stoppedBySignal: true }> {
  if (options.population.shardId !== options.connection.shardId)
    throw new Error('Connection and population belong to different shards');
  let persistenceFailure: Error | undefined;
  let stopOnFailure = () => {};
  const persistence = await openPersistence(options.dbPath, options.population.shardId, (error) => {
    // Write pressure is not a reason to end the town: the queue sheds telemetry and the writer
    // catches up. Only a database that cannot commit at all stops the runtime.
    if (/queue is full/i.test(error.message)) {
      logger('runtime').error(`[persistence] ${error.message} (shedding telemetry, population kept)`);
      return;
    }
    persistenceFailure = error;
    logger('runtime').error(`[persistence] ${error.message}`);
    stopOnFailure();
  });
  const journal = await openLifeJournal(join(dirname(options.dbPath), 'life-events'), (error) => {
    // The journal is history, not state: if it cannot be written (disk reserve, a broken writer)
    // the residents keep playing and their events are dropped until it recovers on the next start.
    logger('runtime').error(`[life-events] ${error.message} (journal stopped; residents continue)`);
  }).catch(async (error) => {
    await persistence.close();
    throw error;
  });
  const store = new ResidentStore(options.dbPath, options.population.shardId, persistence.database, persistence.flush);
  const sessions = new Map<string, PlayerSession>();
  const restoreTelemetry = configureTelemetry({ sink: journal.append });
  const stopHealth = startRuntimeHealth({
    sessions,
    directory: dirname(options.dbPath),
    persistence: persistence.statistics,
    journal: journal.statistics
  });
  const activity = store.activityRecorder();
  const ownSessions = async () => ({
    readings: new Map([...sessions].map(([id, session]) => [id, activityReading(session)])),
    lag: loopLag
  });
  let readActivity: Parameters<RuntimeHost['useActivity']>[0] = ownSessions;
  // Reports are never worth a resident: a failed save is logged and skipped.
  const recordActivity = async () => {
    try {
      const { readings, lag } = await readActivity();
      activity.save(readings, lag);
    } catch (error) {
      logger('runtime').error(`[activity] save failed: ${error instanceof Error ? error.message : error}`);
    }
  };
  const saveActivity = setInterval(recordActivity, 5 * 60_000);
  const stopCollecting = collectGarbage();
  let ownership: RuntimeOwnership | null = null;
  let stopping = false;
  const controller = new AbortController();
  let shutdown: ReturnType<typeof setTimeout> | undefined;
  const closeAll = () => {
    for (const session of sessions.values()) session.close();
  };
  const stop = () => {
    if (stopping) return;
    stopping = true;
    // A stuck behavior must not leave a live container with no population after lease loss.
    shutdown = setTimeout(() => {
      logger('runtime').error('[runtime] Shutdown exceeded 30 seconds; exiting for supervisor recovery');
      process.exit(1);
    }, 30_000);
    shutdown.unref();
    controller.abort();
    closeAll();
  };
  stopOnFailure = stop;
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (persistenceFailure) throw persistenceFailure;
    ownership = new RuntimeOwnership(store, stop);
    store.reconcile(options.population);
    await store.flush();
    return await body({
      store,
      signal: controller.signal,
      ownership,
      admit: (action, signal) => connectionAdmission.run(action, signal),
      useActivity: (source) => {
        readActivity = source;
        return () => {
          readActivity = ownSessions;
        };
      },
      collectActivity: (id, reading) => activity.collect(id, reading),
      stopping: () => stopping,
      track: (id, session) => {
        if (session) {
          registerActor(session, id, store.get(id)?.proposedName ?? id);
        }
        const previous = sessions.get(id);
        if (previous && previous !== session) activity.collect(id, activityReading(previous));
        if (session) sessions.set(id, session);
        else sessions.delete(id);
      }
    });
  } catch (error) {
    if (stopping) return { stoppedBySignal: true };
    throw error;
  } finally {
    stopHealth();
    clearInterval(saveActivity);
    stopCollecting();
    if (ownership) await recordActivity();
    closeAll();
    PathPool.closeAll();
    try {
      ownership?.close();
    } catch {
      logger('runtime').error('[persistence] Could not release the runtime lease');
    }
    try {
      try {
        await journal.close();
      } finally {
        await persistence.close();
      }
    } finally {
      restoreTelemetry();
      store.close();
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      clearTimeout(shutdown);
    }
  }
}
