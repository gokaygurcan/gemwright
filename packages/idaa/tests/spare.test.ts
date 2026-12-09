import { expect, test } from 'bun:test';

import { fitFor } from '../src/gear';
import { forSale, type ItemPlan, planFor, planOf, toBank } from '../src/perception';
import { bankedSpares, leftoverGear, sparesToTake } from '../src/spare';

test('a keep stored for one piece of gear is asked again; a spare, and a keep for a kind of supply, hold', () => {
  expect(planOf('0x4011A3D9', { plan: 'keep' })).toBeNull();
  expect(planOf('0x4011A3D9', { plan: 'spare' })).toBe('spare');
  expect(planOf('graphic:3962', { plan: 'keep' })).toBe('keep');
});

// loop8: platemail just taken off (its plan cleared to be asked again) was sold before it was.
test('a vendor may have what is to be sold or dropped; not what is not yet assessed, kept, spare or banked', () => {
  expect(([null, 'sell', 'drop', 'spare', 'keep', 'deposit_at_bank'] as (ItemPlan | null)[]).map(forSale)).toEqual([
    false,
    true,
    true,
    false,
    false,
    false
  ]);
});

test('a piece says whether the character can use it: the skill it trains and the strength it needs', () => {
  const lines = [
    { property: 'skill required: mace fighting', value: null, meaning: '' },
    { property: 'strength requirement', value: '90', meaning: '' }
  ];
  const fit = fitFor(lines, [{ name: 'Swordsmanship', value: 72.8 }], 72);
  expect(fit[0]).toContain('has not trained');
  expect(fit[1]).toContain('cannot wear or hold it');
});

// Run 2026-12-08: a dagger marked to be judged again, and axes, a lance and a necklace, all carried
// for good under a "keep" stored for their look by an older version: never judged, never banked.
test('a piece of gear is judged by its own plan; a plan for its look holds only for supplies', () => {
  const plans = new Map<string, ItemPlan | null>([
    ['0x400F6A33', null],
    ['graphic:3921', 'keep'],
    ['graphic:3963', 'keep']
  ]);
  expect(planFor(plans, '0x400F6A33', 3921, true)).toBeNull(); // the dagger, to be judged again
  expect(planFor(plans, '0x4011D7EF', 3921, true)).toBeNull(); // gear kept only by its look
  expect(planFor(plans, '0x40139405', 3963, false)).toBe('keep'); // a reagent's kind stays kept
});

// Run 2026-12-08: eight spares rode in her pack trip after trip, lost on death and weighing her down;
// a spare waits in the bank box, the bank trip being cheap.
test('a spare goes to the bank with what is to be banked', () => {
  expect((['deposit_at_bank', 'spare', 'keep', 'sell', null] as (ItemPlan | null)[]).map(toBank)).toEqual([
    true,
    true,
    false,
    false,
    false
  ]);
});

test('a spare in the bank box still meets new finds, as its hover was when it was put away', () => {
  const banked = bankedSpares(
    [
      {
        key: '0x4011F1F5',
        value: {
          name: 'ring',
          graphic: 4234,
          plan: 'spare',
          properties: [{ cliloc: 1060451, arguments: '#1044100\t15' }]
        }
      },
      { key: '0x40058B65', value: { name: 'thigh boots', graphic: 5905, plan: 'spare' } },
      { key: '0x4011625B', value: { name: 'bone leggings', graphic: 5202, plan: 'deposit_at_bank' } }
    ],
    new Set([0x40058b65])
  );
  expect(banked.map((b) => [b.name, b.entity.serial, b.entity.properties?.length])).toEqual([['ring', 0x4011f1f5, 1]]);
  // One put away before its hover was seen is still known to be there, with nothing to weigh it by.
  const unseen = bankedSpares(
    [{ key: '0x40088EFA', value: { name: 'scimitar', graphic: 5046, plan: 'spare' } }],
    new Set()
  );
  expect(unseen.map((b) => b.entity.properties?.length)).toEqual([0]);
});

// Run 2026-12-08: resurrected with nothing on, she banked and sold beside eight spares in her bank
// box and went hunting bare-handed. What is empty on her body she takes back out.
test('from the bank box, a spare for each place left empty on her body', () => {
  const item = (serial: number, graphic: number) => ({ serial, graphic }) as never;
  const layers: Record<number, number> = { 5049: 1, 3937: 1, 5139: 6, 5082: 4, 4234: 8 };
  const taken = sparesToTake(
    [item(1, 0x13b9), item(2, 0x1413), item(3, 0x13da), item(4, 0x108a), item(5, 0x0f61)],
    new Set([4]),
    (g) => layers[g] ?? null,
    (serial) => serial !== 4
  );
  expect(taken.map((t: { serial: number }) => t.serial)).toEqual([1, 2]);
});

// Two of each piece and no more: one worn, one spare in the bank. A piece that beats neither is sold
// where a vendor buys it, else dropped; never banked or carried.
test('gear that is neither worn nor the spare is sold, or dropped where nobody buys it', () => {
  expect(leftoverGear(['Weaponsmith'])).toBe('sell');
  expect(leftoverGear([])).toBe('drop');
});
