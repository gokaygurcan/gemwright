import creaturesJson from './creatures.json';
import rulesJson from './rules.json';
import type { CreatureFacts } from './rules-creatures';

// The Rules layer: facts of the pinned ServUO (rules.json, build-rules.ts), read through its class
// inheritance as ServUO reads them. Everything the residents know about items, tools, vendors,
// bodies, skills and maps comes from here, not from lists kept by hand.
interface ClassFacts {
  b: string;
  c?: string;
  rw?: [string, number, number];
  i?: string[];
  g?: number[];
  h?: string;
  own?: 1;
  w?: number;
  s?: string;
  r?: 1;
  hue?: number;
  bodies?: number[];
  sb?: string[];
  k?: Record<string, [number, number]>;
  ct?: string[];
  // Its title as its name shows it ("the blacksmith").
  t?: string;
  // The name its hover shows: its own LabelNumber, or a Name it is given.
  l?: number;
  n?: string;
  // Abstract: nothing is one of it, only of its kinds.
  a?: 1;
}
type Tiles = { land: number[]; statics: number[] };
type BySex = { female: number[]; male: number[] };
interface Rules {
  classes: Record<string, ClassFacts>;
  sb: Record<string, { sells: [string, number, number][]; buys: [string, number][] }>;
  reagents: { magery: string[]; necromancy: string[] };
  races: {
    name: string;
    male: number;
    female: number;
    maleGhost: number;
    femaleGhost: number;
    hair: BySex;
    beards: BySex;
    skins: number[];
    hairHues: number[];
  }[];
  skills: { name: string; label: string }[];
  maps: Record<string, { name: string; width: number; height: number }>;
  smallOre: number;
  water: Tiles;
  doors: [number, number][];
  spellScrolls: Record<string, number>;
  manaByCircle: number[];
  world: { roads: number[]; houseKey: number; bodyParts: string[]; fished: string[] };
  stations: { anvils: number[]; forges: number[]; smelting: number[]; heat: number[] };
  resources: { hue: number; cliloc: number; standard?: 1; types: string[] }[];
  harvest: { trees: Tiles; rock: Tiles; ores: { type: string; skill: number; hue: number }[] };
  shrink: Record<string, number>;
}
const data = rulesJson as unknown as Rules;
const classes = data.classes;
const lists = data.sb;
export const races = data.races;
export const ruleSkills = data.skills;
export const ruleMaps = data.maps;
export const reagentNames = data.reagents;
export const smallOre = data.smallOre;
export const fishableWater = data.water;
// What lumberjacking and mining tools work on (Lumberjacking.cs, Mining.cs), and the ores mining yields.
export const harvestTiles = data.harvest;
// Craft resources: each metal, wood and leather, its colour, its hover line and the types made of it.
export const craftResources = data.resources;
// Each door's closed and open graphics (ServUO door classes and Data/Components/doors.txt).
export const doorGraphics = data.doors;
// The scroll of a spell, by the spell's number as clients cast it (ServUO's 0-based id plus one).
export const scrollOf = (spell: number) => data.spellScrolls[spell - 1];
// Mana a Magery spell of a circle (1-8) costs.
export const manaOf = (circle: number) => data.manaByCircle[circle - 1] ?? 0;
// Anvils and forges smiths work at, and the forges ore smelts at (DefBlacksmithy.cs, Ore.cs).
export const anvils: ReadonlySet<number> = new Set(data.stations.anvils);
export const smithingForges: ReadonlySet<number> = new Set(data.stations.forges);
export const smeltingForges: ReadonlySet<number> = new Set(data.stations.smelting);
export const heatSources: ReadonlySet<number> = new Set(data.stations.heat);
// Land a house may not cover, a new house's key, the body parts and bones creatures carry, and the
// things fishing brings up besides fish.
export const houseRoads: ReadonlySet<number> = new Set(data.world.roads);
export const houseKey = data.world.houseKey;
export const bodyParts = data.world.bodyParts;
export const fishedTypes = data.world.fished;
export const spellScrollGraphics: ReadonlySet<number> = new Set(Object.values(data.spellScrolls));
// Trammel's public moongates by ServUO's own name for each (PublicMoongate.cs), typed by their names.
export const moongateList = rulesJson.gates;
// The item a creature shows as a figurine (ServUO ShrinkTable), by body.
export const figurineOf = (body: number): number | undefined => data.shrink[body];

