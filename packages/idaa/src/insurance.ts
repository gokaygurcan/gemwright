import { shopPrices, typesLooking } from '@gemwright/common/game/rules';
import type { Entity } from '@gemwright/network';

import type { World } from './act';
import { type DecisionProvider, type JsonValue, noul } from './ai/types';
import { describeGear, wearsAsGear } from './gear';
import { formatSerial } from './observe';
import type { WorldPerception } from './perception';
import { bankedSpares } from './spare';
import { goldPerMinute } from './trip';
import { inspected } from './wear';

// ServUO PlayerMobile item insurance. The self context menu's "Toggle Item Insurance" (6201, sent as
// cliloc 3006201) puts up a cursor; an item targeted is insured, its price taken from the bank box
// (1060398, 1060873), or its insurance is cancelled at no refund (1060874). The cursor comes back for
// the next item until put down. An insured item stays with its owner through a death; with auto-renew
// off, as here, it comes back uninsured. Young characters keep everything anyway.
const TOGGLE_ENTRY = 3006201;
const INSURED_LINE = 1061682;
const OUTCOMES = new Map<number, Outcome>([
  [1060873, 'insured'],
  [1060874, 'cancelled'],
  [1061079, 'no_funds'],
  [1060869, 'refused'],
  [1060871, 'refused']
]);

export type Outcome = 'insured' | 'cancelled' | 'no_funds' | 'refused' | 'no_answer';

/** Whether a piece is insured, as its hover says. */
export const isInsured = (piece: Entity) => (piece.properties ?? []).some((p) => p.cliloc === INSURED_LINE);

interface InsuranceSession {
  world: {
    serial: number | null;
    target: unknown;
    heard: number;
    journalSince: (mark: number) => { cliloc?: number }[];
  };
  context: (serial: number) => Promise<{ index: number; cliloc: number; flags: number }[]>;
  selectContext: (serial: number, index: number) => void;
  target: (at: { serial: number; x: number; y: number; z: number; graphic: number } | null) => void;
}

/** Turns a piece's insurance on or off, whichever it is now; what the shard answered. */
export async function toggleInsurance(session: InsuranceSession, serial: number, waitMs = 3000): Promise<Outcome> {
  const self = session.world.serial;
  if (self === null) return 'refused';
  const entry = (await session.context(self)).find((e) => e.cliloc === TOGGLE_ENTRY && !(e.flags & 1));
  if (!entry) return 'refused';
  const until = (done: () => boolean) =>
    (async () => {
      const end = Date.now() + waitMs;
      while (Date.now() < end && !done()) await Bun.sleep(50);
      return done();
    })();
  session.selectContext(self, entry.index);
  if (!(await until(() => session.world.target !== null))) return 'no_answer';
  const heard = session.world.heard;
  session.target({ serial, x: 0, y: 0, z: 0, graphic: 0 });
  const answer = () => session.world.journalSince(heard).find((e) => OUTCOMES.has(e.cliloc ?? 0));
  await until(() => answer() !== undefined);
  // The cursor comes back for another item: put it down.
  if (await until(() => session.world.target !== null)) session.target(null);
  return OUTCOMES.get(answer()?.cliloc ?? 0) ?? 'no_answer';
}

// Hover lines a plain piece has: its name, resists, durability and wear (ServUO BaseWeapon/BaseArmor).
const PLAIN_LINES: ReadonlySet<number> = new Set([
  1050039, 1050043, 1060445, 1060446, 1060447, 1060448, 1060449, 1060636, 1060639, 1061167, 1061168, 1061169, 1061170,
  1061171, 1061172, 1061173, 1061174, 1061175, 1061682, 1061824, 1072789, 1075086, 1111709
]);

/** Whether a piece carries magic beyond what a plain one of its kind has. */
export const isMagical = (piece: Entity) => (piece.properties ?? []).some((p) => !PLAIN_LINES.has(p.cliloc));

/**
 * What insuring a piece costs each time (ServUO GetInsuranceCost): by its magic (imbuing weight, 10 to
 * 800) when it has any; else its shop price within 10 to 800; else 600.
 */
export function insurancePrice(type: string | undefined, magical: boolean) {
  if (magical) return '10 to 800 gold each time it dies, by its magic';
  const shop = type ? shopPrices(type).charges : 0;
  return `about ${shop > 0 ? Math.min(800, Math.max(10, shop)) : 600} gold each time it dies`;
}

