import {
  type Entity,
  type JournalEntry,
  Layer,
  type PlayerSession,
  type PlayerStatus,
  type Position,
  type WorldChange,
  type WorldView
} from '@gemwright/network';

import type { IdaaLogger } from './logger';

export interface ObservedEntity {
  serial: number;
  serialHex: string;
  kind: 'mobile' | 'item';
  graphic: number;
  graphicHex: string;
  multi?: boolean;
  facet?: number;
  hue?: number;
  name?: string;
  position?: Position;
  distance?: number;
  parent?: number;
  parentHex?: string;
  layer?: number;
  amount?: number;
  containerX?: number;
  flags?: number;
  notoriety?: number;
  hits?: number;
  maxHits?: number;
  properties?: { cliloc: number; arguments: string }[];
}

export interface WorldObservationSnapshot {
  capturedAt: string;
  observedMs: number;
  self: {
    serial: number | null;
    serialHex: string | null;
    name: string | null;
    map: number | null;
    position: Position | null;
    warMode: boolean;
    poisonLevel: number | null;
    combatant: number | null;
    status: PlayerStatus | null;
    skills: { id: number; value: number; base: number; cap: number; lock: number }[];
  };
  worn: ObservedEntity[];
  backpack: {
    serial: number | null;
    serialHex: string | null;
    items: ObservedEntity[];
  };
  nearbyMobiles: ObservedEntity[];
  nearbyItems: ObservedEntity[];
  otherEntities: ObservedEntity[];
  journal: JournalEntry[];
  gumps: { key: string; serial: number; serialHex: string; id: number; packed: boolean; layout: string }[];
  packetsReceived: Record<string, number>;
}

export function formatSerial(serial: number): string {
  return `0x${serial.toString(16).toUpperCase().padStart(8, '0')}`;
}

function toObservedEntity(entity: Entity, selfPosition: Position | null): ObservedEntity {
  const distance =
    selfPosition && entity.position
      ? Math.max(Math.abs(entity.position.x - selfPosition.x), Math.abs(entity.position.y - selfPosition.y))
      : undefined;

  return {
    serial: entity.serial,
    serialHex: formatSerial(entity.serial),
    kind: entity.kind,
    graphic: entity.graphic,
    graphicHex: `0x${entity.graphic.toString(16).toUpperCase().padStart(4, '0')}`,
    multi: entity.multi,
    facet: entity.facet,
    hue: entity.hue,
    name: entity.name,
    position: entity.position ? { ...entity.position } : undefined,
    distance,
    parent: entity.parent,
    parentHex: entity.parent !== undefined ? formatSerial(entity.parent) : undefined,
    layer: entity.layer,
    amount: entity.amount,
    containerX: entity.containerX,
    flags: entity.flags,
    notoriety: entity.notoriety,
    hits: entity.hits,
    maxHits: entity.maxHits,
    properties: entity.properties ? entity.properties.map((p) => ({ ...p })) : undefined
  };
}

function collectDescendants(world: WorldView, rootSerial: number): Entity[] {
  const collected: Entity[] = [];
  const queue = [...world.childrenOf(rootSerial)];
  const visited = new Set<number>([rootSerial]);
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next || visited.has(next.serial)) continue;
    visited.add(next.serial);
    collected.push(next);
    for (const child of world.childrenOf(next.serial)) {
      if (!visited.has(child.serial)) queue.push(child);
    }
  }
  return collected;
}

