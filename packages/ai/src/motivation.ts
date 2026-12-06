import { buys } from '@gemwright/common/game/rules';

import type { Mind } from './mind';

// Why it does what it does (v3.md): a want with a boundary. Raise a skill by so many points, earn so
// much gold, keep out of harm until its deaths are behind it. The boundary says when to stop, never how
// long it takes: nothing about the server's rates is known, only what its tries bring.
export type Want = 'richer' | 'stronger' | 'safer';
export interface Motivation {
  want: Want;
  skill?: string;
  // Where it stood when it took this on (skill points, gold, deaths), and how far it means to go.
  start: number;
  amount: number;
  at: number;
}

// How strongly it leaned to each want when it last weighed them (chooseMotivation).
const lastWeights = new WeakMap<Mind, Map<Want, number>>();

// At a decision point (another kind of place) what it is after is weighed again: another want takes
// over only if it outweighs the one it holds by more than its patience holds it to it (v3.md).
export function challenge(mind: Mind, held: Motivation, now: number): Motivation | undefined {
  const next = chooseMotivation(mind, now);
  const weights = lastWeights.get(mind);
  if (!next || !weights || next.want === held.want) return undefined;
  const holding = weights.get(held.want) ?? 0;
  return (weights.get(next.want) ?? 0) > holding * (1 + mind.temper.patience) ? next : undefined;
}

// What it has made of it so far.
export function progressOf(mind: Mind, motivation: Motivation) {
  if (motivation.want === 'stronger') return (mind.skill(motivation.skill ?? '') ?? 0) - motivation.start;
  if (motivation.want === 'richer') return mind.funds() - motivation.start;
  return motivation.start - mind.care.deaths.length;
}

export const reached = (mind: Mind, motivation: Motivation) => progressOf(mind, motivation) >= motivation.amount;

// The want its traits and situation lean to most, and how far it means to take it. A skill it grows
// counts by the room left in it and, for one that supports its trade, by how far it lags the trade;
// recent deaths weigh as far as it is cautious.
export function chooseMotivation(mind: Mind, now: number): Motivation | undefined {
  const { diligence, greed, boldness, patience } = mind.temper;
  const reach = 0.1 + 0.4 * patience;
  // Let go for want of a way, it is not taken up again for a while, longer the more patient it is.
  const resting = (what: string) =>
    now - (mind.gaveUp.get(what) ?? Number.NEGATIVE_INFINITY) < 600_000 * (1 + patience);
  const trade = mind.tradeSkills;
  const top = Math.max(0, ...trade.map((skill) => mind.skill(skill) ?? 0));
  let growth: { skill: string; need: number; room: number; base: number } | undefined;
  for (const skill of new Set([...trade, ...mind.supporting])) {
    const sheet = mind.self.skills.get(skill);
    if (!sheet || sheet.lock === 2 || sheet.base >= (sheet.cap ?? 100) || resting(skill)) continue;
    const cap = sheet.cap ?? 100;
    const room = cap - sheet.base;
    const lag = trade.includes(skill) ? 0 : Math.max(0, top - sheet.base);
    const need = (room + lag) / cap;
    if (!growth || need > growth.need) growth = { skill, need, room, base: sheet.base };
  }
  const deaths = mind.care.deaths.length;
  const choices: [Want, number][] = [
    ['stronger', growth ? diligence * growth.need : 0],
    ['richer', greed],
    ['safer', resting('safer') ? 0 : (1 - boldness) * deaths]
  ];
  lastWeights.set(mind, new Map(choices));
  const [want, weight] = choices.reduce((best, next) => (next[1] > best[1] ? next : best));
  if (weight <= 0) return undefined;
  if (want === 'stronger' && growth)
    return {
      want,
      skill: growth.skill,
      start: growth.base,
      amount: Math.max(0.1, Math.round(growth.room * reach * 10) / 10),
      at: now
    };
  if (want === 'safer') return { want, start: deaths, amount: deaths, at: now };
  const funds = mind.funds();
  return { want: 'richer', start: funds, amount: Math.max(1, Math.round(funds * reach)), at: now };
}

// Practice and what leads to it: growing a skill, never weighed against gold.
const PRACTICE = /^(practise |prepare practice |learn spell for |recover mana for |check funds for )/;
const goodsOf = (mind: Mind, key: string) =>
  Object.values(mind.appraise(key)?.outcome.gained ?? {}).reduce((sum, n) => sum + n, 0);

