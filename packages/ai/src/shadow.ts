import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { npcTypes } from '@gemwright/common/game/rules';
import type { PlayerSession } from '@gemwright/network/session';

import { prepareAreaWork } from './area-work';
import { Atlas } from './atlas';
import { isAnkh } from './decoration';
import type { History, HistoryEvent, Wake } from './history';
import { harvestKinds } from './knowledge';
import { live } from './live';
import { Mind } from './mind';
import { registerMind } from './mind-sizes';
import { PathPool } from './path-pool';
import { perceive, screenOf } from './perceive';
import { Places } from './places';
import { landGraph } from './reach';
import { readShardWorld, type ShardWorld } from './spawns';
import { Terrain } from './terrain';
import { traitsOf } from './traits';
import { learnRoute } from './unreachable';

// The shard's world files beside the history (its data folder's `world`), read once.
const worlds = new Map<string, ShardWorld | undefined>();
const shardWorld = (history: string) => {
  const directory = join(dirname(history), 'world');
  if (!worlds.has(directory)) worlds.set(directory, readShardWorld(directory));
  return worlds.get(directory);
};

// The looks a forge hovers as (their tiledata name), from the client files beside the history.
const forgeLooks = (history: string): ReadonlySet<number> => {
  const assets = join(dirname(history), 'assets');
  return existsSync(assets) ? Terrain.shared(assets, 1).named('forge') : new Set();
};

// The map of a shard's world, built once its walk graph is known (serve.ts loads it at start).
const atlases = new Map<string, Atlas>();
const atlasOf = (history: string) => {
  const world = shardWorld(history);
  if (!world) return undefined;
  const graph = landGraph();
  const directory = join(dirname(history), 'world');
  const known = atlases.get(directory);
  if (known) return known;
  const forges = forgeLooks(history);
  const atlas = new Atlas(world.named, world.spawners, world.decoration, world.teleporters, graph, (g) =>
    forges.has(g)
  );
  atlas.useRoads(PathPool.roads());
  // Without the walk graph yet, only its regions: built again once the graph is known.
  if (graph) atlases.set(directory, atlas);
  return atlas;
};

// At start, before anyone wakes (serve.ts): the tiles each harvest works inside the cities
// residents are kept to, listed once for them all to look up.
export function prepareArea(history: string, terrain: Terrain) {
  const atlas = atlasOf(history);
  const bounds = atlas?.bounds(confined);
  if (atlas && bounds) prepareAreaWork(terrain, atlas.within(confined), bounds, harvestKinds());
}

// The cities residents are kept to (gemwright.json ai.cities; serve.ts): every city when unset.
let confined: readonly string[] | undefined;
export const confine = (cities: readonly string[] | undefined) => {
  confined = cities;
};

const npcByName = new Map(npcTypes.map((type) => [type.toLowerCase(), type]));

// What the mind concludes rather than perceives: left out when it re-lives its history.
const concluded = [
  'predicted',
  'outcome',
  'considered',
  'reconsidered',
  'drifted',
  'visited',
  'left',
  'lifetimes',
  'born',
  'trade',
  'looped'
];

// The mind living the resident (live.ts) until stopped or the session ends.
export async function act(
  session: PlayerSession,
  resident: string,
  history: History,
  stopping: () => boolean,
  trade: readonly string[] = [],
  supporting: readonly string[] = []
) {
  const { mind, ready, stop, terrain } = wake(session, resident, history, trade, supporting);
  let started = Date.now();
  const record = (kind: string, data: object, via: HistoryEvent['via'] = 'told') =>
    history.record({ resident, at: Date.now(), kind, data, via, ...where(session) });
  let failure: string | undefined;
  try {
    await ready;
    started = Date.now();
    mind.notice('training', { skills: supporting });
    record('life-started', { trade, goal: 'Gain wealth and trade skills while surviving' });
    mind.acting = true;
    await live(session, mind, terrain, placesOf(history, mind), stopping, record, () => history.mark());
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    record('life-ended', {
      seconds: (Date.now() - started) / 1000,
      phase: session.phase,
      reason: failure ? 'failed' : stopping() ? 'stopped' : 'session ended',
      failure
    });
    stop();
  }
}

