import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { loopLag } from './activity';
import { logger } from './log';
import { runThreads } from './population-threads';
import type { WorkerSetup } from './population-worker-setup';
import { startRecording } from './recording';
import { type ResidentOptions, type RuntimeShared, runResident, withRuntime } from './run-session';
import { onlineResidents, type Resident } from './store';
import { inTrace } from './telemetry';

// Runs every desired-active resident in this one process (on one thread or several) under the single shard lease. Logins are
// staggered as real players arrive at different times; each resident has its own session,
// reconnect budget, and behavior supervision, and one resident's failure never stops the others.
export type PopulationOptions = Omit<ResidentOptions, 'exercise' | 'reconnect' | 'live'> & {
  staggerSeconds: number;
  limit?: number;
  // Residents stay online: a finished or failed session logs back in after a pause.
  continuous?: boolean;
  // Residents split across this many worker threads, each set up as `setup` says (population-threads.ts).
  threads?: { count: number; setup: WorkerSetup };
};

export type ResidentOutcome =
  | { residentId: string; outcome: 'not-started' | 'finished' }
  | { residentId: string; outcome: 'failed'; error: string };

// Event-loop lag: every resident on a thread shares its loop, and a long stall misses movement
// acknowledgements, keep-alives, and the lease heartbeat for all of them.
export function monitorLoop(lag: { max: number; stalls: number }, label = '') {
  let tick = Date.now();
  const monitor = setInterval(() => {
    const late = Date.now() - tick - 1000;
    tick = Date.now();
    lag.max = Math.max(lag.max, late);
    loopLag.max = Math.max(loopLag.max, late);
    if (late > 1500) {
      lag.stalls++;
      loopLag.stalls++;
      logger('population').error(`[population] event loop${label} stalled for ${late} ms`);
    }
  }, 1000);
  return () => clearInterval(monitor);
}

// One resident's life on this thread: arriving in turn, logging back in after a pause when its
// session ends or fails, until the runtime stops.
export async function liveResident(
  shared: RuntimeShared,
  options: PopulationOptions,
  resident: Pick<Resident, 'id' | 'proposedName'>,
  index: number
): Promise<ResidentOutcome> {
  // Staggered arrival, cut short by shutdown.
  const arriveAt = Date.now() + index * options.staggerSeconds * 1000;
  while (Date.now() < arriveAt && !shared.stopping()) await Bun.sleep(250);
  if (shared.stopping()) return { residentId: resident.id, outcome: 'not-started' };
  const log = (text: string) =>
    inTrace(
      { actor: () => ({ residentId: resident.id, name: resident.proposedName, sessionId: null, position: null }) },
      () => logger('population').info(text)
    );
  log('arriving');
  let failures = 0;
  while (true) {
    try {
      await runResident(shared, { ...options, exercise: false, reconnect: false, live: true }, resident.id);
      log('session finished');
      failures = 0;
      if (!options.continuous || shared.stopping()) return { residentId: resident.id, outcome: 'finished' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`session failed: ${message}`);
      if (!options.continuous || shared.stopping())
        return { residentId: resident.id, outcome: 'failed', error: message };
      failures++;
    }
    const retryAt = Date.now() + Math.min(15_000 * 2 ** failures, 300_000);
    log('logging back in');
    while (Date.now() < retryAt && !shared.stopping()) await Bun.sleep(250);
    if (shared.stopping()) return { residentId: resident.id, outcome: 'finished' };
  }
}

export async function runPopulation(options: PopulationOptions) {
  return withRuntime(options, async (shared) => {
    // online.json (store.ts): when present, only the residents it lists log in; the rest stay
    // active and offline until added.
    const online = onlineResidents(dirname(options.dbPath));
    const residents = shared.store
      .list()
      .filter((resident) => resident.desiredActive && (!online || online.has(resident.id)))
      .slice(0, options.limit);
    const threads = Math.min(options.threads?.count ?? 1, residents.length);
    if (threads <= 1)
      for (const resident of residents)
        if (online?.get(resident.id)?.record)
          await startRecording(dirname(options.dbPath), resident.id, resident.proposedName);
    const startedAt = new Date().toISOString();
    const lag = { max: 0, stalls: 0 };
    const outcomes =
      threads > 1
        ? await runThreads(shared, options, residents, threads, lag)
        : await (async () => {
            const stopMonitor = monitorLoop(lag);
            try {
              return await Promise.all(
                residents.map((resident, index) => liveResident(shared, options, resident, index))
              );
            } finally {
              stopMonitor();
            }
          })();
    // A comparable summary of what each resident actually did, from its persisted checkpoint.
    const summary = shared.store.list().flatMap((resident) => {
      const outcome = outcomes.find((entry) => entry.residentId === resident.id);
      if (!outcome) return [];
      return [
        {
          ...outcome,
          name: resident.proposedName,
          template: resident.templateId,
          serial: resident.binding?.characterSerial ?? null
        }
      ];
    });
    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      eventLoopLagMs: lag,
      residents: summary
    };
    const directory = join(dirname(options.dbPath), 'proofs');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, 'population-latest.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
    return report;
  });
}
