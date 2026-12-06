import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { chooseMotivation, reached, serves } from '../src/motivation';
import { traitsOf } from '../src/traits';

// A motivation is a want with a boundary (v3.md): which want comes from traits and situation, and how
// far it goes says when to stop, never how long it takes. Nothing about the server's gain rates.
const resident = (traits: Partial<ReturnType<typeof traitsOf>['traits']>, tinkering: number) => {
  const mind = new Mind('r', () => {}, { ...traitsOf([], () => 0.5).traits, ...traits }, [], ['Mining'], ['Tinkering']);
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: 0, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 50, max: 50 } } });
  see('skill', { skill: 'Mining', value: 80, base: 80, cap: 100, lock: 0 });
  see('skill', { skill: 'Tinkering', value: tinkering, base: tinkering, cap: 100, lock: 0 });
  return { mind, see };
};

test('a diligent miner far behind in the skill that supports it wants to grow it, by a bounded amount', () => {
  const { mind } = resident({ diligence: 0.9, greed: 0.1 }, 20);
  const motivation = chooseMotivation(mind, 0);
  expect(motivation).toMatchObject({ want: 'stronger', skill: 'Tinkering', start: 20 });
  expect(motivation?.amount).toBeGreaterThan(0);
  expect(motivation?.amount).toBeLessThanOrEqual(80);
});

test('a greedy one wants gold', () => {
  const { mind } = resident({ diligence: 0.1, greed: 0.9 }, 20);
  expect(chooseMotivation(mind, 0)?.want).toBe('richer');
});

test('practice of the skill it wants to grow serves it; other work does not', () => {
  const { mind } = resident({ diligence: 0.9, greed: 0.1 }, 20);
  const motivation = chooseMotivation(mind, 0);
  if (!motivation) throw new Error('no motivation');
  for (const key of ['practise Tinkering', 'prepare practice Tinkering', 'recover mana for Tinkering'])
    expect(serves(mind, motivation, { key })).toBe(true);
  expect(serves(mind, motivation, { key: 'deposit' })).toBe(false);
});

test('it is done once the skill has grown by its amount', () => {
  const { mind, see } = resident({ diligence: 0.9, greed: 0.1 }, 20);
  const motivation = chooseMotivation(mind, 0);
  if (!motivation) throw new Error('no motivation');
  expect(reached(mind, motivation)).toBe(false);
  const grown = 20 + motivation.amount;
  see('skill', { skill: 'Tinkering', value: grown, base: grown, cap: 100, lock: 0 });
  expect(reached(mind, motivation)).toBe(true);
});

// With no way to grow it here (no tool, no material within reach), it lets that skill go and does
// not take it up again at once.
test('a skill let go for want of a way is not taken up again at once', () => {
  const { mind } = resident({ diligence: 0.9, greed: 0.1 }, 20);
  mind.notice('motivation', { motivation: chooseMotivation(mind, Date.now()) });
  mind.notice('motivation', { motivation: null, ended: 'no way' });
  expect(chooseMotivation(mind, Date.now())?.skill).not.toBe('Tinkering');
});

// Wanting to grow Tinkering, getting its materials comes before a deposit that pays more in gold: the
// want is chosen first, then the plan within it, never one exchange rate between skill and gold.
test('what serves the motivation is chosen over better-paying work', async () => {
  const { trainingShard } = await import('./fixtures/training-shard');
  const { perceive } = await import('../src/perceive');
  const { choices } = await import('../src/planning');
  const shard = trainingShard('Tinkering');
  const mind = new Mind(
    'pupil',
    () => {},
    { ...traitsOf([], () => 0.5).traits, diligence: 0.9, greed: 0.1 },
    [],
    ['Mining'],
    ['Tinkering']
  );
  const stop = perceive(shard.session, 'pupil', (e) => mind.observe(e));
  const places = { bankers: [{ x: 10, y: 10 }], vendors: [{ x: 12, y: 10, types: ['Tinker'] }] };
  try {
    expect(choices(mind, undefined, new Set(), places)[0]?.key).toBe('deposit');
    mind.notice('motivation', { motivation: chooseMotivation(mind, Date.now()) });
    expect(mind.motivation?.skill).toBe('Tinkering');
    expect(choices(mind, undefined, new Set(), places)[0]?.key).toBe('prepare practice Tinkering');
  } finally {
    stop();
  }
});

