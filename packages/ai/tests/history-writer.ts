import { type MessagePort, parentPort, workerData } from 'node:worker_threads';

import { joinHistory } from '../src/history';

// A thread recording into a shared history, as a resident thread does (population-worker.ts).
const { path, ids, port, resident, count } = workerData as {
  path: string;
  ids: BigInt64Array;
  port: MessagePort;
  resident: string;
  count: number;
};
const history = joinHistory(path, ids, port);
for (let i = 0; i < count; i++) {
  history.record({ resident, at: i, kind: 'seen', data: { i } });
  if (i % 50 === 0) history.flush();
}
await history.synced();
parentPort?.postMessage('done');
