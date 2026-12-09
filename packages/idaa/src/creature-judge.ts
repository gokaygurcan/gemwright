import { choice, type DecisionProvider, type DecisionQuestions, type JsonValue } from './ai/types';
import { meleeDanger, meleeMatchup } from './combat-matchup';
import { type CreatureThreatLevel, lookupCreature } from './knowledge';
import type { WorldPerception } from './perception';

const BATCH = 8;
const ORDER = ['harmless', 'beatable', 'risky', 'deadly'] as const;

const LEVELS = {
  harmless: 'Harmless: will not hurt the character',
  beatable: 'Beatable: the character can kill it and come out well',
  risky: 'Risky: the character might win, but could be badly hurt or die',
  deadly: 'Deadly: the character would most likely die fighting it'
} as const;

/** Estimate ordinary melee fights directly. Ask the model about spells and unmodeled combat. */
export class CreatureJudge {
  readonly levels = new Map<string, CreatureThreatLevel>();
  private readonly judgedFor = new Map<string, string>();
  /** Each type's danger as the model's probabilities so far, blended with every new judgement. */
  private readonly beliefs = new Map<string, Record<string, number>>();

  /** Judges every creature type in sight not yet judged for the character as it is now. */
  judgeInSight(provider: DecisionProvider, perception: WorldPerception): Promise<boolean> {
    const types = perception.nearbyMobiles.map((m) => m.creature?.type).filter((t): t is string => Boolean(t));
    return this.judge(provider, perception, types);
  }

  /** Judges the given creature types not yet judged for the character as it is now. */
  async judge(provider: DecisionProvider, perception: WorldPerception, types: readonly string[]): Promise<boolean> {
    const combat = perception.self.combat;
    const selfKey = JSON.stringify([
      characterKey(perception),
      combat && { ...combat, hits: Math.floor(combat.hits / 10) }
    ]);
    let changed = false;
    const pending = [...new Set(types)].flatMap((type) => {
      const entry = lookupCreature(type, -1);
      if (!entry) return [];
      const matchup = meleeMatchup(combat, entry);
      if (matchup && entry.ai === 'Melee' && entry.poison === 0 && entry.magery === 0) {
        const level = meleeDanger(matchup);
        changed ||= this.levels.get(type) !== level;
        this.levels.set(type, level);
        return [];
      }
      return this.judgedFor.get(type) === selfKey ? [] : [{ type, entry, matchup }];
    });
    for (let at = 0; at < pending.length; at += BATCH) {
      const batch = pending.slice(at, at + BATCH);
      const questions: DecisionQuestions = {};
      const creatures: Record<string, JsonValue> = {};
      batch.forEach(({ type, entry, matchup }, i) => {
        questions[`creature_${i}`] = choice(
          `How dangerous is a ${type} for this character to fight right now? A melee estimate excludes spells, special attacks and additional enemies.`,
          LEVELS
        );
        creatures[`creature_${i}`] = {
          type,
          hits: entry.hits ?? null,
          damage: entry.damage ?? null,
          tactics: entry.tactics,
          wrestling: entry.wrestling,
          magery: entry.magery,
          poison: entry.poison,
          gold: entry.gold,
          attacksOnSight: entry.aggressive,
          meleeEstimate: matchup
        };
      });
      const result = await provider.decide({
        state: { layer: 'judgement', character: characterFacts(perception), creatures },
        questions
      });
      batch.forEach(({ type, matchup }, i) => {
        const answer = result.answers[`creature_${i}`];
        if (answer?.type !== 'choice') return;
        // One answer is noisy near a boundary: blend it with what was believed before and take the
        // expected danger over the levels, so a single outlier does not flip a whole hunt.
        const before = this.beliefs.get(type);
        const blended = Object.fromEntries(
          ORDER.map((level) => [
            level,
            before
              ? ((before[level] ?? 0) + (answer.probabilities[level] ?? 0)) / 2
              : (answer.probabilities[level] ?? 0)
          ])
        );
        this.beliefs.set(type, blended);
        const total = ORDER.reduce((sum, level) => sum + (blended[level] ?? 0), 0);
        const expected = total > 0 ? ORDER.reduce((sum, level, i) => sum + i * (blended[level] ?? 0), 0) / total : 0;
        const judged = ORDER[Math.round(expected)] ?? 'harmless';
        const floor = matchup ? meleeDanger(matchup) : 'harmless';
        this.levels.set(type, ORDER.indexOf(judged) < ORDER.indexOf(floor) ? floor : judged);
        this.judgedFor.set(type, selfKey);
      });
    }
    return changed || pending.length > 0;
  }
}

function characterFacts(p: WorldPerception): JsonValue {
  return {
    hits: p.self.hits !== null && p.self.maxHits !== null ? `${p.self.hits}/${p.self.maxHits}` : null,
    stamina: p.self.stamina !== null && p.self.maxStamina !== null ? `${p.self.stamina}/${p.self.maxStamina}` : null,
    mana: p.self.mana !== null && p.self.maxMana !== null ? `${p.self.mana}/${p.self.maxMana}` : null,
    weapon: p.self.equippedWeapon?.name ?? 'bare hands',
    skills: p.self.topSkills.map((s) => ({ name: s.name, value: s.value })),
    young: p.self.youngStatus?.isYoung ?? null
  };
}

export const characterKey = (p: WorldPerception) =>
  [
    p.self.maxHits ?? '?',
    p.self.equippedWeapon?.name ?? '',
    // Skills in tens: a judgement is asked again when the character has really changed, not per point.
    ...p.self.topSkills.map((s) => `${s.id}:${Math.floor(s.value / 10)}`)
  ].join('|');
