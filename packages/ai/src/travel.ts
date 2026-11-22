import type { Body } from './motion';

// How long a tile takes to cross, by how it moves (ServUO: a step every 0.4 seconds walking on foot,
// 0.2 running or walking mounted, 0.1 running mounted).
export const secondsPerTile = {
  walking: 0.4,
  running: 0.2,
  // flying: 0.1, // TODO: flying is not yet implemented
  mountedWalking: 0.2,
  mountedRunning: 0.1
} as const;

// Ways over that take no time on the way: the shard's hidden teleporters, already joined into the
// walk graph (walk-graph.ts). Not yet taken by residents, so outside the reckoning:
// moongates: the public gates between the towns, one step and a choice (moongate.ts);
// gateTravel: Gate Travel (Magery 7th circle) to a marked rune;
// recall: Recall (Magery 4th circle) to a marked rune or runebook.

// What a tile takes it, as it moves now: running, unless too winded to (walking), and twice as
// fast mounted.
export function tileSeconds(body: Pick<Body, 'mounted' | 'stamina'>) {
  const winded = body.stamina !== undefined && body.stamina <= 0;
  if (body.mounted) return winded ? secondsPerTile.mountedWalking : secondsPerTile.mountedRunning;
  return winded ? secondsPerTile.walking : secondsPerTile.running;
}
