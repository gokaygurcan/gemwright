// The resident's world for a trip (v3.md): the ways there, walking and through gates, widened by a
// band as curious as it is, and the destination's surroundings. Places outside it are not looked at
// while it travels. A gate's jump is no stretch of ground: nothing between a gate and where it leads is
// on the way.
type Point = { x: number; y: number };
export interface Corridor {
  segments: [Point, Point][];
  to: Point;
  band: number;
  // False when the way leaves the cities it is kept to: not a way it may take.
  valid: boolean;
}

const SCREEN = 18;

export function buildCorridor(
  from: Point,
  to: Point,
  legs: readonly { kind: string; x: number; y: number }[],
  curiosity: number,
  allowed: (p: Point) => boolean
): Corridor {
  // The way it would walk straight there, and the way the route takes it.
  const segments: [Point, Point][] = [[from, to]];
  let last: Point | undefined = from;
  for (const leg of legs) {
    const at = { x: leg.x, y: leg.y };
    if (last) segments.push([last, at]);
    last = leg.kind === 'walk' ? at : undefined;
  }
  if (last) segments.push([last, to]);
  const valid = legs.every((leg) => allowed(leg)) && allowed(to);
  return { segments, to, band: SCREEN * (1 + curiosity), valid };
}

const along = (p: Point, [a, b]: [Point, Point]) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

// Whether a place is in its world for this trip: within the band of a way there, or about the
// destination (twice the band: where it means to be, it looks further).
export function inCorridor(corridor: Corridor, p: Point) {
  if (Math.hypot(p.x - corridor.to.x, p.y - corridor.to.y) <= 2 * corridor.band) return true;
  return corridor.segments.some((segment) => along(p, segment) <= corridor.band);
}
