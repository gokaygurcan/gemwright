import { buildCorridor } from './corridor';
import type { Encounter } from './encounter';
import { detour, promoted } from './excursion';
import type { Hands } from './hands';
import { planBudget } from './loop-breaker';
import { recallBy } from './magic-travel';
import type { Mind } from './mind';
import { bodyOf } from './motion';
import { challenge, chooseMotivation, letsGo, type Motivation, motivationFor, reached, serves } from './motivation';
import type { Valued } from './planning';
import type { reachOver } from './reach';
import { recipeOf, stillValid } from './recipes';
import { tileSeconds } from './travel';
import { chooseWay, decisionPoints } from './way';

// The intent layer of the live loop (v3.md): what it is after, the plan it does again for it, the
// corridor of a trip, the way it takes and the detours it makes on the way.

type Record = (kind: string, data: object) => void;
type Reach = NonNullable<ReturnType<typeof reachOver>>;

// A harvest worked where it stands: a seam, a tree, water (`double-click my Pickaxe > target land…`).
const GATHERING = /^double-click my [^>]+ > target (land|tile)/;

const fightsBack = (best: Valued) =>
  best.steps.some((step) => step.verb === 'fight' && 'back' in step && step.back === true);

// The way it takes among the plausible ones (way.ts): by time, its load, the danger it has found
// along each and its boldness; recorded with the points on it where it may think again.
export function wayHands(mind: Mind, hands: Hands, reach: Reach, z: () => number, record: Record) {
  hands.recall = (here, goal) =>
    recallBy(
      mind,
      here,
      goal,
      (a, b) => reach.steps({ x: a.x, y: a.y, z: z() }, { x: b.x, y: b.y, z: z() }),
      tileSeconds(bodyOf(mind))
    );
  hands.way = (from, to, seed) => {
    const weight = mind.self.weight;
    const chosen = chooseWay(reach.routes(from, to, seed), {
      tile: tileSeconds(bodyOf(mind)),
      overload: weight && weight.current > weight.max ? (weight.current - weight.max) / weight.max : 0,
      boldness: mind.temper.boldness,
      hazard: (p) => mind.hazard(p)
    });
    if (chosen)
      record('way', {
        to,
        steps: chosen.steps,
        by: chosen.legs.some((leg) => leg.kind === 'gate') ? 'gate' : 'foot',
        points: decisionPoints(chosen)
      });
    return chosen;
  };
}

export class Intent {
  // The plan just finished undisturbed, to do again while its motivation holds (until its while is up).
  private again: { best: Valued; motivation: Motivation; disrupted: number; until: number } | undefined;
  // The kind of place it last weighed its motivation at: reaching another is a decision point.
  private decided: string | undefined;
  private disruptedBefore = 0;

  constructor(
    private readonly mind: Mind,
    private readonly record: Record
  ) {}

  // At the start of a turn: the plan to do again unweighed, if any, and what it is after brought up to date.
  turn(encounter: Encounter) {
    const mind = this.mind;
    const again = this.again;
    // The plan it just finished and that moved it on (goods, skill or kills), done again without
    // weighing everything anew while what it is after still holds and nothing has happened to it: a
    // craft after a craft, a dig after a dig. It weighs anew once its patience's while is up, or
    // something befalls it.
    const reuse =
      again &&
      Date.now() < again.until &&
      mind.disrupted === again.disrupted &&
      !encounter.needsEscape() &&
      !encounter.response() &&
      mind.motivation === again.motivation &&
      !reached(mind, again.motivation) &&
      stillValid(mind, again.best)
        ? again
        : undefined;
    this.again = undefined;
    // At a decision point, another kind of place (a town's edge, other land, guarded or not), what it
    // is after is weighed again, and another want takes over only if clearly stronger (motivation.ts).
    const point = mind.here && `${mind.here.kind}|${mind.here.guarded}|${mind.here.land}`;
    if (mind.motivation && point !== this.decided) {
      const stronger = challenge(mind, mind.motivation, Date.now());
      if (stronger) mind.notice('motivation', { motivation: stronger, ended: 'challenged' });
    }
    this.decided = point;
    // What it is after: taken on when it has none, and again once it has gone as far as it meant to.
    const held = mind.motivation;
    if (!held || reached(mind, held)) {
      const next = chooseMotivation(mind, Date.now());
      // Noted only when something changes: with no want to take up and none held, nothing happened.
      if (next || held) mind.notice('motivation', { motivation: next ?? null, ended: held ? 'reached' : undefined });
    }
    return reuse;
  }

