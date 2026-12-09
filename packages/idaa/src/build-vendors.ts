import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { buys, npcTypes } from '@gemwright/common/game/rules';

// Offline build of catalogs/vendors.json from a ServUO's Spawns/trammel.xml (what `[createworld`
// places): every spawner of a townsperson who buys something, where a player who read the wiki
// knows to find a shop. Deterministic: the same ServUO gives the same file.
//   bun packages/idaa/src/build-vendors.ts --servuo <ServUO>
export interface VendorSpot {
  type: string;
  x: number;
  y: number;
  z: number;
  range: number;
}

const byLowerName = new Map(npcTypes.filter((t) => buys(t).length > 0).map((t) => [t.toLowerCase(), t]));

export function parseVendorSpots(xml: string): VendorSpot[] {
  return parseSpots(xml).vendors;
}

/** Shopkeepers who buy, and the spots bankers stand around ("bank" is heard within 12 tiles of one). */
export function parseSpots(xml: string): { vendors: VendorSpot[]; bankers: VendorSpot[] } {
  const spots: VendorSpot[] = [];
  const bankers: VendorSpot[] = [];
  for (const [, point = ''] of xml.matchAll(/<Points>([\s\S]*?)<\/Points>/g)) {
    const field = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(point)?.[1] ?? '';
    if (field('Map') !== 'Trammel') continue;
    const kinds = field('Objects2')
      .split(':OBJ=')
      .map((entry) => (entry.split(':')[0] ?? '').split('/')[0]?.trim().toLowerCase() ?? '');
    if (kinds.includes('banker'))
      bankers.push({
        type: 'Banker',
        x: Number(field('CentreX')),
        y: Number(field('CentreY')),
        z: Number(field('CentreZ')),
        range: Number(field('Range')) || 0
      });
    for (const kind of new Set(kinds)) {
      const type = byLowerName.get(kind);
      if (type)
        spots.push({
          type,
          x: Number(field('CentreX')),
          y: Number(field('CentreY')),
          z: Number(field('CentreZ')),
          range: Number(field('Range')) || 0
        });
    }
  }
  const order = (a: VendorSpot, b: VendorSpot) => a.type.localeCompare(b.type) || a.x - b.x || a.y - b.y || a.z - b.z;
  return { vendors: spots.sort(order), bankers: bankers.sort(order) };
}

if (import.meta.main) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { servuo: { type: 'string' } } });
  if (!values.servuo) throw new Error('--servuo is required');
  const { vendors, bankers } = parseSpots(readFileSync(join(resolve(values.servuo), 'Spawns/trammel.xml'), 'utf8'));
  const out = resolve(import.meta.dir, '../catalogs/vendors.json');
  writeFileSync(out, `${JSON.stringify({ schemaVersion: 1, facet: 'Trammel', vendors, bankers }, null, 2)}\n`);
  console.log(`Wrote ${vendors.length} vendor spots and ${bankers.length} banker spots to ${out}`);
}
