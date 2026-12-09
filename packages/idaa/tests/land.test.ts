import { describe, expect, test } from 'bun:test';

import { HUNTING_GROUNDS, KNOWN_BANKS, VENDOR_SPOTS } from '../src/knowledge';
import { loadTeleporters, loadWay } from '../src/transport';
import { aimAt } from '../src/way';
import { DEFAULT_FILES_DIR, WorldMap } from '../src/world-map';

const map = WorldMap.load(DEFAULT_FILES_DIR);

// Run 2026-12-08: from New Haven, Moonglow Graveyard by moongate counted fewer steps than walking to
// Old Haven; the model was never told one was across the sea.
describe.skipIf(!map)('land', () => {
  test('a place is on the land the character stands on only when it walks there', () => {
    const way = loadWay(map as WorldMap, loadTeleporters().links);
    const newHaven = { x: 3461, y: 2570, z: 35 };
    expect(way.sameLand(newHaven, { x: 3675, y: 2600, z: 0 })).toBe(true);
    expect(way.sameLand(newHaven, { x: 4545, y: 1320, z: 0 })).toBe(false);
    expect(way.sameLand({ x: 1434, y: 1699, z: 0 }, { x: 2471, y: 564, z: 0 })).toBe(true);
  });

  // Run 2026-12-08: on the hill above New Haven's bank (height 35), the way to banker Georgetta was
  // planned at her own height: the roof above the bank, which no way reaches. "Unreachable destination".
  test('a place is aimed at its own height, not the one the character stands at', () => {
    const way = loadWay(map as WorldMap, loadTeleporters().links);
    const hill = { x: 3446, y: 2580, z: 35 };
    const georgetta = { x: 3483, y: 2570, z: 20 };
    expect(way.route(hill, aimAt(georgetta, hill))).toBeDefined();
    expect(aimAt({ x: 1, y: 2 }, hill)).toEqual({ x: 1, y: 2, z: 35 });
  });

  // Run 2026-12-08: measuring every known place in one search took 1.5 s each time she entered a new
  // 32-tile cell, with no step taken meanwhile: she ran, stopped, ran.
  test('every known place is measured in one quick search, each as far as its own way', () => {
    const way = loadWay(map as WorldMap, loadTeleporters().links);
    const at = { x: 3516, y: 2570, z: 14 };
    const places = [...KNOWN_BANKS, ...HUNTING_GROUNDS, ...VENDOR_SPOTS].map((p) => ({ x: p.x, y: p.y, z: at.z }));
    way.steps({ x: 3461, y: 2570, z: 35 }, places);
    // The next cell's search: the places' areas are known by now.
    const started = performance.now();
    const steps = way.steps(at, places);
    expect(performance.now() - started).toBeLessThan(300);
    for (const i of [0, 5, 40, 120, 300, 600]) {
      const place = places[i] as { x: number; y: number; z: number };
      expect(steps[i]).toBe(way.route(at, place)?.steps ?? null);
    }
  });
});
