import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { stillValid } from '../src/recipes';
import { traitsOf } from '../src/traits';

// A plan done again unweighed (live.ts) stops at its recipe's own stops (v3.md): what it works with is
// gone, it carries more than it can, or its pack will take nothing more.
const worker = () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Tinkering']);
  let at = 0;
  const see = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: at++, kind, data, where: { x: 1, y: 1, z: 0, map: 1 } });
  see('awake', { serial: 1, self: { health: { current: 50, max: 50 }, weight: { current: 50, max: 400 } } });
  see('revealed', { serial: 2, kind: 'item', graphic: 3701, parent: 1, layer: 21, is: ['Backpack'] });
  see('revealed', { serial: 5, kind: 'item', graphic: 0x1bf2, amount: 10, parent: 2, is: ['IronIngot'] });
  return { mind, see };
};
const craft = { key: 'practise Tinkering', consumes: [5], steps: [] };

test('it goes on while it has what it works with and room for what it makes', () => {
  expect(stillValid(worker().mind, craft)).toBe(true);
});

test('it stops once the ingots are gone', () => {
  const { mind, see } = worker();
  see('lost', { serial: 5 });
  expect(stillValid(mind, craft)).toBe(false);
});

test('it stops once it carries more than it can', () => {
  const { mind, see } = worker();
  see('self', { weight: { current: 420, max: 400 } });
  expect(stillValid(mind, craft)).toBe(false);
});

// Everyday work is named by the recipe it belongs to and where in it a plan stands (v3.md): what leads
// to the work, the work itself (the cycle, done again while it holds), and what follows it.
test('plans are named by their recipe and stage', async () => {
  const { recipeOf } = await import('../src/recipes');
  expect(recipeOf('practise Tinkering')).toEqual({ name: 'practise Tinkering', stage: 'cycle' });
  expect(recipeOf('prepare practice Tinkering')).toEqual({ name: 'practise Tinkering', stage: 'prerequisite' });
  expect(recipeOf('recover mana for Magery')).toEqual({ name: 'practise Magery', stage: 'prerequisite' });
  expect(recipeOf('double-click my Pickaxe > target land3')).toEqual({ name: 'gather with Pickaxe', stage: 'cycle' });
  expect(recipeOf('double-click my TinkersTools > gump-response 2066278152:51')).toEqual({
    name: 'craft with TinkersTools',
    stage: 'cycle'
  });
  expect(recipeOf('go 1802,1506: attack Mongbat')).toEqual({ name: 'hunt Mongbat', stage: 'prerequisite' });
  expect(recipeOf('attack Mongbat')).toEqual({ name: 'hunt Mongbat', stage: 'cycle' });
  expect(recipeOf('sell Blacksmith: 3 IronIngot').stage).toBe('follow-up');
  expect(recipeOf('deposit').stage).toBe('follow-up');
  expect(recipeOf('smelt IronOre').stage).toBe('follow-up');
});

// Events go to the layer they concern (v3.md, across all): its own pack, health and load to the plan's
// still-valid check; what appears, leaves or strikes it to the detour weighing; another kind of place to
// its motivation; the rest needs nothing during a plan.
test('events are routed to the layer they concern', async () => {
  const { layerOf } = await import('../src/recipes');
  for (const kind of ['gained', 'lost', 'missing', 'resource-spent', 'listed']) expect(layerOf(kind)).toBe('recipe');
  for (const kind of ['seen', 'gone', 'damage', 'death', 'died', 'care', 'stranded', 'route-failed', 'self'])
    expect(layerOf(kind)).toBe('detour');
  expect(layerOf('place')).toBe('motivation');
});
