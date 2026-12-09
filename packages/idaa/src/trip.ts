import type { JsonValue } from './ai/types';

/**
 * A trip into town to sell and bank, remembered across decisions and restarts (a `town_trip`
 * belief): what it set out to do and what it has done so far. It decides nothing; it is what the
 * model is shown so that each next step is its own choice made knowing the trip.
 */
export interface TripStop {
  kind: 'sold' | 'banked';
  place: string;
  items: number;
  gold: number;
  at: number;
}

export interface Trip {
  startedAt: number;
  /** Where it set out from: the work it left. */
  leftWork: string | null;
  stops: TripStop[];
}

/** What is still left for the trip, as the loop measures it now. */
export interface TripLeft {
  unsoldItems: number;
  unsoldGold: number;
  nearestBuyerSteps: number | null;
  toBank: number;
  carriedGold: number;
  /** What a death would take of it (perception.ts deathCost). */
  onDeath?: string;
  bankSteps: number | null;
  weight: number | null;
  maxWeight: number | null;
  /** Gold its hunting has brought in a minute, measured; null until measured. */
  huntingGoldPerMinute: number | null;
  /** What one kill at the ground it would hunt drops (its creatures' loot gold, averaged). */
  huntingGoldAKill?: { ground: string; gold: number } | null;
  /** Spares in the bank box for places now empty on its body. */
  regear?: readonly string[];
}

// About how many steps a minute of travel covers, running and walking mixed.
export const STEPS_A_MINUTE = 200;

export const startTrip = (leftWork: string | null, now = Date.now()): Trip => ({ startedAt: now, leftWork, stops: [] });

export const withStop = (trip: Trip, stop: TripStop): Trip => ({ ...trip, stops: [...trip.stops, stop] });

export function parseTrip(value: unknown): Trip | null {
  const v = value as Partial<Trip> | null;
  if (!v || typeof v.startedAt !== 'number' || !Array.isArray(v.stops)) return null;
  return { startedAt: v.startedAt, leftWork: typeof v.leftWork === 'string' ? v.leftWork : null, stops: v.stops };
}

/** Whether the trip still has something it set out for within reach. */
export const tripUnfinished = (left: TripLeft) =>
  (left.unsoldItems > 0 && left.nearestBuyerSteps !== null) ||
  ((left.toBank > 0 || left.carriedGold > 0 || (left.regear?.length ?? 0) > 0) && left.bankSteps !== null);

const minutes = (steps: number) => {
  const m = steps / STEPS_A_MINUTE;
  return m < 1 ? 'under a minute' : `about ${Math.round(m)} minute(s)`;
};

/** Gold a minute of walking to it earns, the yardstick a weak model can set against hunting. */
const rate = (gold: number, steps: number) => {
  const r = Math.round(gold / Math.max(steps / STEPS_A_MINUTE, 0.5));
  return r < 1 ? 'under 1 gold a minute' : `about ${r} gold a minute`;
};

function room(weight: number | null, maxWeight: number | null) {
  if (weight === null || maxWeight === null || maxWeight <= 0) return null;
  const share = weight / maxWeight;
  const note =
    share >= 0.9
      ? 'nearly full, little room for loot'
      : share >= 0.6
        ? 'room for some loot'
        : 'plenty of room for loot';
  return `pack ${weight}/${maxWeight} stones: ${note}`;
}

/** The trip as the model reads it: done so far, left to do with what it is worth for the time, and the pack. */
export function describeTrip(trip: Trip, left: TripLeft, now = Date.now()): JsonValue {
  const done = trip.stops.map((s) =>
    s.kind === 'sold'
      ? `sold ${s.items} item(s) for ${s.gold} gold at ${s.place}`
      : `banked ${s.items} item(s) at ${s.place}`
  );
  const unsold =
    left.unsoldItems === 0
      ? null
      : left.nearestBuyerSteps === null
        ? `${left.unsoldItems} item(s) worth about ${left.unsoldGold} gold; no known buyer in reach`
        : `${left.unsoldItems} item(s) worth about ${left.unsoldGold} gold, ${minutes(left.nearestBuyerSteps)} away: ${rate(left.unsoldGold, left.nearestBuyerSteps)}`;
  const toBank =
    (left.toBank || left.carriedGold) && left.bankSteps !== null
      ? `${left.carriedGold} gold and ${left.toBank} item(s), ${minutes(left.bankSteps)} away; ${left.onDeath ?? 'whatever is carried is lost on death'}`
      : null;
  return {
    minutesSoFar: Math.round((now - trip.startedAt) / 60_000),
    leftWork: trip.leftWork,
    done,
    left: {
      unsold,
      toBank,
      ...(left.regear?.length
        ? { regear: `spare ${left.regear.join(', ')} to take out of the bank box for what is missing on its body` }
        : {}),
      packAfter: room(left.weight, left.maxWeight)
    },
    huntingEarns:
      left.huntingGoldPerMinute === null
        ? left.huntingGoldAKill
          ? `not measured yet; a kill at ${left.huntingGoldAKill.ground} drops about ${left.huntingGoldAKill.gold} gold`
          : 'not measured yet'
        : `about ${Math.round(left.huntingGoldPerMinute)} gold a minute`
  };
}

/** Gold its hunting brought in and the minutes it took, kept over the last two hours of hunting. */
export interface HuntingIncome {
  gold: number;
  minutes: number;
}

const INCOME_WINDOW_MINUTES = 120;

export function addHunting(income: HuntingIncome | null, gold: number, minutes: number): HuntingIncome {
  const total = { gold: (income?.gold ?? 0) + gold, minutes: (income?.minutes ?? 0) + minutes };
  if (total.minutes <= INCOME_WINDOW_MINUTES) return total;
  const keep = INCOME_WINDOW_MINUTES / total.minutes;
  return { gold: total.gold * keep, minutes: INCOME_WINDOW_MINUTES };
}

/** Measured once there are a few minutes of hunting behind it. */
export const goldPerMinute = (income: HuntingIncome | null) =>
  income && income.minutes >= 3 ? income.gold / income.minutes : null;

/** How the trip is stuck, for the leave question: null while it is getting somewhere. */
export const tripStall = (
  loop: { looping: boolean; reason: string | null; stagnantCycles: number },
  lastOutcome: string | undefined
) =>
  loop.looping
    ? `for its last ${loop.stagnantCycles} decisions it has got nowhere (${loop.reason ?? 'stagnant'})${lastOutcome ? `; the last one: ${lastOutcome}` : ''}`
    : null;
