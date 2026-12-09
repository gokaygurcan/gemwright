import { expect, test } from 'bun:test';

import { WorldView } from '@gemwright/network';

import { unheard } from '../src/observe';

// Run 2026-12-08: past the journal's 200 kept lines, "You have left the protection of the town
// guards" went unheard; she believed herself guarded and never chose prey in Vesper Graveyard.
test('lines heard after the journal starts letting its oldest go are still heard', () => {
  const world = new WorldView();
  const reader = { heard: 0 };
  for (let i = 0; i < 250; i++) world.addJournal({ serial: -1, name: 'System', text: `line ${i}` } as never);
  expect(unheard(world, reader).at(-1)?.text).toBe('line 249');
  world.addJournal({
    serial: -1,
    name: 'System',
    cliloc: 500113,
    text: 'You have left the protection of the town guards.'
  } as never);
  expect(unheard(world, reader).map((e) => e.cliloc)).toEqual([500113]);
});
