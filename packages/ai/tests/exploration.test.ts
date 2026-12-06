import { expect, spyOn, test } from 'bun:test';

import type { PlayerSession } from '@gemwright/network/session';

import type { HistoryEvent } from '../src/history';
import { live } from '../src/live';
import { Mind } from '../src/mind';
import { perceive } from '../src/perceive';
import type { Spawner } from '../src/spawns';
import { type Traits, traitNames } from '../src/traits';
import { type Frontier, startFrontier } from './fixtures/frontier-shard';
import { type Recorded, recorded } from './fixtures/resident-run';

const CAMP = { x: 152, y: 108 };
const PROMISE = { x: 142, y: 130 };
const FAR_MINE = { x: 140, y: 100 };
const TOWN_MINE = { x: 104, y: 100 };
const ATTACK = /^attack /;
const HARVEST = /^double-click my .+ > target land/;

// The shard's word, as its spawn file has it: two places east where zombies may be, among birds (half
// their spawns each, two at most). Nothing else —
// no route, no destination, no promise that either will have anything when it arrives.
const spawners: Spawner[] = [
  {
    name: 'the camp',
    x: CAMP.x,
    y: CAMP.y,
    z: 0,
    map: 'Trammel',
    range: 4,
    max: 2,
    kinds: ['zombie', 'bird'],
    mx: { zombie: 1, bird: 1 },
    delay: [5, 10]
  },
  {
    name: 'the promise',
    x: PROMISE.x,
    y: PROMISE.y,
    z: 0,
    map: 'Trammel',
    range: 4,
    max: 2,
    kinds: ['zombie', 'bird'],
    mx: { zombie: 1, bird: 1 },
    delay: [5, 10]
  }
];

const traits = (over: Partial<Traits> = {}): Traits =>
  Object.fromEntries(traitNames.map((name) => [name, over[name] ?? 0.5])) as Traits;
// A seasoned miner of some nerve: the exploration pull must come from its own reading of the
// shard's word, not from being ordered anywhere.
const minerTraits = traits({ boldness: 0.6, diligence: 0.6, patience: 0.4, greed: 0.6 });

interface Resident {
  shard: Frontier;
  mind: Mind;
  events: HistoryEvent[];
}
const resident = (born: Traits, trade: string[], skills: Record<string, number>): Resident => {
  const shard = startFrontier({ skills });
  const events: HistoryEvent[] = [];
  const mind = new Mind('resident', (event) => events.push(event), born, spawners, trade);
  // A flat, open region: the way to anywhere is the distance across it (production's walk graph).
  mind.steps = (from, to) => Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y));
  return { shard, mind, events };
};

async function play(
  resident: Resident,
  stopWhen: (list: Recorded[]) => boolean,
  react?: (list: Recorded[]) => void,
  capMs = 90_000
): Promise<Recorded[]> {
  const { shard, mind, events } = resident;
  let stop = false;
  const push = (event: HistoryEvent) => {
    events.push(event);
    const list = recorded(events);
    react?.(list);
    if (!stop && stopWhen(list)) stop = true;
  };
  const stopPerception = perceive(
    shard.session as unknown as PlayerSession,
    'resident',
    (event) => {
      push(event);
      mind.observe(event);
    },
    shard.landAt
  );
  mind.awake = true;
  mind.acting = true;
  const started = Date.now();
  try {
    await live(
      shard.session as unknown as PlayerSession,
      mind,
      shard.terrain,
      shard.places,
      () => stop || Date.now() - started > capMs,
      (kind, data) => push({ resident: 'resident', at: Date.now(), kind, data })
    );
  } finally {
    stopPerception();
    shard.stop();
  }
  return recorded(events);
}

// A harvest's own record: the plan it was part of says where it stood.
const harvestIds = (list: Recorded[]) =>
  list
    .filter((entry) => entry.kind === 'plan-ended' && HARVEST.test(String(entry.data.key ?? '')))
    .map((entry) => String(entry.data.id ?? ''));

