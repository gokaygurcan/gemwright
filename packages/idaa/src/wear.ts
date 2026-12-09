import type { Entity } from '@gemwright/network';

import type { World } from './act';
import { type DecisionProvider, type JsonValue, noul } from './ai/types';
import { compareGear, describeGear, fitFor, notForHer, type OpenSlot, placeName } from './gear';
import type { WorldPerception } from './perception';

/** The character an item is judged for: its trade, best skills and the stats gear asks for. */
/** A piece as its hover shows it: the hover arrives as a new entity, so it is read again after. */
export async function inspected(
  session: {
    world: { entities: ReadonlyMap<number, Entity> };
    inspectProperties: (serial: number) => Promise<unknown>;
  },
  piece: Entity,
  logFailure: (what: string) => (error: unknown) => void
): Promise<Entity> {
  await session.inspectProperties(piece.serial).catch(logFailure('session.inspectProperties'));
  return session.world.entities.get(piece.serial) ?? piece;
}

export const characterFor = (r: World, perception: WorldPerception) => ({
  trade: perception.self.trade ?? 'adventurer',
  skills: perception.self.topSkills.slice(0, 5).map((s) => `${s.name}: ${s.value}`),
  strength: r.session.world.status?.strength ?? null,
  dexterity: r.session.world.status?.dexterity ?? null
});

/** Whether the character can use a piece, as judgeBetter is told it. */
export const fitOf = (r: World, perception: WorldPerception) => (piece: Entity) =>
  fitFor(describeGear(piece).lines, perception.self.topSkills, r.session.world.status?.strength ?? null);

/**
 * How likely one piece suits the character better than another, asked both ways round and
 * averaged: a weak model leans toward whichever it is asked about, and the two leanings cancel.
 * Pieces that differ in nothing are even.
 */
export async function judgeBetter(
  provider: DecisionProvider,
  character: JsonValue,
  a: readonly [string, Entity],
  b: readonly [string, Entity],
  /** Whether the character can use a piece: the skill it trains, the strength it needs (gear.ts fitFor). */
  fit?: (piece: Entity) => string[]
): Promise<number> {
  const ask = async (x: readonly [string, Entity], y: readonly [string, Entity]) => {
    const differences = compareGear(x[1], y[1], [x[0], y[0]]);
    if (differences.length === 0) return 0.5;
    const canUse = fit ? { [x[0]]: fit(x[1]), [y[0]]: fit(y[1]) } : undefined;
    const verdict = await provider.decide({
      state: {
        layer: 'judgement',
        character,
        ...(canUse ? { whetherTheCharacterCanUseEach: canUse } : {}),
        differences
      },
      questions: {
        better: noul(`Is the ${x[0]} better for this character than the ${y[0]}?`, {
          true: 'Yes: its differences help this character more',
          false: 'No: the other one suits this character better'
        })
      }
    });
    return verdict.answers.better.noul;
  };
  const forward = await ask(a, b);
  const backward = await ask(b, a);
  return (forward + (1 - backward)) / 2;
}

/**
 * Nothing is worn on a place the pack has something for. The pieces meet one another two at a
 * time, the better staying on, and the last one standing is weighed against wearing nothing there.
 */
export async function dressSlot(r: World, slot: OpenSlot, perception: WorldPerception) {
  const { session, provider, logger, worldMap, logFailure, emoteAction, notWorn, wearInstead } = r;
  const place = placeName(slot.layer);
  const character = characterFor(r, perception);
  const pieces: [string, Entity][] = [];
  for (const item of slot.items.filter((i) => !notForHer(i, r.wearer())).slice(0, 6)) {
    const piece = await inspected(session, item, logFailure);
    const base = item.name ?? worldMap?.itemName(item.graphic) ?? 'item';
    let label = base;
    for (let n = 2; pieces.some(([l]) => l === label); n++) label = `${base} #${n}`;
    pieces.push([label, piece]);
  }
  emoteAction('L2', `choosing what to wear on the ${place}`);
  let best = pieces[0];
  if (!best) return;
  for (const next of pieces.slice(1)) {
    const p = await judgeBetter(provider, character, next, best, fitOf(r, perception));
    logger.agent(`[WAY    ] For the ${place}: ${next[0]} over ${best[0]} ${Math.round(p * 100)}%`);
    if (p > 0.5) best = next;
  }
  // An empty place takes the best piece it has: wearing something there beats wearing nothing.
  logger.agent(`[WAY    ] Empty ${place}: wearing ${best[0]}`);
  if (!(await wearInstead(best[1].serial, best[0]))) return;
  // The others stay in the pack, judged as any other piece there.
  for (const [, e] of pieces) if (e !== best[1]) notWorn.add(e.serial);
}
