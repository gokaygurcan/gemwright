import type { Mind } from './mind';
import type { Option } from './options';

const away = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// Corpses to loot (6 Dec: two mongbat corpses lay with their gold): any corpse in view, whoever killed
// it, as far as the shard allows (its refusals are followed, never a criminal act: care-memory.ts
// forbidden); and its own kills it had to leave while something still struck it, gone back to.
export function looting(mind: Mind): Option[] {
  const here = mind.position;
  if (!here) return [];
  const care = mind.care;
  const found: Option[] = [];
  const option = (key: string, serial: number, at: { x: number; y: number }): Option => ({
    key,
    id: `loot ${serial}`,
    steps: [
      { verb: 'walk', x: at.x, y: at.y, range: 2 },
      { verb: 'loot', serial }
    ],
    ...(mind.knows(key) ? {} : { value: mind.temper.curiosity, seconds: 3 })
  });
  const inView = new Set<number>();
  for (const corpse of mind.has().corpses) {
    if (corpse.x === undefined || corpse.y === undefined || corpse.name === 'my Corpse') continue;
    inView.add(corpse.serial);
    if (care.looted.has(corpse.serial) || care.forbidden.has(corpse.serial)) continue;
    if (away(here, { x: corpse.x, y: corpse.y }) > 18) continue;
    found.push(option(`loot ${corpse.name}`, corpse.serial, { x: corpse.x, y: corpse.y }));
  }
  for (const [serial, left] of care.skipped)
    if (!inView.has(serial) && mind.allowed(left)) found.push(option(`go back to loot ${left.name}`, serial, left));
  return found;
}
