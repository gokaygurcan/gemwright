import { expect, test } from 'bun:test';

import { ActionClock } from '../src/action-clock';

// ServUO Mobile.ActionDelay (500 ms): a double-click, a lift, a war mode change each set the next
// action's earliest time; one sooner is refused ("You must wait to perform another action", 500119).
test('actions go out in order, each a full action delay after the one before', async () => {
  const clock = new ActionClock(100);
  const sent: number[] = [];
  const start = Date.now();
  void clock.act(() => sent.push(Date.now() - start));
  void clock.act(() => sent.push(Date.now() - start));
  await clock.act(() => sent.push(Date.now() - start));
  const [first = 0, second = 0, third = 0] = sent;
  expect(sent).toHaveLength(3);
  expect(second - first).toBeGreaterThanOrEqual(95);
  expect(third - second).toBeGreaterThanOrEqual(95);
});

test('an action after a long pause goes out at once, and a failed one does not stop the next', async () => {
  const clock = new ActionClock(100);
  await clock.act(() => 1);
  await Bun.sleep(120);
  const start = Date.now();
  await expect(
    clock.act(() => {
      throw new Error('refused');
    })
  ).rejects.toThrow('refused');
  expect(Date.now() - start).toBeLessThan(30);
  expect(await clock.act(() => 'next')).toBe('next');
});

// Run 2026-12-09 02:34: the last fight's war mode off went out after the next attack, and ServUO's
// war mode off clears the combatant: she stood in a fight swinging at nothing.
test('what must follow queued actions goes out after them, without waiting a delay of its own', async () => {
  const clock = new ActionClock(100);
  const sent: string[] = [];
  void clock.act(() => sent.push('peace'));
  void clock.act(() => sent.push('war'));
  await clock.after(() => sent.push('attack'));
  expect(sent).toEqual(['peace', 'war', 'attack']);
  const start = Date.now();
  await clock.after(() => sent.push('attack again'));
  expect(Date.now() - start).toBeLessThan(30);
});
