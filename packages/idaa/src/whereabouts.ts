import { homeCityAt } from './knowledge';
import type { Spot, Way } from './way';

/**
 * Where a place lies as the character sees it from where it stands: on the land underfoot or over
 * the sea, and by which of its home cities. A player stays where it is unless elsewhere is worth the
 * trip; these are the facts it weighs that by. Null with nothing to say.
 */
export function whereabouts(way: Way | null, here: Spot | null, there: { x: number; y: number }) {
  const home = homeCityAt(there);
  const land =
    way && here
      ? way.sameLand(here, { ...there, z: here.z })
        ? 'on the land it stands on'
        : 'on other land than where it stands'
      : null;
  return [land, home ? `by its home city ${home}` : 'away from its home cities'].filter(Boolean).join(', ');
}
