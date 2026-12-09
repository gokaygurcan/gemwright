import { expect, test } from 'bun:test';

import { bankOpened } from '../src/knowledge';

test('the bank is open only when the banker answered this "bank", not when an old box is remembered', () => {
  expect(bankOpened([{ text: 'bank' }, { text: 'Bank container has 2 items, 8 stones' }])).toBe(true);
  expect(bankOpened([{ text: 'bank' }, { text: 'balance' }])).toBe(false);
  expect(bankOpened([])).toBe(false);
});
