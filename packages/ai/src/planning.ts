import { createHash } from 'node:crypto';

import { isA } from '@gemwright/common/game/rules';

import { mayHunt } from './banking';
import { droppable } from './burden';
import type { Mind } from './mind';
import { harmlessAnimal } from './monster-reference';
import { bodyOf, movement } from './motion';
import { arming, type Option, options, type Step } from './options';
import type { Terrain } from './terrain';
import { tuning } from './tuning';
import { recovering } from './upkeep';

export interface Places {
  bankers: readonly { x: number; y: number }[];
  vendors: readonly { x: number; y: number; range?: number; types: string[] }[];
  forges?: readonly { x: number; y: number; z: number; id: number }[];
}
export type Valued = Option & {
  source: Option;
  id: string;
  value: number;
  rate: number;
  seconds: number;
  funding?: { shortfall: number; gold: number; value: number };
};
type Predicted = {
  option: Option;
  value: number;
  seconds: number;
  weight: number;
  gold: number;
  // The chance it dies at it.
  died: number;
};
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// Which piece of land a spot is on: the map never changes, so each spot is looked up once.
const lands = new Map<number, number | undefined>();
const landOf = (atlas: NonNullable<Mind['atlas']>, p: { x: number; y: number; z: number }) => {
  const key = p.x * 4096 + p.y;
  if (!lands.has(key)) lands.set(key, atlas.at({ ...p, map: 1 }).land);
  return lands.get(key);
};

