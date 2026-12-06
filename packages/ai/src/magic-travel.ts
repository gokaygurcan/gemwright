import { isKind } from './knowledge';
import type { Mind } from './mind';
import type { Option } from './options';
import { spellNamed } from './spell-rules';

// Recall and runes as more ways (v3.md, the way): a rune it marked where it will want to come back to,
// remembered by where (the rune itself does not say), recalled to when that is quicker than walking.
const recall = spellNamed('Recall');
const mark = spellNamed('Mark');
// A cast, as it takes it (Magery's delay before the spell lands).
const CAST_SECONDS = 4;
// About a destination: as far as the corridor's surroundings reach (corridor.ts).
const ABOUT = 36;

const away = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// Whether it can cast a spell now, as far as it can tell: Magery, its book at hand, the spell not
// known missing, a reagent of each kind and the mana.
function canCast(mind: Mind, spell: ReturnType<typeof spellNamed>) {
  if (!(mind.skill('Magery') > 0) || mind.spellMissing(spell.id)) return false;
  if ((mind.self.mana?.current ?? 0) < spell.mana) return false;
  const carried = (type: string) =>
    [...mind.belongings()].some(
      ([serial, item]) => mind.carrying(serial) && isKind(item.name, type) && item.amount > 0
    );
  const book = [...mind.belongings()].some(([serial, item]) => mind.carrying(serial) && isKind(item.name, 'Spellbook'));
  return book && spell.reagentTypes.every(carried);
}

const runesCarried = (mind: Mind) =>
  [...mind.care.runes].filter(
    ([serial]) => mind.carrying(serial) && isKind(mind.belongings().get(serial)?.name, 'RecallRune')
  );

// The rune to recall by on the way to `goal`: one it marked about the destination, when the cast and
// the walk from there take less than the walk from here; none when it cannot cast Recall.
export function recallBy(
  mind: Mind,
  here: { x: number; y: number },
  goal: { x: number; y: number },
  steps: (from: { x: number; y: number }, to: { x: number; y: number }) => number | undefined,
  tile: number
): number | undefined {
  if (!canCast(mind, recall)) return undefined;
  const direct = steps(here, goal);
  if (direct === undefined) return undefined;
  let best: { serial: number; seconds: number } | undefined;
  for (const [serial, spot] of runesCarried(mind)) {
    if (away(spot, goal) > ABOUT) continue;
    const rest = steps(spot, goal);
    if (rest === undefined) continue;
    const seconds = CAST_SECONDS + rest * tile;
    if (seconds < direct * tile && (!best || seconds < best.seconds)) best = { serial, seconds };
  }
  return best?.serial;
}

// At a town's bank with a blank rune and Mark to cast, a rune marked there, once a town: where it
// will want to come back to.
export function markRune(mind: Mind, bankers: readonly { x: number; y: number }[]): Option | undefined {
  const here = mind.position;
  if (!here || !bankers.some((bank) => away(bank, here) <= 18) || !canCast(mind, mark)) return undefined;
  if (runesCarried(mind).some(([, spot]) => away(spot, here) <= ABOUT)) return undefined;
  const blank = [...mind.belongings()].find(
    ([serial, item]) => mind.carrying(serial) && isKind(item.name, 'RecallRune') && !mind.care.runes.has(serial)
  )?.[0];
  if (blank === undefined) return undefined;
  return {
    key: 'mark a rune',
    value: mind.temper.curiosity,
    seconds: CAST_SECONDS,
    steps: [{ verb: 'practice', skill: 'Magery', spell: mark.id, serial: blank, delay: CAST_SECONDS * 1000 }]
  };
}
