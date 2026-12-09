import { teaches } from '@gemwright/common/game/rules';
import { skillLabel, skillNames } from '@gemwright/common/game/skills';

import { type DecisionProvider, noul } from './ai/types';
import type { Build } from './growth';

/** A skill a vendor kind can teach the character, from what it knows to what it will surely know after. */
export interface Lesson {
  vendor: string;
  /** ServUO SkillName. */
  skill: string;
  id: number;
  from: number;
  to: number;
  /** ServUO charges a gold coin for each tenth of a point. */
  gold: number;
}

/**
 * The lessons in its build's skills the vendor kinds given (nearest first) can teach past what it
 * knows: each up to the least a vendor of that kind teaches, a third of its own skill (rules.teaches).
 */
export function lessonsFrom(vendorTypes: readonly string[], base: ReadonlyMap<number, number>, build: Build): Lesson[] {
  const wanted = new Set(build.skills.map((s) => s.id));
  return vendorTypes.flatMap((vendor) =>
    teaches(vendor)
      .map(({ skill, upTo }) => {
        const id = skillNames.indexOf(skill);
        const from = base.get(id) ?? 0;
        return { vendor, skill, id, from, to: upTo[0], gold: Math.round((upTo[0] - from) * 10) };
      })
      .filter((l) => wanted.has(l.id) && l.gold > 0)
      .sort((a, b) => b.gold - a.gold)
  );
}

/** Each lesson as the model reads it: the skill by its shown name, from what to what. */
const said = (lessons: readonly Lesson[]) => lessons.map((l) => `${skillLabel(l.id)} ${l.from} to ${l.to}`).join(', ');

/**
 * How worth it paying a vendor for its lessons is, against keeping the gold: the gold they cost,
 * what is banked and earned, and how far each skill is from what the build aims for. Asked both
 * ways round and averaged.
 */
export async function judgeLessons(
  provider: DecisionProvider,
  teacher: string,
  lessons: readonly Lesson[],
  build: Build,
  wealth: { bankedGold: number | null; huntingEarns: string }
): Promise<number> {
  const aims = new Map(build.skills.map((s) => [s.id, s.aim]));
  const lesson = `${said(lessons)} from ${teacher}`;
  const state = {
    layer: 'judgement',
    lesson,
    cost: `${lessons.reduce((n, l) => n + l.gold, 0)} gold`,
    ...wealth,
    skills: Object.fromEntries(lessons.map((l) => [skillLabel(l.id), `${l.from} of ${aims.get(l.id) ?? 0}`]))
  };
  const ask = async (question: string, yes: string, no: string) =>
    (await provider.decide({ state, questions: { q: noul(question, { true: yes, false: no }) } })).answers.q.noul;
  const pay = await ask(
    `Is it worth paying for ${lesson} now?`,
    'Yes: what it would take long to learn by use, at once, for gold it can spare',
    'No: the gold is better kept'
  );
  const keep = await ask(
    `Is the gold better kept than paying for ${lesson}?`,
    'Yes: keep the gold',
    'No: pay for the lesson'
  );
  return (pay + (1 - keep)) / 2;
}
