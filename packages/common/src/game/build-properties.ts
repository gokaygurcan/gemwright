import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import creaturesJson from './creatures.json';
import rulesJson from './rules.json';
import { bodyAt, uncommented } from './rules-source';

// Offline build of properties.json: every line the pinned ServUO can put on a piece of equipment's
// hover (the cliloc numbers its property lists add, the engine's blessed/cursed/insured among them)
// with the client's text for each, and every slayer: its hover line, its family, whether it slays the
// whole family, the creatures it slays and the families opposed to it.
//   bun packages/common/src/game/build-properties.ts --servuo <ServUO> --cliloc <Cliloc.enu>
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { servuo: { type: 'string' }, cliloc: { type: 'string' } }
});
if (!values.servuo || !values.cliloc) throw new Error('--servuo and --cliloc are required');
const root = resolve(values.servuo);

/** Cliloc.enu, uncompressed: a 6-byte header, then per entry a 32-bit number, a flag, a 16-bit length and UTF-8 text. */
function readCliloc(path: string) {
  const data = readFileSync(path);
  const texts = new Map<number, string>();
  let offset = 6;
  while (offset + 7 <= data.length) {
    const number = data.readInt32LE(offset);
    const length = data.readUInt16LE(offset + 5);
    offset += 7;
    if (offset + length > data.length) throw new Error(`${path} is not an uncompressed cliloc file`);
    texts.set(number, data.toString('utf8', offset, offset + length));
    offset += length;
  }
  if (offset !== data.length) throw new Error(`${path} is not an uncompressed cliloc file`);
  return texts;
}
const texts = readCliloc(resolve(values.cliloc));

const sourcesIn = (folder: string) =>
  readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.cs'))
    .map((name) => uncommented(readFileSync(join(root, folder, name), 'utf8')));
// Only what is added to a hover: the bodies of methods given an ObjectPropertyList, as that list.
const equipment = [
  uncommented(readFileSync(join(root, 'Server/Item.cs'), 'utf8')),
  uncommented(readFileSync(join(root, 'Scripts/Misc/AOS.cs'), 'utf8')),
  ...sourcesIn('Scripts/Items/Equipment')
]
  .flatMap((text) =>
    [...text.matchAll(/\(\s*ObjectPropertyList\s+(\w+)[^)]*\)\s*\{/g)].map((match) =>
      bodyAt(text, match.index + match[0].length - 1).replace(new RegExp(`\\b${match[1]}\\.Add\\(`, 'g'), '@@Add(')
    )
  )
  .join('\n');

