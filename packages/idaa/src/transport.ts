import { graphicsOf, moongateList } from '@gemwright/common/game/rules';
import type { PlayerSession } from '@gemwright/network';
import { moongateDestination } from '@gemwright/network/gumps';

import { type Leg, loadTeleporters as readTeleporters, type TeleporterLink, useWayGraph, Way } from './way';
import type { WorldMap } from './world-map';

export type { Leg, TeleporterLink };

const MOONGATE_GRAPHICS = new Set<number>(graphicsOf('PublicMoongate'));
const MOONGATE_REFUSAL_CLILOCS = new Set<number>([1019003, 1019002, 1019004, 1005561, 1005564, 1049616, 1071955]);

const tileDist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** Trammel teleporters from the idaa catalog, and their source tiles as `"x,y"`. */
export function loadTeleporters(): { links: TeleporterLink[]; tiles: ReadonlySet<string> } {
  const links = readTeleporters();
  return { links, tiles: new Set(links.map((l) => `${l.from.x},${l.from.y}`)) };
}

let cachedWay: Way | undefined;

/** Loads (or builds and caches once) the Trammel way graph over this map. */
export function loadWay(map: WorldMap, teleporters: readonly TeleporterLink[]): Way {
  cachedWay ??= new Way(map, useWayGraph(map, teleporters), teleporters);
  return cachedWay;
}

/** Activates an adjacent Trammel public moongate and selects `targetGateName` in its gump. */
export async function activateMoongate(
  session: PlayerSession,
  leg: { x: number; y: number; to: string },
  options: { ghost: boolean; signal?: AbortSignal }
): Promise<boolean> {
  const target = (moongateList as Record<string, { x: number; y: number; label: number }>)[leg.to];
  const world = session.world;
  if (!target || world.map !== 1 || !world.position) return false;
  const gate = [...world.entities.values()].find(
    (e) =>
      e.kind === 'item' &&
      MOONGATE_GRAPHICS.has(e.graphic) &&
      e.position != null &&
      tileDist(e.position, leg) <= 1 &&
      world.position != null &&
      tileDist(world.position, e.position) <= 1
  );
  if (!gate?.position) return false;

  const oldGumps = new Set(world.gumps.values());
  const oldJournal = new Set(world.journal);
  const refused = () =>
    world.journal.some((entry) => !oldJournal.has(entry) && MOONGATE_REFUSAL_CLILOCS.has(entry.cliloc ?? 0));
  const shouldContinue = () => !options.signal?.aborted && !session.signal.aborted && !refused();

  const waitUntil = async (done: () => boolean, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!shouldContinue()) return false;
      if (done()) return true;
      await Bun.sleep(100);
    }
    return false;
  };

  if (!options.ghost) {
    session.use(gate.serial);
  }

  const findGump = () =>
    [...world.gumps.values()].find(
      (gump) => !oldGumps.has(gump) && moongateDestination(gump.layout, target.label) !== undefined
    );

  if (!(await waitUntil(() => findGump() !== undefined, 3000))) return false;
  const gump = findGump();
  const choiceIndex = gump ? moongateDestination(gump.layout, target.label) : undefined;
  if (!gump || choiceIndex === undefined || !shouldContinue()) return false;

  session.replyGump(gump.serial, gump.id, 1, [choiceIndex]);
  return waitUntil(() => world.map === 1 && world.position !== null && tileDist(world.position, target) <= 6, 5000);
}

type Moved = 'arrived' | 'detour' | 'blocked' | 'stopped';

/**
 * Takes a teleporter: it fires on being stepped onto, so a character already standing on it (it
 * came out of the other end there) steps off first. Taken only once the shard has moved the
 * character to the far end; 'blocked' when it does not.
 */
export async function takeTeleporter(
  session: { world: { position: { x: number; y: number } | null } },
  link: TeleporterLink,
  moves: { onto: () => Promise<Moved>; off: () => Promise<boolean> },
  waitMs = 3000
): Promise<Moved | 'warped' | 'stepped_off'> {
  const at = session.world.position;
  if (at && at.x === link.from.x && at.y === link.from.y) return (await moves.off()) ? 'stepped_off' : 'blocked';
  const status = await moves.onto();
  if (status !== 'arrived') return status;
  const end = Date.now() + waitMs;
  for (;;) {
    const now = session.world.position;
    if (now && tileDist(now, link.to) <= 2) return 'warped';
    if (Date.now() >= end) return 'blocked';
    await Bun.sleep(50);
  }
}
