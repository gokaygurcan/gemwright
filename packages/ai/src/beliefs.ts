import { tuning } from './tuning';

export interface Outcome {
  seconds: number;
  health: number;
  skill: number;
  // Which skills moved, and by how much.
  skills: Record<string, number>;
  gained: Record<string, number>;
  lost: Record<string, number>;
  heard: Record<string, number>;
  died: number;
  killed: number;
  // How far it ends up from where it began, and whether it is on another map.
  moved: number;
  crossed: number;
}
// The situation an attempt began in, relative to the resident: how healthy it was, how much it
// carried, how many creatures were about, how hurt its opponent was. A missing part is unknown.
export type Context = Record<string, number>;

export interface Expectation {
  n: number;
  alike: number;
  foreseen: boolean;
  outcome: Outcome | undefined;
}

export const empty = (): Outcome => ({
  seconds: 0,
  health: 0,
  skill: 0,
  skills: {},
  gained: {},
  lost: {},
  heard: {},
  died: 0,
  killed: 0,
  moved: 0,
  crossed: 0
});
export const add = (into: Record<string, number>, key: string, amount: number) => {
  into[key] = (into[key] ?? 0) + amount;
};
export const round = (n: number) => Math.round(n * 1000) / 1000;
export const scale = (o: Outcome, by: number): Outcome => {
  const each = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round(v * by)]));
  return {
    seconds: round(o.seconds * by),
    health: round(o.health * by),
    skill: round(o.skill * by),
    skills: each(o.skills ?? {}),
    gained: each(o.gained),
    lost: each(o.lost),
    heard: each(o.heard),
    died: round(o.died * by),
    killed: round(o.killed * by),
    moved: round(o.moved * by),
    crossed: round(o.crossed * by)
  };
};
export const fold = (into: Outcome, o: Partial<Outcome>, by = 1) => {
  into.seconds += (o.seconds ?? 0) * by;
  into.health += (o.health ?? 0) * by;
  into.skill += (o.skill ?? 0) * by;
  into.died += (o.died ?? 0) * by;
  into.killed += (o.killed ?? 0) * by;
  into.moved += (o.moved ?? 0) * by;
  into.crossed += (o.crossed ?? 0) * by;
  for (const part of ['skills', 'gained', 'lost', 'heard'] as const)
    for (const [k, v] of Object.entries(o[part] ?? {})) add(into[part], k, v * by);
};
export const difference = (observed: Outcome, expected: Outcome) => {
  const keyed = (a: Record<string, number>, b: Record<string, number>) =>
    Object.fromEntries(
      [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .map((k) => [k, round((a[k] ?? 0) - (b[k] ?? 0))] as const)
        .filter(([, v]) => v !== 0)
    );
  return {
    seconds: round(observed.seconds - expected.seconds),
    health: round(observed.health - expected.health),
    skill: round(observed.skill - expected.skill),
    gained: keyed(observed.gained, expected.gained),
    lost: keyed(observed.lost, expected.lost),
    died: round(observed.died - expected.died),
    killed: round(observed.killed - expected.killed),
    moved: round(observed.moved - expected.moved),
    crossed: round(observed.crossed - expected.crossed)
  };
};

// What each kind of attempt has brought, and in what situation. An expectation weighs every past
// attempt by how alike its situation was to now: each part of the situation measured against how
// much it has varied across those attempts, and counted only as much as it has earned. A part earns
// its weight by making predictions better: after each attempt, how much closer (or further) would
// counting it have predicted the outcome's worth than leaving it out? Every part starts out counting
// for nothing, so at first all past attempts count alike. Foresight from the wiki counts as one more attempt.
export class Beliefs {
  snapshot() {
    return { ...this };
  }

  restore(state: ReturnType<Beliefs['snapshot']>) {
    Object.assign(this, state);
    expectations.delete(this);
    // A checkpoint from before attempts were counted, or kept whole, holds every attempt.
    for (const [key, pasts] of this.pasts) {
      if (!this.tried.has(key)) this.tried.set(key, pasts.length);
      forget(pasts);
      for (const past of pasts) past.outcome = sparse(past.outcome);
    }
  }

  private readonly travel = new Map<string, { steps: number; seconds: number; stamina: number }>();

  moved(key: string, steps: number, seconds: number, stamina: number) {
    const past = this.travel.get(key) ?? { steps: 0, seconds: 0, stamina: 0 };
    this.travel.set(key, {
      steps: past.steps + steps,
      seconds: past.seconds + seconds,
      stamina: past.stamina + stamina
    });
  }

  movement(key: string) {
    return this.travel.get(key);
  }

  private readonly depleted = new Map<string, { at: number; until: number }>();

  exhaust(bank: { x: number; y: number; width: number; height: number }, until: number, at = Date.now()) {
    const x = Math.floor(bank.x / bank.width) * bank.width;
    const y = Math.floor(bank.y / bank.height) * bank.height;
    for (let dx = 0; dx < bank.width; dx++)
      for (let dy = 0; dy < bank.height; dy++) this.depleted.set(`${x + dx},${y + dy}`, { at, until });
  }

  availability(key: string, now = Date.now()) {
    const depleted = this.depleted.get(key);
    if (!depleted || depleted.until <= now) return 1;
    return Math.max(0, (now - depleted.at) / (depleted.until - depleted.at));
  }

  private readonly executions = new Map<string, { tries: number; succeeded: number }>();

  executed(id: string, succeeded: boolean) {
    const past = this.executions.get(id) ?? { tries: 0, succeeded: 0 };
    past.tries++;
    if (succeeded) past.succeeded++;
    this.executions.set(id, past);
  }

  chance(id: string) {
    const past = this.executions.get(id);
    return past ? (past.succeeded + tuning.chancePrior) / (past.tries + tuning.chancePrior) : 1;
  }
  // Its recent attempts of each kind in detail; the rest only as their totals, moments and count.
  private readonly pasts = new Map<string, { context: Context; outcome: Partial<Outcome> }[]>();
  private readonly tried = new Map<string, number>();
  private readonly totals = new Map<string, Outcome>();
  private readonly moments = new Map<string, Map<string, { n: number; mean: number; m2: number }>>();
  private readonly earned = new Map<string, { better: number; moved: number }>();

  // `worth`: how much an outcome means to the resident, the measure a prediction is judged by.
  learn(key: string, context: Context, outcome: Outcome, worth: (o: Outcome) => number) {
    const pasts = this.pasts.get(key) ?? [];
    for (const part of Object.keys(context)) {
      const miss = (weight: number) => {
        const expected = this.expect(key, context, undefined, { [part]: weight }).outcome;
        return expected ? Math.abs(worth(expected) - worth(outcome)) : 0;
      };
      const counted = miss(1);
      const left = miss(0);
      const record = this.earned.get(part) ?? { better: 0, moved: 0 };
      record.better += left - counted;
      record.moved += Math.abs(left - counted);
      this.earned.set(part, record);
    }
    const total = this.totals.get(key) ?? empty();
    fold(total, outcome);
    this.totals.set(key, total);
    const moments = this.moments.get(key) ?? new Map();
    for (const [part, value] of Object.entries(context)) {
      const moment = moments.get(part) ?? { n: 0, mean: 0, m2: 0 };
      moment.n++;
      const delta = value - moment.mean;
      moment.mean += delta / moment.n;
      moment.m2 += delta * (value - moment.mean);
      moments.set(part, moment);
    }
    this.moments.set(key, moments);
    pasts.push({ context, outcome: sparse(outcome) });
    forget(pasts);
    this.tried.set(key, (this.tried.get(key) ?? pasts.length - 1) + 1);
    fold(this.lived, outcome);
    this.attempts++;
    this.pasts.set(key, pasts);
  }

  // What its own crafting has made: what answering a craft menu opened with a tool of its own gave it.
  made() {
    if (this.madeAt !== this.attempts) {
      this.madeAt = this.attempts;
      this.products = new Set(
        [...this.totals]
          .filter(([key]) => /^double-click my \S+ > gump-response /.test(key))
          .flatMap(([, total]) => Object.keys(total.gained))
      );
    }
    return this.products;
  }
  private madeAt = -1;
  private products = new Set<string>();

  // How much a part of the situation counts: how much it has made predictions better, of all it has
  // changed them. A part that helps by chance as often as it hurts nets out to nothing.
  weight(part: string) {
    const record = this.earned.get(part);
    return record?.moved ? Math.max(0, record.better / record.moved) : 0;
  }

  // The skill an attempt trains: the one its past attempts moved most.
  trains(key: string) {
    return Object.entries(this.totals.get(key)?.skills ?? {})
      .filter(([, by]) => by > 0)
      .sort((a, b) => b[1] - a[1])[0]?.[0];
  }

  keys() {
    return this.pasts.keys();
  }

  // Whether it has tried this key at all: what it could expect from it, if anything.
  has(key: string) {
    return this.pasts.has(key);
  }

  // All it has lived, whatever the attempt, added up, and over how many attempts.
  readonly lived = empty();
  attempts = 0;

  // The same question asked again before anything new is learned has the same answer.
  expect(key: string, context: Context, foresight?: Partial<Outcome>, trying?: Record<string, number>): Expectation {
    if (trying) return this.weigh(key, context, foresight, trying);
    let memo = expectations.get(this);
    if (memo?.attempts !== this.attempts || memo.answers.size > 10_000) {
      memo = { attempts: this.attempts, answers: new Map() };
      expectations.set(this, memo);
    }
    const asked = `${key}\0${JSON.stringify(context)}\0${foresight ? JSON.stringify(foresight) : ''}`;
    let answer = memo.answers.get(asked);
    if (!answer) {
      answer = this.weigh(key, context, foresight, {});
      memo.answers.set(asked, answer);
    }
    return answer;
  }

  private weigh(
    key: string,
    context: Context,
    foresight: Partial<Outcome> | undefined,
    trying: Record<string, number>
  ): Expectation {
    const pasts = this.pasts.get(key) ?? [];
    const tried = this.tried.get(key) ?? pasts.length;
    const spread = new Map<string, { sd: number; weight: number }>();
    for (const part of Object.keys(context)) {
      const moment = this.moments.get(key)?.get(part);
      const weight = trying[part] ?? this.weight(part);
      if (moment && moment.m2 > 0 && weight > 0) spread.set(part, { sd: Math.sqrt(moment.m2 / moment.n), weight });
    }
    const total = empty();
    let weight = 0;
    if (!spread.size) {
      const accumulated = this.totals.get(key);
      if (accumulated) fold(total, accumulated);
      weight = tried;
    } else
      for (const past of pasts) {
        let distance = 0;
        for (const [part, { sd, weight }] of spread) {
          const then = past.context[part];
          const now = context[part];
          if (then !== undefined && now !== undefined) distance += weight * ((now - then) / sd) ** 2;
        }
        const alike = Math.exp(-distance / 2);
        fold(total, past.outcome, alike);
        weight += alike;
      }
    if (foresight) {
      fold(total, { ...empty(), ...foresight });
      weight++;
    }
    return {
      n: tried,
      alike: round(weight - (foresight ? 1 : 0)),
      foreseen: !!foresight,
      outcome: weight ? scale(total, 1 / weight) : undefined
    };
  }
}

// Each resident's answers since it last learned, kept apart from what it checkpoints.
const expectations = new WeakMap<Beliefs, { attempts: number; answers: Map<string, Expectation> }>();

// What an attempt brought, without the parts it left at nothing: most of a past attempt is nothing,
// and hundreds of each kind are kept.
const sparse = (o: Partial<Outcome>): Partial<Outcome> =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => (typeof v === 'number' ? v !== 0 : Object.keys(v ?? {}).length > 0))
  );

const forget = (pasts: unknown[]) => {
  if (pasts.length > tuning.pastsKept) pasts.splice(0, pasts.length - tuning.pastsKept);
};
