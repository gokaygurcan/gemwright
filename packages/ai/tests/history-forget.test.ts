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

// 26 Nov: 42.7 GB and growing about 5 GB a day, its actions, movement and sightings kept for good.
// Anything older than three days its checkpoint has taken in goes; who it is (born, trade) stays.
test('history forgets everything older than three days but who it is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-forget-'));
  const history = new History(join(dir, 'history.sqlite'));
  try {
    const day = 86_400_000;
    const now = 10 * day;
    const at = (kind: string, age: number) => history.record({ resident: 'r', at: now - age, kind, data: {} });
    at('born', 9 * day);
    at('trade', 5 * day);
    at('acted', 4 * day);
    at('movement', 4 * day);
    at('awake', 2 * day);
    history.saveCheckpoint('r', 'v', history.latest(), {});
    at('heard', 4 * day);
    history.flush();
    history.forget(now);
    expect([...history.between('r', 0, Number.MAX_SAFE_INTEGER)].map((e) => e.kind)).toEqual([
      'born',
      'trade',
      'awake',
      'heard'
    ]);
  } finally {
    history.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// 4 Dec: 92 GB at about 1,000 events a second, its actions, movement, departures and what it heard
// kept three days. Once its checkpoint has taken them in, they go after an hour.
test('history forgets high-volume records its checkpoint has taken in after an hour', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-forget-'));
  const history = new History(join(dir, 'history.sqlite'));
  try {
    const minute = 60_000;
    const now = 1000 * minute;
    const kinds = ['acted', 'movement', 'left', 'heard', 'self', 'animated'];
    for (const kind of kinds) history.record({ resident: 'r', at: now - 61 * minute, kind, data: {} });
    history.record({ resident: 'r', at: now - 30 * minute, kind: 'acted', data: {} });
    history.saveCheckpoint('r', 'v', history.latest(), {});
    history.record({ resident: 'r', at: now - 61 * minute, kind: 'movement', data: {} });
    history.flush();
    history.forget(now);
    expect([...history.between('r', 0, Number.MAX_SAFE_INTEGER)].map((e) => e.kind)).toEqual(['acted', 'movement']);
  } finally {
    history.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