// Where the shard places healers, ankhs, bankers, forges and vendors in Trammel: where a ghost, a
// depositor and a trader go. Only those within the cities it is kept to.
export function placesOf(history: History, mind: Mind) {
  const world = shardWorld(history.path);
  const placed = (kind: string) =>
    (world?.spawners ?? [])
      .filter((s) => s.map === 'Trammel' && s.kinds.some((k) => k.endsWith(kind)) && mind.allowed(s))
      .map(({ x, y }) => ({ x, y }));
  return {
    shrines: [
      ...placed('healer').map((p) => ({ kind: 'healer' as const, ...p })),
      ...(world?.decoration ?? [])
        .filter((p) => isAnkh(p.type) && mind.allowed(p))
        .map(({ x, y }) => ({ kind: 'ankh' as const, x, y }))
    ],
    bankers: placed('banker'),
    forges: (world?.decoration ?? [])
      .filter((p) => forgeLooks(history.path).has(p.graphic) && mind.allowed(p))
      .map((p) => ({ x: p.x, y: p.y, z: p.z, id: p.graphic })),
    // Vendors the shard places, by the kinds each spawner spawns (its type names as the wiki has them).
    vendors: (world?.spawners ?? [])
      .filter((s) => s.map === 'Trammel' && mind.allowed(s))
      .map(({ x, y, kinds, range }) => ({ x, y, range, types: kinds.flatMap((k) => npcByName.get(k) ?? []) }))
      .filter((v) => v.types.length)
  };
}

const where = (session: PlayerSession) => {
  const screen = screenOf(session);
  const p = screen.position;
  return p ? { where: { x: p.x, y: p.y, z: p.z, map: screen.map ?? 1 } } : {};
};

// On waking the mind re-lives its history in slices, yielding between them so the session keeps
// up; what happens meanwhile waits its turn, and nothing it concludes while re-living is written again.
const routesLoaded = new WeakSet<History>();

function wake(
  session: PlayerSession,
  resident: string,
  history: History,
  trade: readonly string[] = [],
  supporting: readonly string[] = []
) {
  if (!routesLoaded.has(history)) {
    for (const event of history.recent('route-failed', Date.now() - 2 * 3_600_000)) learnRoute(event, history.path);
    routesLoaded.add(history);
  }
  const write = (event: Parameters<History['record']>[0]) => history.record(event);
  const { traits, drawn } = traitsOf(history.read(resident, 'born'));
  if (drawn) write({ resident, at: Date.now(), kind: 'born', data: { traits } });
  // Its trade is part of who it is: recorded beside its traits whenever it is new or changed.
  const known = (history.read(resident, 'trade').at(-1) as { skills?: string[] } | undefined)?.skills;
  if (trade.length && JSON.stringify(known) !== JSON.stringify(trade))
    write({ resident, at: Date.now(), kind: 'trade', data: { skills: trade } });
  const through = history.latest();
  const compatibility = compatibilityOf(history, traits, trade, supporting);
  const saved = history.checkpoint<ReturnType<Mind['snapshot']>>(resident, compatibility);
  const restored = saved && saved.through <= through ? saved : undefined;
  history.saveWake({
    resident,
    at: Date.now(),
    through,
    after: restored?.through ?? 0,
    trade: [...trade],
    supporting: [...supporting],
    state: restored?.stored
  });
  let awake = false;
  let keeping: ReturnType<typeof setInterval> | undefined;
  const { mind, places, terrain, relive } = awaken(
    history,
    { resident, through, after: restored?.through ?? 0, trade, supporting, state: restored?.state },
    (event) => awake && write(event),
    write
  );
  registerMind(session, mind);
  const waiting: Parameters<History['record']>[0][] = [];
  // The map files beside the history; without them the land under the cursor stays unknown.
  const atlas = mind.atlas;
  const stop = perceive(
    session,
    resident,
    (event) => {
      history.record({ ...event, via: 'perceived' });
      places.observe(event);
      if (awake) mind.observe(event);
      else waiting.push(event);
    },
    landAt(history),
    atlas && ((p) => atlas.at(p))
  );
  const ready = (async () => {
    let count = 0;
    for (const event of relive()) {
      mind.observe(event);
      if (++count % 5000 === 0) await Bun.sleep(0);
    }
    history.saveCheckpoint(resident, compatibility, through, mind.snapshot());
    awake = true;
    // Taken in every quarter hour, so what it saw ages out of the history (FORGOTTEN) while it lives.
    keeping = setInterval(
      () => history.saveCheckpoint(resident, compatibility, history.latest(), mind.snapshot()),
      15 * 60_000
    );
    keeping.unref();
    mind.awake = true;
    for (const event of waiting.splice(0)) mind.observe(event);
  })();
  return {
    mind,
    ready,
    places,
    terrain,
    stop: () => {
      clearInterval(keeping);
      stop();
      if (awake) history.saveCheckpoint(resident, compatibility, history.latest(), mind.snapshot());
      else history.flush();
    }
  };
}

