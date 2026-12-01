import { expect, spyOn, test } from 'bun:test';

import { collectGarbage } from '../src/runtime';

// 26 Nov: killed for memory every few minutes. Its minds and land held about 0.7 GB, and the runtime,
// sizing its heap by the whole machine, let garbage pile up to 2.7 GB between collections. While the
// residents run, all of it is collected every so often; once they stop, no more.
test('while residents run, garbage is collected every so often, and not after', async () => {
  const gc = spyOn(Bun, 'gc').mockImplementation(() => 0);
  try {
    const stop = collectGarbage(20);
    await Bun.sleep(90);
    stop();
    const calls = gc.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(gc.mock.calls.every(([full]) => full === true)).toBe(true);
    await Bun.sleep(60);
    expect(gc.mock.calls.length).toBe(calls);
  } finally {
    gc.mockRestore();
  }
});
