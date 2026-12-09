import propertiesJson from './properties.json';

// Every line the pinned ServUO can put on a piece of equipment's hover, with the client's text, and
// every slayer (properties.json, build-properties.ts).
export interface SlayerTarget {
  type: string;
  name: string | null;
  bodies: number[];
}

export interface Slayer {
  name: string;
  cliloc: number;
  text: string | null;
  /** Its slayer family; a talisman slayer has none. */
  family: string | null;
  /** It slays its whole family, not one kind in it. */
  wholeFamily: boolean;
  creatures: SlayerTarget[];
}

const texts = new Map(Object.entries(propertiesJson.properties).map(([cliloc, text]) => [Number(cliloc), text]));

/** The client's text of a hover line, its arguments as ~1_val~ placeholders; null for no equipment line. */
export const propertyText = (cliloc: number) => texts.get(cliloc) ?? null;

export const SLAYERS: readonly Slayer[] = propertiesJson.slayers;

// A talisman slayer can share its line with a family's (undead): the family's is the one named.
const slayerByCliloc = new Map<number, Slayer>();
for (const s of SLAYERS) if (!slayerByCliloc.has(s.cliloc)) slayerByCliloc.set(s.cliloc, s);

/** The slayer a hover line names, if it names one. */
export const slayerOf = (cliloc: number) => slayerByCliloc.get(cliloc) ?? null;

/** The families each family's slayers are weak against. */
export const SLAYER_OPPOSITION: Readonly<Record<string, readonly string[]>> = propertiesJson.opposition;
