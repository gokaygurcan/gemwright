import { describe, expect, test } from 'bun:test';

import { keepLocks, PURE_PALADIN, skillLocks, statLocks } from '../src/growth';

const UP = 0;
const DOWN = 1;
const LOCKED = 2;

describe('growth', () => {
  // A warrior aims for 100 strength, 100 dexterity, 25 intelligence before any modifier.
  test('each stat rises below its aim, falls above it and is locked at it', () => {
    expect(statLocks([90, 79, 57], PURE_PALADIN.stats)).toEqual([UP, UP, DOWN]);
    expect(statLocks([100, 100, 25], PURE_PALADIN.stats)).toEqual([LOCKED, LOCKED, LOCKED]);
  });

  // Rowan Thorn on 2026-12-08, against the Pure Paladin: swords, tactics, anatomy, parrying,
  // healing, chivalry and resisting spells rise; what is outside the build falls, then is locked.
  test("the build's skills rise, the rest fall and are locked at nothing", () => {
    const at = (base: number, cap = 100) => ({ base, cap });
    const skills = new Map([
      [50, at(93.9)], // Focus
      [40, at(75.5)], // Swordsmanship
      [27, at(71.7)], // Tactics
      [1, at(33)], // Anatomy
      [46, at(31.9)], // Meditation
      [5, at(15.9)], // Parrying
      [26, at(9.7)], // Resisting Spells
      [43, at(5.2)], // Wrestling
      [41, at(1.2)], // Mace Fighting
      [17, at(0)], // Healing
      [51, at(0)], // Chivalry
      [0, at(0)] // Alchemy
    ]);
    const locks = skillLocks(skills, PURE_PALADIN, 700);
    expect(Object.fromEntries(locks)).toEqual({
      50: DOWN,
      40: UP,
      27: UP,
      1: UP,
      46: DOWN,
      5: UP,
      26: UP,
      43: DOWN,
      41: DOWN,
      17: UP,
      51: UP,
      0: LOCKED
    });
  });

  test('at the cap, the skill that gives way falls so another may pass 100', () => {
    const skills = new Map([
      [40, { base: 100, cap: 120 }],
      [27, { base: 100, cap: 100 }],
      [1, { base: 100, cap: 100 }],
      [5, { base: 100, cap: 100 }],
      [17, { base: 100, cap: 100 }],
      [51, { base: 100, cap: 100 }],
      [26, { base: 100, cap: 100 }]
    ]);
    const locks = skillLocks(skills, PURE_PALADIN, 700);
    expect(locks.get(40)).toBe(UP);
    expect(locks.get(26)).toBe(DOWN);
    expect(locks.get(27)).toBe(LOCKED);
  });
});

test('a lock is set only where it differs from what the shard shows, and only once', () => {
  const sent: string[] = [];
  const world = {
    status: { strength: 90, dexterity: 79, intelligence: 57 },
    statLocks: [0, 0, 0],
    skills: new Map([
      [50, { value: 93.9, base: 93.9, lock: 0, cap: 100 }],
      [40, { value: 90.5, base: 75.5, lock: 0, cap: 100 }],
      [0, { value: 0, base: 0, lock: 0, cap: 100 }]
    ])
  };
  const session = {
    world,
    setLock: (kind: string, index: number, lock: number) => sent.push(`${kind} ${index} ${lock}`)
  };
  const memory = new Map<string, number>();
  keepLocks(session as never, PURE_PALADIN, memory);
  keepLocks(session as never, PURE_PALADIN, memory);
  expect(sent).toEqual(['stat 2 1', 'skill 50 1', 'skill 0 2']);
});
