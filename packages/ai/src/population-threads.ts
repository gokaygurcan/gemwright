import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { type ActivityReading, loopLag } from './activity';
import { historyAt } from './history';
import { logger } from './log';
import { workerEntry } from './paths';
import type { FromWorker, Lag, ResidentSnapshot, ToWorker, WorkerData } from './population-worker-setup';
import { templateKey } from './population-worker-setup';
import type { PopulationOptions, ResidentOutcome } from './run-population';
import { monitorLoop } from './run-population';
import type { RuntimeHost } from './runtime';
import { onlineResidents, type Resident } from './store';
import { emitEvent } from './telemetry';
import { Terrain } from './terrain';

// How many threads run residents: every core but those the runtime's own thread, the shard server
// and the path, persistence and journal workers keep busy, and never more than there are residents.
export const residentThreads = (residents: number, cores = availableParallelism()) =>
  Math.max(1, Math.min(residents, cores - 3));

// Runs the residents on `count` worker threads (population-worker.ts), each owning its share of them
// for good. This thread keeps what the whole population shares: the store, the shard lease, the login
// queue, the journal, the history's numbering and forgetting, and the routes found closed. A thread
// that fails takes only its own residents down; they log back in on a new one after a pause.
export async function runThreads(
  host: RuntimeHost,
  options: PopulationOptions,
  residents: Resident[],
  count: number,
  lag: Lag
): Promise<ResidentOutcome[]> {
  const { threads, ...rest } = options;
  if (!threads) throw new Error('No worker setup for resident threads');
  const data = dirname(options.dbPath);
  const history = historyAt(join(data, 'history.sqlite'));
  const historyIds = history.share();
  const assets = join(data, 'assets');
  const terrain = existsSync(assets) ? Terrain.shared(assets, 1).sharedBuffers() : undefined;
  const online = onlineResidents(data);
  const running = new Set<Worker>();
  let calls = 0;
  const readers = new Map<number, (reply: { readings: [string, ActivityReading][]; lag: Lag }) => void>();
  const send = (worker: Worker, message: ToWorker) => worker.postMessage(message);
  const merge = (into: Lag, from: Lag) => {
    into.max = Math.max(into.max, from.max);
    into.stalls += from.stalls;
  };

  const snapshot = (resident: Resident, index: number): ResidentSnapshot => {
    const current = host.store.get(resident.id) ?? resident;
    return {
      resident: current,
      index,
      templates: [current.policyVersion, current.creationVersion].map((version) => [
        templateKey(current.templateId, version),
        host.store.template(current.templateId, version)
      ]),
      credentials: host.store.credentials(current.id),
      skills: host.store.skillSnapshot(current.id),
      record: !!online?.get(current.id)?.record
    };
  };

  // One thread's life: its residents run there until the runtime stops, and on a new thread if it fails.
  const runGroup = async (group: { resident: Resident; index: number }[], label: string) => {
    for (let attempt = 0; ; attempt++) {
      if (host.stopping())
        return group.map(({ resident }) => ({ residentId: resident.id, outcome: 'not-started' as const }));
      const historyPort = history.port();
      const worker = new Worker(workerEntry('population-worker'), {
        transferList: [historyPort],
        workerData: {
          label,
          setup: threads.setup,
          options: rest,
          terrain,
          historyIds,
          historyPort,
          expiry: host.ownership.expiry,
          // A thread started again lets its residents arrive in turn from now.
          residents: group.map(({ resident, index }, order) => snapshot(resident, attempt ? order : index))
        } satisfies WorkerData
      });
      running.add(worker);
      const admissions = new Map<number, () => void>();
      let failed: string | undefined;
      const result = await new Promise<{ outcomes: ResidentOutcome[] } | { error: string }>((resolve) => {
        worker.on('message', (message: FromWorker) => {
          try {
            switch (message.type) {
              case 'event':
                return emitEvent(message.event);
              case 'bind':
                return host.store.bind(...message.args);
              case 'storeCredentials':
                return host.store.storeCredentials(...message.args);
              case 'saveSkillSnapshot':
                return host.store.saveSkillSnapshot(...message.args);
              case 'flush': {
                const error = failed;
                failed = undefined;
                return void host.store.flush().then(
                  () => send(worker, { type: 'flushed', id: message.id, error }),
                  (problem) => send(worker, { type: 'flushed', id: message.id, error: String(problem) })
                );
              }
              case 'admit':
                return void host
                  .admit(
                    () =>
                      new Promise<void>((release) => {
                        admissions.set(message.id, release);
                        send(worker, { type: 'admitted', id: message.id });
                      }),
                    host.signal
                  )
                  .catch((error) =>
                    send(worker, { type: 'admit-failed', id: message.id, error: String(error?.message ?? error) })
                  );
              case 'release':
                admissions.get(message.id)?.();
                admissions.delete(message.id);
                return;
              case 'route':
                for (const other of running) if (other !== worker) send(other, message);
                return;
              case 'readings':
                readers.get(message.id)?.(message);
                readers.delete(message.id);
                return;
              case 'collect':
                return host.collectActivity(message.residentId, message.reading);
              case 'done':
                merge(lag, message.lag);
                merge(loopLag, message.lag);
                return resolve({ outcomes: message.outcomes });
            }
          } catch (error) {
            // A store write refused here fails the resident's next flush on its thread.
            failed = error instanceof Error ? error.message : String(error);
            logger('population').error(`[population] ${label}: ${failed}`);
          }
        });
        worker.on('error', (error) => resolve({ error: error instanceof Error ? error.message : String(error) }));
        worker.on('exit', (code) => resolve({ error: `exited (${code})` }));
      });
      running.delete(worker);
      for (const release of admissions.values()) release();
      await worker.terminate();
      if ('outcomes' in result) return result.outcomes;
      logger('population').error(`[population] ${label} failed: ${result.error}`);
      const retryAt = Date.now() + 15_000;
      while (Date.now() < retryAt && !host.stopping()) await Bun.sleep(250);
    }
  };

  const stopAll = () => {
    for (const worker of running) send(worker, { type: 'stop' });
  };
  host.signal.addEventListener('abort', stopAll, { once: true });
  const restoreActivity = host.useActivity(async () => {
    const replies = await Promise.all(
      [...running].map(
        (worker) =>
          new Promise<{ readings: [string, ActivityReading][]; lag: Lag } | undefined>((resolve) => {
            const id = ++calls;
            const late = setTimeout(() => {
              readers.delete(id);
              resolve(undefined);
            }, 10_000);
            readers.set(id, (reply) => {
              clearTimeout(late);
              resolve(reply);
            });
            send(worker, { type: 'readings', id });
          })
      )
    );
    const total = { ...loopLag };
    const readings = new Map<string, ActivityReading>();
    for (const reply of replies) {
      if (!reply) continue;
      merge(total, reply.lag);
      merge(lag, reply.lag);
      for (const [id, reading] of reply.readings) readings.set(id, reading);
    }
    return { readings, lag: total };
  });
  const stopMonitor = monitorLoop(lag, ' (runtime)');
  try {
    const groups = Array.from({ length: count }, (_, thread) =>
      residents.flatMap((resident, index) => (index % count === thread ? [{ resident, index }] : []))
    );
    logger('population').info(`[population] ${residents.length} residents on ${count} threads`);
    return (await Promise.all(groups.map((group, thread) => runGroup(group, `thread ${thread + 1}`)))).flat();
  } finally {
    stopMonitor();
    restoreActivity();
    host.signal.removeEventListener('abort', stopAll);
  }
}
