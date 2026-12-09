import { expect, test } from 'bun:test';

import type { Entity } from '@gemwright/network';

import { inspected, judgeBetter } from '../src/wear';

// loop8: the worn ring was read before its hover arrived; the hover replaces the entity, so the
// comparison saw a ring with no properties and every new piece won.
test('a piece is judged as its hover shows it, not as it was before the hover came', async () => {
  const bare = { serial: 1, kind: 'item', graphic: 0x108a, properties: [] } as unknown as Entity;
  const entities = new Map([[1, bare]]);
  const session = {
    world: { entities },
    inspectProperties: async (serial: number) => {
      entities.set(serial, { ...bare, properties: [{ cliloc: 1060451, arguments: '#1044100\t15' }] } as Entity);
    }
  };
  const seen = await inspected(session, bare, () => () => {});
  expect(seen.properties).toHaveLength(1);
});

// Run 2026-12-08: resurrected bare, she put on a gnarled staff (Mace Fighting) and tried a butcher
// knife; the comparison never said what she could wield.
test('two pieces are compared knowing which of them the character can use', async () => {
  const seen: unknown[] = [];
  const provider = {
    decide: async (input: { state: unknown }) => {
      seen.push(input.state);
      return { answers: { better: { noul: 0.5 } } };
    }
  } as never;
  const P = (cliloc: number) => [
    { cliloc: 1050039, arguments: '' },
    { cliloc, arguments: '' }
  ];
  const staff = { serial: 1, kind: 'item', graphic: 0x13f8, properties: P(1061173) } as unknown as Entity;
  const sword = { serial: 2, kind: 'item', graphic: 0x13b9, properties: P(1061172) } as unknown as Entity;
  await judgeBetter(provider, {}, ['gnarled staff', staff], ['viking sword', sword], (e) =>
    e.serial === 1
      ? ['uses Mace Fighting, which the character has not trained']
      : ['uses Swordsmanship, which the character has at 87.8']
  );
  expect(JSON.stringify(seen[0])).toContain('uses Mace Fighting, which the character has not trained');
});
