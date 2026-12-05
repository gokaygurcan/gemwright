import { expect, test } from 'bun:test';

import { Beliefs, empty, type Outcome } from '../src/beliefs';

const worth = (o: Outcome) => 10 * o.killed - 100 * o.died;

// Fights at full health ended in kills and fights at a fifth of it in death: its health earns its
// weight by predicting that, and then decides what it expects; how laden it was never did.
test('a part of the situation counts once it has made predictions better', () => {
  const beliefs = new Beliefs();
  for (let i = 0; i < 6; i++) {
    const carried = i % 3;
    beliefs.learn('attack Ogre', { health: 1, carried }, { ...empty(), killed: 1 }, worth);
    beliefs.learn('attack Ogre', { health: 0.2, carried }, { ...empty(), died: 1 }, worth);
  }
  expect(beliefs.weight('health')).toBeGreaterThan(beliefs.weight('carried'));
  const low = beliefs.expect('attack Ogre', { health: 0.25, carried: 1 }).outcome?.died ?? 0;
  const high = beliefs.expect('attack Ogre', { health: 0.95, carried: 1 }).outcome?.died ?? 1;
  expect([low > 0.8, high < 0.2]).toEqual([true, true]);
});

// A resident's memory of each kind of attempt keeps its recent ones in detail and the rest only
// as what they added up to: its checkpoint stays small however long it lives, and what it expects
// without a telling situation is still the mean of every attempt.
test('beliefs keep recent attempts and the sum of all of them', () => {
  const beliefs = new Beliefs();
  for (let i = 0; i < 2000; i++) beliefs.learn('mine', {}, { ...empty(), killed: i < 1000 ? 1 : 0 }, worth);
  const kept = (state: ReturnType<Beliefs['snapshot']>) =>
    (state as unknown as { pasts: Map<string, unknown[]> }).pasts.get('mine')?.length;
  expect(kept(beliefs.snapshot())).toBeLessThan(2000);
  expect(beliefs.expect('mine', {})).toMatchObject({ n: 2000, outcome: { killed: 0.5 } });

  const old = new Beliefs();
  const pasts = new Map([['mine', Array.from({ length: 2000 }, () => ({ context: {}, outcome: empty() }))]]);
  old.restore({ ...old.snapshot(), pasts } as unknown as ReturnType<Beliefs['snapshot']>);
  expect(kept(old.snapshot())).toBeLessThan(2000);
});

// Each kind of attempt keeps hundreds of its recent ones, nearly every part of them nothing: what it
// keeps of each is what it brought, and what it expects is the same as from the whole of them.
test('a remembered attempt keeps only what it brought, and is expected from alike', () => {
  const beliefs = new Beliefs();
  const dug = { ...empty(), seconds: 1.5, gained: { IronOre: 2 }, heard: { 503043: 1 } };
  for (let i = 0; i < 4; i++) beliefs.learn('dig', { health: 1 - i / 10 }, dug, worth);
  const kept = (beliefs.snapshot() as unknown as { pasts: Map<string, { outcome: object }[]> }).pasts.get('dig');
  expect(kept?.[0]?.outcome).toEqual({ seconds: 1.5, gained: { IronOre: 2 }, heard: { 503043: 1 } });
  expect(beliefs.expect('dig', { health: 0.9 }, undefined, { health: 1 }).outcome).toEqual(dug);
});

// The same question asked twice has one answer until another attempt is learned.
test('an expectation is answered again only after something is learned', () => {
  const beliefs = new Beliefs();
  beliefs.learn('mine', {}, { ...empty(), killed: 1 }, worth);
  const first = beliefs.expect('mine', { health: 1 });
  expect(beliefs.expect('mine', { health: 1 })).toBe(first);
  beliefs.learn('mine', {}, { ...empty(), killed: 0 }, worth);
  expect(beliefs.expect('mine', { health: 1 }).outcome?.killed).toBe(0.5);
});
