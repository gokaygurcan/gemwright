import { heapStats, profile } from 'bun:jsc';
import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { logger } from './log';

type Frame = { name: string; sourceURL?: string; line: number; column: number };
type Traces = { traces: { frames: Frame[] }[] };

const where = (frame: Frame) =>
  `${frame.name || '(anonymous)'} ${frame.sourceURL ? `${frame.sourceURL.split('/').pop()}:${frame.line}` : '(native)'}`;
const top = (counts: Map<string, number>, n: number) => [...counts].sort((a, b) => b[1] - a[1]).slice(0, n);
const largest = (counts: Record<string, number>, n: number) =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);

// Where the main thread's samples landed: by the function on top (self), by every function on the
// stack (inclusive), and the stacks themselves, innermost first.
export function summarize({ traces }: Traces) {
  const self = new Map<string, number>();
  const inclusive = new Map<string, number>();
  const stacks = new Map<string, number>();
  for (const { frames } of traces) {
    if (!frames.length) continue;
    const named = frames.map(where);
    self.set(named[0] as string, (self.get(named[0] as string) ?? 0) + 1);
    for (const name of new Set(named)) inclusive.set(name, (inclusive.get(name) ?? 0) + 1);
    const stack = named.slice(0, 12).join(' < ');
    stacks.set(stack, (stacks.get(stack) ?? 0) + 1);
  }
  return { samples: traces.length, self: top(self, 80), inclusive: top(inclusive, 120), stacks: top(stacks, 60) };
}

// CPU seconds of each thread of this process so far (Linux /proc), by thread name.
async function threads() {
  const out: Record<string, number> = {};
  const tasks = await readdir('/proc/self/task').catch(() => []);
  for (const task of tasks) {
    const stat = await readFile(`/proc/self/task/${task}/stat`, 'utf8').catch(() => '');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
    const seconds = (Number(fields[11]) + Number(fields[12])) / 100;
    if (Number.isFinite(seconds)) out[`${name}#${task}`] = seconds;
  }
  return out;
}
const cgroup = (file: string) =>
  readFile(`/sys/fs/cgroup/${file}`, 'utf8')
    .then((text) => Number(text.trim()))
    .catch(() => undefined);

// ai.profile: every `everyMs` the calling thread is sampled for `windowMs` and the summary written to
// profiles/cpu-<time>[-<thread>].json beside the data; every `memoryMs` its heap by object type, the
// process and container memory, and each thread's CPU time are appended to profiles/memory.jsonl.
export function startProfiling(
  data: string,
  { everyMs = 30 * 60_000, windowMs = 60_000, memoryMs = 10 * 60_000, intervalUs = 1000, thread = '' } = {}
) {
  const directory = join(data, 'profiles');
  let stopped = false;
  let sampling = false;
  const fail = (error: unknown) => logger('runtime').error(`[profile] ${String(error)}`);
  const sample = async () => {
    if (stopped || sampling) return;
    sampling = true;
    const started = new Date();
    const before = await threads();
    const result = await profile(() => Bun.sleep(windowMs), intervalUs).finally(() => {
      sampling = false;
    });
    const after = await threads();
    const cpu = Object.fromEntries(
      Object.entries(after).map(([name, seconds]) => [name, +(seconds - (before[name] ?? 0)).toFixed(2)])
    );
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, `cpu-${started.toISOString().replace(/[:.]/g, '-')}${thread && `-${thread}`}.json`),
      JSON.stringify({
        at: started.toISOString(),
        thread,
        seconds: windowMs / 1000,
        intervalUs,
        threadCpuSeconds: cpu,
        ...summarize(result.stackTraces),
        functions: result.functions,
        bytecodes: result.bytecodes
      })
    );
  };
  const measure = async () => {
    if (stopped) return;
    const at = new Date().toISOString();
    const heap = heapStats();
    await mkdir(directory, { recursive: true });
    await appendFile(
      join(directory, 'memory.jsonl'),
      `${JSON.stringify({
        at,
        thread,
        process: process.memoryUsage(),
        heap: {
          heapSize: heap.heapSize,
          heapCapacity: heap.heapCapacity,
          extraMemorySize: heap.extraMemorySize,
          objectCount: heap.objectCount,
          protectedObjectCount: heap.protectedObjectCount,
          objectTypeCounts: largest(heap.objectTypeCounts, 60),
          protectedObjectTypeCounts: largest(heap.protectedObjectTypeCounts, 30)
        },
        container: { memory: await cgroup('memory.current'), swap: await cgroup('memory.swap.current') },
        threadCpuSeconds: await threads()
      })}\n`
    );
  };
  void measure().catch(fail);
  const memory = setInterval(() => void measure().catch(fail), memoryMs);
  const cpu = setInterval(() => void sample().catch(fail), everyMs);
  const first = setTimeout(() => void sample().catch(fail), 5 * 60_000);
  for (const timer of [memory, cpu, first]) timer.unref();
  logger('runtime').info(`[profile] on: writing to ${directory}`);
  return () => {
    stopped = true;
    clearInterval(memory);
    clearInterval(cpu);
    clearTimeout(first);
  };
}