export function captureWorldSnapshot(
  world: WorldView,
  observedMs: number,
  fallbackName?: string
): WorldObservationSnapshot {
  const selfSerial = world.serial;
  const selfEntity = selfSerial !== null ? world.entities.get(selfSerial) : undefined;
  const selfPos = world.position ? { ...world.position } : null;

  const wornEntities = selfSerial !== null ? world.childrenOf(selfSerial) : [];
  const wornSet = new Set(wornEntities.map((e) => e.serial));
  const backpackEntity = wornEntities.find((e) => e.layer === Layer.Backpack);
  const backpackItems = backpackEntity ? collectDescendants(world, backpackEntity.serial) : [];
  const backpackSet = new Set(backpackItems.map((e) => e.serial));

  const nearbyMobiles: ObservedEntity[] = [];
  const nearbyItems: ObservedEntity[] = [];
  const otherEntities: ObservedEntity[] = [];

  for (const entity of world.entities.values()) {
    if (entity.serial === selfSerial || wornSet.has(entity.serial) || backpackSet.has(entity.serial)) continue;
    const observed = toObservedEntity(entity, selfPos);
    if (entity.kind === 'mobile') {
      nearbyMobiles.push(observed);
    } else if (entity.parent === undefined) {
      nearbyItems.push(observed);
    } else {
      otherEntities.push(observed);
    }
  }

  nearbyMobiles.sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));
  nearbyItems.sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));

  const packetsReceived: Record<string, number> = {};
  for (const [opcode, count] of world.received.entries()) {
    packetsReceived[`0x${opcode.toString(16).toUpperCase().padStart(2, '0')}`] = count;
  }

  const skills = [...world.skills.entries()].map(([id, info]) => ({ id, ...info })).sort((a, b) => a.id - b.id);

  const gumps = [...world.gumps.entries()].map(([key, gump]) => ({
    key,
    serial: gump.serial,
    serialHex: formatSerial(gump.serial),
    id: gump.id,
    packed: gump.packed,
    layout: gump.layout
  }));

  return {
    capturedAt: new Date().toISOString(),
    observedMs,
    self: {
      serial: selfSerial,
      serialHex: selfSerial !== null ? formatSerial(selfSerial) : null,
      name: selfEntity?.name ?? fallbackName ?? null,
      map: world.map,
      position: selfPos,
      warMode: world.warMode,
      poisonLevel: world.poisonLevel,
      combatant: world.combatant,
      status: world.status ? { ...world.status } : null,
      skills
    },
    worn: wornEntities.sort((a, b) => (a.layer ?? 999) - (b.layer ?? 999)).map((e) => toObservedEntity(e, selfPos)),
    backpack: {
      serial: backpackEntity?.serial ?? null,
      serialHex: backpackEntity ? formatSerial(backpackEntity.serial) : null,
      items: backpackItems.map((e) => toObservedEntity(e, selfPos))
    },
    nearbyMobiles,
    nearbyItems,
    otherEntities,
    journal: world.journal.map((entry) => ({ ...entry })),
    gumps,
    packetsReceived
  };
}

function formatEntityLine(world: WorldView, entity: Entity, backpackSerial: number | null): string {
  const selfPos = world.position;
  const dist =
    selfPos && entity.position
      ? Math.max(Math.abs(entity.position.x - selfPos.x), Math.abs(entity.position.y - selfPos.y))
      : undefined;
  const serialHex = formatSerial(entity.serial);
  const graphicHex = `0x${entity.graphic.toString(16).toUpperCase().padStart(4, '0')}`;
  const namePart = entity.name ? ` "${entity.name}"` : '';

  if (entity.parent === world.serial) {
    return `worn[layer=${entity.layer ?? '?'}] ${serialHex}${namePart} graphic=${graphicHex}`;
  }
  if (backpackSerial !== null && entity.parent === backpackSerial) {
    const amountPart = entity.amount && entity.amount > 1 ? ` x${entity.amount}` : '';
    return `backpack ${serialHex}${namePart} graphic=${graphicHex}${amountPart}`;
  }
  if (entity.kind === 'mobile') {
    const pos = entity.position ? `@ (${entity.position.x},${entity.position.y},${entity.position.z})` : '';
    const d = dist !== undefined ? ` d=${dist}` : '';
    return `mobile ${serialHex}${namePart} graphic=${graphicHex} ${pos}${d}`.trim();
  }
  if (entity.parent === undefined) {
    const pos = entity.position ? `@ (${entity.position.x},${entity.position.y},${entity.position.z})` : '';
    const d = dist !== undefined ? ` d=${dist}` : '';
    return `item ${serialHex}${namePart} graphic=${graphicHex} ${pos}${d}`.trim();
  }
  return `entity ${serialHex}${namePart} graphic=${graphicHex} parent=${formatSerial(entity.parent)}`;
}

function waitForStop(session: PlayerSession, signal?: AbortSignal, timeoutMs?: number): Promise<void> {
  if (signal?.aborted || session.signal.aborted || session.phase !== 'ready') return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      session.signal.removeEventListener('abort', done);
      resolve();
    };
    signal?.addEventListener('abort', done, { once: true });
    session.signal.addEventListener('abort', done, { once: true });
    if (timeoutMs !== undefined) {
      timer = setTimeout(done, Math.max(0, timeoutMs));
    }
  });
}

