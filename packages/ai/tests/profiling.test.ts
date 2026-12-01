import { expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startProfiling } from '../src/profiling';

// 27 Nov: the main thread was 90% busy while a replay of the residents' own work came to 12% of a
// core, so the rest is found by sampling the live process: what ran, and what the heap holds.
test('it writes where the main thread spent its time and what the heap holds', async () => {
  const data = await mkdtemp(join(tmpdir(), 'profile-'));
  const stop = startProfiling(data, { everyMs: 50, windowMs: 400, memoryMs: 60_000 });
  const busy = () => {
    let x = 0;
    for (let i = 0; i < 2e5; i++) x += Math.sqrt(i);
    return x;
  };
  const until = Date.now() + 900;
  while (Date.now() < until) {
    busy();
    await Bun.sleep(1);
  }
  await Bun.sleep(100);
  stop();
  const files = await readdir(join(data, 'profiles'));
  const cpu = JSON.parse(await readFile(join(data, 'profiles', files.find((f) => f.startsWith('cpu-')) ?? ''), 'utf8'));
  expect(cpu.samples).toBeGreaterThan(0);
  expect(cpu.inclusive.some(([name]: [string]) => name.startsWith('busy '))).toBe(true);
  const memory = JSON.parse((await readFile(join(data, 'profiles', 'memory.jsonl'), 'utf8')).split('\n')[0] ?? '');
  expect(memory.heap.heapSize).toBeGreaterThan(0);
  expect(memory.heap.objectTypeCounts.length).toBeGreaterThan(0);
});
