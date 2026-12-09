import { LAYERS } from '@gemwright/common/game/layers';
import { isA, typesLooking } from '@gemwright/common/game/rules';
import type { Entity } from '@gemwright/network';

// ServUO Ethereals.cs: an ethereal statuette in the pack, double-clicked, casts a short spell that a
// blow interrupts, then rides as the mount on the mount layer; dismounted, it shrinks back into the
// pack. Mounted, the shard lets each step come twice as fast (the session paces steps by it).

/** Whether a piece is an ethereal mount's statuette. */
export const isEthereal = (graphic: number) => typesLooking(graphic).some((t) => isA(t, 'EtherealMount'));

/** The ethereal statuette among the pack's items, if any. */
export const etherealIn = (pack: readonly Entity[]) => pack.find((e) => e.kind === 'item' && isEthereal(e.graphic));

/** Whether it rides: something on its mount layer. */
export const riding = (worn: readonly Entity[]) => worn.some((e) => e.layer === LAYERS.mount);

/**
 * Mounts its ethereal: the statuette double-clicked, then a few seconds for the mount to show on
 * its mount layer. Whether it rides.
 */
export async function mountEthereal(
  session: {
    world: { serial: number | null; childrenOf: (serial: number) => Entity[] };
    use: (serial: number) => void;
  },
  pack: number,
  waitMs = 4000
) {
  const self = session.world.serial;
  if (self === null) return false;
  const statue = etherealIn(session.world.childrenOf(pack));
  if (!statue) return riding(session.world.childrenOf(self));
  session.use(statue.serial);
  const end = Date.now() + waitMs;
  while (Date.now() < end && !riding(session.world.childrenOf(self))) await Bun.sleep(100);
  return riding(session.world.childrenOf(self));
}
