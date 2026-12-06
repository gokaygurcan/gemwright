import { expect, test } from 'bun:test';

import { allowance, appeal, detour, Excursion, promoted } from '../src/excursion';

const traits = { curiosity: 0.5, patience: 0.5 };

// Detours are bounded (v3.md): chained ones (kill, loot, kill the next) form one excursion with a time
// budget from curiosity and patience, each link less appealing than the last, refilled when its
// motivation moves on. Striking back and what is urgent are never detours.
test('a detour is a plan that does not serve the motivation and is not urgent or striking back', () => {
  expect(detour({ urgent: false, serving: false, back: false })).toBe(true);
  expect(detour({ urgent: true, serving: false, back: false })).toBe(false);
  expect(detour({ urgent: false, serving: true, back: false })).toBe(false);
  expect(detour({ urgent: false, serving: false, back: true })).toBe(false);
});

test('each link is less appealing, and the budget runs out', () => {
  const excursion = new Excursion();
  expect(appeal(excursion)).toBe(1);
  excursion.took(30, true);
  expect(appeal(excursion)).toBeLessThan(1);
  expect(excursion.left(traits)).toBeGreaterThan(0);
  excursion.took(allowance(traits), true);
  expect(excursion.left(traits)).toBe(0);
  excursion.back();
  expect(excursion.left(traits)).toBe(allowance(traits));
  expect(appeal(excursion)).toBe(1);
});

test('an excursion that keeps paying proposes its own want; a patient one needs more of it', () => {
  const excursion = new Excursion();
  for (let i = 0; i < 3; i++) excursion.took(10, true, 'richer');
  expect(promoted(excursion, { curiosity: 0.5, patience: 0 })).toBe('richer');
  expect(promoted(excursion, { curiosity: 0.5, patience: 1 })).toBeUndefined();
  excursion.took(10, false, 'richer');
  expect(promoted(excursion, { curiosity: 0.5, patience: 0 })).toBeUndefined();
});

// Only what is on its screen is a detour: a fight, a pick-up, gathering in reach; selling, banking and
// trips are what recipes lead to (v3.md).
test('a detour is on its screen', async () => {
  const { spontaneous } = await import('../src/excursion');
  const here = { x: 100, y: 100 };
  expect(spontaneous({ steps: [{ verb: 'fight', serial: 9 }] }, here)).toBe(true);
  expect(
    spontaneous(
      {
        steps: [
          { verb: 'walk', x: 104, y: 100 },
          { verb: 'pick-up', serial: 7 }
        ]
      },
      here
    )
  ).toBe(true);
  expect(
    spontaneous(
      {
        steps: [
          { verb: 'walk', x: 300, y: 100 },
          { verb: 'fight', serial: 9 }
        ]
      },
      here
    )
  ).toBe(false);
  expect(spontaneous({ steps: [{ verb: 'walk', x: 104, y: 100 }, { verb: 'deposit' }] }, here)).toBe(false);
});

// The excursion is kept in its checkpoint (v3.md, across all): a resident restarted mid-excursion
// goes on with what it had left, not a fresh budget.
test('an excursion survives a checkpoint', async () => {
  const { Mind } = await import('../src/mind');
  const { traitsOf } = await import('../src/traits');
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  mind.excursion.took(40, true, 'richer');
  mind.excursion.took(20, true, 'richer');
  const restored = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  restored.restore(structuredClone(mind.snapshot()));
  expect(restored.excursion).toBeInstanceOf(Excursion);
  expect([restored.excursion.links, restored.excursion.seconds, restored.excursion.paid]).toEqual([2, 60, 2]);
  expect(restored.excursion.want).toBe('richer');
});
