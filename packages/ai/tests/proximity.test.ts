import { expect, spyOn, test } from 'bun:test';

import { parseRegions } from '@gemwright/common/game/regions';
import type { PlayerSession } from '@gemwright/network/session';
import { WorldView } from '@gemwright/network/world';

import { Atlas } from '../src/atlas';
import { empty } from '../src/beliefs';
import { Hands } from '../src/hands';
import { live } from '../src/live';
import { LoopBreaker } from '../src/loop-breaker';
import { Mind } from '../src/mind';
import * as affordances from '../src/options';
import * as planning from '../src/planning';
import { choices } from '../src/planning';
import type { Spawner } from '../src/spawns';
import { traitsOf } from '../src/traits';

const say = (text: string) => [{ verb: 'say' as const, text }];

// Harlan Ward in Minoc, 00:10:58 on 22 Nov, Mining his trade: ore at his feet worth 15.1 in 9 s
// (rate 1.69), against a zombie 68 tiles' walk away and back, its kill reckoned at 395 (rate 2.71).
// He went for the zombie. A miner beside ore mines: what lies a long walk off has to be worth that
// walk many times over, not barely more per second.
test('a miner beside ore mines rather than walk off to hunt', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining']);
  mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Mining: 60 } },
    where: { x: 2496, y: 567, z: 0, map: 1 }
  });
  const mine = {
    key: 'double-click my Pickaxe > target land243',
    id: 'mine',
    value: 15.1,
    seconds: 9,
    steps: say('mine')
  };
  const hunt = {
    key: 'go 2560,560: attack Zombie',
    id: 'seek Zombie 2560,560',
    value: 395 + 137,
    seconds: 9,
    walk: 68.5,
    steps: [{ verb: 'seek' as const, kind: 'Zombie', x: 2560, y: 560, z: 0, range: 5 }]
  };
  const offered = spyOn(affordances, 'options').mockImplementation(() => [mine, hunt]);
  try {
    expect(choices(mind, undefined, new Set(), { bankers: [], vendors: [] })[0]?.id).toBe('mine');
  } finally {
    offered.mockRestore();
  }
});

// Callum Thorne in Minoc, 00:38:15: smelting at rate 9.23 and digging at 7.54 beside him, and he set
// off for a cougar by Britain at -56.6, the pick the loop breaker made at random. Leaving a loop is
// for other work he can do, not a walk across the map.
test('leaving a loop it takes other worthwhile work, never a far walk or a loss', () => {
  const valued = [
    { id: 'smelt', rate: 9.23 },
    { id: 'dig 1340', rate: 7.54 },
    { id: 'dig 558', rate: 6.97 },
    { id: 'deposit', rate: -1 },
    { id: 'seek Cougar 1229,1655', rate: -56.56 }
  ];
  for (let n = 0; n < 100; n++) {
    const guard = new LoopBreaker(0);
    for (let i = 0; i < 3; i++) guard.ended('smelt', { completed: true, productive: false, interrupted: false }, i);
    const picked = guard.pick(valued, 10, () => n / 100);
    expect(['dig 1340', 'dig 558']).toContain(picked?.id ?? '');
  }
});

