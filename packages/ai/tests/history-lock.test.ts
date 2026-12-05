import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { historyAt } from '../src/history';

// Another writer holding the history's lock never holds up a resident: what it records and the
// checkpoint it keeps are handed to the history's own writer, and it reads them back meanwhile.
test('a resident records, keeps and reads its history while another writer holds the lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-history-lock-'));
  const path = join(dir, 'history.sqlite');
  const history = historyAt(path);
  const holder = new Database(path);
  try {
    holder.exec('BEGIN IMMEDIATE');
    const started = performance.now();
    history.record({ resident: 'Ann', at: 1, kind: 'born', data: { traits: {} } });
    history.flush();
    history.saveCheckpoint('Ann', 'v1', history.latest(), { kept: true });
    expect(performance.now() - started).toBeLessThan(100);
    expect(history.read('Ann', 'born')).toEqual([{ traits: {} }]);
    expect(history.checkpoint<{ kept: boolean }>('Ann', 'v1')?.state).toEqual({ kept: true });
    expect([...history.lived('Ann', history.latest(), [])].map((e) => e.kind)).toEqual(['born']);
    holder.exec('COMMIT');
    await history.synced();
    const reader = new Database(path, { readonly: true });
    expect(reader.query('SELECT kind FROM events').all()).toEqual([{ kind: 'born' }]);
    expect(reader.query('SELECT through FROM checkpoints').all()).toEqual([{ through: 1 }]);
    reader.close();
  } finally {
    holder.close();
    await history.closed();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