const numbers = new Set<number>();
for (const [, number] of equipment.matchAll(/@@Add\(\s*(1\d{6})\b(?!\s*\+)/g)) numbers.add(Number(number));
// AosSkillBonuses adds its five skill slots as 1060451 + i.
for (const [, number] of equipment.matchAll(/@@Add\(\s*(1\d{6})\s*\+\s*i\b/g))
  for (let i = 0; i < 5; i++) numbers.add(Number(number) + i);

// A line picked by an enum's value ("1151488 + ((int)m_ItemPower - 1)"): one per value the enum has.
const scripts = sourcesIn('Scripts').join('\n');
const enums = new Map<string, { name: string; value: number }[]>();
for (const [, name = '', body = ''] of scripts.matchAll(/\benum\s+(\w+)\s*(?::\s*\w+\s*)?\{([^}]*)\}/g)) {
  let next = 0;
  enums.set(
    name,
    body.split(',').flatMap((member) => {
      const key = /\w+/.exec(member)?.[0];
      if (!key) return [];
      const value = /=\s*(-?\d+)/.exec(member);
      const at = value ? Number(value[1]) : next;
      next = at + 1;
      // A None value shows no line.
      return key === 'None' ? [] : [{ name: key, value: at }];
    })
  );
}
const typeOf = (member: string) =>
  [...scripts.matchAll(new RegExp(`\\b(\\w+)\\s+(?:m_)?${member.replace(/^m_/, '')}\\s*[;={]`, 'g'))]
    .map(([, type = '']) => type)
    .find((type) => enums.has(type));
// Poison levels are registered, not an enum (Misc/Poison.cs); charges take the plain ones the engine
// names (Poison.Lesser to Poison.Lethal), not a Darkglow or Parasitic one.
const plainPoisons = new Set(
  [
    ...readFileSync(join(root, 'Server/Poison.cs'), 'utf8').matchAll(
      /public\s+static\s+Poison\s+(\w+)\s*\{\s*get\s*\{\s*return\s+GetPoison\("(\w+)"\)/g
    )
  ].flatMap(([, property, name]) => (property === name ? [name] : []))
);
const poisonLevels = [
  ...new Set(
    [...scripts.matchAll(/new\s+PoisonImpl\(\s*"(\w+)"\s*,\s*(\d+)/g)].flatMap(([, name = '', level]) =>
      plainPoisons.has(name) ? [Number(level)] : []
    )
  )
];
// The values a line can take: an enum's, cut to the bound the code checks just before it
// ("if (m_ItemPower <= ItemPower.LegendaryArtifact) ... else ..."), the other side after an else.
const bounded = (values: { name: string; value: number }[], member: string, type: string, before: string) => {
  const guard = [...before.matchAll(new RegExp(`\\b${member}\\s*(<=|<|>=|>)\\s*${type}\\.(\\w+)`, 'g'))].at(-1);
  const limit = guard && values.find((v) => v.name === guard[2])?.value;
  if (!guard || limit === undefined) return values;
  const flip = /\belse\b/.test(before.slice((guard.index ?? 0) + guard[0].length));
  const keep = {
    '<=': (v: number) => v <= limit,
    '<': (v: number) => v < limit,
    '>=': (v: number) => v >= limit,
    '>': (v: number) => v > limit
  }[guard[1] as '<=' | '<' | '>=' | '>'];
  return values.filter((v) => keep(v.value) !== flip);
};
for (const match of equipment.matchAll(/@@Add\(\s*(1\d{6})\s*\+\s*([^,;]+)[,;]/g)) {
  const [, base = '', expression = ''] = match;
  if (/^i$/.test(expression.trim())) continue;
  const member = /([A-Za-z_]\w*)\)*\s*(?:-\s*\d+)?\)*\s*$/.exec(expression)?.[1] ?? '';
  const minus = Number(/-\s*(\d+)/.exec(expression)?.[1] ?? 0);
  const type = typeOf(member);
  const values =
    member === 'Level'
      ? poisonLevels.map((value) => ({ name: '', value }))
      : type
        ? bounded(enums.get(type) ?? [], member, type, equipment.slice(Math.max(0, match.index - 400), match.index))
        : [];
  if (values.length === 0) throw new Error(`No values for ${base} + ${expression}`);
  for (const { value } of values) if (value - minus >= 0) numbers.add(Number(base) + value - minus);
}

// Slayers (Abilities): SlayerName's order picks each one's hover line from SlayerEntry's AOS titles.
const abilities = (name: string) => uncommented(readFileSync(join(root, 'Scripts/Abilities', name), 'utf8'));
const slayerNames = [
  ...(/enum\s+SlayerName\s*\{([^}]*)\}/.exec(abilities('SlayerName.cs'))?.[1] ?? '').matchAll(/\w+/g)
].map(([name]) => name);
const titles = [
  ...(/m_AosTitles\s*=\s*new\s+int\[\]\s*\{([^}]*)\}/.exec(abilities('SlayerEntry.cs'))?.[1] ?? '').matchAll(/\d+/g)
].map(([n]) => Number(n));
const groups = abilities('SlayerGroup.cs');
const creatureNames = creaturesJson.creatures as Record<string, { name: string | null }>;
// A creature is known on screen by its body; one without its own has its base's.
const classes = rulesJson.classes as Record<string, { b?: string; bodies?: number[] }>;
const bodiesOf = (type: string): number[] => {
  for (let at: string | undefined = type; at; at = classes[at]?.b)
    if (classes[at]?.bodies) return classes[at]?.bodies ?? [];
  return [];
};
const slayers = [...groups.matchAll(/new\s+SlayerEntry\s*\(\s*SlayerName\.(\w+)((?:\s*,\s*typeof\(\w+\))*)\s*\)/g)].map(
  (match) => {
    const [, name = '', types = ''] = match;
    const before = groups.slice(0, match.index);
    const owner = [...before.matchAll(/(\w+)\.(Super|Entries)\s*=/g)].at(-1);
    const title = titles[slayerNames.indexOf(name) - 1];
    if (!owner || title === undefined) throw new Error(`Slayer ${name} has no family or title`);
    const creatures = [...new Set([...types.matchAll(/typeof\((\w+)\)/g)].map(([, type = '']) => type))].sort();
    numbers.add(title);
    return {
      name,
      cliloc: title,
      text: texts.get(title) ?? null,
      family: owner[1] as string | null,
      wholeFamily: owner[2] === 'Super',
      creatures: creatures.map((type) => ({ type, name: creatureNames[type]?.name ?? null, bodies: bodiesOf(type) }))
    };
  }
);
// Talisman slayers (Items/Equipment/Talismans/TalismanSlayer.cs): a talisman's line is the one its
// hover names for it (BaseTalisman.cs), else 1072503 + its TalismanSlayerName value; no family.
const talismans = uncommented(readFileSync(join(root, 'Scripts/Items/Equipment/Talismans/TalismanSlayer.cs'), 'utf8'));
const talismanNames = [...(/enum\s+TalismanSlayerName\s*\{([^}]*)\}/.exec(talismans)?.[1] ?? '').matchAll(/\w+/g)].map(
  ([name]) => name
);
const talismanHover = uncommented(
  readFileSync(join(root, 'Scripts/Items/Equipment/Talismans/BaseTalisman.cs'), 'utf8')
);
const namedLines = new Map(
  [
    ...talismanHover.matchAll(
      /(?:==\s*TalismanSlayerName\.(\w+)\s*\)|case\s+TalismanSlayerName\.(\w+)\s*:)\s*list\.Add\(\s*(\d+)\s*\)/g
    )
  ].map(([, ifName, caseName, line]) => [ifName ?? caseName ?? '', Number(line)])
);
// Some take a slayer family's whole list: m_Table[...] = SlayerGroup.Groups[i].Super.Types.
const groupOrder = [
  ...(/m_Groups\s*=\s*new\s+SlayerGroup\[\]\s*\{([^}]*)\}/.exec(groups)?.[1] ?? '').matchAll(/\w+/g)
].map(([family]) => family);
const familyTypes = (index: number) =>
  slayers.find((s) => s.family === groupOrder[index] && s.wholeFamily)?.creatures.map((c) => c.type) ?? [];