const ancestors = (name: string) => {
  const chain: string[] = [];
  for (let at = name; classes[at] && !chain.includes(at); at = classes[at]?.b ?? '') chain.push(at);
  return chain;
};
// The first fact along the class and its bases.
const inherited = <T>(name: string, pick: (facts: ClassFacts) => T | undefined) => {
  for (const at of ancestors(name)) {
    const value = pick(classes[at] as ClassFacts);
    if (value !== undefined) return value;
  }
  return undefined;
};
// Asked on every decision of every resident: each answer is kept, the rules never changing.
const answers = new Map<string, Map<string, boolean>>();
export const isA = (name: string, root: string) => {
  const known = answers.get(root) ?? new Map<string, boolean>();
  answers.set(root, known);
  let answer = known.get(name);
  if (answer === undefined) {
    answer = ancestors(name).some((at) => at === root || classes[at]?.i?.includes(root)) || classes[name]?.b === root;
    known.set(name, answer);
  }
  return answer;
};
export const kindsOf = (root: string) => Object.keys(classes).filter((name) => isA(name, root));
export const graphicsOf = (name: string): number[] => inherited(name, (f) => (f.g?.length ? f.g : undefined)) ?? [];
export const graphicOf = (name: string) => {
  const graphic = graphicsOf(name)[0];
  if (graphic === undefined) throw new Error(`ServUO rules have no graphic for ${name}`);
  return graphic;
};
// Every graphic of a class and all its kinds.
export const graphicsOfKinds = (root: string): ReadonlySet<number> =>
  new Set([root, ...kindsOf(root)].flatMap((name) => graphicsOf(name)));
let byGraphic: Map<number, string[]> | undefined;
// The classes that declare a graphic, not the kinds that only inherit it.
export const classesShowing = (graphic: number): readonly string[] => {
  if (!byGraphic) {
    byGraphic = new Map();
    for (const [name, facts] of Object.entries(classes))
      for (const g of facts.g ?? []) byGraphic.set(g, [...(byGraphic.get(g) ?? []), name]);
  }
  return byGraphic.get(graphic) ?? [];
};
// The name an item's hover shows (Item.AddNameProperty): the Name it is given, else its label, which
// by default is its graphic's (Item.LabelNumber).
export const nameShown = (name: string, graphic: number): { cliloc: number } | { text: string } =>
  inherited(name, (f) => (f.n !== undefined ? { text: f.n } : f.l !== undefined ? { cliloc: f.l } : undefined)) ?? {
    cliloc: graphic < 0x4000 ? 1020000 + graphic : 1078872 + graphic
  };
let byLook: Map<number, string[]> | undefined;
// Every type that may show a graphic: those that declare it and those a vendor sells under it (a
// blank scroll, whose graphic its constructor passes on).
export const typesLooking = (graphic: number): readonly string[] => {
  if (!byLook) {
    byLook = new Map();
    // Its own graphic or the one it inherits: a greater heal potion shows its base's bottle.
    for (const name of Object.keys(classes))
      if (isA(name, 'Item'))
        for (const shown of graphicsOf(name)) byLook.set(shown, [...(byLook.get(shown) ?? []), name]);
    for (const list of Object.values(lists))
      for (const [type, , shown] of list.sells) byLook.set(shown, [...new Set([...(byLook.get(shown) ?? []), type])]);
  }
  return [...new Set([...classesShowing(graphic), ...(byLook.get(graphic) ?? [])])].filter((type) => !classes[type]?.a);
};
export const baseOf = (name: string) => classes[name]?.b;
export const weightOf = (name: string) => inherited(name, (f) => f.w);
export const hueOf = (name: string) => inherited(name, (f) => f.hue);
export const skillOf = (name: string) => inherited(name, (f) => f.s);
export const gargoyleOnly = (name: string) => ancestors(name).some((at) => classes[at]?.r);
export const bodiesOf = (name: string): number[] => inherited(name, (f) => f.bodies) ?? [];
// The harvest system a class works when used: its own, else its base's, unless it is used its own
// Ranged weapons by graphic: the ammunition each fires, its reach and seconds per shot (ServUO
// BaseRanged classes: AmmoType, DefMaxRange, MlSpeed).
// A ranged weapon's ammunition, reach and seconds per shot (BaseRanged), by type.
export const rangedOf = (name: string) => inherited(name, (f) => f.rw);
export const rangedWeapons = () =>
  kindsOf('BaseRanged').flatMap((type) => {
    const stats = inherited(type, (f) => f.rw);
    return stats
      ? graphicsOf(type).map((graphic) => ({ type, graphic, ammo: stats[0], range: stats[1], seconds: stats[2] }))
      : [];
  });
// The tools that open a craft system's menu (DefAlchemy: the mortar and pestle).
export const craftTools = (system: string): ReadonlySet<number> =>
  new Set(
    Object.keys(classes)
      .filter((name) => inherited(name, (f) => f.c) === system)
      .flatMap(graphicsOf)
  );
