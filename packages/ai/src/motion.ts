import { GARGOYLE_BODIES, GHOST_BODIES } from '@gemwright/common/game/bodies';
import { Layer } from '@gemwright/network/layers';

import type { Mind } from './mind';
import type { Screen } from './perceive';

export interface Travel {
  steps: number;
  seconds: number;
  stamina: number;
}
export interface Locomotion {
  experience: (key: string) => Travel | undefined;
  curiosity: number;
  observed: (key: string, steps: number, seconds: number, stamina: number) => void;
}
// The body that moves: riding or not, flying or not, whether it has wings to choose with, and the
// stamina it has to run on; none for a ghost, which reads none and runs regardless (ServUO checks
// stamina only for the living, WeightOverloading.EventSink_Movement).
export interface Body {
  mounted: boolean;
  flying: boolean;
  winged: boolean;
  stamina?: number;
}
// Its body as it knows itself (mind.ts), for weighing journeys.
export const bodyOf = (mind: Mind): Body => ({
  mounted: mind.riding,
  flying: mind.self.flying,
  winged: GARGOYLE_BODIES.has(mind.self.body ?? 0),
  stamina: GHOST_BODIES.has(mind.self.body ?? 0) ? undefined : mind.self.stamina?.current
});
// Its body as the screen shows it now (perceive.ts), for the hands that move it.
export const bodyOnScreen = (screen: Screen): Body => {
  const self = screen.entities.get(screen.serial ?? -1);
  return {
    mounted: [...screen.entities.values()].some((e) => e.parent === screen.serial && e.layer === Layer.Mount),
    flying: !!((self?.flags ?? 0) & 4),
    winged: GARGOYLE_BODIES.has(self?.graphic ?? 0),
    stamina: GHOST_BODIES.has(self?.graphic ?? 0) ? undefined : screen.status?.stamina
  };
};
export function motion(body: Body, tiles: number, learned?: Locomotion) {
  return movement(body, learned?.experience, learned?.curiosity)(tiles);
}
export function movement(body: Body, experience: Locomotion['experience'] = () => undefined, curiosity = 0) {
  const { mounted, flying } = body;
  const wings = body.winged ? [flying, !flying] : [flying];
  // What each way of moving takes a tile, read once: the same for every distance asked of it.
  const modes = wings.flatMap((flight) =>
    [false, true].map((running) => {
      const key = `${mounted ? 'mounted' : flight ? 'flying' : 'foot'} ${running ? 'run' : 'walk'}`;
      const past = experience(key);
      const prior = (mounted ? 0.2 : 0.4) / (running ? 2 : 1);
      const steps = (past?.steps ?? 0) + 1;
      return {
        key,
        running,
        flying: flight,
        seconds: (past?.seconds ?? 0) + prior,
        fatigue: Math.max(0, past?.stamina ?? 0),
        steps,
        learning: 1 + curiosity / steps
      };
    })
  );
  return (tiles: number) => {
    let best: { key: string; running: boolean; flying: boolean; seconds: number; cost: number } | undefined;
    for (const mode of modes) {
      const seconds = (tiles * mode.seconds) / mode.steps;
      const fatigue = (tiles * mode.fatigue) / mode.steps;
      const chance = fatigue ? Math.min(1, (body.stamina ?? fatigue) / fatigue) : 1;
      const cost = seconds / (chance || Number.MIN_VALUE) / mode.learning;
      if (!best || cost < best.cost)
        best = { key: mode.key, running: mode.running, flying: mode.flying, seconds, cost };
    }
    return best as NonNullable<typeof best>;
  };
}
