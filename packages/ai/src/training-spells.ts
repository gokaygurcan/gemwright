import { readFileSync } from 'node:fs';

import { scrollOf } from '@gemwright/common/game/rules';

import { isAnyKind, isKind, typesShowing } from './knowledge';
import type { Mind } from './mind';
import type { Option } from './options';
import { packageRoot } from './paths';
import type { Places } from './planning';
import { meditation, practiceWorth } from './practice-worth';
import { spellNamed } from './spell-rules';
import { prepareTraining, type Supply } from './training-supplies';

type Spell = ReturnType<typeof spellNamed>;
const spellCatalog = JSON.parse(readFileSync(new URL('catalogs/magery-spells.json', packageRoot), 'utf8')) as {
  spells: { id: number; name: string }[];
};
const names = new Map(spellCatalog.spells.map((s) => [s.id, s.name]));
const exercises = ['Reveal', 'Magic Reflection', 'Arch Protection', 'Bless', 'Cunning', 'Heal'].map(spellNamed);
let scrolls: { min: number; max: number; spell?: number }[] | undefined;

export function learnSpell(mind: Mind, spell: Spell, places: Places, skill: string): Option[] {
  const needs: Supply[] = [{ kinds: ['Spellbook'], amount: 1 }];
  if (mind.spellMissing(spell.id))
    needs.push({
      kinds: typesShowing(spell.scroll),
      amount: 1,
      scroll: { circle: spell.circle, graphic: spell.scroll }
    });
  const supply = prepareTraining(mind, skill, needs, places);
  if (!supply) return [];
  if (!supply.ready) return supply.option ? [supply.option] : [];
  return [
    {
      key: `learn spell for ${skill}`,
      value: practiceWorth(mind, skill, 3).value,
      seconds: 3,
      consumes: supply.consumes,
      steps: [{ verb: 'learn-spell', spell: spell.id, scroll: spell.scroll, probe: !mind.spellMissing(spell.id) }]
    }
  ];
}

export function prepareSpell(mind: Mind, places: Places, level: number): Option[] {
  scrolls ??= (
    JSON.parse(readFileSync(new URL('catalogs/crafts/inscription.json', packageRoot), 'utf8')) as {
      recipes: typeof scrolls;
    }
  ).recipes;
  const ids = new Set(scrolls?.filter((r) => r.min <= level && level < r.max).flatMap((r) => r.spell ?? []));
  const spells = [...ids]
    .filter((id) => !mind.care.knownSpells.has(id))
    .map((id) => {
      const name = names.get(id);
      return name ? spellNamed(name) : undefined;
    })
    .filter(
      (s): s is Spell =>
        !!s && (s.circle <= 3 || [...mind.belongings()].some(([id]) => mind.carrying(id) && carriesScroll(mind, id, s)))
    );
  const spell = spells.at(-1);
  return spell ? learnSpell(mind, spell, places, 'Inscribe') : [];
}

export function spellPractice(mind: Mind, skill: string, places: Places): Option[] {
  if (skill === 'Necromancy') {
    if (mind.skill(skill) < 20 || mind.spellMissing(116)) return [];
    const supply = prepareTraining(
      mind,
      skill,
      [
        { kinds: ['NoxCrystal'], amount: 2 },
        { kinds: ['PigIron'], amount: 2 }
      ],
      places
    );
    if (!supply) return [];
    if (!supply.ready) return supply.option ? [supply.option] : [];
    if ((mind.self.mana?.current ?? 0) < 34) return [meditation(mind, skill)];
    return [
      {
        key: 'practise Necromancy',
        ...practiceWorth(mind, 'Necromancy', 7),
        consumes: supply.consumes,
        steps: [
          { verb: 'practice', skill, spell: 116, delay: 3500 },
          { verb: 'practice', skill, spell: 116, delay: 3500 }
        ]
      }
    ];
  }
  const spell = exercises.find(
    (s) =>
      mind.skill('Magery') >= 14.3 * (s.circle - 1) - 20 &&
      mind.skill('Magery') < 14.3 * (s.circle - 1) + 20 &&
      (!mind.spellMissing(s.id) ||
        s.circle <= 3 ||
        [...mind.belongings()].some(([id]) => mind.carrying(id) && carriesScroll(mind, id, s)))
  );
  if (!spell) return [];
  if (!mind.care.knownSpells.has(spell.id)) return learnSpell(mind, spell, places, skill);
  const supply = prepareTraining(
    mind,
    skill,
    [{ kinds: ['Spellbook'], amount: 1 }, ...spell.reagentTypes.map((type) => ({ kinds: [type], amount: 5 }))],
    places
  );
  if (!supply) return [];
  if (!supply.ready) return supply.option ? [supply.option] : [];
  if ((mind.self.mana?.current ?? 0) < spell.mana) return [meditation(mind, skill)];
  return [
    {
      key: 'practise Magery',
      ...practiceWorth(mind, 'Magery', 4),
      consumes: supply.consumes,
      steps: [
        {
          verb: 'practice',
          skill,
          spell: spell.id,
          ...(spell.name === 'Magic Reflection' ? {} : { serial: mind.serial }),
          delay: 4000
        }
      ]
    }
  ];
}

// A scroll it carries for a spell its book lacks (a looted one, say): the first thing it does is
// drop it on the book it carries, and the spell is its own (training-hands.ts learn).
export function learnScrolls(mind: Mind): Option[] {
  const carried = [...mind.belongings().keys()].filter((serial) => mind.carrying(serial));
  if (!carried.some((serial) => isKind(mind.belongings().get(serial)?.name, 'Spellbook'))) return [];
  for (const serial of carried) {
    const name = mind.belongings().get(serial)?.name;
    const spell = spellCatalog.spells.find((s) => isAnyKind(name, typesShowing(scrollOf(s.id) ?? -1)));
    const scroll = spell && scrollOf(spell.id);
    if (!spell || scroll === undefined || mind.care.knownSpells.has(spell.id)) continue;
    return [
      {
        key: `learn ${spell.name}`,
        id: `learn scroll ${serial}`,
        urgent: true,
        value: 0,
        seconds: 3,
        steps: [{ verb: 'learn-spell', spell: spell.id, scroll, probe: false }]
      }
    ];
  }
  return [];
}

// Whether a thing it carries is the scroll of a spell, as its hover names it.
const carriesScroll = (mind: Mind, serial: number, spell: Spell) =>
  isAnyKind(mind.belongings().get(serial)?.name, typesShowing(spell.scroll));
