import { expect, test } from 'bun:test';

import { LoopBreaker } from '../src/loop-breaker';

test('three refusals exclude a course while alternatives remain eligible', () => {
  const guard = new LoopBreaker(0);
  for (let i = 0; i < 3; i++) guard.finish('equip boots', false, false, i);
  expect(guard.allows('equip boots', 3)).toBe(false);
  expect(guard.allows('mine', 3)).toBe(true);
  expect(guard.allows('equip boots', 300_003)).toBe(true);
});

test('completed plans with no useful outcome also trip the breaker', () => {
  const guard = new LoopBreaker(0);
  for (let i = 0; i < 6; i++) guard.finish('empty trade', true, false, i);
  expect(guard.allows('empty trade', 6)).toBe(false);
});

test('alternating unsuccessful courses cannot evade the overall progress limit', () => {
  const guard = new LoopBreaker(0);
  for (let i = 0; i < 12; i++) guard.finish(`course ${i % 2}`, true, false, i);
  expect(guard.stalled(12)).toBe(true);
  const timed = new LoopBreaker(0);
  expect(timed.stalled(120_000)).toBe(true);
});

test('real progress resets unsuccessful attempts but moving alone does not', () => {
  const guard = new LoopBreaker(0);
  for (let i = 0; i < 5; i++) guard.finish('work', true, false, i);
  guard.finish('work', true, true, 110_000);
  expect(guard.stalled(120_000)).toBe(false);
  expect(guard.allows('work', 120_000)).toBe(true);
  guard.relocated(120_000);
  expect(guard.stalled(240_000)).toBe(true);
});

// Rel'Ahm in Moonglow: off to the moongate for Mongbats, turned back to the bank to deposit, turned out
// again, every fifty seconds. Each turn is broken off for the other, so neither ever ends on its own:
// the same thing three times without progress is a loop all the same.
test('a plan broken off three times without progress is a loop', () => {
  const guard = new LoopBreaker(0);
  for (let i = 0; i < 3; i++) {
    expect(
      guard.ended('seek Mongbat 3396,2645', { completed: false, productive: false, interrupted: true }, i * 2)
    ).toBe(i === 2);
    guard.ended('deposit 4471,1157', { completed: false, productive: false, interrupted: true }, i * 2 + 1);
  }
  expect(guard.allows('seek Mongbat 3396,2645', 10)).toBe(false);
  expect(guard.allows('deposit 4471,1157', 10)).toBe(false);
});

// Once broken, the next thing it does is any other it could do, picked at random: not the best-rated
// one, which is how it got into the loop.
test('after a loop it takes a random other option, never the one looped on', () => {
  const guard = new LoopBreaker(0);
  for (let i = 0; i < 3; i++) guard.ended('a', { completed: true, productive: false, interrupted: false }, i);
  const valued = [
    { id: 'a', rate: 4 },
    { id: 'b', rate: 3 },
    { id: 'c', rate: 2 },
    { id: 'd', rate: 1 }
  ];
  const picked = new Set<string>();
  for (let n = 0; n < 200; n++) {
    const fresh = new LoopBreaker(0);
    for (let i = 0; i < 3; i++) fresh.ended('a', { completed: true, productive: false, interrupted: false }, i);
    picked.add(fresh.pick(valued, 10, () => n / 200)?.id ?? '');
  }
  expect([...picked].sort()).toEqual(['b', 'c', 'd']);
  // Only the decision right after the loop is random; then the best allowed again.
  guard.pick(valued, 10, () => 0.9);
  expect(guard.pick(valued, 11, () => 0.9)?.id).toBe('b');
});
