import { expect, test } from 'bun:test';

import { progressed } from '../src/loop-breaker';

// Naeriel Dewfall, 5 Dec: raised at 74 of 112, it rested three seconds at a time and healed a point
// every ten, yet three rests "without progress" barred resting for five minutes, and with nothing else
// it may do while weak it wandered. Healing while it mends is progress.
test('health coming back while it mends is progress; otherwise only an urgent plan counts it', () => {
  const rest = { progress: [3, 3] as const, health: [74, 75] as const, poison: [0, 0] as const };
  expect(progressed({ ...rest, urgent: false, mending: true })).toBe(true);
  expect(progressed({ ...rest, urgent: false, mending: false })).toBe(false);
  expect(progressed({ ...rest, urgent: true, mending: false })).toBe(true);
  expect(progressed({ ...rest, health: [75, 75], urgent: false, mending: true })).toBe(false);
  expect(progressed({ ...rest, progress: [3, 4], health: [75, 75], urgent: false, mending: false })).toBe(true);
});
