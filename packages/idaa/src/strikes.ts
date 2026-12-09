import { formatSerial } from './observe';
import type { Resident } from './resident';
import { characterStrength, readStrike, type Strike } from './struck';

// A creature that struck within this long is still at it: a slow one swings every few seconds.
const STRUCK_MEMORY_MS = 10_000;

/** Blows taken: who struck, answering them, and the creature kinds set aside after a loss. */
export function strikes(r: Resident) {
  const { session, store, logger, characterId, shardKey } = r;
  const describe = (serial: number | null) => {
    if (serial === null) return 'someone unseen';
    const e = session.world.entities.get(serial);
    const named = e?.name || e?.properties?.[0]?.arguments?.replace(/\t+/g, ' ').trim();
    return `${named || `body 0x${(e?.graphic ?? 0).toString(16)}`} ${formatSerial(serial)}`;
  };
  const noticeStrike = (): Strike | null => {
    const strike = readStrike(session.world, r.lastStrikeSeen);
    if (!strike) return null;
    r.lastStrikeSeen = strike.at;
    const st = session.world.status;
    logger.agent(
      `[STRUCK ] -${strike.amount} hits${st ? ` (${st.hits}/${st.maxHits})` : ''} by ${describe(strike.attacker)} (${strike.by}${strike.graphic !== undefined ? ` 0x${strike.graphic.toString(16)}` : ''})`
    );
    r.unansweredStrike = strike;
    if (strike.attacker !== null) {
      const before = r.struckBy.get(strike.attacker);
      r.struckBy.set(strike.attacker, { at: strike.at, damage: (before?.damage ?? 0) + strike.amount });
    }
    return strike;
  };
  // Creature kinds that beat the character, set aside until it has grown 10% stronger than it was then.
  const avoidCreature = (type: string | undefined, why: string) => {
    if (!type) return;
    const strength = characterStrength(session.world);
    store.upsertBelief({
      characterId,
      shardKey,
      kind: 'creature_avoid',
      key: type,
      value: { strength, why, updatedAt: new Date().toISOString() },
      confidence: 0.9,
      ttlMs: null
    });
    logger.agent(
      `[AVOID  ] ${type} until ${Math.round(strength * 1.1)} strength (now ${Math.round(strength)}): ${why}`
    );
  };
  const avoidedTypes = (): ReadonlySet<string> => {
    const now = characterStrength(session.world);
    const avoided = new Set<string>();
    for (const b of store.activeBeliefs(characterId, { kinds: ['creature_avoid'], limit: 200 })) {
      const then = (b.value as { strength?: unknown } | null)?.strength;
      if (typeof then === 'number' && now < then * 1.1) avoided.add(b.key);
    }
    return avoided;
  };
  /** Who struck the character within the last while, still remembered for what they did. */
  const struckLately = (): ReadonlyMap<number, { at: number; damage: number }> => {
    for (const [serial, blow] of r.struckBy) if (Date.now() - blow.at > STRUCK_MEMORY_MS) r.struckBy.delete(serial);
    return r.struckBy;
  };
  return { describe, noticeStrike, avoidCreature, avoidedTypes, struckLately };
}

export type Strikes = ReturnType<typeof strikes>;
