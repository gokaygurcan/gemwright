import type { WorldView } from '@gemwright/network';

/** A blow the character took: how much, from whom, and whether by spell or in melee. */
export interface Strike {
  amount: number;
  attacker: number | null;
  by: 'spell' | 'melee' | 'unknown';
  graphic?: number;
  at: number;
}

// Server packets for one blow arrive within a few hundred milliseconds of each other.
const SAME_BLOW_MS = 1500;
// A spell lands up to a few seconds after its caster begins.
const CAST_MS = 4000;
const SIGHT = 18;

/**
 * The newest damage the character took after `since`, and who dealt it: the source of an effect
 * sent at it (a spell bolt), else a mobile beside it that just animated (a swing), else the nearest
 * mobile beside it.
 */
export function readStrike(world: WorldView, since: number): Strike | null {
  const self = world.serial;
  if (self === null) return null;
  const damage = world.damage.get(self);
  if (!damage || damage.at <= since) return null;

  const effect = world.effects.get(self);
  if (effect && Math.abs(damage.at - effect.at) <= SAME_BLOW_MS) {
    return { amount: damage.amount, attacker: effect.source, by: 'spell', graphic: effect.graphic, at: damage.at };
  }

  const here = world.position;
  const beside = here
    ? [...world.entities.values()].filter(
        (e) =>
          e.kind === 'mobile' &&
          e.serial !== self &&
          e.position &&
          Math.max(Math.abs(e.position.x - here.x), Math.abs(e.position.y - here.y)) <= 2
      )
    : [];
  const swinging = beside.find((e) => {
    const animation = world.animations.get(e.serial);
    return animation !== undefined && Math.abs(damage.at - animation.at) <= SAME_BLOW_MS;
  });
  const attacker = swinging ?? beside[0];
  if (attacker) return { amount: damage.amount, attacker: attacker.serial, by: 'melee', at: damage.at };
  // Nobody beside it: a spell placed on it names no caster, but the one that just cast is in sight.
  const caster = here
    ? [...world.entities.values()]
        .filter(
          (e) =>
            e.kind === 'mobile' &&
            e.serial !== self &&
            e.position &&
            Math.max(Math.abs(e.position.x - here.x), Math.abs(e.position.y - here.y)) <= SIGHT
        )
        .map((e) => ({ e, a: world.animations.get(e.serial) }))
        .filter(({ a }) => a !== undefined && a.at <= damage.at + SAME_BLOW_MS && damage.at - a.at <= CAST_MS)
        .sort((x, y) => (y.a?.at ?? 0) - (x.a?.at ?? 0))[0]?.e
    : undefined;
  return {
    amount: damage.amount,
    attacker: caster?.serial ?? null,
    by: caster ? 'spell' : 'unknown',
    at: damage.at
  };
}

/** How strong the character is, as one number: its skills and its strength and dexterity. */
export function characterStrength(world: WorldView): number {
  let total = (world.status?.strength ?? 0) + (world.status?.dexterity ?? 0);
  for (const skill of world.skills.values()) total += skill.value;
  return total;
}
