import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { historyAt } from '../src/history';
import { assertLease, RuntimeOwnership } from '../src/ownership';
import { residentThreads } from '../src/population-threads';
import { ResidentStore } from '../src/store';

// Residents on several threads record into one history: every event keeps a number of its own, in
// the order recorded, whichever thread wrote it, and the runtime's own history goes on from them.
test('threads recording into one history never share an event id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-threads-'));
  const path = join(dir, 'history.sqlite');
  const history = historyAt(path);
  try {
    history.record({ resident: 'before', at: 0, kind: 'born', data: {} });
    history.flush();
    const ids = history.share();
    await Promise.all(
      ['a', 'b', 'c'].map(
        (resident) =>
          new Promise((resolve, reject) => {
            const port = history.port();
            const worker = new Worker(new URL('./history-writer.ts', import.meta.url), {
              transferList: [port],
              workerData: { path, ids, port, resident, count: 400 }
            });
            worker.once('message', resolve);
            worker.once('error', reject);
          })
      )
    );
    expect(history.mark()).toBe(1201);
    expect(history.record({ resident: 'after', at: 0, kind: 'born', data: {} })).toBe(1202);
    await history.synced();
    for (const resident of ['a', 'b', 'c']) {
      const events = [...history.between(resident, 0, Number.MAX_SAFE_INTEGER)];
      expect(events.map((e) => (e.data as { i: number }).i)).toEqual([...Array(400).keys()]);
    }
    const all = [...['before', 'a', 'b', 'c', 'after']].flatMap((r) =>
      [...history.between(r, 0, Number.MAX_SAFE_INTEGER)].map((e) => e.id)
    );
    expect(new Set(all).size).toBe(1202);
    expect(Math.max(...all)).toBe(1202);
  } finally {
    await history.closed();
    rmSync(dir, { recursive: true, force: true });
  }
});

// A resident's thread checks the lease the runtime holds: once it is lost or let go, every thread's
// residents stop driving the shard at their next check.
test('a lease lost or released on the runtime thread is lost to every resident thread', () => {
  const store = new ResidentStore(':memory:', 'test');
  try {
    const ownership = new RuntimeOwnership(store, () => {});
    const seen = new Float64Array(ownership.expiry.buffer);
    expect(() => assertLease(seen)).not.toThrow();
    ownership.close();
    expect(() => assertLease(seen)).toThrow('no longer owns');
    expect(() => ownership.assert()).toThrow('no longer owns');
  } finally {
    store.close();
  }
});

test('residents run on every core but three, never more threads than residents', () => {
  expect(residentThreads(50, 12)).toBe(9);
  expect(residentThreads(4, 12)).toBe(4);
  expect(residentThreads(50, 2)).toBe(1);
  expect(residentThreads(0, 12)).toBe(1);
});
