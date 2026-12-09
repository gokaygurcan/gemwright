import { expect, test } from 'bun:test';

import { untilAlive } from '../src/wake';

// Run 2026-12-09: resurrected young, her worn gear went into her pack; the pack was to be opened
// again to see it, but she still counted as a ghost for a moment (her body update comes after the
// offer is taken) and the pack was never opened: she went on bare.
test('just after resurrection, it waits for its living body before opening its pack', async () => {
  let ghost = true;
  setTimeout(() => {
    ghost = false;
  }, 60);
  expect(await untilAlive(() => ghost, 1000)).toBe(true);
  expect(await untilAlive(() => true, 100)).toBe(false);
});