export async function observeWorld(
  session: PlayerSession,
  options: { observeMs?: number; signal?: AbortSignal; fallbackName?: string; logger?: IdaaLogger }
): Promise<WorldObservationSnapshot> {
  const { logger, signal, observeMs } = options;
  const started = performance.now();
  const requestedNames = new Set<number>();
  const loggedEntities = new Map<number, string>();
  const loggedGumps = new Set<string>();
  const journalReader = { heard: 0 };
  let loggedStatus = false;
  let loggedSkills = false;

  const findBackpackSerial = () => {
    const selfSerial = session.world.serial;
    if (selfSerial === null) return null;
    return session.world.childrenOf(selfSerial).find((e) => e.layer === Layer.Backpack)?.serial ?? null;
  };

  const emitEntity = (entity: Entity) => {
    if (!logger || entity.serial === session.world.serial) return;
    const line = formatEntityLine(session.world, entity, findBackpackSerial());
    if (loggedEntities.get(entity.serial) === line) return;
    loggedEntities.set(entity.serial, line);
    logger.agent(`Observed ${line}`);
  };

  const flushStreams = () => {
    if (!logger) return;
    const { world } = session;

    if (world.status && !loggedStatus) {
      loggedStatus = true;
      const s = world.status;
      logger.agent(
        `Observed status: hits=${s.hits}/${s.maxHits} mana=${s.mana}/${s.maxMana} stam=${s.stamina}/${s.maxStamina} str=${s.strength} dex=${s.dexterity} int=${s.intelligence} gold=${s.gold} weight=${s.weight}/${s.maxWeight}`
      );
    }

    if (world.skills.size > 0 && !loggedSkills) {
      loggedSkills = true;
      logger.agent(`Observed ${world.skills.size} skill(s)`);
    }

    for (const entry of unheard(world, journalReader)) {
      const body = entry.text ?? (entry.cliloc ? `cliloc:${entry.cliloc}` : '');
      logger.agent(`Heard [${entry.name || 'system'}] ${body}`);
    }

    for (const [key, gump] of world.gumps.entries()) {
      if (loggedGumps.has(key)) continue;
      loggedGumps.add(key);
      logger.agent(`Opened gump ${formatSerial(gump.serial)} id=${gump.id}`);
    }
  };

  const requestMissingNames = () => {
    if (session.phase !== 'ready') return;
    for (const entity of session.world.entities.values()) {
      if (
        entity.kind === 'mobile' &&
        entity.serial !== session.world.serial &&
        !entity.name &&
        !requestedNames.has(entity.serial)
      ) {
        requestedNames.add(entity.serial);
        try {
          session.requestName(entity.serial);
        } catch (error) {
          logger?.error(`session.requestName failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  };

  // Emit anything already received during world entry.
  for (const entity of session.world.entities.values()) emitEntity(entity);
  flushStreams();

  const onChange = (change: WorldChange) => {
    for (const serial of change.entities) {
      const entity = session.world.entities.get(serial);
      if (entity) emitEntity(entity);
    }
    for (const serial of change.removed) {
      if (loggedEntities.delete(serial)) {
        logger?.agent(`Removed ${formatSerial(serial)}`);
      }
    }
    flushStreams();
    requestMissingNames();
  };

  const unsubscribe = session.world.observations.subscribe(onChange, () => {});

  try {
    // Best-effort queries so the shard sends full self status, skills, and backpack contents.
    const backpackSerial = findBackpackSerial();
    if (backpackSerial !== null) {
      try {
        session.use(backpackSerial);
      } catch (error) {
        logger?.error(`session.use failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const queryBudget = observeMs !== undefined ? Math.min(1500, observeMs) : 1500;
    await Promise.allSettled([
      Promise.race([session.refreshStatus(), Bun.sleep(queryBudget)]),
      Promise.race([session.refreshSkills(), Bun.sleep(queryBudget)])
    ]);

    flushStreams();
    requestMissingNames();

    const remaining = observeMs !== undefined ? Math.max(0, observeMs - (performance.now() - started)) : undefined;
    if (remaining === undefined || remaining > 0) {
      await waitForStop(session, signal, remaining);
    }
  } finally {
    unsubscribe();
  }

  return captureWorldSnapshot(session.world, Math.round(performance.now() - started), options.fallbackName);
}

/**
 * What the journal heard since this reader last looked. The journal keeps only its latest lines, so
 * the reader counts everything heard, not the lines kept.
 */
export function unheard(
  world: { heard: number; journalSince: (mark: number) => JournalEntry[] },
  reader: { heard: number }
): JournalEntry[] {
  const lines = world.journalSince(reader.heard);
  reader.heard = world.heard;
  return lines;
}