// After gold, practice is no work at all unless its tries have brought something to sell: a skill
// is never weighed against gold (v3.md, choosing without knowing the server).
test('practice serves gold only once its tries have brought goods', () => {
  const { mind } = resident({ diligence: 0.1, greed: 0.9 }, 20);
  const richer = chooseMotivation(mind, 0);
  if (!richer) throw new Error('no motivation');
  expect(richer.want).toBe('richer');
  for (const key of [
    'practise Tinkering',
    'prepare practice Tinkering',
    'recover mana for Magery',
    'learn spell for Magery'
  ])
    expect(serves(mind, richer, { key })).toBe(false);
  expect(serves(mind, richer, { key: 'deposit' })).toBe(true);
});

// With nothing worth doing where it stands it goes where work is first, a banker or a vendor, the
// least lately visited and nearest first; only with none to go to does it look about a screen off.
test('looking for work, it goes where work is before it looks about', async () => {
  const { workPlaces } = await import('../src/motivation');
  const here = { x: 100, y: 100 };
  const places = {
    bankers: [{ x: 160, y: 100 }],
    vendors: [
      { x: 130, y: 100, types: ['Tinker'] },
      { x: 105, y: 100, types: ['Mage'] }
    ]
  };
  expect(workPlaces(here, places, () => true, new Map())).toEqual([
    { x: 130, y: 100 },
    { x: 160, y: 100 }
  ]);
  expect(workPlaces(here, places, () => true, new Map([['130,100', Date.now()]]))).toEqual([
    { x: 160, y: 100 },
    { x: 130, y: 100 }
  ]);
  expect(workPlaces(here, { bankers: [], vendors: [] }, () => true, new Map())[0]).toEqual({ x: 124, y: 100 });
});

// At a decision point (another kind of place) what it is after is weighed again (v3.md): another
// want takes over only if it beats the one held by more than its patience holds it.
test('a motivation is given up at a decision point only for a clearly stronger one', async () => {
  const { challenge } = await import('../src/motivation');
  const steady = resident({ diligence: 0.9, greed: 0.1, patience: 0.5 }, 20).mind;
  const held = chooseMotivation(steady, 0);
  if (!held) throw new Error('no motivation');
  expect(challenge(steady, held, 0)).toBeUndefined();
  const greedy = resident({ diligence: 0.1, greed: 0.9, patience: 0 }, 99).mind;
  expect(challenge(greedy, { ...held }, 0)?.want).toBe('richer');
});

// Locally, 6 Dec: with nothing worth doing, each resident let "richer" go and took it up again at
// once, 254 times in 8 minutes. Gold is served by any work and never rested: it is not let go for want
// of work here. A skill or safety is, and rests a while.
test('only a skill or safety is let go for want of anything to do here', async () => {
  const { letsGo } = await import('../src/motivation');
  const { mind } = resident({ diligence: 0.1, greed: 0.9 }, 20);
  expect(letsGo(chooseMotivation(mind, 0))).toBe(false);
  const diligent = resident({ diligence: 0.9, greed: 0.1 }, 20).mind;
  expect(letsGo(chooseMotivation(diligent, 0))).toBe(true);
  expect(letsGo(undefined)).toBe(false);
});

// Struck while it practises, it still weighs striking back (v3.md, threats): one that strikes it is a
// detour the moment it lands, whatever it is after; fight it, escape it or bear it, by what each is worth.
test('striking back at what strikes it is weighed whatever the motivation', () => {
  for (const traits of [
    { diligence: 0.9, greed: 0.1 },
    { diligence: 0.1, greed: 0.9 }
  ]) {
    const { mind } = resident(traits, 20);
    const motivation = chooseMotivation(mind, 0);
    if (!motivation) throw new Error('no motivation');
    expect(serves(mind, motivation, { key: 'attack Orc', steps: [{ verb: 'fight', serial: 9, back: true }] })).toBe(
      true
    );
    expect(serves(mind, motivation, { key: 'attack Orc', steps: [{ verb: 'fight', serial: 9 }] })).toBe(
      motivation.want === 'richer'
    );
  }
});
