import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { compact } from '../src/compact';
import { History } from '../src/history';

// Its aged deliberations forgotten, the history is rewritten smaller with every other record kept;
// once compact, a start leaves it alone.
test('history is compacted before the residents start, only when worth it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-compact-'));
  const path = join(dir, 'history.sqlite');
  try {
    const day = 86_400_000;
    const now = 10 * day;
    const history = new History(path);
    const data = { note: 'x'.repeat(500) };
    for (let i = 0; i < 5000; i++) history.record({ resident: 'r', at: now - 4 * day, kind: 'considered', data });
    history.record({ resident: 'r', at: now - 9 * day, kind: 'born', data: {} });
    history.close();
    const before = statSync(path).size;

    expect(compact(path, { now, margin: 0, log: () => {} })).toBe('compacted');
    expect(statSync(path).size).toBeLessThan(before / 4);
    const after = new History(path, true);
    expect([...after.between('r', 0, Number.MAX_SAFE_INTEGER)].map((e) => e.kind)).toEqual(['born']);
    after.close();

    expect(compact(path, { now, margin: 0, log: () => {} })).toBe('skipped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
