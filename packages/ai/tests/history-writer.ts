import { parentPort, workerData } from 'node:worker_threads';

import { joinHistory } from '../src/history';

// A thread recording into a shared history, as a resident thread does (population-worker.ts).
const { path, ids, resident, count } = workerData as {
  path: string;
  ids: BigInt64Array;
  resident: string;
  count: number;
};
const history = joinHistory(path, ids);
for (let i = 0; i < count; i++) {
  history.record({ resident, at: i, kind: 'seen', data: { i } });
  if (i % 50 === 0) history.flush();
}
history.close();
parentPort?.postMessage('done');
