import { creatures } from '@gemwright/common/game/rules';

// The ServUO creatures (common rules) as residents size them up: health, damage, combat skills,
// armor, whether they attack on sight (FightMode), their AI and the gold their loot packs carry.
export type Monster = (typeof creatures)[number];
export const monsters: readonly Monster[] = creatures;

// An animal that never starts a fight (ServUO: an animal's AI, not aggressive): a cow, a horse, a
// grey wolf. `kinds` is what it may be ('Cat/DiseasedCat'); harmless only if every one of them is.
const harmlessAnimals = new Set(monsters.filter((m) => m.ai === 'Animal' && !m.aggressive).map((m) => m.type));
export const harmlessAnimal = (kinds: string | undefined) =>
  !!kinds && kinds.split('/').every((type) => harmlessAnimals.has(type));
