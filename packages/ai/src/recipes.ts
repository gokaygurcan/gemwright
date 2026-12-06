import type { Mind } from './mind';
import type { Option } from './options';

// A recipe's own stops (v3.md): a plan done again without weighing everything anew (intent.ts) is done
// when what it works with is gone, it carries more than it can, or its pack will take nothing more.
export function stillValid(mind: Mind, option: Pick<Option, 'consumes'>) {
  const owned = mind.belongings();
  if ((option.consumes ?? []).some((serial) => !owned.has(serial))) return false;
  const weight = mind.self.weight;
  if (weight && weight.current > weight.max) return false;
  const room = mind.packCapacity;
  return room.count < room.max;
}

// Where in its recipe a plan stands: what leads to the work, the work itself (its cycle, done again
// while the recipe holds), or what follows it once the work is done (selling, smelting, banking).
export type Stage = 'prerequisite' | 'cycle' | 'follow-up';
export interface Recipe {
  name: string;
  stage: Stage;
}

const leading: [RegExp, string][] = [
  [/^(?:prepare practice|learn spell for|check funds for|recover mana for) (.+)$/, 'practise'],
  [/^go [^:]+: attack (.+)$/, 'hunt']
];

// The recipe a plan belongs to, by what it does: everyday work (mining, crafting, hunting, practice)
// and what leads to and follows it.
export function recipeOf(key: string): Recipe {
  for (const [pattern, recipe] of leading) {
    const found = pattern.exec(key);
    if (found) return { name: `${recipe} ${found[1]}`, stage: 'prerequisite' };
  }
  if (/^(sell|smelt|deposit|return excess)/.test(key)) return { name: key.split(/[ :]/)[0] ?? key, stage: 'follow-up' };
  const tool = /^double-click my ([^>]+?) > (target|gump-response)/.exec(key);
  if (tool) return { name: `${tool[2] === 'target' ? 'gather' : 'craft'} with ${tool[1]}`, stage: 'cycle' };
  const hunt = /^(?:attack|fight back) (\S+)/.exec(key);
  if (hunt) return { name: `hunt ${hunt[1]}`, stage: 'cycle' };
  return { name: key, stage: 'cycle' };
}

// The layer an event concerns while a plan is under way (v3.md, across all): its own pack, health and
// load go to the plan's still-valid check (stillValid), not a full weighing; what appears, leaves or
// strikes it goes to the detour weighing; another kind of place challenges its motivation.
export type Layer = 'recipe' | 'detour' | 'motivation';
const OWN = new Set(['gained', 'lost', 'missing', 'resource-spent', 'listed']);
export const layerOf = (kind: string): Layer => (OWN.has(kind) ? 'recipe' : kind === 'place' ? 'motivation' : 'detour');
