import { expect, spyOn, test } from 'bun:test';

import type { PlayerSession } from '@gemwright/network/session';

import { empty } from '../src/beliefs';
import type { Encounter } from '../src/encounter';
import { Mind } from '../src/mind';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';
import { seeing } from './fixtures/mind-sync';

// New Haven's undead: eighteen of them on screen at the spawn it stands in, and a ghoul spawn 160
// tiles off. What each kind has been worth to it is what 124a57e7 had learned live (a ghoul about
// 100, a skeleton or zombie about 30); each kill takes one off the screen. `admits` is its own
// judgement of the screen, whether it would take on the one it looks at with what is around it.
function undead(admits: (serial: number) => boolean, terrain?: import('../src/terrain').Terrain, aggressive = true) {
  const where = { x: 100, y: 10, z: 0, map: 1 };
  const spawner = (name: string, x: number, kinds: string[]) => ({
    name,
    x,
    y: 10,
    z: 0,
    map: 'Trammel',
    range: 10,
    max: 18,
    kinds,
    mx: {},
    delay: [5, 10] as [number, number]
  });
  const mind = new Mind(
    'r',
    () => {},
    traitsOf([], () => 0.5).traits,
    [spawner('undead', 100, ['zombie', 'skeleton']), spawner('ghouls', 260, ['ghoul'])],
    ['Macing', 'Tactics']
  );
  mind.observe({
    resident: 'r',
    at: 0,
    where,
    kind: 'awake',
    data: { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Macing: 80, Tactics: 80 } }
  });
  // Seen to cover five tiles a second, as residents ran there live.
  mind.observe({ resident: 'r', at: 0, where: { ...where, x: 95 }, kind: 'acted', data: { verb: 'walk' } });
  mind.observe({ resident: 'r', at: 1000, where, kind: 'acted', data: { verb: 'walk' } });
  mind.steps = (from, to) => Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  mind.encounter = { allows: admits, allowsKind: () => true, response: () => undefined } as unknown as Encounter;
  const worth: Record<string, { value: number; seconds: number }> = {
    Ghoul: { value: 100, seconds: 10 },
    Zombie: { value: 30, seconds: 15 },
    Skeleton: { value: 30, seconds: 15 }
  };
  const appraise = spyOn(mind, 'appraise').mockImplementation((key: string) => {
    const kind = /^attack (\w+)/.exec(key)?.[1] ?? '';
    const known = worth[kind];
    return known
      ? { n: 5, ...known, outcome: { ...empty(), seconds: known.seconds, gained: { Gold: known.value } } }
      : undefined;
  });
  // Whether its kind is one it has seen start fights: Britain's graveyard undead attack on sight,
  // New Haven's leave a passer-by be until struck.
  const threat = spyOn(mind, 'threat').mockImplementation(() => aggressive);
  const world = { serial: 1, position: { ...where, direction: 2 }, entities: new Map<number, object>() };
  const session = { world } as unknown as PlayerSession;
  for (let n = 0; n < 18; n++) {
    const serial = 100 + n;
    const kind = n % 2 ? 'Skeleton' : 'Zombie';
    const at = { x: 100 + 2 + (n % 6) * 2, y: 10 + Math.floor(n / 6) * 3, z: 0 };
    world.entities.set(serial, { serial, kind: 'mobile', name: `a ${kind.toLowerCase()}`, position: at });
    mind.observe({ resident: 'r', at: 1000, where, kind: 'seen', data: { serial, kind: 'mobile', is: [kind], ...at } });
    mind.observe({
      resident: 'r',
      at: 1000,
      where,
      kind: 'changed',
      data: { serial, name: `a ${kind.toLowerCase()}` }
    });
  }
  const places = { bankers: [], vendors: [] };
  // Each turn its best choice, a fight taking that one off the screen.
  const play = (turns: number) => {
    const chosen: string[] = [];
    for (let turn = 0; turn < turns; turn++) {
      const best = choices(seeing(mind, session), terrain, new Set(), places)[0];
      chosen.push(best?.key ?? 'nothing');
      const fought = best?.steps.find((s) => s.verb === 'fight');
      if (fought?.verb !== 'fight') break;
      world.entities.delete(fought.serial);
      mind.observe({ resident: 'r', at: 2000 + turn, where, kind: 'gone', data: { serial: fought.serial } });
    }
    return chosen;
  };
  const offered = () => choices(seeing(mind, session), terrain, new Set(), places);
  return {
    mind,
    play,
    offered,
    restore: () => {
      appraise.mockRestore();
      threat.mockRestore();
    }
  };
}

for (const [place, aggressive] of [
  ['Britain graveyard, where they attack on sight', true],
  ['New Haven, where they leave it be unprovoked', false]
] as const)
  test(`standing in a spawn of eighteen undead (${place}), it clears them before walking 160 tiles for a ghoul`, () => {
    const spawn = undead(() => true, undefined, aggressive);
    try {
      const chosen = spawn.play(20);
      expect(chosen.slice(0, 18).every((key) => key.startsWith('attack '))).toBe(true);
      expect(chosen[18]?.startsWith('go ')).toBe(true);
    } finally {
      spawn.restore();
    }
  });

test('undead on screen it judges it cannot take on are neither offered as fights nor hold it at the spawn', () => {
  const spawn = undead(() => false);
  try {
    const offered = spawn.offered().map((option) => option.key);
    expect(offered.some((key) => key.startsWith('attack '))).toBe(false);
    expect(offered.some((key) => key.startsWith('go '))).toBe(true);
  } finally {
    spawn.restore();
  }
});

test('one that struck it is fought back, even in a crowd it would not have taken on', () => {
  const spawn = undead(() => false);
  const struck = spyOn(spawn.mind, 'struck').mockImplementation((serial) => serial === 100);
  try {
    const best = spawn.offered()[0];
    expect(best?.steps.find((s) => s.verb === 'fight')).toMatchObject({ serial: 100, back: true });
  } finally {
    struck.mockRestore();
    spawn.restore();
  }
});

test('undead it has no line of sight to are neither offered as fights nor hold it at the spawn', () => {
  const walled = {
    sight: () => false,
    tile: () => ({ flags: 0 }),
    findTiles: () => [],
    named: () => new Set<number>(),
    findStatics: () => [],
    bestTiles: () => []
  } as unknown as import('../src/terrain').Terrain;
  const spawn = undead(() => true, walled);
  try {
    expect(spawn.offered().some((option) => option.key.startsWith('go '))).toBe(true);
    expect(spawn.offered().some((option) => option.key.startsWith('attack '))).toBe(false);
  } finally {
    spawn.restore();
  }
});
