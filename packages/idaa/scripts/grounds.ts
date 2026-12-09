// Builds catalogs/grounds.json, the Trammel hunting grounds, from a ServUO's own spawners
// (Spawns/trammel.xml) and regions (Data/Regions.xml): every spawner of a creature that attacks on
// sight, on the surface and outside the dungeons, on ground the character can stand on; spawners a
// short walk apart make one ground. A ground already named in the catalog keeps its name; another is
// named by what lives there most and where it lies from the nearest city. Deterministic.
//   bun run --cwd packages/idaa generate:grounds --servuo <ServUO> [client files directory]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { parseRegions, regionsAt } from '@gemwright/common/game/regions';
import { creatures } from '@gemwright/common/game/rules';

import worldJson from '../catalogs/world.json';
import { loadTeleporters, loadWay } from '../src/transport';
import { DEFAULT_FILES_DIR, WorldMap } from '../src/world-map';

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: { servuo: { type: 'string' } },
  allowPositionals: true
});
if (!values.servuo) throw new Error('--servuo is required');
const root = resolve(values.servuo);
const map = WorldMap.load(positionals[0] ?? DEFAULT_FILES_DIR);
if (!map) throw new Error(`No client map files in ${positionals[0] ?? DEFAULT_FILES_DIR}`);
const way = loadWay(map, loadTeleporters().links);
const regions = parseRegions(readFileSync(join(root, 'Data/Regions.xml'), 'utf8'));
const hostile = new Map(creatures.filter((c) => c.aggressive).map((c) => [c.type.toLowerCase(), c.type]));

// Spawners this far apart, or nearer, are one ground: about what a player sweeps in one visit.
const JOIN = 40;
// The surface of Trammel ends here; beyond are the dungeons and the lost lands' caves.
const SURFACE = 5120;

interface Spawn {
  x: number;
  y: number;
  z: number;
  kinds: Set<string>;
  // How many it keeps alive at once (its MaxCount), shared by its kinds.
  max: number;
}

const spawns: Spawn[] = [];
for (const [, point = ''] of readFileSync(join(root, 'Spawns/trammel.xml'), 'utf8').matchAll(
  /<Points>([\s\S]*?)<\/Points>/g
)) {
  const field = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(point)?.[1] ?? '';
  if (field('Map') !== 'Trammel') continue;
  const x = Number(field('CentreX'));
  const y = Number(field('CentreY'));
  const z = Number(field('CentreZ'));
  if (x >= SURFACE || regionsAt(regions, 'Trammel', { x, y }).some((r) => r.type === 'DungeonRegion')) continue;
  const kinds = new Set<string>();
  for (const entry of field('Objects2').split(':OBJ=')) {
    const type = hostile.get((entry.split(':')[0] ?? '').split('/')[0]?.trim().toLowerCase() ?? '');
    if (type) kinds.add(type);
  }
  // A spawner at sea, or inside rock, is not ground a character walks to.
  if (kinds.size && way.locate({ x, y, z })) spawns.push({ x, y, z, kinds, max: Number(field('MaxCount')) || 1 });
}
spawns.sort((a, b) => a.x - b.x || a.y - b.y);

// Spawners joined by walking distance between neighbours, a short walk at a time.
const group = spawns.map((_, i) => i);
const root_ = (i: number): number => {
  while (group[i] !== i) i = group[i] as number;
  return i;
};
for (let i = 0; i < spawns.length; i++)
  for (let j = i + 1; j < spawns.length; j++) {
    const a = spawns[i] as Spawn;
    const b = spawns[j] as Spawn;
    if (b.x - a.x > JOIN) break;
    if (Math.abs(a.y - b.y) <= JOIN && way.sameLand(a, b)) group[root_(i)] = root_(j);
  }
const clusters = new Map<number, Spawn[]>();
spawns.forEach((s, i) => {
  clusters.set(root_(i), [...(clusters.get(root_(i)) ?? []), s]);
});

const cities = worldJson.cities.map((c) => {
  const rects = c.area;
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { name: c.name, x: (left + right) / 2, y: (top + bottom) / 2 };
});
const direction = (from: { x: number; y: number }, to: { x: number; y: number }) => {
  const angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
  return ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'][
    Math.round(((angle + 360) % 360) / 45) % 8
  ];
};
const out = resolve(import.meta.dir, '../catalogs/grounds.json');
// The names grounds already go by, so a resident's history of them holds.
const known: { name: string; x: number; y: number }[] = existsSync(out)
  ? JSON.parse(readFileSync(out, 'utf8')).grounds
  : [];
const plural = (type: string) => {
  const words = type.replace(/([a-z])([A-Z])/g, '$1 $2');
  if (/man$/.test(words)) return words.replace(/man$/, 'men');
  if (/f$/.test(words)) return words.replace(/f$/, 'ves');
  if (/(ch|sh|x)$/.test(words)) return `${words}es`;
  if (/[^aeiou]y$/.test(words)) return words.replace(/y$/, 'ies');
  return /s$/.test(words) ? words : `${words}s`;
};

const grounds = [...clusters.values()].map((members) => {
  // How many of each kind could be about: every spawner keeping it, its cap shared among its kinds.
  const share = new Map<string, number>();
  for (const s of members) for (const type of s.kinds) share.set(type, (share.get(type) ?? 0) + s.max / s.kinds.size);
  const centre = members.reduce((best, s) => (s.max > best.max ? s : best));
  const list = [...share].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const old = known.find((g) => Math.max(Math.abs(g.x - centre.x), Math.abs(g.y - centre.y)) <= JOIN);
  const city = cities.reduce((best, c) =>
    Math.hypot(c.x - centre.x, c.y - centre.y) < Math.hypot(best.x - centre.x, best.y - centre.y) ? c : best
  );
  // Named by what lives there when one or two kinds do; a mixed spawn is the wilds.
  const what = list.length <= 2 ? plural(list[0]?.[0] ?? 'Creature') : 'Wilds';
  return {
    name: old?.name ?? `${what} ${direction(city, centre)} of ${city.name}`,
    x: centre.x,
    y: centre.y,
    z: centre.z,
    atOnce: members.reduce((sum, s) => sum + s.max, 0),
    creatures: list.map(([type]) => type)
  };
});
grounds.sort((a, b) => a.name.localeCompare(b.name) || a.x - b.x || a.y - b.y);
const seen = new Map<string, number>();
for (const g of grounds) {
  const n = (seen.get(g.name) ?? 0) + 1;
  seen.set(g.name, n);
  if (n > 1) g.name = `${g.name} ${n}`;
}

writeFileSync(out, `${JSON.stringify({ schemaVersion: 1, facet: 'Trammel', grounds }, null, 2)}\n`);
console.log(`Wrote ${grounds.length} hunting grounds from ${spawns.length} spawners to ${out}`);
