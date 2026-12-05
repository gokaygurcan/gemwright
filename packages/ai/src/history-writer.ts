import { type MessagePort, parentPort, workerData } from 'node:worker_threads';

import { History, type Writing } from './history';

// The one thread that writes a history (historyAt): every thread hands it what to write and reads
// on alone, so the database's lock never holds a resident up. It forgets what ages out, too.
const history = new History((workerData as { path: string }).path);
parentPort?.on('message', (port: MessagePort) =>
  port.on('message', (writing: Writing) => {
    try {
      history.write(writing);
      port.postMessage({ seq: writing.seq });
    } catch (problem) {
      port.postMessage({ seq: writing.seq, error: String(problem) });
    }
  })
);
