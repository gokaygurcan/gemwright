import { expect, test } from 'bun:test';

import { lookupCreature } from '../src/knowledge';
import { creatureByTitle, isPrey, isThreat } from '../src/perception';

// Run 2026-12-08: at full health she fled from Shawn and Jacobe (red brigands 11 to 18 tiles away)
// and from Lyle, red by colour alone; she skipped ettins and trolls judged "risky" near Yew. A red
// mobile is no reason to flee unless it strikes or is judged deadly; a risky one may be fought.
test('a mobile is a threat when judged deadly or when it strikes, not by its colour', () => {
  expect(isThreat({ threatLevel: 'beatable' }, false)).toBe(false);
  expect(isThreat(null, false)).toBe(false);
  expect(isThreat({ threatLevel: 'deadly' }, false)).toBe(true);
  expect(isThreat({ threatLevel: 'beatable' }, true)).toBe(true);
});

test('prey is what it can take on: beatable or risky, never deadly', () => {
  expect(['harmless', 'beatable', 'risky', 'deadly'].map((l) => isPrey(l))).toEqual([false, true, true, false]);
});

test('a human known by its title: "Shawn the brigand" is a brigand', () => {
  expect(creatureByTitle('Shawn the brigand')?.type).toBe('Brigand');
  expect(creatureByTitle('Lyle the mage')).toBeNull();
  expect(creatureByTitle('Rowan Thorn')).toBeNull();
});

// A llama's body (0xDC) is shared with the Energy Vortex: no name, no guess.
test('a mobile with no name and a body several creatures share is not taken for any of them', () => {
  expect(lookupCreature(null, 0xdc)).toBeNull();
  expect(lookupCreature('a llama', 0xdc)?.type).toBe('Llama');
});
