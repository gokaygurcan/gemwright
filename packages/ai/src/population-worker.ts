import { dirname, join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

import type { PlayerSession } from '@gemwright/network/session';

import { activityReading, loopLag } from './activity';
import { setDebug } from './debug';
import { joinHistory } from './history';
import { prepareLand } from './land';
import { logToStdout } from './log';
import { assertLease } from './ownership';
import { PathPool } from './path-pool';
import type { FromWorker, ToWorker, WorkerData } from './population-worker-setup';
import { templateKey } from './population-worker-setup';
import { startProfiling } from './profiling';
import { startRecording } from './recording';
import { liveResident, monitorLoop } from './run-population';
import type { RuntimeShared } from './run-session';
import { collectGarbage } from './runtime';
import { loadShardProfile } from './shard-profile';
import type { ResidentAccess } from './store';
import { configureTelemetry, registerActor } from './telemetry';
import { startRuntimeHealth } from './telemetry-health';
import { Terrain } from './terrain';
import { learnRoute, shareRoutes } from './unreachable';

// One of the threads residents run on (population-threads.ts): it owns its residents' sessions,
// minds and history writes; the store, the shard lease, the login queue and the journal stay with
// the runtime's thread, reached by message.
const port = parentPort;
if (!port) throw new Error('population-worker runs only as a worker thread');
const { label, setup, options, terrain, historyIds, historyPort, expiry, residents } = workerData as WorkerData;
const post = (message: FromWorker) => port.postMessage(message);

if (setup.stdout) logToStdout();
configureTelemetry({ sink: (event) => post({ type: 'event', event }) });
setDebug(setup.debug);
if (setup.profile) startProfiling(setup.data, { thread: label.replace(/\W+/g, '-') });
await loadShardProfile(setup.shardFile);
PathPool.size = 1;
if (terrain) Terrain.shared(join(setup.data, 'assets'), 1, terrain);
const history = joinHistory(join(dirname(options.dbPath), 'history.sqlite'), historyIds, historyPort);
await prepareLand(setup.data, setup.cities);
shareRoutes((event, scope) => post({ type: 'route', event, scope }));
for (const { resident, record } of residents)
  if (record) await startRecording(dirname(options.dbPath), resident.id, resident.proposedName);

const rows = new Map(residents.map((snapshot) => [snapshot.resident.id, snapshot]));
const templates = new Map(residents.flatMap((snapshot) => snapshot.templates));
let calls = 0;
const waiting = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
const call = (message: (id: number) => FromWorker) =>
  new Promise<void>((resolve, reject) => {
    const id = ++calls;
    waiting.set(id, { resolve, reject });
    post(message(id));
  });

const row = (id: string) => {
  const snapshot = rows.get(id);
  if (!snapshot) throw new Error('Resident is not run on this thread');
  return snapshot;
};
const store: ResidentAccess = {
  get: (id) => rows.get(id)?.resident,
  credentials: (id) => rows.get(id)?.credentials ?? null,
  storeCredentials(id, credentials) {
    const snapshot = row(id);
    snapshot.credentials ??= credentials;
    post({ type: 'storeCredentials', args: [id, credentials] });
    return snapshot.credentials;
  },
  template: (id, version) => templates.get(templateKey(id, version)) ?? null,
  bind(id, expectedRevision, binding) {
    const snapshot = row(id);
    if (snapshot.resident.revision !== expectedRevision)
      throw new Error('Resident missing or revision conflict; reload before saving');
    snapshot.resident = { ...snapshot.resident, binding, revision: expectedRevision + 1 };
    post({ type: 'bind', args: [id, expectedRevision, binding] });
    return snapshot.resident;
  },
  skillSnapshot: (id) => rows.get(id)?.skills ?? null,
  saveSkillSnapshot(id, skills, now = Date.now()) {
    row(id).skills = { recordedAt: now, skills };
    post({ type: 'saveSkillSnapshot', args: [id, skills, now] });
  },
  flush: () => call((id) => ({ type: 'flush', id }))
};

const controller = new AbortController();
let stopping = false;
const sessions = new Map<string, PlayerSession>();
const shared: RuntimeShared = {
  store,
  signal: controller.signal,
  ownership: { assert: () => assertLease(expiry) },
  stopping: () => stopping,
  // A login waits its turn in the whole population's queue, on the runtime's thread.
  async admit(action, signal) {
    if (signal?.aborted) throw new Error('Connection cancelled');
    const id = ++calls;
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        waiting.delete(id);
        reject(new Error('Connection cancelled'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      waiting.set(id, {
        resolve: () => {
          signal?.removeEventListener('abort', abort);
          resolve();
        },
        reject: (error) => {
          signal?.removeEventListener('abort', abort);
          reject(error);
        }
      });
      post({ type: 'admit', id });
    });
    try {
      return await action();
    } finally {
      post({ type: 'release', id });
    }
  },
  track(id, session) {
    if (session) registerActor(session, id, rows.get(id)?.resident.proposedName ?? id);
    const previous = sessions.get(id);
    if (previous && previous !== session) post({ type: 'collect', residentId: id, reading: activityReading(previous) });
    if (session) sessions.set(id, session);
    else sessions.delete(id);
  }
};

const takeLag = () => {
  const lag = { ...loopLag };
  loopLag.max = 0;
  loopLag.stalls = 0;
  return lag;
};
port.on('message', (message: ToWorker) => {
  switch (message.type) {
    case 'stop':
      stopping = true;
      controller.abort();
      for (const session of sessions.values()) session.close();
      return;
    case 'admitted':
    case 'flushed': {
      const waiter = waiting.get(message.id);
      waiting.delete(message.id);
      // A turn granted to a login that gave up is handed straight back.
      if (!waiter) {
        if (message.type === 'admitted') post({ type: 'release', id: message.id });
        return;
      }
      if (message.type === 'flushed' && message.error) waiter.reject(new Error(message.error));
      else waiter.resolve();
      return;
    }
    case 'admit-failed': {
      waiting.get(message.id)?.reject(new Error(message.error));
      waiting.delete(message.id);
      return;
    }
    case 'route':
      learnRoute(message.event, message.scope, true);
      return;
    case 'readings':
      post({
        type: 'readings',
        id: message.id,
        readings: [...sessions].map(([id, session]) => [id, activityReading(session)]),
        lag: takeLag()
      });
  }
});

const stopMonitor = monitorLoop({ max: 0, stalls: 0 }, ` (${label})`);
const stopCollecting = collectGarbage();
const stopHealth = startRuntimeHealth({
  sessions,
  directory: dirname(options.dbPath),
  persistence: () => null,
  journal: () => null
});
const outcomes = await Promise.all(
  residents.map(({ resident, index }) => liveResident(shared, options, resident, index))
);
stopHealth();
stopCollecting();
stopMonitor();
PathPool.closeAll();
await history.synced();
post({ type: 'done', outcomes, lag: takeLag() });