export function* deliberate(
  mind: Mind,
  terrain: Terrain | undefined,
  spent: ReadonlySet<string>,
  places: Places,
  active?: Option
): Generator<void, Valued[]> {
  const moving = movement(bodyOf(mind), mind.locomotion.experience, mind.temper.curiosity);
  const candidates = options(mind, terrain, spent, places.bankers, places.vendors, places.forges);
  // What on screen it would fight where it stands, now: one it would take on (planning offers no
  // other), worth more to it than it costs. While there is any, it fights there, as a player clears
  // the spawn on screen before going after anything elsewhere, whether those there attack on sight
  // or leave a passer-by be. One it cannot see, would rather leave, or that brings it nothing (a
  // town's cat) leaves seeking as it was.
  // Only what it has a line of sight to: one behind a wall is not on its screen to clear.
  const insight = (serial: number) => {
    const at = mind.sight(serial)?.position;
    const here = mind.position;
    return !!at && !!here && terrain?.sight?.(here, at) !== false;
  };
  const fightable = candidates.some((option) =>
    option.steps.some(
      (step) =>
        step.verb === 'fight' &&
        insight(step.serial) &&
        (mind.appraise(option.key, option.foresight, step.serial)?.value ?? 0) > 0
    )
  );
  // And a kind it can fight here is fought here, not sought elsewhere.
  const kinds = new Set(
    candidates.flatMap((option) => (option.key.startsWith('attack ') ? option.key.slice(7).split('/') : []))
  );
  // Of all the places the shard names, nearest-first, each kind is represented by its nearest place:
  // it starts close and widens only when a kind has nothing near left to offer. What a place last
  // showed — empty and its spawns not yet back — is already in the odds its cost is weighed with, so
  // a walked-out place stays in the list and simply ranks below better ground.
  const promised = new Set<string>();
  const hunts = mayHunt(
    mind,
    candidates.filter((o) => o.tool)
  );
  const land = mind.here?.land;
  const onLand = (p: { x: number; y: number; z: number }) =>
    land === undefined || !mind.atlas || landOf(mind.atlas, p) === land;
  const journeys = [...mind.journeys()].sort((a, b) => a.walk - b.walk);
  for (const venture of journeys) {
    yield;
    const kind = venture.key.slice(7);
    if (!mind.allowed(venture.where)) continue;
    // Hunting is a fighter's work: a miner or a crafter goes nowhere to fight, unless it is to earn
    // the tool of its trade it cannot pay for.
    if (venture.key.startsWith('attack ') && !hunts) continue;
    // Nor inside the guards' protection, where it attacks no one.
    if (venture.key.startsWith('attack ') && mind.guardedAt(venture.where)) continue;
    // A hunt is on the land it stands on: never across the water or through a gate.
    if (!onLand(venture.where)) continue;
    if (venture.key.startsWith('attack ') && (fightable || kinds.has(kind) || recovering(mind))) continue;
    if (promised.has(kind)) continue;
    promised.add(kind);
    candidates.push({
      key: `go ${venture.where.x},${venture.where.y}: ${venture.key}`,
      id: `seek ${kind} ${venture.where.x},${venture.where.y}`,
      learn: venture.key,
      foresight: venture.expected,
      walk: venture.walk,
      found: venture.chance,
      kills: 'kills' in venture ? venture.kills : 1,
      // Close enough to see the whole of where it spawns, not onto the spawner's own tile.
      steps: [
        ...arming(mind, terrain),
        { verb: 'seek', kind, x: venture.where.x, y: venture.where.y, z: venture.where.z, range: tuning.seekRange }
      ]
    });
  }
  if (candidates.some((o) => ['recover my corpse', 'ask for stuck help', 'call guards'].includes(o.key))) {
    candidates.splice(0, candidates.length, ...candidates.filter((o) => o.urgent));
    active = undefined;
  }
  if (active) {
    const reserved = new Set(active.consumes);
    const selling = active.steps.flatMap((step) => (step.verb === 'sell-to' ? step.names : []));
    for (const [serial, item] of mind.belongings()) {
      if (selling.some((name) => name.split('/').some((type) => item.name.split('/').includes(type))))
        reserved.add(serial);
    }
    for (let i = candidates.length - 1; i >= 0; i--) {
      const option = candidates[i];
      if (
        (option?.key === 'deposit' || option?.steps.some((s) => s.verb === 'sell' || s.verb === 'sell-to')) &&
        option.consumes?.some((id) => reserved.has(id))
      )
        candidates.splice(i, 1);
    }
  }
  if (active && !candidates.some((o) => identity(o) === identity(active))) candidates.push(active);
  const weigh = (items: Record<string, number> = {}) =>
    Object.entries(items).reduce((sum, [name, n]) => sum + (mind.unitWeight(name) ?? 0) * n, 0);
  const visible = new Map<string, number | undefined>();
  const seen = (kind: string) => {
    if (!visible.has(kind))
      visible.set(
        kind,
        [...mind.sights()].find((e) => e.kind === 'mobile' && mind.call(e.serial)?.split('/').includes(kind))?.serial
      );
    const serial = visible.get(kind);
    return serial === undefined ? undefined : mind.sight(serial);
  };
  const predicted: Predicted[] = [];
  const appraisals = new Map<string, ReturnType<Mind['appraise']>>();
  const forecast = (option: Option): Predicted | undefined => {
    const seeking = option.steps.find((s) => s.verb === 'seek');
    const observed = seeking?.verb === 'seek' ? seen(seeking.kind) : undefined;
    const foresight = observed ? undefined : option.foresight;
    const fighting = option.steps.find((s) => s.verb === 'fight');
    const object = observed?.serial ?? (fighting?.verb === 'fight' ? fighting.serial : undefined);
    const key = `${option.learn ?? option.key}:${object}:${JSON.stringify(foresight)}`;
    if (!appraisals.has(key)) appraisals.set(key, mind.appraise(option.learn ?? option.key, foresight, object));
    const prediction = option.value === undefined ? appraisals.get(key) : undefined;
    if (option.value === undefined && !prediction) return undefined;
    const outcome = prediction?.outcome;
    // A hunt is every one of its kind the spawner keeps there, one after another; the walk there is
    // paid once for them all.
    const kills = observed ? 1 : (option.kills ?? 1);
    const seconds = (prediction?.seconds ?? option.seconds ?? 1) * kills;
    // A trip pays only as often as its kind is there; one already in view is.
    const raw = (prediction?.value ?? option.value ?? 0) * kills * (observed ? 1 : (option.found ?? 1));
    return {
      option,
      seconds,
      value:
        (raw + seconds) *
          mind.chance(identity(option)) *
          (option.depletion ? mind.availability(option.depletion.x, option.depletion.y) : 1) -
        seconds,
      gold:
        ((outcome?.gained.Gold ?? 0) * kills - (outcome?.lost.Gold ?? 0) * kills + (option.income?.gold ?? 0)) *
        mind.chance(identity(option)),
      weight:
        option.frees === undefined
          ? (weigh(outcome?.gained) - weigh(outcome?.lost)) * kills + (option.loads ?? 0)
          : -option.frees,
      died: 1 - (1 - (outcome?.died ?? 0)) ** kills
    };
  };
  for (const option of candidates) {
    yield;
    if (
      option.steps.some((s) => (s.verb === 'walk' || s.verb === 'seek' || s.verb === 'sell-to') && !mind.reachable(s))
    )
      continue;
    const prediction = forecast(option);
    if (prediction) predicted.push(prediction);
  }
  // Under the guards what it carries is at risk only where it goes next: banking is weighed against
  // the best of what else it would do (a hunt past the guards' line), not the tile it stands on, or
  // it is worth nothing at the bank and everything a step outside.
  if (mind.guarded) {
    const next = predicted
      .filter((p) => p.option.key !== 'deposit')
      .sort((a, b) => b.value / Math.max(1, b.seconds) - a.value / Math.max(1, a.seconds))[0];
    for (const [i, p] of predicted.entries()) {
      if (p.option.key !== 'deposit' || !p.option.consumes) continue;
      const again = forecast({
        ...p.option,
        value: mind.deposit(p.option.consumes, next?.died ?? 0) - (p.option.seconds ?? 0)
      });
      if (again) predicted[i] = again;
    }
  }
  const weight = mind.self.weight;
  const capacity = weight ? weight.max - weight.current : Number.POSITIVE_INFINITY;
  const gold = mind.funds();
  const room = mind.packCapacity;
  const fills = (option: Option) =>
    room.count >= room.max && option.steps.some((s) => s.verb === 'craft' || s.verb === 'buy' || s.verb === 'withdraw');
  const funding = predicted
    .filter((p) => p.option.requiresGold && p.option.requiresGold > gold && p.value > 0)
    .sort((a, b) => b.value / (b.option.requiresGold ?? 1) - a.value / (a.option.requiresGold ?? 1))[0];
  const neededGold = Math.max(0, (funding?.option.requiresGold ?? 0) - gold);
  const valueOfFunds = (earned: number) =>
    funding ? (Math.min(neededGold, Math.max(0, earned)) * funding.value) / (funding.option.requiresGold ?? 1) : 0;
  const valued = new Map<string, Valued>();
  // Tiles to walk between two spots: along the way once the land is known (Infinity where none
  // joins them), as the crow flies only before.
  const between = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z?: number }) => {
    if (!mind.steps) return distance(a, b);
    return (
      mind.steps({ x: a.x, y: a.y, z: a.z, map: 1 }, { x: b.x, y: b.y, z: b.z ?? a.z }) ?? Number.POSITIVE_INFINITY
    );
  };
  const route = (option: Option, origin: { x: number; y: number; z: number } | undefined) => {
    let at = origin;
    let travel = 0;
    for (const step of option.steps) {
      if (step.verb !== 'walk' && step.verb !== 'seek' && step.verb !== 'sell-to' && step.verb !== 'fight') continue;
      const observed = step.verb === 'seek' ? seen(step.kind) : undefined;
      // A place sought out of sight: its way was measured along it, walked once to hunt there.
      if (step.verb === 'seek' && !observed && option.walk !== undefined) {
        travel += option.walk;
        at = { x: step.x, y: step.y, z: at?.z ?? 0 };
        continue;
      }
      const destination = step.verb === 'fight' ? mind.sight(step.serial)?.position : (observed?.position ?? step);
      if (!destination) continue;
      if (at)
        travel += moving(
          Math.max(
            0,
            between(at, destination) -
              (step.verb === 'sell-to' ? 2 : step.verb === 'fight' || observed ? 1 : step.range)
          )
        ).seconds;
      at = { x: destination.x, y: destination.y, z: 'z' in destination ? (destination.z ?? at?.z ?? 0) : (at?.z ?? 0) };
    }
    return { at, travel };
  };
  let opportunity = 0;
  let needed = Math.max(0, -capacity);
  for (const p of predicted) {
    yield;
    const peak = Math.max(
      p.weight,
      p.option.loads ?? p.weight,
      p.option.brings ?? p.weight,
      fills(p.option) && Number.isFinite(capacity) ? capacity + 1 : 0
    );
    if (peak < 0 || peak <= capacity || (p.option.requiresGold ?? 0) > gold) continue;
    const elapsed = p.seconds + route(p.option, mind.position).travel;
    const rate = (p.value + p.seconds) / Math.max(1, elapsed);
    if (rate <= opportunity) continue;
    opportunity = rate;
    needed = peak - capacity;
  }
  if (needed > 0 && opportunity > 0) {
    for (const item of droppable(mind)) {
      yield;
      const option: Option = {
        key: 'make room',
        id: `drop ${item.serial}`,
        steps: [{ verb: 'drop', serial: item.serial }],
        frees: item.weight,
        value: -mind.cost(item.worth),
        seconds: 1
      };
      const prediction = forecast(option);
      if (prediction) predicted.push(prediction);
    }
  }
  for (const { option, weight, seconds, value, gold: earned } of predicted) {
    yield;
    if (
      (option.requiresGold ?? 0) > gold ||
      fills(option) ||
      // More than it has room for; what adds nothing to carry is never too heavy.
      (weight > 0 && weight > capacity) ||
      (option.brings !== undefined && option.brings > capacity) ||
      (option.loads !== undefined && option.loads > Math.max(0, capacity))
    )
      continue;
    // Carrying what it brings away to be worked counts as the walk there does.
    const travel = route(option, mind.position).travel + (option.haul ?? 0);
    const elapsed = seconds + travel;
    // Over its limit the shard only tires it as it walks (ServUO WeightOverloading): it still walks
    // to what lightens it.
    if (!Number.isFinite(elapsed) || (capacity < 0 && travel > 0 && weight >= 0)) continue;
    const relief = needed > 0 ? (opportunity * Math.min(needed, Math.max(0, -weight))) / needed : 0;
    const fought = option.steps.find((s) => s.verb === 'fight');
    const sought = option.steps.find((s) => s.verb === 'seek');
    const opponent =
      fought?.verb === 'fight' ? fought.serial : sought?.verb === 'seek' ? seen(sought.kind)?.serial : undefined;
    const fundingValue = (valueOfFunds(earned) * seconds) / Math.max(1, seconds + (option.income?.seconds ?? 0));
    const worth =
      value + fundingValue + relief * mind.chance(identity(option)) - travel + mind.pressed(elapsed, opponent);
    const hunted =
      fought?.verb === 'fight' ? mind.call(fought.serial) : sought?.verb === 'seek' ? sought.kind : undefined;
    const net = harmlessAnimal(hunted) ? tuning.harmlessAnimalMultiplier * Math.abs(worth) : worth;
    const id = identity(option);
    // Proximity first: the walk there takes from what a plan is worth by how long it is, so a gain
    // far off counts for less and a loss far off for more than the same at hand.
    const near = Math.exp(-travel / tuning.travelPatience);
    const rate = (net >= 0 ? net * near : net / near) / Math.max(1, elapsed);
    const previous = valued.get(id);
    if (!previous || rate > previous.rate)
      valued.set(id, {
        ...option,
        source: option,
        id,
        value: net,
        seconds: elapsed,
        rate,
        ...(fundingValue > 0 ? { funding: { shortfall: neededGold, gold: earned, value: fundingValue } } : {})
      });
  }
  // Ingots are sold only as a last resort: while crafting them pays, what it makes of them is sold instead.
  const ingots = (o: Option) =>
    !!o.consumes?.some((id) => (mind.belongings().get(id)?.name ?? '').split('/').some((t) => isA(t, 'BaseIngot')));
  const sale = (o: Option) => o.steps.some((s) => s.verb === 'sell-to');
  const crafts = [...valued.values()].some(
    (o) => o.rate > 0 && !sale(o) && ingots(o) && o.steps.some((s) => s.verb === 'gump-response')
  );
  return [...valued.values()]
    .filter((o) => !crafts || !sale(o) || !ingots(o))
    .sort((a, b) => Number(b.urgent ?? false) - Number(a.urgent ?? false) || b.rate - a.rate);
}

