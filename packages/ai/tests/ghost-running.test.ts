import { expect, test } from 'bun:test';

import { GHOST_BODIES } from '@gemwright/common/game/bodies';

import { bodyOnScreen, motion } from '../src/motion';

// A ghost reads no stamina, yet runs: ServUO checks a mover's stamina only while it is alive
// (WeightOverloading.EventSink_Movement), so a ghost on its way to a healer runs as anyone rested would.
test('a ghost runs, whatever stamina it reads', () => {
  const ghost = [...GHOST_BODIES][0] as number;
  const screen = {
    serial: 1,
    entities: new Map([[1, { serial: 1, kind: 'mobile', graphic: ghost, flags: 0 }]]),
    status: { stamina: 0 }
  };
  // As residents have learned it: running spends a little stamina a step, walking none.
  const locomotion = {
    experience: (key: string) =>
      key === 'foot run'
        ? { steps: 358874, seconds: 81_464, stamina: 2153 }
        : key === 'foot walk'
          ? { steps: 9286, seconds: 4021, stamina: 0 }
          : undefined,
    curiosity: 0.5
  };
  expect(motion(bodyOnScreen(screen as never), 40, locomotion as never).running).toBe(true);
});
