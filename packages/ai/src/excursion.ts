import type { Mind } from './mind';
import { serves, type Want } from './motivation';
import type { Option } from './options';

// Detours, bounded (v3.md, Spontaneity): plans that leave what it is after (a fight on the way, the
// loot of it, the next) chain into one excursion. It has a budget of time from its curiosity and
// patience; each link appeals less than the last; a plan that serves its motivation and moves it on
// brings it back and refills the budget. Striking back and what is urgent are never detours.
type Temper = { curiosity: number; patience: number };

// Seconds it lets an excursion run before it goes back to what it is after.
export const allowance = ({ curiosity, patience }: Temper) => 60 * (1 + curiosity) * (1 + patience);

export const detour = (plan: { urgent: boolean; serving: boolean; back: boolean }) =>
  !plan.urgent && !plan.serving && !plan.back;

export class Excursion {
  links = 0;
  seconds = 0;
  // The links in a row that paid, and the want they paid toward.
  paid = 0;
  want?: Want;

  took(seconds: number, paid: boolean, want?: Want) {
    this.links++;
    this.seconds += seconds;
    this.paid = paid && (this.want === undefined || this.want === want) ? this.paid + 1 : 0;
    this.want = paid ? want : undefined;
  }

  back() {
    this.links = 0;
    this.seconds = 0;
    this.paid = 0;
    this.want = undefined;
  }

  left(temper: Temper) {
    return Math.max(0, allowance(temper) - this.seconds);
  }
}

// How much a further detour appeals, falling with each link it has taken.
export const appeal = (excursion: Excursion) => 1 / (1 + excursion.links);

// An excursion whose links keep paying toward a want proposes it as what it is after: three in a
// row, more the more patient it is.
export const promoted = (excursion: Excursion, { patience }: Temper): Want | undefined =>
  excursion.want && excursion.paid >= 3 + Math.round(3 * patience) ? excursion.want : undefined;

// What a detour is made of (v3.md: screen and reach only): a fight, a pick-up, a corpse or gathering, with no
// step beyond its screen. Selling, banking and trips are what recipes lead to, not detours.
export function spontaneous(
  option: { steps: readonly ({ verb: string } & Record<string, unknown>)[] },
  here: { x: number; y: number } | undefined
) {
  if (!here) return false;
  const near = option.steps.every((step) => {
    const x = step.x;
    const y = step.y;
    return typeof x !== 'number' || typeof y !== 'number' || Math.max(Math.abs(x - here.x), Math.abs(y - here.y)) <= 18;
  });
  return (
    near &&
    option.steps.some(
      (step) => step.verb === 'fight' || step.verb === 'pick-up' || step.verb === 'target' || step.verb === 'loot'
    )
  );
}

// What is urgent first; then what serves what it is after now (motivation.ts) and the detours it
// still has time for, each link appealing less; then the rest, spent detours and work off its screen.
export function byIntent<T extends Option & { rate: number }>(mind: Mind, options: readonly T[]): T[] {
  const motivation = mind.motivation;
  const excursion = mind.excursion;
  return options
    .map((o) => {
      const away = !!motivation && !serves(mind, motivation, o) && !o.urgent;
      const tier = !away || (spontaneous(o, mind.position) && excursion.left(mind.temper) > 0) ? 1 : 0;
      return { o, tier, rate: away ? o.rate * appeal(excursion) : o.rate };
    })
    .sort((a, b) => Number(b.o.urgent ?? false) - Number(a.o.urgent ?? false) || b.tier - a.tier || b.rate - a.rate)
    .map(({ o }) => o);
}
