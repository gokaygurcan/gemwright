import { expect, test } from 'bun:test';

import type { HistoryEvent } from '../src/history';
import { Mind } from '../src/mind';
import { stance } from '../src/planning';
import { traitsOf } from '../src/traits';

// Callum Thorne, 26 Nov 22:30 to 23:50: 259 times in and out of war mode, up to 221 seconds at a
// time, walking to hunts in it. A player is in war mode only in a fight: the shard puts it there as it
// attacks (ServUO Mobile.Attack), and the fight over, it leaves it.
test('whatever it sets out to do, a hunt or a fight, it goes out of war mode', () => {
  expect(stance()).toEqual({ verb: 'war', enabled: false });
});

// Jasper Quill, 26 Nov 22:52 to 23:48: 154 attacks on Callum Thorne, an innocent at the Britain bank
// who had not struck him that day, because once struck (23 Nov) Callum stayed one fighting him for
// good. The shard forgets an aggressor two minutes after its last blow (ServUO AggressorInfo).
test('one that struck it is fighting it only until the shard forgets the blow', () => {
  const struck = (ago: number) => {
    const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
    const at = Date.now() - ago;
    const see = (t: number, kind: string, data: object) =>
      mind.observe({ resident: 'r', at: at + t, kind, data } as HistoryEvent);
    see(0, 'awake', { serial: 1, self: {} });
    see(0, 'animated', { serial: 9460, type: 0, action: 0 });
    see(100, 'damage', { key: 1, value: { at: at + 100, amount: 5 } });
    return mind.struck(9460);
  };
  expect(struck(10_000)).toBe(true);
  expect(struck(3 * 60_000)).toBe(false);
});
