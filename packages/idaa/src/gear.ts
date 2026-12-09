import { isDeathRobe } from '@gemwright/common/game/items';
import { LAYERS } from '@gemwright/common/game/layers';
import { gargoyleOnly, isA, skillOf, typesLooking } from '@gemwright/common/game/rules';
import { skillId, skillLabel } from '@gemwright/common/game/skills';
import { type Entity, Layer } from '@gemwright/network';

// What each line of an item's properties means, by its localization number, as ServUO writes them
// (BaseArmor/BaseWeapon/BaseClothing GetProperties) on this Age of Shadows-rules shard, and as the
// UO wiki (uo.com Magic Item Properties) explains them, with the caps it states. Resists cap at 70%.
const MEANINGS: Record<number, [name: string, meaning: string]> = {
  1060448: ['physical resist %', 'less damage from weapons and most monster melee; matters most for a fighter'],
  1060447: ['fire resist %', 'less damage from fire spells and fire breath'],
  1060445: ['cold resist %', 'less damage from cold attacks'],
  1060449: ['poison resist %', 'less damage from poison spells and poisonous attacks'],
  1060446: ['energy resist %', 'less damage from energy spells such as lightning'],
  1060639: ['durability', 'hits left before it breaks for good; low means it will be lost soon'],
  1061170: ['strength requirement', 'it cannot be worn or held with less strength than this'],
  1060435: ['lower requirements %', 'lowers the strength needed to use it; 100% removes it'],
  1061168: ['weapon damage', 'damage range of one hit before skills and bonuses'],
  1061167: ['weapon speed', 'seconds between swings; lower is faster'],
  1061169: ['range', 'tiles it reaches'],
  1061171: ['two-handed weapon', 'needs both hands: no shield with it'],
  1061824: ['one-handed weapon', 'leaves a hand free for a shield'],
  1061172: ['skill required: swordsmanship', 'trains and uses Swordsmanship'],
  1061173: ['skill required: mace fighting', 'trains and uses Mace Fighting'],
  1061174: ['skill required: fencing', 'trains and uses Fencing'],
  1061175: ['skill required: archery', 'trains and uses Archery'],
  1060401: ['damage increase %', 'more damage per weapon hit (total capped at 100)'],
  1060415: ['hit chance increase %', 'hits land more often (total capped at 45)'],
  1060408: ['defense chance increase %', 'enemy blows miss more often (total capped at 45)'],
  1060486: ['swing speed increase %', 'swings come faster (total capped at 60)'],
  1060485: ['strength bonus', 'adds strength while worn: more hits and carrying weight'],
  1060409: ['dexterity bonus', 'adds dexterity while worn: more stamina and faster swings'],
  1060432: ['intelligence bonus', 'adds intelligence while worn: more mana'],
  1060431: ['hit point increase', 'more maximum hits while worn'],
  1060484: ['stamina increase', 'more maximum stamina while worn'],
  1060439: ['mana increase', 'more maximum mana while worn'],
  1060444: ['hit point regeneration', 'hits come back faster (total capped at 18)'],
  1060443: ['stamina regeneration', 'stamina comes back faster (total capped at 24)'],
  1060440: ['mana regeneration', 'mana comes back faster'],
  1060442: ['reflect physical damage %', 'part of melee damage taken is dealt back to the attacker'],
  1060436: ['luck', 'more and better magic loot from monsters killed'],
  1060450: ['self repair', 'chance to regain durability each time it takes damage'],
  1060437: ['mage armor', 'removes the armor penalty to meditation and stealth'],
  1060482: ['spell channeling', 'spells can be cast while holding it'],
  1060441: ['night sight', 'sees in the dark while worn'],
  1060412: ['faster cast recovery', 'less wait between spells (total capped at 6)'],
  1060413: ['faster casting', 'spells cast faster, a quarter second per point (capped at 2 for Magery)'],
  1060483: ['spell damage increase %', 'spells deal more damage'],
  1060433: ['lower mana cost %', 'spells cost less mana (total capped at 40)'],
  1060434: ['lower reagent cost %', 'chance a spell uses no reagents'],
  1060411: ['enhance potions %', 'potions work better (total capped at 50)'],
  1060636: ['exceptional', 'crafted with extra quality: better resists or damage'],
  1061078: ['artifact rarity', 'a rare artifact, usually valuable'],
  1060400: ['use best weapon skill', 'uses whichever weapon skill is highest'],
  1060422: ['hit life leech %', 'part of damage dealt comes back as hits'],
  1060427: ['hit mana leech %', 'part of damage dealt comes back as mana'],
  1060430: ['hit stamina leech %', 'part of damage dealt comes back as stamina'],
  1060424: ['hit lower attack %', 'chance a hit lowers the target hit chance'],
  1060425: ['hit lower defense %', 'chance a hit lowers the target defense'],
  1075210: ['increased karma loss %', 'loses more karma; a cursed item'],
  1075086: ['elves only', 'only an elf can wear it'],
  1072789: ['weight', 'stones it adds to what is carried'],
  1076187: ['antique', 'loses durability when hit far more often (80% of hits instead of 25%)'],
  1116209: ['brittle', 'its durability can never be raised again'],
  1151491: ['major magic item', 'a rarity label only'],
  1113696: ['casting focus %', 'chance a spell is not interrupted by a blow']
};
for (const [cliloc, kind] of [
  [1113593, 'fire'],
  [1113594, 'cold'],
  [1113595, 'poison'],
  [1113596, 'energy'],
  [1113597, 'kinetic'],
  [1113598, 'damage']
] as const)
  MEANINGS[cliloc] = [
    `${kind} eater %`,
    `part of ${kind === 'kinetic' ? 'physical' : kind === 'damage' ? 'all' : kind} damage taken heals instead`
  ];
