import { expect, test } from 'bun:test';

import type { PlayerSession } from '@gemwright/network/session';

import type { HistoryEvent } from '../src/history';
import { Mind } from '../src/mind';
import { choices } from '../src/planning';
import { traitsOf } from '../src/traits';
import { seeing } from './fixtures/mind-sync';

const event = (at: number, kind: string, data: object): HistoryEvent => ({ resident: 'r', at, kind, data });

// Nolan Frost at the Magincia smiths, 22 Nov: 450 of 450 stones carried, he set off to buy a pickaxe
// 294 times in an hour, and each time the vendor's list opened and no room was found for it. A
// pickaxe weighs 11 stones (ServUO Pickaxe.cs): a buy it cannot carry is no buy at all.
const offered = (free: number) => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Mining']);
  mind.observe(
    event(0, 'awake', {
      serial: 1,
      self: { weight: { current: 450 - free, max: 450 } },
      skills: { Mining: 100 }
    })
  );
  mind.observe(event(1, 'heard', { serial: 20, cliloc: 1042759, arguments: '109' }));
  const session = {
    world: { serial: 1, position: { x: 10, y: 10, z: 0, direction: 2 }, entities: new Map() }
  } as unknown as PlayerSession;
  return choices(seeing(mind, session), undefined, new Set(), {
    bankers: [],
    vendors: [{ x: 10, y: 10, types: ['Tinker'] }]
  }).map((o) => o.key);
};

test('a miner with no room for a pickaxe does not set off to buy one', () => {
  expect(offered(0)).not.toContain('buy Pickaxe');
  expect(offered(10)).not.toContain('buy Pickaxe');
});

test('a miner with room for a pickaxe buys one', () => {
  expect(offered(11)).toContain('buy Pickaxe');
});
