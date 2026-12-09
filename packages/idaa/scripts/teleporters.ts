// Writes catalogs/teleporters.json from a ServUO Data/teleporters.csv: its Trammel rows, a two-way
// row as both directions. Usage: bun run generate:teleporters <path/to/teleporters.csv>
import { readFileSync, writeFileSync } from 'node:fs';

import type { TeleporterLink } from '../src/way';
import { TELEPORTERS_CATALOG } from '../src/way';

const source = process.argv[2];
if (!source) throw new Error('Usage: bun run generate:teleporters <path/to/ServUO/Data/teleporters.csv>');

const links: TeleporterLink[] = [];
for (const raw of readFileSync(source, 'utf8').split('\n')) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const f = line.split(',');
  if (f.length < 9 || f[3] !== 'Trammel' || f[7] !== 'Trammel') continue;
  const from = { x: Number(f[0]), y: Number(f[1]), z: Number(f[2]) };
  const to = { x: Number(f[4]), y: Number(f[5]), z: Number(f[6]) };
  if ([from.x, from.y, from.z, to.x, to.y, to.z].some(Number.isNaN)) continue;
  links.push({ from, to });
  if (f[8] === 'True') links.push({ from: to, to: from });
}

writeFileSync(TELEPORTERS_CATALOG, `[\n${links.map((l) => `  ${JSON.stringify(l)}`).join(',\n')}\n]\n`);
console.log(`Wrote ${links.length} Trammel teleporter links to ${TELEPORTERS_CATALOG}`);
