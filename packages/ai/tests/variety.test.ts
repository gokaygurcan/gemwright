import { expect, test } from 'bun:test';

import { LoopBreaker } from '../src/loop-breaker';
import { vendorBuysAny, workPlaces } from '../src/motivation';
import { routeSeed } from '../src/path-search';

// Callum Thorne and Nolan Frost walked the same tiles to the same place at the same time: each walks a
// way of its own.
test('two residents going to the same place at the same moment take ways of their own', () => {
  const goal = { x: 1432, y: 1688 };
  const now = 1_800_000_000_000;
  expect(routeSeed(goal, now, 101)).not.toBe(routeSeed(goal, now, 202));
  expect(routeSeed(goal, now, 101)).toBe(routeSeed(goal, now, 101));
});

// Of two digs rated nearly the same, which one is not settled by the decimal point: a curious resident
// takes either; one far worse it never takes.
test('of plans rated nearly alike a curious resident takes either, never one far worse', () => {
  const valued = [
    { id: 'dig a', rate: 1 },
    { id: 'dig b', rate: 0.95 },
    { id: 'dig far', rate: 0.1 }
  ];
  const breaker = new LoopBreaker();
  const picks = new Set([0, 0.5, 0.99].map((r) => breaker.pick(valued, Date.now(), () => r, 0.5)?.id));
  expect(picks).toEqual(new Set(['dig a', 'dig b']));
  expect(breaker.pick(valued, Date.now(), () => 0.99, 0)?.id).toBe('dig a');
});

// Out of work at the same spot, two residents do not set off for the same next place in step: of
// places nearly as near, a curious one may try either first.
test('looking for work, places nearly as near are tried in an order of its own', () => {
  const places = { bankers: [{ x: 140, y: 100 }], vendors: [{ x: 100, y: 142 }] };
  // Each place its own draw, in turn.
  const first = (...draws: number[]) => {
    let i = 0;
    return workPlaces(
      { x: 100, y: 100 },
      places,
      () => true,
      new Map(),
      () => draws[i++ % draws.length] ?? 0,
      0.5
    )[0];
  };
  expect(new Set([first(0, 0), first(0.99, 0)].map((p) => `${p?.x},${p?.y}`))).toEqual(new Set(['140,100', '100,142']));
  expect(
    workPlaces(
      { x: 100, y: 100 },
      places,
      () => true,
      new Map(),
      () => 0.99,
      0
    )[0]
  ).toEqual({ x: 140, y: 100 });
});

// Nolan Frost, saws in his pack and nothing worth doing, walked into the inn by the west bridge: of the
// vendors about, he goes only to one with business for him (one that buys what he carries).
test('looking for work, it goes to a vendor that buys what it carries, never to one with nothing for it', () => {
  const places = {
    bankers: [],
    vendors: [
      { x: 140, y: 100, types: ['InnKeeper'] },
      { x: 100, y: 160, types: ['Carpenter'] }
    ]
  };
  const sells = (vendor: { types: readonly string[] }) => vendorBuysAny(vendor, ['Saw']);
  const tried = workPlaces(
    { x: 100, y: 100 },
    places,
    () => true,
    new Map(),
    () => 0,
    0,
    sells
  );
  expect(tried).toEqual([{ x: 100, y: 160 }]);
});
