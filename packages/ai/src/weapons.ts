import { rangedOf, skillOf } from '@gemwright/common/game/rules';

import { identify, isKind } from './knowledge';

export interface RangedWeapon {
  name: string;
  // Its ammunition's type (Arrow, Bolt).
  ammo: string;
  range: number;
  seconds: number;
}

// A thing as it is seen: its look, colour and hover.
type Seen = { graphic: number; hue?: number; properties?: readonly { cliloc: number; arguments: string }[] };
const typesOf = (item: Seen) => identify({ kind: 'item', ...item });

// A ranged weapon as its hover names it (ServUO BaseRanged: AmmoType, DefMaxRange, MlSpeed).
export function rangedWeapon(item: Seen | undefined): RangedWeapon | undefined {
  if (!item) return undefined;
  const types = typesOf(item);
  const stats = types.map((type) => rangedOf(type));
  const first = stats[0];
  if (!first || stats.some((s) => !s)) return undefined;
  const [ammo, range, seconds] = first;
  return { name: (types[0] ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(), ammo, range, seconds };
}

// Whether a thing is of this kind, as its hover names it (ammunition, a bandage, a potion).
export const isAmmo = (item: Seen, ammo: string) => isKind(typesOf(item).join('/'), ammo);

// An unmodified ML swing estimate; actual damage/ammunition feedback remains authoritative.
export function shootingWindow(weapon: RangedWeapon, stamina: number): number {
  return 1000 + Math.max(5, Math.floor(weapon.seconds * 4 - Math.floor(stamina / 30))) * 250;
}

// The combat skill each weapon skill names (BaseWeapon.DefSkill).
const families: Record<string, string> = {
  Swords: 'Swordsmanship',
  Fencing: 'Fencing',
  Macing: 'Mace Fighting',
  Archery: 'Archery'
};
// The skill a thing is used with as a weapon, as its hover names it; Wrestling for none.
export function familyOf(item: Seen | undefined) {
  if (!item) return 'Wrestling';
  const skills = new Set(typesOf(item).map((type) => families[skillOf(type) ?? ''] ?? 'Wrestling'));
  return skills.size === 1 ? ([...skills][0] ?? 'Wrestling') : 'Wrestling';
}
export const isMelee = (item: Seen) => ['Swordsmanship', 'Fencing', 'Mace Fighting'].includes(familyOf(item));