export interface InsuranceFacts {
  piece: string;
  properties: JsonValue;
  price: string;
  bankedGold: number | null;
  huntingEarns: string;
  deaths: string;
  spareInBank: string | null;
}

/**
 * How worth it insuring a worn piece is: paid at once and again after each death (it comes back
 * uninsured), against losing it to the corpse. Asked both ways round and averaged.
 */
export async function judgeInsurance(provider: DecisionProvider, facts: InsuranceFacts): Promise<number> {
  const state = { layer: 'judgement', ...facts };
  const ask = async (question: string, yes: string, no: string) =>
    (await provider.decide({ state, questions: { q: noul(question, { true: yes, false: no }) } })).answers.q.noul;
  const insure = await ask(
    `Is the ${facts.piece} worth insuring, at ${facts.price}, so the character keeps it when it dies?`,
    'Yes: losing it would cost more than the insurance, and the gold comes in steadily enough',
    'No: the gold is better kept; it can do without it, or replace it'
  );
  const leave = await ask(
    `Is the character better off keeping its gold than insuring the ${facts.piece} at ${facts.price}?`,
    'Yes: the insurance costs more than the piece is worth to it, or the gold does not come in steadily',
    'No: insure it'
  );
  return (insure + (1 - leave)) / 2;
}

/** When the character died, the newest last (a `deaths` belief). */
export const deathTimes = (value: unknown) =>
  Array.isArray((value as { times?: unknown } | null)?.times)
    ? ((value as { times: unknown[] }).times.filter((t) => typeof t === 'number') as number[])
    : [];

const DAY_MS = 24 * 60 * 60_000;

/**
 * At the bank, with its balance just told: each worn piece not insured is weighed, and insured when
 * worth it. A piece judged not worth it is not asked about again until the character next dies.
 * Never while young: a young character loses nothing when it dies.
 */
export async function reviewInsurance(r: World, perception: WorldPerception) {
  const { session, provider, store, logger, characterId, shardKey, logFailure, worldMap } = r;
  const self = session.world.serial;
  if (r.youngInfo?.isYoung !== false || self === null) return;
  const beliefs = store.activeBeliefs(characterId, { kinds: ['deaths', 'insurance_declined'], limit: 500 });
  const deaths = deathTimes(beliefs.find((b) => b.kind === 'deaths')?.value);
  const lastDeath = deaths.at(-1) ?? 0;
  const declined = new Map(
    beliefs
      .filter((b) => b.kind === 'insurance_declined')
      .map((b) => [b.key, (b.value as { at?: number } | null)?.at ?? 0])
  );
  const rate = goldPerMinute(perception.huntingIncome);
  const banked = bankedSpares(
    store.activeBeliefs(characterId, { kinds: ['item_behavior'], limit: 500 }),
    new Set(perception.backpackItems.map((i) => i.serial))
  );
  for (const worn of session.world.childrenOf(self)) {
    if (worn.layer === undefined || !wearsAsGear(worn.layer)) continue;
    const key = formatSerial(worn.serial);
    if ((declined.get(key) ?? 0) > lastDeath) continue;
    const piece = await inspected(session, worn, logFailure);
    if (isInsured(piece)) continue;
    const name = piece.name ?? worldMap?.itemName(piece.graphic) ?? 'piece';
    const spare = banked.find((b) => worldMap?.itemTile(b.entity.graphic).layer === worn.layer);
    const p = await judgeInsurance(provider, {
      piece: name,
      properties: describeGear(piece).lines,
      price: insurancePrice(typesLooking(piece.graphic)[0], isMagical(piece)),
      bankedGold: perception.self.bankedGold,
      huntingEarns: rate === null ? 'not measured yet' : `about ${Math.round(rate)} gold a minute`,
      deaths: `${deaths.filter((t) => Date.now() - t < DAY_MS).length} death(s) in the last 24 hours`,
      spareInBank: spare?.name ?? null
    });
    if (p > 0.5) {
      const outcome = await toggleInsurance(session, piece.serial).catch((error) => {
        logFailure('insure')(error);
        return 'no_answer' as const;
      });
      logger.agent(`[WAY    ] Insure ${name} ${Math.round(p * 100)}%: ${outcome}`);
      if (outcome === 'no_funds') return;
    } else {
      logger.agent(`[WAY    ] Insure ${name} ${Math.round(p * 100)}%: not worth it`);
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'insurance_declined',
        key,
        value: { at: Date.now() },
        confidence: 1,
        ttlMs: null
      });
    }
  }
}
