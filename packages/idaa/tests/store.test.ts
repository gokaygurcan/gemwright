import { describe, expect, test } from 'bun:test';

import type { Entity } from '@gemwright/network';
import { Notoriety } from '@gemwright/network/opcodes';

import { parseAdminCommand, resolveAdminDirective, WHISPER_SPEECH_TYPE } from '../src/commands';
import { IdaaStore } from '../src/store';
import { loadTeleporters, loadWay } from '../src/transport';
import { WorldMap } from '../src/world-map';

describe('store and world navigation', () => {
  test('store creates, reuses, and replaces account records', () => {
    const store = new IdaaStore(':memory:');
    try {
      const first = store.getOrCreateAccount('127.0.0.1:2593');
      expect(first.created).toBe(true);

      const second = store.getOrCreateAccount('127.0.0.1:2593');
      expect(second.created).toBe(false);
      expect(second.account.id).toBe(first.account.id);

      const replacement = store.createReplacementAccount('127.0.0.1:2593', first.account.id, 'blocked');
      expect(replacement.id).not.toBe(first.account.id);
      expect(store.listAccounts('127.0.0.1:2593').length).toBe(2);
    } finally {
      store.close();
    }
  });

  test('Way graph reachability routes across Trinsic, moongates, and roads while rejecting unreachable tiles', async () => {
    const map = WorldMap.load();
    if (!map) return;

    const teleporters = loadTeleporters();
    expect(teleporters.links.length).toBeGreaterThan(0);

    const reach = loadWay(map, teleporters.links);
    // Unreachable ocean coordinate returns undefined — never plotted.
    expect(reach.route({ x: 1830, y: 2780, z: 0 }, { x: 2400, y: 2600, z: 0 }, 42)).toBeUndefined();

    // Trinsic -> Britain Graveyard and Trinsic -> Jhelom Graveyard route cleanly through Trinsic Moongate.
    const toBritain = reach.route({ x: 1918, y: 2732, z: 20 }, { x: 1380, y: 1475, z: 0 }, 42);
    expect(toBritain).toBeDefined();
    expect(toBritain?.legs.some((l) => l.kind === 'gate' && l.to === 'britain')).toBe(true);

    const toJhelom = reach.route({ x: 1830, y: 2780, z: 0 }, { x: 1314, y: 3720, z: 0 }, 42);
    expect(toJhelom).toBeDefined();
    expect(toJhelom?.legs.some((l) => l.kind === 'gate' && l.to === 'jhelom')).toBe(true);

    // Rowan's Trinsic position (1912,2880,0) executes every way leg to Trinsic Moongate via WorldMap.findPath with 0 indoor steps.
    const toGate = reach.route({ x: 1912, y: 2880, z: 0 }, { x: 1828, y: 2948, z: -20 }, 42);
    expect(toGate).toBeDefined();
    if (toGate) {
      let cur = { x: 1912, y: 2880, z: 0, direction: 0 };
      for (let i = 0; i < toGate.legs.length; i++) {
        const leg = toGate.legs[i];
        if (!leg) break;
        const stopDist = i === toGate.legs.length - 1 ? 1 : 4;
        const legPath = map.findPath(1, cur, leg, {
          stopDistance: stopDist,
          avoidTiles: teleporters.tiles,
          seed: 42
        });
        expect(legPath.every((s) => !map.isBuildingTile(1, s.x, s.y, s.z))).toBe(true);
        const end = legPath[legPath.length - 1] ?? cur;
        expect(Math.max(Math.abs(end.x - leg.x), Math.abs(end.y - leg.y))).toBeLessThanOrEqual(stopDist);
        cur = { x: end.x, y: end.y, z: end.z, direction: 'dir' in end ? end.dir : cur.direction };
      }
      expect(Math.max(Math.abs(cur.x - 1828), Math.abs(cur.y - 2948))).toBeLessThanOrEqual(1);
    }

    // Local tile A* follows roads instead of forest, enters 0 buildings, never climbs upper floors, and varies by seed.
    const tripA = map.findPath(
      1,
      { x: 1430, y: 1696, z: 0, direction: 0 },
      { x: 1380, y: 1475 },
      { stopDistance: 10, seed: 101 }
    );
    const tripB = map.findPath(
      1,
      { x: 1430, y: 1696, z: 0, direction: 0 },
      { x: 1380, y: 1475 },
      { stopDistance: 10, seed: 202 }
    );
    expect(tripA.length).toBeGreaterThan(40);
    expect(tripB.length).toBeGreaterThan(40);
    const roadSteps = tripA.filter((s) => {
      const k = map.cell(1, s.x, s.y)?.land.kind;
      return k === 'road' || k === 'dirt';
    }).length;
    const forestSteps = tripA.filter((s) => map.cell(1, s.x, s.y)?.land.kind === 'forest').length;
    const indoorSteps = tripA.filter((s) => map.isBuildingTile(1, s.x, s.y, s.z)).length;
    const variedSteps = tripA.filter((s, i) => tripB[i] && (tripB[i].x !== s.x || tripB[i].y !== s.y)).length;
    expect(roadSteps).toBeGreaterThan(forestSteps * 5);
    expect(indoorSteps).toBe(0);
    expect(variedSteps).toBeGreaterThan(10);
  });

  test('line of sight sees through openable doors, blocks solid walls, and ghost routes across Vesper canals', () => {
    const map = WorldMap.load();
    if (!map) return;

    const closedDoor: Entity = {
      serial: 0x40000123,
      kind: 'item',
      graphic: 0x06a5,
      position: { x: 1431, y: 1696, z: 0, direction: 0 },
      amount: 1,
      hue: 0,
      flags: 0,
      properties: []
    };
    expect(map.hasLineOfSight(1, { x: 1430, y: 1696, z: 0 }, { x: 1432, y: 1696, z: 0 }, [closedDoor])).toBe(true);
    expect(map.hasLineOfSight(1, { x: 2774, y: 843, z: 0 }, { x: 2776, y: 843, z: 0 })).toBe(false);

    // Ghost routes cleanly across Vesper canals to Vesper Healer without loops.
    const start = { x: 2895, y: 893, z: 0, direction: 0 };
    const goal = { x: 2921, y: 856 };
    const steps = map.findPath(1, start, goal, { stopDistance: 2, maxExpanded: 8000, ghost: true });
    expect(steps.length).toBeGreaterThan(20);
    const end = steps[steps.length - 1];
    expect(end).toBeDefined();
    expect(Math.max(Math.abs((end?.x ?? 0) - goal.x), Math.abs((end?.y ?? 0) - goal.y))).toBeLessThanOrEqual(2);
  });

  test('admin whisper commands require invulnerable staff + whisper type and resolve do directives', async () => {
    // Non-staff and non-whisper speech must be ignored.
    expect(
      parseAdminCommand({ serial: 1, text: 'gemwright::stop', type: WHISPER_SPEECH_TYPE }, Notoriety.innocent)
    ).toBeNull();
    expect(parseAdminCommand({ serial: 1, text: 'gemwright::stop', type: 0x00 }, Notoriety.invulnerable)).toBeNull();

    expect(
      parseAdminCommand({ serial: 1, text: 'gemwright::stop', type: WHISPER_SPEECH_TYPE }, Notoriety.invulnerable)?.kind
    ).toBe('stop');
    expect(
      parseAdminCommand({ serial: 1, text: 'GEMWRIGHT::status', type: WHISPER_SPEECH_TYPE }, Notoriety.invulnerable)
        ?.kind
    ).toBe('status');
    expect(
      parseAdminCommand({ serial: 1, text: 'gemwright::start', type: WHISPER_SPEECH_TYPE }, Notoriety.invulnerable)
        ?.kind
    ).toBe('continue');
    expect(
      parseAdminCommand({ serial: 1, text: 'gemwright::continue', type: WHISPER_SPEECH_TYPE }, Notoriety.invulnerable)
        ?.kind
    ).toBe('continue');

    const doCmd = parseAdminCommand(
      { serial: 1, text: "gemwright::do 'go to britain'", type: WHISPER_SPEECH_TYPE },
      Notoriety.invulnerable
    );
    expect(doCmd).toEqual({ kind: 'do', instruction: 'go to britain', fromSerial: 1 });

    const directive = await resolveAdminDirective('go to britain');
    expect(directive.kind).toBe('travel');
    if (directive.kind === 'travel') {
      expect(directive.place.name).toBe('Britain');
    }
  });
});
