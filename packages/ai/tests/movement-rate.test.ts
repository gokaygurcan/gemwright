import { expect, test } from 'bun:test';

import { Mind } from '../src/mind';
import { type Body, type Locomotion, movement } from '../src/motion';
import { traitsOf } from '../src/traits';

// motion.ts movement() as it was before its rates were read once: the reference the faster one must
// match exactly.
function before(body: Body, experience: Locomotion['experience'] = () => undefined, curiosity = 0) {
  const { mounted, flying } = body;
  const wings = body.winged ? [flying, !flying] : [flying];
  return (tiles: number) =>
    wings
      .flatMap((flight) =>
        [false, true].map((running) => {
          const key = `${mounted ? 'mounted' : flight ? 'flying' : 'foot'} ${running ? 'run' : 'walk'}`;
          const past = experience(key);
          const prior = (mounted ? 0.2 : 0.4) / (running ? 2 : 1);
          const seconds = (tiles * ((past?.seconds ?? 0) + prior)) / ((past?.steps ?? 0) + 1);
          const fatigue = (tiles * Math.max(0, past?.stamina ?? 0)) / ((past?.steps ?? 0) + 1);
          const chance = fatigue ? Math.min(1, (body.stamina ?? fatigue) / fatigue) : 1;
          return {
            key,
            running,
            flying: flight,
            seconds,
            cost: seconds / (chance || Number.MIN_VALUE) / (1 + curiosity / ((past?.steps ?? 0) + 1))
          };
        })
      )
      .reduce((best, mode) => (mode.cost < best.cost ? mode : best));
}

test('travel time read once per decision is the same, mode and seconds, as read for every tile', () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let n = 0; n < 2000; n++) {
    const body: Body = {
      mounted: random() < 0.3,
      flying: random() < 0.2,
      winged: random() < 0.2,
      stamina: random() < 0.1 ? undefined : Math.round(random() * 120)
    };
    const learned = new Map<string, { steps: number; seconds: number; stamina: number }>();
    for (const key of ['foot run', 'foot walk', 'mounted run', 'mounted walk', 'flying run', 'flying walk'])
      if (random() < 0.7)
        learned.set(key, {
          steps: Math.round(random() * 5000),
          seconds: random() * 2000,
          stamina: random() < 0.5 ? 0 : random() * 400 - 50
        });
    const experience = (key: string) => learned.get(key);
    const curiosity = random();
    const now = movement(body, experience, curiosity);
    const then = before(body, experience, curiosity);
    for (const tiles of [0, 1, 2, 7, 18, 40, 80, 160, 320, 1234, 5000]) expect(now(tiles)).toEqual(then(tiles));
  }
});

// A walk cut short partway: the steps it did take are learned (movement events), and the next
// decision's travel times are worked out from them, not from what the last decision read.
test('after a walk breaks partway, the next decision travels at what those steps taught it', () => {
  const mind = new Mind('r', () => {}, traitsOf([], () => 0.5).traits);
  const body: Body = { mounted: false, flying: false, winged: false, stamina: 100 };
  const first = movement(body, mind.locomotion.experience)(40);
  // Twenty slow steps before the way was lost (a crowd, a door): a second each.
  mind.observe({
    resident: 'r',
    at: 1,
    kind: 'movement',
    data: { key: 'foot run', steps: 20, seconds: 20, stamina: 0 }
  });
  mind.observe({
    resident: 'r',
    at: 2,
    kind: 'movement',
    data: { key: 'foot walk', steps: 20, seconds: 20, stamina: 0 }
  });
  const next = movement(body, mind.locomotion.experience)(40);
  expect(next.seconds).toBeGreaterThan(first.seconds);
  expect(next).toEqual(before(body, mind.locomotion.experience)(40));
});