for (const [cliloc, kind] of [
  [1060420, 'fireball'],
  [1060423, 'lightning'],
  [1060426, 'magic arrow'],
  [1060421, 'harm'],
  [1060417, 'dispel'],
  [1060416, 'cold area'],
  [1060418, 'energy area'],
  [1060419, 'fire area'],
  [1060428, 'physical area'],
  [1060429, 'poison area']
] as const)
  MEANINGS[cliloc] = [`hit ${kind} %`, `chance a hit also casts ${kind} on the target`];

// Armor classes that leave meditation whole or halved (ServUO DefMedAllowance All and Half); every
// other armor slows mana regeneration by its full rating (RegenRates.GetArmorMeditationValue).
const MEDITATION_ALL = [
  'Circlet',
  'ElvenGlasses',
  'FemaleLeafChest',
  'FemaleLeatherChest',
  'GargishClothArmor',
  'GargishGlasses',
  'GemmedCirclet',
  'Glasses',
  'GlovesOfMining',
  'LeafArms',
  'LeafChest',
  'LeafGloves',
  'LeafGorget',
  'LeafLegs',
  'LeafTonlet',
  'LeatherArms',
  'LeatherBustierArms',
  'LeatherCap',
  'LeatherChest',
  'LeatherDo',
  'LeatherGorget',
  'LeatherHaidate',
  'LeatherHiroSode',
  'LeatherJingasa',
  'LeatherLegs',
  'LeatherMempo',
  'LeatherNinjaHood',
  'LeatherNinjaJacket',
  'LeatherNinjaMitts',
  'LeatherNinjaPants',
  'LeatherShorts',
  'LeatherSkirt',
  'LeatherSuneate',
  'RoyalCirclet'
];
const MEDITATION_HALF = [
  'FemaleStuddedChest',
  'HideChest',
  'HideFemaleChest',
  'HideGloves',
  'HideGorget',
  'HidePants',
  'HidePauldrons',
  'StuddedArms',
  'StuddedBustierArms',
  'StuddedChest',
  'StuddedGloves',
  'StuddedGorget',
  'StuddedLegs'
];
const meditationOf = (type: string) =>
  MEDITATION_ALL.some((c) => isA(type, c) || type === c)
    ? 'does not slow mana regeneration'
    : MEDITATION_HALF.some((c) => isA(type, c) || type === c)
      ? 'slows mana regeneration by half'
      : 'slows mana regeneration (armor that blocks meditation)';

export type GearLine = {
  property: string;
  value: string | null;
  meaning: string;
};

/** An item's properties, each with what it means; unknown lines are kept as written. */
export function describeGear(item: Entity): { lines: GearLine[]; meditation: string | null } {
  const lines: GearLine[] = [];
  for (const prop of item.properties?.slice(1) ?? []) {
    const known = MEANINGS[prop.cliloc];
    const value = prop.arguments.replace(/\t+/g, ' / ').trim() || null;
    // AosSkillBonuses: 1060451-1060455 with "#<skill name cliloc>\t<bonus>", names from 1044060.
    const bonus = /^#(\d+)\t(-?[\d.]+)$/.exec(prop.arguments);
    if (prop.cliloc >= 1060451 && prop.cliloc <= 1060455 && bonus) {
      const skill = skillLabel(Number(bonus[1]) - 1044060);
      lines.push({ property: `${skill} bonus`, value: bonus[2] ?? null, meaning: `adds to ${skill} while worn` });
    } else if (known) lines.push({ property: known[0], value, meaning: known[1] });
    else lines.push({ property: `property ${prop.cliloc}`, value, meaning: 'not known' });
  }
  const armor = typesLooking(item.graphic).find((type) => isA(type, 'BaseArmor'));
  const mage = item.properties?.some((p) => p.cliloc === 1060437 || p.cliloc === 1060482);
  const meditation = !armor ? null : mage ? 'does not slow mana regeneration' : meditationOf(armor);
  return { lines, meditation };
}