// Whether a plan serves it. To grow a skill: practising it, and what leads there (fetching the
// material, learning the spell, getting the mana back), or work whose own tries have raised it.
// Gold: any work, and practice only once its tries have brought goods to sell. Safety: getting its health back and getting away.
export function serves(
  mind: Mind,
  motivation: Motivation,
  option: { key: string; urgent?: boolean; steps?: readonly ({ verb: string } & Record<string, unknown>)[] }
) {
  // One that strikes it is weighed whatever it is after: fight it, escape it or bear it (v3.md).
  if (option.steps?.some((step) => step.verb === 'fight' && step.back === true)) return true;
  if (motivation.want === 'richer')
    return !PRACTICE.test(option.key) || (mind.knows(option.key) && goodsOf(mind, option.key) > 0);
  if (motivation.want === 'safer') return !!option.urgent || /^(rest|recover|leave|ask for)/.test(option.key);
  const skill = motivation.skill ?? '';
  if (PRACTICE.test(option.key) && option.key.endsWith(` ${skill}`)) return true;
  return mind.knows(option.key) && (mind.appraise(option.key)?.outcome.skills?.[skill] ?? 0) > 0;
}

// With nothing worth doing where it stands, where it goes to find work: a banker's or a vendor's
// place beyond its screen, the least lately visited and nearest first; with none to go to, a screen's
// walk each way it has looked least lately, which is how ground it has never seen comes into view.
// Whether a vendor has business for it: buys one of the things it carries.
export const vendorBuysAny = (vendor: { types: readonly string[] }, carried: readonly string[]) => {
  const names = new Set(carried.flatMap((name) => name.split('/')));
  return vendor.types.some((type) => buys(type).some((offer) => names.has(offer.type)));
};

export function workPlaces<V extends { x: number; y: number; types?: readonly string[] }>(
  here: { x: number; y: number },
  places: { bankers: readonly { x: number; y: number }[]; vendors: readonly V[] },
  allowed: (p: { x: number; y: number }) => boolean,
  visited: ReadonlyMap<string, number>,
  random: () => number = Math.random,
  curiosity = 0,
  // Of the vendors, those it has business with; the others it has no reason to walk into.
  business: (vendor: V) => boolean = () => true
) {
  const distance = (p: { x: number; y: number }) => Math.max(Math.abs(p.x - here.x), Math.abs(p.y - here.y));
  // Nearer first, as near as its curiosity takes as alike: each its own order.
  const felt = (p: { x: number; y: number }) => distance(p) * (1 + curiosity * random());
  const order = (points: { x: number; y: number }[]) =>
    points
      .filter((p) => p.x >= 0 && p.y >= 0 && distance(p) > 18 && allowed(p))
      .map((p) => ({ p, felt: felt(p) }))
      .sort(
        (a, b) => (visited.get(`${a.p.x},${a.p.y}`) ?? 0) - (visited.get(`${b.p.x},${b.p.y}`) ?? 0) || a.felt - b.felt
      )
      .map(({ p }) => p);
  const work = order([...places.bankers, ...places.vendors.filter(business)].map(({ x, y }) => ({ x, y })));
  if (work.length) return work;
  return order(
    [
      [24, 0],
      [0, 24],
      [-24, 0],
      [0, -24],
      [24, 24],
      [-24, -24]
    ].map(([x = 0, y = 0]) => ({ x: here.x + x, y: here.y + y }))
  );
}

// Whether it lets what it is after go for want of anything worth doing here: a skill or its safety,
// which then rest a while; never gold, which any work serves and which it would take up again at once.
export const letsGo = (motivation: Motivation | undefined) => !!motivation && motivation.want !== 'richer';

// A motivation for a want an excursion proposed (excursion.ts promoted): the skill its detours raised
// most, or gold; as far as its patience reaches.
export function motivationFor(mind: Mind, want: Want, skill: string | undefined, now: number): Motivation {
  const reach = 0.1 + 0.4 * mind.temper.patience;
  if (want === 'stronger' && skill) {
    const base = mind.skill(skill) ?? 0;
    const cap = mind.self.skills.get(skill)?.cap ?? 100;
    return { want, skill, start: base, amount: Math.max(0.1, Math.round((cap - base) * reach * 10) / 10), at: now };
  }
  const funds = mind.funds();
  return { want: 'richer', start: funds, amount: Math.max(1, Math.round(funds * reach)), at: now };
}
