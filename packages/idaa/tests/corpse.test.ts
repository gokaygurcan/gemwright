import { expect, test } from 'bun:test';

import { openContainer } from '../src/loot';

// Run 2026-12-08: a corpse opened right after the killing blow got "You must wait to perform another
// action" (500119); it was taken for empty and left with 60-odd gold in it, twice.
test('a container the shard refused to open for the action delay is opened again', async () => {
  let uses = 0;
  const journal: { cliloc?: number }[] = [];
  const session = {
    world: {
      get heard() {
        return journal.length;
      },
      journalSince: (mark: number) => journal.slice(mark)
    },
    use: () => {
      uses++;
      if (uses === 1) journal.push({ cliloc: 500119 });
    }
  };
  expect(await openContainer(session, 0x4013916f, { waitMs: 10 })).toBe(true);
  expect(uses).toBe(2);
});

test('a container the shard never opens is reported unopened', async () => {
  const journal: { cliloc?: number }[] = [];
  const session = {
    world: {
      get heard() {
        return journal.length;
      },
      journalSince: (mark: number) => journal.slice(mark)
    },
    use: () => {
      journal.push({ cliloc: 500119 });
    }
  };
  expect(await openContainer(session, 0x4013916f, { waitMs: 10 })).toBe(false);
});