// Bowman Greaves at the Moonglow bank, 00:35:55: a fighter, offered nothing but banking at -1, so he
// moved on, fourteen times in four minutes. Moonglow's own region holds no spawn to fight; the
// island's wilds do, a short walk out of town. On the island, the island's spawns are his to hunt:
// weighed with the rest, which they never were.
test("on Moonglow island a fighter hunts the island's wilds", () => {
  const wilds: Spawner = {
    name: 'moonglow wilds',
    x: 4560,
    y: 1240,
    z: 0,
    map: 'Trammel',
    range: 10,
    max: 5,
    kinds: ['giantrat'],
    mx: { giantrat: 5 },
    delay: [5, 10]
  };
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [wilds], ['Macing', 'Tactics']);
  mind.steps = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  // Kept to Moonglow as gemwright.json ai.cities names it: its town region (one of Regions.xml's
  // Moonglow rects), the wilds lying outside it on the same island.
  mind.allowed = new Atlas(
    parseRegions(`<ServerRegions><Facet name="Trammel">
      <region type="TownRegion" priority="50" name="Moonglow"><rect x="4367" y="1050" width="142" height="145" /></region>
    </Facet></ServerRegions>`),
    [],
    [],
    []
  ).within(['Moonglow']);
  mind.atlas = {
    at: () => ({ map: 1, regions: [], kind: 'wild', guarded: false, land: 138906 })
  } as unknown as Atlas;
  // Far across the water from Moonglow: never its ground.
  expect(mind.allowed({ x: 1400, y: 1600 })).toBe(false);
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Macing: 60, Tactics: 60 } },
    where: { x: 4479, y: 1168, z: 0, map: 1 }
  });
  mind.observe({
    resident: 'r',
    at: Date.now(),
    kind: 'place',
    data: { map: 1, regions: ['Moonglow'], kind: 'town', guarded: true, land: 138906, island: 'Moonglow' },
    where: { x: 4479, y: 1168, z: 0, map: 1 }
  });
  const beliefs = (mind as unknown as { beliefs: import('../src/beliefs').Beliefs }).beliefs;
  for (let i = 0; i < 20; i++)
    beliefs.learn(
      'attack GiantRat',
      {},
      { ...empty(), seconds: 6, killed: 1, gained: { Gold: 5 }, skill: 0.2, skills: { Macing: 0.1 } },
      () => 0
    );
  const deposit = { key: 'deposit', id: 'deposit 4468,1158', value: -15.1, seconds: 15, steps: say('bank') };
  const offered = spyOn(affordances, 'options').mockImplementation(() => [deposit]);
  try {
    expect(choices(mind, undefined, new Set(), { bankers: [], vendors: [] }).map((o) => o.key)).toContain(
      'go 4560,1240: attack GiantRat'
    );
  } finally {
    offered.mockRestore();
  }
});

// Bowman Greaves again: "no worthwhile unblocked work", move on; and again, fourteen times. Moving on
// three times over with nothing come of it is a loop like any other: the fourth time it does
// something, the best it has, rather than walk off once more.
test('moving on three times for want of work is a loop, and the fourth time it does something', async () => {
  const world = new WorldView();
  world.serial = 1;
  world.position = { x: 100, y: 100, z: 0, direction: 0 };
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  let stopped = false;
  let moved = 0;
  const session = {
    world,
    phase: 'ready',
    emote: () => {},
    refreshSkills: async () => {},
    setWarMode: () => {},
    walk: async (direction: number) => {
      const here = world.position;
      if (here) world.position = { ...here, x: here.x + (direction === 2 ? 1 : -1), direction };
      return true;
    }
  } as unknown as PlayerSession;
  const deposit = { key: 'deposit', steps: say('bank') };
  const choose = spyOn(planning, 'liveChoices').mockImplementation(async () => [
    { ...deposit, source: deposit, id: 'deposit', value: -15, rate: -1, seconds: 15 }
  ]);
  const done: string[] = [];
  const act = spyOn(Hands.prototype, 'do').mockImplementation(async (step) => {
    if (step.verb === 'say') {
      done.push(step.text);
      stopped = true;
    }
    return true;
  });
  const timer = setTimeout(() => {
    stopped = true;
  }, 20_000);
  try {
    await live(
      session,
      mind,
      undefined,
      { shrines: [], bankers: [{ x: 130, y: 100 }], vendors: [] },
      () => stopped,
      (kind, data) => {
        if (kind === 'loop-broken' && (data as { reason?: string }).reason?.startsWith('No worthwhile')) moved++;
      }
    );
    expect(moved).toBe(3);
    expect(done).toEqual(['bank']);
  } finally {
    clearTimeout(timer);
    choose.mockRestore();
    act.mockRestore();
  }
}, 30_000);
