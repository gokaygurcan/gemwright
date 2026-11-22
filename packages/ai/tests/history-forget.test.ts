import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { History } from '../src/history';

// Its loop records age out after a day and its deliberations after three; who it is, and anything
// its own checkpoint has not yet taken in, stay. Another's older checkpoint holds nothing back, and
// what no waking re-lives goes whether or not its resident has a checkpoint.
test('history forgets aged loop and deliberation records only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-forget-'));
  const history = new History(join(dir, 'history.sqlite'));
  try {
    const day = 86_400_000;
    const now = 10 * day;
    const at = (kind: string, age: number) => history.record({ resident: 'r', at: now - age, kind, data: {} });
    at('born', 9 * day);
    at('course-changed', 2 * day);
    at('considered', 2 * day);
    at('outcome', 4 * day);
    at('course-changed', day / 2);
    history.saveCheckpoint('r', 'v', history.latest(), {});
    at('loop-broken', 2 * day);
    history.saveCheckpoint('retired', 'v', 0, {});
    history.record({ resident: 'gone', at: now - 4 * day, kind: 'considered', data: {} });
    history.record({ resident: 'gone', at: now - 4 * day, kind: 'course-changed', data: {} });
    history.flush();
    history.forget(now);
    const left = [...history.between('r', 0, Number.MAX_SAFE_INTEGER)].map((e) => e.kind);
    expect(left).toEqual(['born', 'considered', 'course-changed', 'loop-broken']);
    expect([...history.between('gone', 0, Number.MAX_SAFE_INTEGER)].map((e) => e.kind)).toEqual(['course-changed']);
  } finally {
    history.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// What it saw come and go, and what changed about it, is stale within minutes: once its checkpoint
// has taken them in, departures and changes go after 15 minutes, sightings after 30.
test('history forgets sightings, departures and changes its checkpoint has taken in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-forget-'));
  const history = new History(join(dir, 'history.sqlite'));
  try {
    const minute = 60_000;
    const now = 1000 * minute;
    const at = (kind: string, age: number) => history.record({ resident: 'r', at: now - age, kind, data: {} });
    at('gone', 16 * minute);
    at('changed', 16 * minute);
    at('seen', 31 * minute);
    at('seen', 20 * minute);
    at('gone', 10 * minute);
    history.saveCheckpoint('r', 'v', history.latest(), {});
    at('changed', 20 * minute);
    history.flush();
    history.forget(now);
    expect([...history.between('r', 0, Number.MAX_SAFE_INTEGER)].map((e) => e.kind)).toEqual([
      'seen',
      'gone',
      'changed'
    ]);
  } finally {
    history.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