const compatibilityOf = (history: History, traits: object, trade: readonly string[], supporting: readonly string[]) =>
  createHash('sha256')
    .update(JSON.stringify({ version: 6, supporting, traits, trade, spawners: shardWorld(history.path)?.spawners }))
    .digest('hex');

// The land under the cursor, from the map files beside the history; unknown without them.
// Residents live in Trammel, short of its far edges where the terrain reader stops.
const landAt = (history: History) => {
  const assets = join(dirname(history.path), 'assets');
  const mapped = existsSync(assets);
  return (x: number, y: number, map: number | null) =>
    mapped && map === 1 && x < 7167 && y < 4095 ? Terrain.shared(assets, map).cell(x, y).land.id : undefined;
};

// A mind as it wakes from a waking's starting point: its checkpoint restored, the world it lives in
// known, and the history after that checkpoint to re-live. The live waking and its simulation
// (simulate.ts) both begin here.
export function awaken(
  history: History,
  from: Pick<Wake, 'resident' | 'through' | 'after' | 'state'> & {
    trade: readonly string[];
    supporting: readonly string[];
  },
  record: (event: HistoryEvent) => void,
  remember: (event: HistoryEvent) => void = record
) {
  const { resident, trade, supporting } = from;
  const { traits } = traitsOf(history.read(resident, 'born', from.through));
  const mind = new Mind(resident, record, traits, shardWorld(history.path)?.spawners, trade, supporting);
  mind.routeScope = history.path;
  mind.awake = false;
  // Its places as its checkpoint kept them and only what it learned of them since; with none kept
  // (a checkpoint from before they were), all of it.
  const kept = (from.state as { places?: ReturnType<Places['snapshot']> } | undefined)?.places;
  const after = kept ? from.after : 0;
  const places = new Places(
    resident,
    remember,
    {
      lifetimes: history.read(resident, 'lifetimes', from.through, after),
      left: history.read(resident, 'left', from.through, after)
    },
    kept
  );
  mind.places = places;
  mind.self.caps = shardWorld(history.path)?.caps;
  if (from.state) mind.restore(from.state as ReturnType<Mind['snapshot']>);
  const assets = join(dirname(history.path), 'assets');
  const atlas = atlasOf(history.path);
  mind.atlas = atlas;
  if (atlas) {
    mind.allowed = atlas.within(confined);
    mind.bounds = atlas.bounds(confined);
  }
  return {
    mind,
    places,
    terrain: existsSync(assets) ? Terrain.shared(assets, 1) : undefined,
    relive: () => history.lived(resident, from.through, concluded, from.after)
  };
}
