import { expect, test } from 'bun:test';

import { WorldView } from '@gemwright/network';

import { heardSince } from '../src/hands';

// The journal keeps only its latest 200 lines: a mark taken as its length stops seeing new lines
// once it is full, so a mount's refusal ("not yours") went unheard.
test('a refusal heard after the journal is full is still heard', () => {
  const world = new WorldView();
  for (let i = 0; i < 250; i++) world.addJournal({ serial: -1, name: 'System', text: `line ${i}` } as never);
  const mark = world.heard;
  world.addJournal({ serial: -1, name: 'System', cliloc: 501264 } as never);
  expect(heardSince(world, mark, [501264])).toBe(true);
  expect(heardSince(world, world.heard, [501264])).toBe(false);
});
