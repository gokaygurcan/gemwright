import { expect, test } from 'bun:test';

import type { Entity } from '@gemwright/network';

import { insurancePrice, isInsured, judgeInsurance, toggleInsurance } from '../src/insurance';

// ServUO PlayerMobile: the self menu's "Toggle Item Insurance" (6201) puts up a cursor; the item
// targeted is insured (1060873) or no longer (1060874), and the cursor comes back for the next one.
const piece = (serial: number, lines: number[]) =>
  ({
    serial,
    kind: 'item',
    graphic: 0x1415,
    properties: lines.map((cliloc) => ({ cliloc, arguments: '' }))
  }) as unknown as Entity;

test('an insured piece says so on its hover', () => {
  expect(isInsured(piece(1, [1050039, 1061682]))).toBe(true);
  expect(isInsured(piece(1, [1050039]))).toBe(false);
});

test('insuring goes through the self menu and the cursor, and the cursor that comes back is put down', async () => {
  const journal: { cliloc?: number }[] = [];
  const sent: string[] = [];
  const world = {
    serial: 7,
    target: null as { id: number } | null,
    entities: new Map([[1, piece(1, [])]]),
    get heard() {
      return journal.length;
    },
    journalSince: (mark: number) => journal.slice(mark)
  };
  const session = {
    world,
    context: async () => [{ index: 3, cliloc: 3006201, flags: 0 }],
    selectContext: (_serial: number, index: number) => {
      sent.push(`menu ${index}`);
      world.target = { id: 1 };
    },
    target: (at: { serial: number } | null) => {
      sent.push(at ? `target ${at.serial}` : 'cancel');
      world.target = null;
      if (at) {
        journal.push({ cliloc: 1060398 }, { cliloc: 1060873 });
        world.target = { id: 2 };
      }
    }
  };
  expect(await toggleInsurance(session as never, 1, 500)).toBe('insured');
  expect(sent).toEqual(['menu 3', 'target 1', 'cancel']);
});

test("whether to insure is the model's call, asked both ways round with the gold and deaths at hand", async () => {
  const states: unknown[] = [];
  const answers = [0.8, 0.3];
  const provider = {
    decide: async (input: { state: unknown }) => {
      states.push(input.state);
      return { answers: { q: { noul: answers.shift() ?? 0.5 } } };
    }
  } as never;
  const p = await judgeInsurance(provider, {
    piece: 'bascinet',
    properties: [],
    price: 'about 600 to 800 gold each time it dies',
    bankedGold: 18000,
    huntingEarns: 'about 110 gold a minute',
    deaths: '2 deaths in the last 10 hours',
    spareInBank: 'bone helmet'
  });
  expect(p).toBeCloseTo(0.75);
  expect(JSON.stringify(states[0])).toContain('2 deaths in the last 10 hours');
});

// Live 2026-12-08: a worn piece whose shop price is 18 cost 321 to insure: ServUO prices a piece by
// its magic first (imbuing weight, 10 to 800), and by its shop price only when it has none.
test('the price ServUO asks: up to 800 by its magic, its shop price only for a plain piece', () => {
  expect(insurancePrice('Bascinet', true)).toBe('10 to 800 gold each time it dies, by its magic');
  expect(insurancePrice('Bascinet', false)).toMatch(/^about \d+ gold each time it dies$/);
  expect(insurancePrice('NoSuchThing', false)).toBe('about 600 gold each time it dies');
});
