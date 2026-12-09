import type { Entity } from '@gemwright/network';

// ServUO Corpse.cs: a player's body turns to bones after 7 minutes (m_DefaultDecayTime) and the
// bones vanish 7 minutes later (m_BoneDecayTime). Its owner, within 2 tiles, opens it and gathers
// everything back at once, worn things worn again ("You quickly gather all of your belongings").
const BODY_MS = 7 * 60_000;
const BONES_MS = 7 * 60_000;
const CORPSE_GRAPHIC = 0x2006;
// TurnToBones: Utility.Random(0xECA, 9).
const isBones = (graphic: number) => graphic >= 0xeca && graphic < 0xeca + 9;

export const GATHERED_CLILOCS = [1062471, 1062472] as const;

/** Where the character died and when (an `own_corpse` belief). */
export interface Death {
  x: number;
  y: number;
  z: number;
  diedAt: number;
}

/** Its remains as they are now: still a body, already bones, or gone (null). */
export function remainsNow(death: Death, now = Date.now()) {
  const age = now - death.diedAt;
  if (age < 0 || age >= BODY_MS + BONES_MS) return null;
  return {
    x: death.x,
    y: death.y,
    z: death.z,
    minutesAgo: Math.floor(age / 60_000),
    form: age < BODY_MS ? ('body' as const) : ('bones' as const)
  };
}

/** Whether an item is the character's own body or bones: by where it died, bearing its name. */
export function isOwnRemains(entity: Entity, name: string, at: { x: number; y: number }) {
  if (entity.kind !== 'item' || !entity.position) return false;
  if (entity.graphic !== CORPSE_GRAPHIC && !isBones(entity.graphic)) return false;
  if (Math.max(Math.abs(entity.position.x - at.x), Math.abs(entity.position.y - at.y)) > 3) return false;
  const named = [entity.name, ...(entity.properties ?? []).map((p) => p.arguments)];
  return named.some((n) => n?.includes(name));
}