/**
 * What a piece asks of the character set against what it has: the weapon skill it trains and the
 * strength it needs. A piece for a skill it never trained, or too heavy to wear, is of no use to it.
 */
export function fitFor(
  lines: readonly GearLine[],
  skills: readonly { name: string; value: number }[],
  strength: number | null
) {
  const fit: string[] = [];
  for (const line of lines) {
    const skill = /^skill required: (.+)$/.exec(line.property)?.[1];
    if (skill) {
      const has = skills.find((s) => s.name.toLowerCase() === skill);
      fit.push(
        has
          ? `uses ${has.name}, which the character has at ${has.value}`
          : `uses ${skill}, which the character has not trained: it would miss most blows with it, whatever its magic, so it is worth only its price`
      );
    }
    const needs = line.property === 'strength requirement' ? Number(line.value) : Number.NaN;
    if (strength !== null && Number.isFinite(needs))
      fit.push(
        needs > strength
          ? `needs ${needs} strength and the character has ${strength}: it cannot wear or hold it`
          : `needs ${needs} strength, within the character's ${strength}`
      );
  }
  return fit;
}

export const isWeapon = (graphic: number) => typesLooking(graphic).some((type) => isA(type, 'BaseWeapon'));

/** The weapon in hand: either hand layer may hold a shield instead. */
export const heldWeapon = (worn: readonly Entity[]) =>
  worn.find((e) => (e.layer === Layer.OneHanded || e.layer === Layer.TwoHanded) && isWeapon(e.graphic));

