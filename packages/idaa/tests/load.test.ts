import { describe, expect, test } from 'bun:test';

import { fitsLoad, overloaded, stepStamina } from '../src/load';

describe('load', () => {
  test('a find that would overload her does not fit', () => {
    expect(fitsLoad({ weight: 361, maxWeight: 359 }, 3)).toBe(false);
    expect(fitsLoad({ weight: 343, maxWeight: 359 }, 3)).toBe(true);
    expect(fitsLoad({ weight: 361, maxWeight: 359 }, null)).toBe(true);
  });

  test('up to four stones over costs nothing', () => {
    expect(overloaded({ weight: 363, maxWeight: 359 })).toBe(false);
    expect(overloaded({ weight: 364, maxWeight: 359 })).toBe(true);
    expect(overloaded(null)).toBe(false);
  });

  test('at 399 of 352 stones a step costs 6 stamina walking and 12 running', () => {
    expect(stepStamina({ weight: 399, maxWeight: 352 }, false)).toBe(6);
    expect(stepStamina({ weight: 399, maxWeight: 352 }, true)).toBe(12);
    expect(stepStamina({ weight: 350, maxWeight: 352 }, true)).toBe(0);
  });
});
