import type { Route } from './walk-graph';

// How it weighs the ways to a place (v3.md, Preference): the time each takes, slower on foot for what
// it carries beyond its limit, against how dangerous it has found the ground along each (hazard()). A
// cautious resident pays more for danger; a bold one less. Nothing here is a fixed rule.
export interface Weighing {
  // Seconds a step takes it now (travel.ts).
  tile: number;
  // How far beyond its limit it carries (0 within it): every step on foot costs that much more.
  overload: number;
  boldness: number;
  hazard: (p: { x: number; y: number }) => number;
}

export function danger(route: Route, hazard: Weighing['hazard']) {
  return 1 - route.legs.reduce((safe, leg) => safe * (1 - hazard(leg)), 1);
}

export function chooseWay(routes: readonly Route[], weighing: Weighing): Route | undefined {
  const cost = (route: Route) => {
    const seconds = route.steps * weighing.tile * (1 + weighing.overload);
    const safe = Math.max(Number.EPSILON, 1 - danger(route, weighing.hazard));
    return seconds / safe ** (2 - weighing.boldness);
  };
  return routes.reduce<Route | undefined>(
    (best, route) => (!best || cost(route) < cost(best) ? route : best),
    undefined
  );
}

// Where on a way it may think again: each gate, each teleporter, and the end.
export const decisionPoints = (route: Route) =>
  route.legs.filter((leg, i) => leg.kind !== 'walk' || i === route.legs.length - 1);

// Put somewhere else on the way, a place serving as well as the goal (any bank) that is now nearer by
// more than `margin`: the goal moved there.
export function nearer<T extends { x: number; y: number; z?: number; any?: readonly { x: number; y: number }[] }>(
  goal: T,
  at: { x: number; y: number },
  margin: number
): T | undefined {
  const away = (p: { x: number; y: number }) => Math.max(Math.abs(p.x - at.x), Math.abs(p.y - at.y));
  const best = goal.any?.reduce((a, b) => (away(b) < away(a) ? b : a));
  return best && away(best) + margin < away(goal) ? { ...goal, x: best.x, y: best.y, z: undefined } : undefined;
}