const numbers = (value: string | null) => (value?.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

/** A weapon's average damage per second from its damage range and swing speed, when both are shown. */
function damagePerSecond(lines: readonly GearLine[]) {
  const damage = numbers(lines.find((l) => l.property === 'weapon damage')?.value ?? null);
  const speed = numbers(lines.find((l) => l.property === 'weapon speed')?.value ?? null)[0];
  if (damage.length < 2 || !speed) return null;
  return Math.round((((damage[0] ?? 0) + (damage[1] ?? 0)) / 2 / speed) * 10) / 10;
}

/**
 * Two pieces for one place, side by side in short sentences: what only one of them has, and where
 * they differ. A weak model compares these; it cannot be trusted to compare two long lists.
 */
export function compareGear(
  candidate: Entity,
  worn: Entity,
  names: readonly [string, string] = ['new one', 'worn one']
): string[] {
  const [one, other] = names;
  const a = describeGear(candidate);
  const b = describeGear(worn);
  const of = (lines: readonly GearLine[]) => new Map(lines.map((l) => [l.property, l]));
  const mine = of(a.lines);
  const theirs = of(b.lines);
  const said: string[] = [];
  for (const [property, line] of mine) {
    const that = theirs.get(property);
    if (!that) said.push(`only the ${one} has ${property}${line.value ? ` ${line.value}` : ''} (${line.meaning})`);
    else if (that.value !== line.value)
      said.push(`${property}: ${one} ${line.value ?? 'yes'}, ${other} ${that.value ?? 'yes'} (${line.meaning})`);
  }
  for (const [property, line] of theirs)
    if (!mine.has(property))
      said.push(`only the ${other} has ${property}${line.value ? ` ${line.value}` : ''} (${line.meaning})`);
  const dpsOne = damagePerSecond(a.lines);
  const dpsOther = damagePerSecond(b.lines);
  if (dpsOne !== null && dpsOther !== null)
    said.push(`average weapon damage per second before bonuses: ${one} ${dpsOne}, ${other} ${dpsOther}`);
  if (a.meditation !== b.meditation && (a.meditation || b.meditation))
    said.push(
      `mana regeneration: ${one} ${a.meditation ?? 'no effect'}, ${other} ${b.meditation ?? 'no effect'} (mana comes back slower while worn; matters most to one who casts spells and meditates)`
    );
  return said;
}

const NOT_WORN_PLACES: ReadonlySet<number> = new Set([
  LAYERS.backpack,
  LAYERS.hair,
  LAYERS.facialHair,
  LAYERS.mount,
  LAYERS.bank,
  LAYERS.shopBuy,
  LAYERS.shopResale,
  LAYERS.shopSell,
  LAYERS.secureTrade
]);
const PLACE_NAMES = new Map<number, string>(
  Object.entries(LAYERS).map(([name, layer]) => [layer, name.replace(/([A-Z])/g, ' $1').toLowerCase()])
);
export const placeName = (layer: number) => PLACE_NAMES.get(layer) ?? `layer ${layer}`;

/** A place on the body with nothing worn there, and the pack items that go there. */
export interface OpenSlot {
  layer: number;
  items: Entity[];
}

/**
 * Whether a piece in the pack is offered for an empty place on the body. One taken off for another
 * is (nothing is worn there to swap it with); one chosen against there or that would not go on is not.
 */
export const offeredForEmpty = (item: Entity, sets: { notWorn: ReadonlySet<number> }) =>
  !isDeathRobe(item) && !sets.notWorn.has(item.serial);

/**
 * Places on the body left empty while the pack holds something that goes there: news for the
 * character to judge, like a new find. `skip` leaves out items it may not or chose not to wear.
 */
export function openSlots(
  worn: readonly Entity[],
  pack: readonly Entity[],
  layerOf: (graphic: number) => number | null,
  skip: (item: Entity) => boolean,
  /** A worn piece that holds its place for nothing (not for the character): the place is open. */
  holdsNothing: (worn: Entity) => boolean = () => false
): OpenSlot[] {
  const taken = new Set(worn.filter((w) => !holdsNothing(w)).map((w) => w.layer));
  const slots = new Map<number, Entity[]>();
  for (const item of pack) {
    const layer = layerOf(item.graphic);
    if (layer === null || NOT_WORN_PLACES.has(layer) || taken.has(layer) || skip(item)) continue;
    slots.set(layer, [...(slots.get(layer) ?? []), item]);
  }
  return [...slots].map(([layer, items]) => ({ layer, items }));
}

// Hover lines that name who may use a piece (ServUO BaseWeapon/BaseArmor AddProperty).
const SKILL_LINES: Record<number, string> = {
  1061172: 'Swordsmanship',
  1061173: 'Mace Fighting',
  1061174: 'Fencing',
  1061175: 'Archery'
};
const ELVES_ONLY = 1075086;
const GARGOYLES_ONLY = 1111709;

export function weaponSkillOf(piece: Entity) {
  const shown = piece.properties?.map((p) => SKILL_LINES[p.cliloc]).find(Boolean);
  const ruled = typesLooking(piece.graphic).map(skillOf).find(Boolean);
  return shown ?? (ruled ? skillLabel(skillId(ruled)) : undefined);
}

/**
 * A piece that is no use to the character whatever its magic: a weapon of another fighting skill
 * than its own, or one only another race can wear or wield. Sold or dropped, never kept.
 */
export function notForHer(piece: Entity, who: { weaponSkill: string | null; race: string | null }) {
  const lines = (piece.properties ?? []).map((p) => p.cliloc);
  const types = typesLooking(piece.graphic);
  const skill = weaponSkillOf(piece);
  if (skill && who.weaponSkill && skill !== who.weaponSkill) return true;
  if (who.race !== 'Elf' && lines.includes(ELVES_ONLY)) return true;
  if (who.race !== 'Gargoyle' && (lines.includes(GARGOYLES_ONLY) || types.some((t) => gargoyleOnly(t)))) return true;
  return false;
}

const FIGHTING_SKILLS = ['Swordsmanship', 'Mace Fighting', 'Fencing', 'Archery'];

/** Who the character is to its gear: its best fighting skill, and its race from its body. */
export function whoWears(
  skills: Iterable<{ name: string; value: number }>,
  body: number | undefined,
  races: readonly { name: string; male: number; female: number }[]
) {
  const fighting = [...skills].filter((s) => FIGHTING_SKILLS.includes(s.name) && s.value > 0);
  const best = fighting.sort((a, b) => b.value - a.value)[0];
  return {
    weaponSkill: best?.name ?? null,
    race: races.find((r) => r.male === body || r.female === body)?.name ?? null
  };
}

/** Whether a place on the body holds gear (not the backpack, hair, a mount or the bank box). */
export const wearsAsGear = (layer: number) => layer > 0 && !NOT_WORN_PLACES.has(layer);

/**
 * What else must leave the hands for a piece to go on: a two-handed weapon needs the other hand
 * free, and a one-handed weapon or shield cannot join a two-handed weapon. Null when nothing clashes.
 */
export function handsClash<T extends { graphic: number; layer?: number }>(
  graphic: number,
  layer: number,
  worn: readonly T[]
): T | null {
  if (layer === 2 && isWeapon(graphic)) return worn.find((w) => w.layer === 1) ?? null;
  if (layer === 1) return worn.find((w) => w.layer === 2 && isWeapon(w.graphic)) ?? null;
  return null;
}
