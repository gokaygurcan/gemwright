import { expect, test } from 'bun:test';

import { PURE_PALADIN } from '../src/growth';
import { judgeLessons, lessonsFrom } from '../src/lessons';

// Rowan Thorn on 2026-12-08 against the Pure Paladin: a healer teaches healing (only that of hers,
// Healer.CheckTeach), a blacksmith parrying, up to about a third of their own. What she already knows
// past what a vendor teaches is no lesson; nor is a skill outside the build.
test('the lessons worth taking: build skills a vendor kind teaches past what she knows', () => {
  const base = new Map([
    [1, 33], // Anatomy
    [17, 0], // Healing
    [26, 9.7], // Resisting Spells
    [5, 15.9], // Parrying
    [40, 75.5], // Swordsmanship
    [27, 71.7], // Tactics
    [50, 93.9] // Focus
  ]);
  const lessons = lessonsFrom(['Healer', 'Blacksmith', 'Butcher'], base, PURE_PALADIN);
  expect(lessons.map((l) => [l.vendor, l.skill, l.from, l.to, l.gold])).toEqual([
    ['Healer', 'Healing', 0, 25, 250],
    ['Blacksmith', 'Parry', 15.9, 20.3, 44]
  ]);
});

test("whether to pay for lessons is the model's call, asked both ways round with the gold at hand", async () => {
  const states: unknown[] = [];
  const answers = [0.7, 0.3];
  const provider = {
    decide: async (input: { state: unknown }) => {
      states.push(input.state);
      return { answers: { q: { noul: answers.shift() ?? 0.5 } } };
    }
  } as never;
  const lessons = [{ vendor: 'Healer', skill: 'Healing', id: 17, from: 0, to: 25, gold: 250 }];
  const p = await judgeLessons(provider, 'Jendayi', lessons, PURE_PALADIN, {
    bankedGold: 20436,
    huntingEarns: 'about 110 gold a minute'
  });
  expect(p).toBeCloseTo(0.7);
  expect(JSON.stringify(states[0])).toContain('Healing 0 to 25');
  expect(JSON.stringify(states[0])).toContain('0 of 120');
});