// A miner's living is mining: when the town seam gives out it goes looking for ground to work, not
// for something to fight (it has a pickaxe; the shard's word of a zombie camp is not its business).
test('it works out the town seam, then goes looking and works the rock it finds, never hunting', async () => {
  const miner = resident(minerTraits, ['Mining'], { Mining: 80, Wrestling: 75, Swords: 75, Tactics: 75 });
  // Where it looks first is its own chance (variety.test.ts); here it looks the way the rock lies.
  const chance = spyOn(Math, 'random').mockReturnValue(0);
  const list = await play(miner, (current) => {
    const far = harvestIds(current).filter((id) => id.includes(`${FAR_MINE.x},${FAR_MINE.y}`));
    return far.length >= 2;
  }).finally(() => chance.mockRestore());

  // It worked the familiar seam first, while it gave.
  expect(harvestIds(list).filter((id) => id.includes(`${TOWN_MINE.x},${TOWN_MINE.y}`)).length).toBeGreaterThanOrEqual(
    2
  );
  // Then the rock it came upon out of town, twice over at least.
  expect(harvestIds(list).filter((id) => id.includes(`${FAR_MINE.x},${FAR_MINE.y}`)).length).toBeGreaterThanOrEqual(2);
  // And never a fight it went looking for, nor a trip to a spawn.
  expect(list.some((entry) => entry.kind === 'outcome' && ATTACK.test(String(entry.data.key ?? '')))).toBe(false);
  expect(list.some((entry) => entry.kind === 'considered' && String(entry.data.doing ?? '').startsWith('go '))).toBe(
    false
  );
}, 180_000);

test('what it explored and found survives into the next session', async () => {
  const miner = resident(minerTraits, ['Mining'], { Mining: 80, Wrestling: 75, Swords: 75, Tactics: 75 });
  await play(miner, (current) =>
    current.some(
      (entry) => entry.kind === 'plan-ended' && String(entry.data.id ?? '').includes(`${FAR_MINE.x},${FAR_MINE.y}`)
    )
  );

  // The resident logs out, and in again back in town, with its history but nothing else.
  miner.shard.place(100, 100);
  const snapshot = miner.mind.snapshot();
  miner.events = [];
  const restored = new Mind('resident', (event) => miner.events.push(event), minerTraits, spawners, ['Mining']);
  restored.restore(snapshot);
  restored.steps = (from, to) => Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y));

  // The returning resident takes the town in through its eyes again before anything is weighed.
  miner.mind = restored;
  miner.shard.regrow();
  const session = miner.shard.session as unknown as PlayerSession;
  const stopPerception = perceive(
    session,
    'resident',
    (event) => {
      miner.events.push(event);
      restored.observe(event);
    },
    miner.shard.landAt
  );
  restored.awake = true;
  restored.acting = true;
  await Bun.sleep(50);

  // Back on the shard, it puts the knowledge to use: the town seam is long dry, the far one filled
  // again while it slept, and the next work is the rock it found in the session before.
  const started = Date.now();
  try {
    await live(
      session,
      restored,
      miner.shard.terrain,
      miner.shard.places,
      () =>
        miner.events.some(
          (event) =>
            event.kind === 'plan-ended' &&
            String((event.data as { id?: string }).id ?? '').includes(`${FAR_MINE.x},${FAR_MINE.y}`)
        ) || Date.now() - started > 90_000,
      (kind, data) => miner.events.push({ resident: 'resident', at: Date.now(), kind, data })
    );
  } finally {
    stopPerception();
    miner.shard.stop();
  }
  expect(
    harvestIds(recorded(miner.events)).filter((id) => id.includes(`${FAR_MINE.x},${FAR_MINE.y}`)).length
  ).toBeGreaterThanOrEqual(1);
}, 240_000);
