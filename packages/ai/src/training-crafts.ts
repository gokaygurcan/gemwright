import { readFileSync } from 'node:fs';

import { carpentryTools, scribesPens, spellbook, tinkerTools } from '@gemwright/common/game/items';
import { manaOf } from '@gemwright/common/game/rules';

import { identify } from './knowledge';
import type { Mind } from './mind';
import type { Option } from './options';
import { packageRoot } from './paths';
import type { Places } from './planning';
import { prepareSpell } from './training-spells';
import { prepareTraining, type Supply } from './training-supplies';

interface Recipe {
  name: string;
  group: number;
  label: number;
  min: number;
  max: number;
  amount: number;
  pays: number;
  material?: number;
  extra?: { graphic: number; amount: number }[];
  spell?: number;
  graphic?: number;
}
interface Craft {
  graphic: number;
  recipes: Recipe[];
}
const crafts = new Map<string, Craft>();
const profiles: Record<string, { catalog: string; tools: ReadonlySet<number> }> = {
  Tinkering: { catalog: 'tinkering', tools: tinkerTools },
  Carpentry: { catalog: 'carpentry', tools: carpentryTools },
  Inscribe: { catalog: 'inscription', tools: scribesPens }
};

export function craftPractice(mind: Mind, skill: string, placesAbout: Places): Option[] {
  const profile = profiles[skill];
  if (!profile) return [];
  let craft = crafts.get(skill);
  if (!craft) {
    craft = JSON.parse(readFileSync(new URL(`catalogs/crafts/${profile.catalog}.json`, packageRoot), 'utf8')) as Craft;
    crafts.set(skill, craft);
  }
  const level = mind.self.skills.get(skill)?.base ?? 0;
  const allowed = craft.recipes.filter(
    (r) => r.min <= level && level < r.max && (!r.spell || mind.care.knownSpells.has(r.spell))
  );
  const recipe = allowed.filter((r) => r.pays > 0).at(-1) ?? allowed.at(-1);
  if (!recipe && skill === 'Inscribe') return prepareSpell(mind, placesAbout, level);
  if (!recipe) return [];
  // A recipe's label names what it makes (an item name cliloc, 1020000 plus its graphic).
  const product = new Set(identify({ kind: 'item', graphic: recipe.label - 1020000 }));
  // A session's worth: as many as its pack can hold of what it makes (each a thing of its own, and
  // heavier than what it is made of), counted from what one is seen to weigh; until then, one.
  const material = recipe.material ?? craft.graphic;
  const each = [...product].map((type) => mind.unitWeight(type)).find((weight) => weight !== undefined);
  const weight = mind.self.weight;
  const slots = mind.packCapacity.max - mind.packCapacity.count - 1;
  // Only a stock in its bank makes a session: bought, it is bought a craft at a time.
  const stocked = [...mind.belongings()].some(([serial]) => mind.banked(serial) && mind.graphicOf(serial) === material);
  const session =
    each === undefined || !weight || !stocked
      ? 1
      : Math.max(
          1,
          Math.min(
            slots,
            Math.floor(
              (weight.max - weight.current) /
                Math.max(each, (mind.unitWeight(materialName(material)) ?? 0) * recipe.amount)
            )
          )
        );
  const needs: Supply[] = [
    {
      graphics: [...profile.tools],
      amount: 1,
      system: skill === 'Tinkering' ? 'DefTinkering' : skill === 'Carpentry' ? 'DefCarpentry' : 'DefInscription'
    },
    { graphics: [material], amount: recipe.amount * session, plain: skill !== 'Inscribe' },
    ...(recipe.extra ?? []).map((n) => ({ graphics: [n.graphic], amount: n.amount }))
  ];
  if (recipe.spell) needs.push({ graphics: [spellbook], amount: 1 });
  const supply = prepareTraining(mind, skill, needs, placesAbout);
  if (!supply) return [];
  const crafting = {
    verb: 'craft' as const,
    skill,
    tools: [...profile.tools],
    group: recipe.group,
    label: recipe.label,
    spell: recipe.spell
  };
  // Taken from its bank, practised there, and what is left put back before it turns to anything else.
  const taken = supply.option?.steps.flatMap((s) => (s.verb === 'withdraw' ? s.items : [])) ?? [];
  const stock = taken.filter((serial) => mind.graphicOf(serial) === material);
  if (!supply.ready && supply.option && stock.length && !supply.option.steps.some((s) => s.verb === 'buy'))
    return [
      {
        ...supply.option,
        seconds: supply.option.seconds + 3 * session,
        steps: [
          ...supply.option.steps,
          ...Array.from({ length: session }, () => crafting),
          { verb: 'say', text: 'bank' },
          { verb: 'deposit', items: stock }
        ]
      }
    ];
  if (!supply.ready) return supply.option ? [supply.option] : [];
  const mana = recipe.spell ? manaOf(Math.ceil(recipe.spell / 8)) : 0;
  if ((mind.self.mana?.current ?? 0) < mana)
    return [
      {
        key: `recover mana for ${skill}`,
        value: mind.temper.diligence,
        seconds: 3,
        steps: [{ verb: 'rest', seconds: 3 }]
      }
    ];
  // What it already carries of what it makes, unsold, is gold still to collect, and each more piece
  // is worth less.
  const unsold = [...mind.belongings()]
    .filter(([serial, item]) => mind.carrying(serial) && item.name.split('/').some((type) => product.has(type)))
    .reduce((sum, [, item]) => sum + item.amount, 0);
  return [
    {
      key: `practise ${skill}`,
      id: `practice craft ${skill} ${recipe.label}`,
      value: mind.temper.diligence / (1 + unsold),
      seconds: 3,
      consumes: supply.consumes,
      steps: [crafting]
    }
  ];
}

// What a material is called once in hand, for the weight of one.
function materialName(graphic: number) {
  return identify({ kind: 'item', graphic }).join('/');
}
