import { describe, expect, test } from 'bun:test';

import { WorldView } from '@gemwright/network';

import { readStrike } from '../src/struck';

function world() {
  const w = new WorldView();
  w.serial = 1;
  w.position = { x: 100, y: 100, z: 0, direction: 0 };
  w.entities.set(2, {
    serial: 2,
    kind: 'mobile',
    graphic: 0x1a,
    position: { x: 101, y: 100, z: 0, direction: 0 }
  } as never);
  w.entities.set(3, {
    serial: 3,
    kind: 'mobile',
    graphic: 0x1a,
    position: { x: 108, y: 100, z: 0, direction: 0 }
  } as never);
  return w;
}

describe('strikes taken', () => {
  test('a spell is credited to the caster that sent the effect, even from afar', () => {
    const w = world();
    const at = Date.now();
    w.effects.set(1, { source: 3, graphic: 0x379f, at });
    w.damage.set(1, { amount: 12, at });
    expect(readStrike(w, at - 1)).toMatchObject({ amount: 12, attacker: 3, by: 'spell' });
  });

  test('a blow without an effect is credited to the mobile beside it that just swung', () => {
    const w = world();
    const at = Date.now();
    w.animations.set(2, { type: 0, action: 0, at });
    w.damage.set(1, { amount: 5, at });
    expect(readStrike(w, at - 1)).toMatchObject({ amount: 5, attacker: 2, by: 'melee' });
    expect(readStrike(w, at)).toBeNull();
  });

  // A spell placed on the victim (lightning, flame strike) names no caster; the caster's cast is in sight.
  test('a blow with no effect and nobody beside it goes to the one in sight that just cast', () => {
    const w = new WorldView();
    w.serial = 1;
    w.position = { x: 100, y: 100, z: 0, direction: 0 };
    w.entities.set(3, {
      serial: 3,
      kind: 'mobile',
      graphic: 0x3a,
      position: { x: 106, y: 100, z: 0, direction: 0 }
    } as never);
    const at = Date.now();
    w.animations.set(3, { type: null, action: 16, at: at - 2000 });
    w.damage.set(1, { amount: 42, at });
    expect(readStrike(w, at - 1)).toMatchObject({ amount: 42, attacker: 3, by: 'spell' });
  });
});