// The craft system a tool's own double-click opens (ServUO DefBlacksmithy and the like), if it is
// one: what its menu works on. The kind of thing a player learns from the tool's name.
export const craftSystemOf = (name: string) => inherited(name, (facts) => facts.c);
// way (an OnDoubleClick of its own that names no system: ServUO's Hoe is a BaseAxe that plants).
// Wood is cut with an axe or a hatchet only: ServUO's pole arms (a Scythe) name lumberjacking too.
export function harvestOf(name: string) {
  for (const at of ancestors(name)) {
    const facts = classes[at] as ClassFacts;
    if (facts.h) return facts.h === 'lumberjacking' && !isA(name, 'BaseAxe') ? undefined : facts.h;
    if (facts.own) return undefined;
  }
  return undefined;
}

// What an NPC type sells and buys: its vendor lists (its own, else its base's). A quest giver keeps
// no shop whatever lists its kind names (ServUO MondainQuester: IsActiveVendor false).
export const listsOf = (npc: string): string[] =>
  isA(npc, 'MondainQuester') ? [] : (inherited(npc, (f) => (f.sb?.length ? f.sb : undefined)) ?? []);
export const vendorListNames = Object.keys(lists);
export const sells = (npc: string) =>
  listsOf(npc).flatMap((list) =>
    (lists[list]?.sells ?? []).map(([type, price, graphic]) => ({ type, price, graphic }))
  );
export const buys = (npc: string) =>
  listsOf(npc).flatMap((list) => (lists[list]?.buys ?? []).map(([type, price]) => ({ type, price })));
// What a vendor kind teaches (ServUO BaseCreature, BaseVendor.CanTeach): each skill it is given at
// 60.0 or more, up to a third of it and at most 42.0, as the low and high end of its random range;
// only those its CheckTeach names when it names them (Healer: forensics, healing, spirit speak, swords).
export const teaches = (npc: string): { skill: string; upTo: [number, number] }[] => {
  if (!isA(npc, 'BaseVendor')) return [];
  const given: Record<string, [number, number]> = {};
  for (const at of [...ancestors(npc)].reverse()) Object.assign(given, classes[at]?.k ?? {});
  const only = inherited(npc, (f) => f.ct);
  const third = (v: number) => Math.round(Math.min(42, v / 3) * 10) / 10;
  return Object.entries(given)
    .filter(([skill, [, max]]) => max >= 60 && (!only || only.includes(skill)))
    .map(([skill, [min, max]]) => ({ skill, upTo: [third(Math.max(min, 60)), third(max)] as [number, number] }));
};
// A type's graphics, with any other graphic a vendor list shows it as (SBTanner's Backpack as 0x9B2).
export const graphicsListed = (type: string): ReadonlySet<number> =>
  new Set([
    ...graphicsOf(type),
    ...Object.values(lists).flatMap((list) =>
      list.sells.filter(([sold]) => sold === type).map(([, , graphic]) => graphic)
    )
  ]);
// The graphic a vendor list shows a type as (what a buy offer carries), else its own.
export const soldAs = (type: string) =>
  Object.values(lists)
    .flatMap((list) => list.sells)
    .find(([sold]) => sold === type)?.[2] ?? graphicOf(type);
// The least any shop pays for a type and charges for it (its vendor lists' buy and sell prices).
export function shopPrices(type: string) {
  const all = Object.values(lists);
  const paid = all.flatMap((list) => list.buys.filter(([t]) => t === type).map(([, price]) => price));
  const charged = all.flatMap((list) => list.sells.filter(([t]) => t === type).map(([, price]) => price));
  return { pays: paid.length ? Math.min(...paid) : 0, charges: charged.length ? Math.min(...charged) : 0 };
}
// Every type some vendor list buys back.
export const boughtTypes: ReadonlySet<string> = new Set(
  Object.values(lists).flatMap((list) => list.buys.map(([type]) => type))
);
// Every NPC type with vendor lists, banking or healing.
export const npcTypes = Object.keys(classes).filter(
  (name) => listsOf(name).length || isA(name, 'Banker') || name === 'Banker' || isA(name, 'BaseHealer')
);
// The townspeople (town criers too), and the creatures that look like people, a title names ("the
// blacksmith": Blacksmith, "the brigand": Brigand), as their hover shows it.
export const titled = (title: string) => {
  const shown = title
    .trim()
    .toLowerCase()
    .replace(/guildmistress$/, 'guildmaster');
  return [...new Set([...npcTypes, 'TownCrier', ...creatures.map((c) => c.type)])].filter(
    (type) => classes[type]?.t === shown
  );
};
export const banks = (npc: string) => npc === 'Banker' || isA(npc, 'Banker');
export const heals = (npc: string) => isA(npc, 'BaseHealer');
// Every ServUO creature's facts (rules-creatures.ts) with the bodies it wears and whether it is ridden.
export const creatures = Object.entries(
  (creaturesJson as unknown as { creatures: Record<string, CreatureFacts> }).creatures
).map(([type, facts]) => ({
  type,
  ...facts,
  bodies: bodiesOf(type),
  mount: isA(type, 'BaseMount')
}));