  // Whether the best plan serves what it is after; with nothing that does, it lets that go.
  pursued(valued: readonly Valued[], best: Valued | undefined, reused: boolean) {
    const mind = this.mind;
    const wanted = mind.motivation;
    if (!reused && wanted && wanted.want !== 'richer' && !valued.some((o) => serves(mind, wanted, o)))
      mind.notice('motivation', { motivation: null, ended: 'no way' });
    // What serves a skill it means to grow, or its safety, is done however little gold it is worth.
    return !!best && !!wanted && wanted.want !== 'richer' && serves(mind, wanted, best);
  }

  // Nothing worth doing here for what it is after: it lets that go and takes up another next turn.
  idle() {
    if (letsGo(this.mind.motivation)) this.mind.notice('motivation', { motivation: null, ended: 'no way' });
  }

  // Setting out beyond its screen, its world for the trip is the corridor of the ways there
  // (corridor.ts); false when the way leaves the cities it is kept to.
  setOut(best: Valued, at: { x: number; y: number; z: number } | null | undefined, reach: Reach | undefined) {
    const mind = this.mind;
    this.disruptedBefore = mind.disrupted;
    const end = best.steps.findLast(
      (step): step is Extract<typeof step, { x: number; y: number }> =>
        (step.verb === 'walk' || step.verb === 'seek' || step.verb === 'sell-to') && 'x' in step && step.x !== undefined
    );
    mind.corridor = undefined;
    if (!at || !reach || !end || Math.max(Math.abs(end.x - at.x), Math.abs(end.y - at.y)) <= 18) return true;
    const legs = reach.route(at, { x: end.x, y: end.y, z: at.z }, 0)?.legs ?? [];
    const corridor = buildCorridor(at, end, legs, mind.temper.curiosity, (p) => mind.allowed(p));
    this.record('corridor', { id: best.id, to: { x: end.x, y: end.y }, band: corridor.band, valid: corridor.valid });
    if (corridor.valid) mind.corridor = corridor;
    return corridor.valid;
  }

  // A detour (a chase after one that flees among them) runs no longer than its excursion has left.
  spent(best: Valued, started: number) {
    const held = this.mind.motivation;
    return (
      !!held &&
      detour({ urgent: false, serving: serves(this.mind, held, best), back: fightsBack(best) }) &&
      (Date.now() - started) / 1000 > this.mind.excursion.left(this.mind.temper)
    );
  }

  // The plan over: back from any excursion or one more link of it, and the plan kept to do again.
  ended(
    best: Valued,
    outcome: { started: number; whole: boolean; advanced: boolean; looped: boolean; until?: number }
  ) {
    const mind = this.mind;
    // Arrived, or the plan over: its world is whatever it weighs next.
    mind.corridor = undefined;
    const { started, advanced } = outcome;
    // What it is after moved on: back from any excursion. A detour taken: one more link of it, and one
    // that keeps paying proposes its own want (excursion.ts).
    const after = mind.motivation;
    if (after) {
      const back = fightsBack(best);
      const serving = serves(mind, after, best);
      if (serving && advanced && !back) {
        if (mind.excursion.links) this.record('excursion', { back: true, links: mind.excursion.links });
        mind.excursion.back();
      } else if (detour({ urgent: !!best.urgent, serving, back })) {
        const brought = mind.knows(best.key) ? mind.appraise(best.key)?.outcome : undefined;
        const skill = Object.entries(brought?.skills ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0];
        const want =
          brought &&
          (brought.skill > 0 && skill ? 'stronger' : Object.keys(brought.gained).length ? 'richer' : undefined);
        mind.excursion.took((Date.now() - started) / 1000, advanced, want);
        this.record('excursion', {
          id: best.id,
          key: best.key,
          links: mind.excursion.links,
          seconds: mind.excursion.seconds,
          left: mind.excursion.left(mind.temper),
          paid: mind.excursion.paid
        });
        const proposed = promoted(mind.excursion, mind.temper);
        if (proposed && proposed !== after.want) {
          mind.notice('motivation', {
            motivation: motivationFor(mind, proposed, skill, Date.now()),
            ended: 'promoted'
          });
          mind.excursion.back();
        }
      }
    }
    const motivation = mind.motivation;
    if (
      motivation &&
      outcome.whole &&
      advanced &&
      !outcome.looped &&
      !best.urgent &&
      mind.disrupted === this.disruptedBefore &&
      serves(mind, motivation, best) &&
      // Only the work itself is done again unweighed; what leads to it and what follows it are not.
      recipeOf(best.key).stage === 'cycle' &&
      // For gold, only gathering is done again unweighed: what crafting or selling brings turns on
      // prices it learns only as it goes, and each one may change its mind.
      (motivation.want !== 'richer' || GATHERING.test(best.key))
    )
      this.again = {
        best,
        motivation,
        disrupted: mind.disrupted,
        until: outcome.until ?? Date.now() + planBudget(best.seconds, mind.temper.patience)
      };
  }
}