export function choices(...args: Parameters<typeof deliberate>): Valued[] {
  const work = deliberate(...args);
  let next = work.next();
  while (!next.done) next = work.next();
  return next.value;
}

// What a weighing came to: every option it valued, in order, with what it valued it at; two
// weighings agree when these do.
export const weighed = (valued: readonly Valued[] | undefined) =>
  valued?.map(({ id, value, rate, seconds }): [string, number, number, number] => [id, value, rate, seconds]);
export const digest = (valued: readonly Valued[] | undefined) => {
  const all = weighed(valued);
  return all && createHash('sha1').update(JSON.stringify(all)).digest('hex');
};

export async function liveChoices(
  mind: Mind,
  terrain: Terrain | undefined,
  spent: ReadonlySet<string>,
  places: Places,
  stopping: () => boolean,
  active?: Option,
  // False when a later change of what it perceives should not void the weighing under way.
  fresh = true,
  // Told how far the weighing had come, and the moment, each time it resumes after letting the session run.
  resumed: (steps: number, at: number) => void = () => {},
  // Filled with the thread time the weighing itself took and its longest slice.
  cost = { ms: 0, longest: 0 }
) {
  const revision = mind.revision;
  const work = deliberate(mind, terrain, spent, places, active);
  await Bun.sleep(0);
  let steps = 0;
  // Scheduling quantum for shared socket and lease timers. Search resumes with its frontier intact.
  const sliceMs = 5;
  // Each slice weighs as of one moment: the clock read once when it resumes, so the same slice of
  // the same weighing always comes to the same values (simulate.ts weighs it again as of then).
  const realNow = Date.now;
  while (!stopping() && (!fresh || mind.revision === revision)) {
    const at = realNow();
    resumed(steps, at);
    const start = performance.now();
    const until = start + sliceMs;
    Date.now = () => at;
    let next: IteratorResult<void, Valued[]>;
    try {
      do {
        next = work.next();
        steps++;
      } while (!next.done && performance.now() < until);
    } finally {
      Date.now = realNow;
      const slice = performance.now() - start;
      cost.ms += slice;
      cost.longest = Math.max(cost.longest, slice);
    }
    if (next.done) return next.value;
    await Bun.sleep(0);
  }
  work.return([]);
  return undefined;
}

export function identity(option: Option) {
  return option.id ?? `${option.key}: ${JSON.stringify(option.steps)}`;
}

export function advance(option: Option): Option {
  return { ...option, id: identity(option), steps: option.steps.slice(1) };
}

// Out of war mode whatever it sets out to do: a player is in war mode only in a fight, put there by the
// shard as it attacks (ServUO Mobile.Attack), and out of it once the fight is over (hands.ts).
export function stance(): Step {
  return { verb: 'war', enabled: false };
}

export function continuation(revision: () => number, reconsider: () => boolean) {
  let previous: number | undefined;
  let keeping = true;
  return () => {
    const current = revision();
    if (previous !== current) {
      previous = current;
      keeping = reconsider();
    }
    return keeping;
  };
}
