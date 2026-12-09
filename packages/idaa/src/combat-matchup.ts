import { isA, typesLooking } from '@gemwright/common/game/rules';
import { skillId } from '@gemwright/common/game/skills';
import { type Entity, Layer, type WorldView } from '@gemwright/network';

import { weaponSkillOf } from './gear';
import type { lookupCreature } from './knowledge';

type Creature = NonNullable<ReturnType<typeof lookupCreature>>;

const swingSeconds = (speed: number, stamina: number, increase = 0) =>
  Math.max(5, Math.floor(((speed * 4 - Math.floor(stamina / 30)) * 100) / (100 + increase))) / 4;

const hitChance = (attackSkill: number, defenseSkill: number, attackBonus = 0, defenseBonus = 0) =>
  Math.max(
    0.02,
    Math.min(1, ((attackSkill + 20) * (100 + attackBonus)) / (2 * (defenseSkill + 20) * (100 + defenseBonus)))
  );

function damageMultiplier(shares: readonly number[], resists: readonly (number | null)[]) {
  if (shares.reduce((a, b) => a + b, 0) !== 100) return null;
  if (shares.some((share, i) => share > 0 && resists[i] == null)) return null;
  return shares.reduce((total, share, i) => total + share * (100 - (resists[i] ?? 0)), 0) / 10_000;
}

export function equippedCombat(world: WorldView, gear: readonly Entity[], weapon: Entity | undefined) {
  const status = world.status;
  if (!status?.damage || !status.resists || !weapon?.properties) return null;
  const properties = gear.flatMap((item) => item.properties ?? []);
  const value = (cliloc: number) =>
    Number.parseFloat(weapon.properties?.find((p) => p.cliloc === cliloc)?.arguments ?? '');
  const total = (cliloc: number, cap: number) =>
    Math.min(
      cap,
      properties.reduce((sum, p) => sum + (p.cliloc === cliloc ? Number(p.arguments) || 0 : 0), 0)
    );
  const skill = (name: string) => world.skills.get(skillId(name))?.value ?? 0;
  const weaponSkill = weaponSkillOf(weapon);
  const speed = value(1061167);
  if (
    !weaponSkill ||
    ['Archery', 'Throwing'].includes(weaponSkill) ||
    !(speed > 0) ||
    status.damage.min <= 0 ||
    !world.skills.size
  )
    return null;
  const attackSkill = weapon.properties.some((p) => p.cliloc === 1060400)
    ? Math.max(skill('Swordsmanship'), skill('Mace Fighting'), skill('Fencing'))
    : Math.max(skill(weaponSkill), value(1060438) ? skill('Magery') : 0, value(1155881) ? skill('Mysticism') : 0);
  const shares = [1060403, 1060405, 1060404, 1060406, 1060407].map((cliloc) => value(cliloc) || 0);
  const shield = gear.some(
    (item) => item.layer === Layer.TwoHanded && typesLooking(item.graphic).some((type) => isA(type, 'BaseShield'))
  );
  const parryChance = shield
    ? (Math.max(0, skill('Parrying') - skill('Bushido')) / 400 +
        (Math.max(skill('Parrying'), skill('Bushido')) >= 100 ? 0.05 : 0)) *
      Math.min(1, (20 + status.dexterity) / 100)
    : 0;
  return {
    hits: status.hits,
    damage: status.damage,
    resists: [status.armor, status.resists.fire, status.resists.cold, status.resists.poison, status.resists.energy],
    damageShares: shares,
    swingSeconds: swingSeconds(speed, status.stamina, total(1060486, 60)),
    attackSkill,
    attackBonus: total(1060415, 45),
    defenseBonus: total(1060408, 45),
    parryChance
  };
}

export type EquippedCombat = NonNullable<ReturnType<typeof equippedCombat>>;

export function meleeMatchup(self: EquippedCombat | null | undefined, creature: Creature) {
  const { melee, hits, damage } = creature;
  if (!self || !melee || !hits?.[1] || !damage?.[1] || self.hits <= 0) return null;
  const incoming = damageMultiplier(melee.damageShares, self.resists);
  if (incoming === null) return null;
  const estimate = (tough: boolean) => {
    const stat = (range: number[]) => (tough ? (range[1] ?? 0) : ((range[0] ?? 0) + (range[1] ?? 0)) / 2);
    const outgoing = damageMultiplier(
      self.damageShares,
      melee.resistances.map((range) => (range ? stat(range) : null))
    );
    if (!outgoing || outgoing <= 0) return null;
    const wrestling = stat(melee.wrestling);
    const defense = Math.max(wrestling, (stat(melee.anatomy) + stat(melee.evalInt) + 20) / 2);
    const swingDamage = tough ? self.damage.min : (self.damage.min + self.damage.max) / 2;
    const outgoingDps =
      (hitChance(self.attackSkill, defense, self.attackBonus) * swingDamage * outgoing) / self.swingSeconds;
    const incomingDps =
      (hitChance(wrestling, self.attackSkill, 0, self.defenseBonus) *
        stat(damage) *
        incoming *
        (1 - self.parryChance)) /
      swingSeconds(2.5, stat(melee.stamina));
    const secondsToKill = stat(hits) / outgoingDps;
    const hpLost = incomingDps * secondsToKill;
    return { secondsToKill, hpLost, risk: hpLost / self.hits };
  };
  const typical = estimate(false);
  const tough = estimate(true);
  if (!typical || !tough) return null;
  return { typical, tough };
}

export function meleeDanger(matchup: NonNullable<ReturnType<typeof meleeMatchup>>) {
  if (matchup.typical.risk >= 1) return 'deadly';
  return matchup.tough.risk >= 0.5 ? 'risky' : 'beatable';
}
