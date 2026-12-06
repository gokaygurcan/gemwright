import { expect, test } from 'bun:test';

import { moongate } from '@gemwright/common/game/items';
import { moongateList } from '@gemwright/common/game/rules';
import { Layer } from '@gemwright/network/layers';

import { hover, lookOver } from '../src/hover';
import { identify } from '../src/knowledge';
import { Mind } from '../src/mind';
import { takeMoongate } from '../src/moongate';
import { craftPractice } from '../src/training-crafts';
import { traitsOf } from '../src/traits';
import { familyOf, isMelee } from '../src/weapons';

// What a thing is, is what its hover names it: a metal container engraver looks like tinker's tools
// (7864) and its hover says otherwise, so it is no tool to tinker with.
test('a look-alike its hover names otherwise is not the tool a craft needs', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits, [], ['Tinkering']);
  const observe = (kind: string, data: object) =>
    mind.observe({ resident: 'r', at: Date.now(), kind, data, where: { x: 10, y: 10, z: 0, map: 1 } });
  observe('awake', { serial: 1, self: { health: { current: 100, max: 100 } }, skills: { Tinkering: 10 } });
  observe('revealed', { serial: 2, parent: 1, layer: 21, is: ['Backpack'] });
  observe('revealed', { serial: 3, parent: 2, graphic: 7864, is: ['MetalContainerEngraver'] });
  observe('revealed', { serial: 4, parent: 2, graphic: 7154, amount: 50, is: ['IronIngot'] });
  const plans = craftPractice(mind, 'Tinkering', { bankers: [], vendors: [] });
  expect(plans.some((p) => p.steps.some((s) => s.verb === 'craft'))).toBe(false);
  observe('revealed', { serial: 5, parent: 2, graphic: 7864, is: ['TinkerTools'] });
  const tooled = craftPractice(mind, 'Tinkering', { bankers: [], vendors: [] });
  expect(tooled.some((p) => p.steps.some((s) => s.verb === 'craft'))).toBe(true);
});

// A blowpipe looks like a quarter staff (3721): what is held is a weapon, and of which family, as its
// hover names it.
test('a look-alike its hover names otherwise is no weapon', () => {
  const held = (cliloc: number) => ({ graphic: 3721, properties: [{ cliloc, arguments: '' }] });
  expect(familyOf(held(1023721))).toBe('Mace Fighting');
  expect(familyOf(held(1044609))).toBe('Wrestling');
  expect(isMelee(held(1044609))).toBe(false);
});

// Waking, everything it carries is hovered before it decides anything; what it already hovered is not.
test('waking, it hovers each thing it carries that it has not hovered yet', async () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const observe = (kind: string, data: object) => mind.observe({ resident: 'r', at: Date.now(), kind, data });
  observe('awake', { serial: 1, self: { health: { current: 100, max: 100 } } });
  observe('revealed', { serial: 2, parent: 1, layer: Layer.Backpack, graphic: 0xe75, is: ['Backpack'] });
  observe('revealed', { serial: 3, parent: 2, graphic: 3718, is: ['Pickaxe'] });
  observe('revealed', { serial: 4, parent: 2, graphic: 3834, is: ['Spellbook'] });
  const entities = new Map<number, object>([
    [2, { serial: 2, kind: 'item', graphic: 0xe75, parent: 1, layer: Layer.Backpack, properties: [] }],
    [3, { serial: 3, kind: 'item', graphic: 3718, parent: 2 }],
    [4, { serial: 4, kind: 'item', graphic: 3834, parent: 2, properties: [{ cliloc: 1023834, arguments: '' }] }]
  ]);
  const hovered: number[] = [];
  const session = {
    world: { serial: 1, entities },
    inspectProperties: async (serial: number) => {
      hovered.push(serial);
    }
  };
  await lookOver(session as never, mind, () => false);
  expect(hovered).toEqual([3]);
});

// A thing gone and another under its serial (a pickaxe broken and one bought): the new one is hovered.
test('what is gone is forgotten, so whatever comes under its serial is hovered again', async () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const observe = (kind: string, data: object) => mind.observe({ resident: 'r', at: Date.now(), kind, data });
  observe('awake', { serial: 1, self: { health: { current: 100, max: 100 } } });
  observe('revealed', { serial: 2, parent: 1, layer: Layer.Backpack, graphic: 0xe75, is: ['Backpack'] });
  observe('revealed', { serial: 10, parent: 2, graphic: 3718, is: ['Pickaxe'] });
  const entities = new Map<
    number,
    { serial: number; kind: string; graphic: number; parent: number; properties?: object[] }
  >([[10, { serial: 10, kind: 'item', graphic: 3718, parent: 2 }]]);
  const hovered: number[] = [];
  const session = {
    phase: 'ready',
    world: { serial: 1, entities, shown: new Set<number>() },
    inspectProperties: async (serial: number) => {
      hovered.push(serial);
      const item = entities.get(serial);
      if (item) item.properties = [{ cliloc: 1023718, arguments: '' }];
    }
  };
  let stop = false;
  const loop = hover(
    session as never,
    mind,
    () => stop,
    new Set(),
    () => false,
    1
  );
  await Bun.sleep(30);
  entities.delete(10);
  await Bun.sleep(30);
  entities.set(10, { serial: 10, kind: 'item', graphic: 3718, parent: 2 });
  await Bun.sleep(30);
  stop = true;
  await loop;
  expect(hovered).toEqual([10, 10]);
});

// An arena gate looks like a moongate (3948); its hover says otherwise, and it is no way to travel.
test('a gate its hover names otherwise is not taken as a moongate', async () => {
  const used: number[] = [];
  const entities = new Map<number, object>([
    [1, { serial: 1, kind: 'mobile', graphic: 400 }],
    [
      20,
      {
        serial: 20,
        kind: 'item',
        graphic: moongate,
        position: { x: 10, y: 10, z: 0 },
        properties: [{ cliloc: 1115879, arguments: '' }]
      }
    ]
  ]);
  const session = {
    world: { serial: 1, map: 1, position: { x: 10, y: 11, z: 0 }, entities, gumps: new Map(), journal: [] },
    use: (serial: number) => used.push(serial)
  };
  const to = Object.keys(moongateList)[0] as string;
  expect(
    await takeMoongate(
      session as never,
      { x: 10, y: 10, to },
      async () => true,
      () => true
    )
  ).toBe(false);
  expect(used).toEqual([]);
});

// A door is identified like anything else: the door types its look and hover allow, not a word.
test('a door in the world is identified as the doors it may be', () => {
  const types = identify({ kind: 'item', graphic: 1653, properties: [{ cliloc: 1021653, arguments: '' }] });
  expect(types).toContain('MetalDoor');
  expect(types).not.toContain('Door');
});