const tables: [string, string[]][] = [
  ...[...talismans.matchAll(/m_Table\[TalismanSlayerName\.(\w+)\]\s*=\s*new\s+Type\[\]\s*\{([^}]*)\}/g)].map(
    ([, name = '', types = '']): [string, string[]] => [
      name,
      [...types.matchAll(/typeof\((\w+)\)/g)].map(([, t = '']) => t)
    ]
  ),
  ...[
    ...talismans.matchAll(/m_Table\[TalismanSlayerName\.(\w+)\]\s*=\s*SlayerGroup\.Groups\[(\d+)\]\.Super\.Types/g)
  ].map(([, name = '', index]): [string, string[]] => [name, familyTypes(Number(index))])
];
for (const [name, types] of tables) {
  const cliloc = namedLines.get(name) ?? 1072503 + talismanNames.indexOf(name);
  const creatures = [...new Set(types)].sort();
  numbers.add(cliloc);
  slayers.push({
    name: `Talisman${name}`,
    cliloc,
    text: texts.get(cliloc) ?? null,
    family: null,
    wholeFamily: false,
    creatures: creatures.map((type) => ({ type, name: creatureNames[type]?.name ?? null, bodies: bodiesOf(type) }))
  });
}
const opposition = Object.fromEntries(
  [...groups.matchAll(/(\w+)\.Opposition\s*=\s*new\s+SlayerGroup\[\]\s*\{([^}]*)\}/g)].map(
    ([, family = '', list = '']) => [family, [...list.matchAll(/\w+/g)].map(([f]) => f)]
  )
);

const properties = Object.fromEntries(
  [...numbers]
    .sort((a, b) => a - b)
    .flatMap((number) => {
      const text = texts.get(number);
      return text === undefined ? [] : [[number, text]];
    })
);
const output = new URL('./properties.json', import.meta.url).pathname;
writeFileSync(
  output,
  `${JSON.stringify({ schemaVersion: 1, source: 'ServUO equipment property lists and slayers, client Cliloc.enu', properties, slayers, opposition })}\n`
);
console.log(`${Object.keys(properties).length} properties, ${slayers.length} slayers -> ${output}`);
