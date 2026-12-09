import { TileFlag } from '@gemwright/common/assets/tiledata';
import type { Entity, PlayerSession, WorldChange } from '@gemwright/network';

import { MOST_TRAINERS } from './act-learn';
import { parseAdminCommand } from './commands';
import { placeName, wearsAsGear } from './gear';
import { buildFor } from './growth';
import { lessonsFrom } from './lessons';
import { formatSerial, unheard } from './observe';
import {
  BELIEF_TTL_MS,
  buildPerception,
  chebyshevDistance,
  detectGuardedZoneChange,
  detectYoungStatusChange,
  formatJournalText,
  isBankerEntity,
  type KnownPlace
} from './perception';
import type { Resident } from './resident';
import { CORE_BELIEF_KINDS } from './resident';
import { bankedSpares, sparesToTake } from './spare';
import type { Strikes } from './strikes';
import { vendorTypes } from './trade';
import type { WorldMap } from './world-map';

export function formatLiveEntity(
  session: PlayerSession,
  entity: Entity,
  backpackSerial: number | null,
  worldMap: WorldMap | null
): string {
  const selfPos = session.world.position;
  const dist = selfPos && entity.position ? chebyshevDistance(selfPos, entity.position) : undefined;
  const serialHex = formatSerial(entity.serial);
  const graphicHex = `0x${entity.graphic.toString(16).toUpperCase().padStart(4, '0')}`;
  const resolvedName = entity.name || (entity.kind === 'item' ? worldMap?.itemName(entity.graphic) : '') || '';
  const namePart = resolvedName ? ` "${resolvedName}"` : '';

  if (entity.parent === session.world.serial) {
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

/** What the character sees and says: the observation log, names asked for, emotes, and its perception. */
export function live(r: Resident & Strikes) {
  const {
    session,
    store,
    logger,
    characterId,
    characterName,
    trade,
    shardKey,
    worldMap,
    creatureJudge,
    requestedNames,
    requestedProps,
    loggedEntities,
    loggedGumps,
    recordedVendors,
    travel,
    logFailure,
    findBackpackSerial,
    dynamicWorldItems,
    avoidedTypes,
    struckLately,
    emptySlots
  } = r;
  const emitEntity = (entity: Entity) => {
    if (entity.serial === session.world.serial) return;
    // A vendor's title comes with its properties, often after it is first seen.
    if (entity.kind === 'mobile' && entity.position && entity.properties && !recordedVendors.has(entity.serial)) {
      recordedVendors.add(entity.serial);
      const trades = vendorTypes(entity);
      if (trades.length > 0) {
        store.upsertBelief({
          characterId,
          shardKey,
          kind: 'npc_location',
          key: `vendor:${formatSerial(entity.serial)}`,
          value: {
            role: 'vendor',
            name: entity.name ?? trades[0] ?? 'vendor',
            types: trades,
            position: entity.position
          },
          confidence: 0.9,
          ttlMs: BELIEF_TTL_MS.npc_location
        });
      }
    }
    const line = formatLiveEntity(session, entity, findBackpackSerial(), worldMap);
    if (loggedEntities.get(entity.serial) === line) return;
    loggedEntities.set(entity.serial, line);
    logger.agent(`Observed ${line}`);

    const serialHex = formatSerial(entity.serial);
    if (entity.kind === 'mobile') {
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'mobile_seen',
        key: serialHex,
        value: { name: entity.name ?? null, position: entity.position ?? null, notoriety: entity.notoriety ?? null },
        ttlMs: BELIEF_TTL_MS.mobile_seen
      });
      if (isBankerEntity(entity) && entity.position) {
        store.upsertBelief({
          characterId,
          shardKey,
          kind: 'npc_location',
          key: `banker:${serialHex}`,
          value: { role: 'banker', name: entity.name ?? 'Banker', position: entity.position },
          confidence: 0.9,
          ttlMs: BELIEF_TTL_MS.npc_location
        });
      }
      const hasLoSToEntity =
        !worldMap ||
        !session.world.position ||
        session.world.map === null ||
        !entity.position ||
        worldMap.hasLineOfSight(session.world.map, session.world.position, entity.position, dynamicWorldItems());
      if (hasLoSToEntity && (entity.notoriety === 4 || entity.notoriety === 5 || entity.notoriety === 6)) {
        store.upsertBelief({
          characterId,
          shardKey,
          kind: 'threat_seen',
          key: serialHex,
          value: { name: entity.name ?? null, notoriety: entity.notoriety, position: entity.position ?? null },
          confidence: 0.95,
          ttlMs: BELIEF_TTL_MS.threat_seen
        });
        r.pendingDetour = {
          kind: 'threat',
          serial: entity.serial,
          summary: `Threat mobile ${serialHex} "${entity.name ?? '?'}" (notoriety=${entity.notoriety})`
        };
      }
    } else if (entity.parent === undefined && entity.position) {
      store.upsertBelief({
        characterId,
        shardKey,
        kind: 'ground_item_seen',
        key: serialHex,
        value: {
          graphic: entity.graphic,
          name: entity.name ?? worldMap?.itemName(entity.graphic) ?? null,
          position: entity.position
        },
        ttlMs: BELIEF_TTL_MS.ground_item_seen
      });
    }
  };

  const flushStreams = (isLiveUpdate: boolean) => {
    const { world } = session;

    if (world.status && !r.loggedStatus) {
      r.loggedStatus = true;
      const s = world.status;
      logger.agent(
        `Observed status: hits=${s.hits}/${s.maxHits} mana=${s.mana}/${s.maxMana} stam=${s.stamina}/${s.maxStamina} str=${s.strength} dex=${s.dexterity} int=${s.intelligence} gold=${s.gold} weight=${s.weight}/${s.maxWeight}`
      );
    }

    if (world.skills.size > 0 && !r.loggedSkills) {
      r.loggedSkills = true;
      logger.agent(`Observed ${world.skills.size} skill(s)`);
    }

    for (const entry of unheard(world, r.journalReader)) {
      const body = formatJournalText(entry);
      logger.agent(`Heard [${entry.name || 'system'}] ${body}`);

      if (entry.serial !== world.serial) {
        const speakerNotoriety = world.entities.get(entry.serial)?.notoriety;
        const cmd = parseAdminCommand(entry, speakerNotoriety);
        if (cmd) {
          if (cmd.kind === 'stop') {
            r.adminStopped = true;
            r.pendingAdminOrder = null;
            logger.agent(`[CMD    ] Stopped by ${entry.name || formatSerial(entry.serial)}`);
            try {
              session.setWarMode(false);
              session.say('Stopped.');
            } catch (error) {
              logFailure('session.setWarMode')(error);
            }
          } else if (cmd.kind === 'continue') {
            r.adminStopped = false;
            logger.agent(`[CMD    ] Resumed by ${entry.name || formatSerial(entry.serial)}`);
            try {
              session.say('Continuing.');
            } catch (error) {
              logFailure('session.say')(error);
            }
          } else if (cmd.kind === 'status') {
            const st = world.status;
            const pos = world.position;
            const hp = st ? `hp ${st.hits}/${st.maxHits}` : 'hp ?';
            const where = pos ? `(${pos.x},${pos.y},${pos.z})` : '(?)';
            const report = `${r.currentActivity}${r.adminStopped ? ' (stopped)' : ''} | ${hp} | ${where}`;
            logger.agent(`[CMD    ] Status: ${report}`);
            try {
              session.say(report.slice(0, 200));
            } catch (error) {
              logFailure('session.say')(error);
            }
          } else if (cmd.kind === 'do') {
            r.adminStopped = false;
            r.pendingAdminOrder = cmd.instruction;
            logger.agent(`[CMD    ] Directive from ${entry.name || formatSerial(entry.serial)}: "${cmd.instruction}"`);
          }
          continue;
        }
      }

      const guardChange = detectGuardedZoneChange(entry);
      const youngChange = detectYoungStatusChange(entry);
      if (guardChange !== null) {
        r.inGuardedZone = guardChange;
        store.upsertBelief({
          characterId,
          shardKey,
          kind: 'guarded_zone',
          key: 'current',
          value: guardChange,
          confidence: 1.0,
          ttlMs: null
        });
        logger.agent(`Updated belief: guarded_zone=${guardChange}`);
      } else if (youngChange !== null) {
        r.youngInfo = youngChange;
        store.upsertBelief({
          characterId,
          shardKey,
          kind: 'young_status',
          key: 'current',
          value: youngChange,
          confidence: 1.0,
          ttlMs: null
        });
        logger.agent(
          `Updated belief: young_status=${youngChange.isYoung}${youngChange.hoursRemaining !== null ? ` (${youngChange.hoursRemaining}h remaining)` : ''}`
        );
      } else if (
        isLiveUpdate &&
        entry.serial !== world.serial &&
        entry.name.toLowerCase() !== 'system' &&
        entry.text &&
        !r.pendingDetour
      ) {
        r.pendingDetour = {
          kind: 'speech',
          serial: entry.serial,
          summary: `${entry.name || 'someone'} said "${entry.text}"`
        };
      }
    }

    for (const [key, gump] of world.gumps.entries()) {
      if (loggedGumps.has(key)) continue;
      loggedGumps.add(key);
      logger.agent(`Opened gump ${formatSerial(gump.serial)} id=${gump.id}`);
    }
  };

  const HUMAN_NPC_GRAPHICS = new Set([0x0190, 0x0191, 0x025d, 0x025e]);
  const requestMissingNames = () => {
    if (session.phase !== 'ready') return;
    const self = session.world.serial;
    if (self !== null) {
      for (const item of session.world.childrenOf(self)) {
        if (!item.layer || !wearsAsGear(item.layer) || item.properties || requestedProps.has(item.serial)) continue;
        requestedProps.add(item.serial);
        void session.inspectProperties(item.serial).catch(logFailure('session.inspectProperties'));
      }
    }
    for (const entity of session.world.entities.values()) {
      if (entity.kind !== 'mobile' || entity.serial === session.world.serial) continue;
      // Any mobile on screen can be clicked for its name, walls or not; only attacking and using need sight.
      if (!entity.name && !requestedNames.has(entity.serial)) {
        requestedNames.add(entity.serial);
        try {
          session.requestName(entity.serial);
        } catch (error) {
          logFailure('session.requestName')(error);
        }
      }
      if (
        (!entity.name || HUMAN_NPC_GRAPHICS.has(entity.graphic)) &&
        !entity.properties &&
        !requestedProps.has(entity.serial)
      ) {
        requestedProps.add(entity.serial);
        void session.inspectProperties(entity.serial).catch(logFailure('session.inspectProperties'));
      }
    }
  };

  for (const entity of session.world.entities.values()) emitEntity(entity);
  flushStreams(false);

  const onChange = (change: WorldChange) => {
    for (const serial of change.entities) {
      const entity = session.world.entities.get(serial);
      if (entity) emitEntity(entity);
    }
    for (const serial of change.removed) {
      if (loggedEntities.delete(serial)) {
        logger.agent(`Removed ${formatSerial(serial)}`);
      }
    }
    flushStreams(true);
    requestMissingNames();
  };

  const unsubscribe = session.world.observations.subscribe(onChange, () => {});

  let lastEmote = '';
  const emoteAction = (layer: 'L1' | 'L2' | 'L3', action: string) => {
    r.currentActivity = action;
    const text = `${layer}: ${action}`;
    if (text === lastEmote) return;
    lastEmote = text;
    try {
      session.yell(text);
    } catch (error) {
      logFailure('session.yell')(error);
    }
  };

  const currentPerception = () => {
    const beliefs = [
      ...store.activeBeliefs(characterId, { kinds: CORE_BELIEF_KINDS, limit: 500 }),
      ...store.activeBeliefs(characterId, { kinds: ['blocked_step'], limit: 200 }),
      ...store.activeBeliefs(characterId, { kinds: ['explored_cell'], limit: 2000 })
    ];
    const perception = buildPerception({
      world: session.world,
      characterName,
      trade,
      beliefs,
      inGuardedZone: r.inGuardedZone,
      youngInfo: r.youngInfo,
      worldMap,
      creatureLevels: creatureJudge.levels,
      avoidTypes: avoidedTypes(),
      travel,
      struckBy: struckLately()
    });
    perception.openWearSlots = emptySlots().map(
      (slot) =>
        `${placeName(slot.layer)}: ${slot.items.map((i) => i.name ?? worldMap?.itemName(i.graphic) ?? 'item').join(', ')}`
    );
    // Lessons in its build's skills from the nearest vendor of each kind that teaches them, the
    // most to learn first, while it has taken lessons from fewer than a few vendors.
    const build = buildFor(perception.self.trade);
    const trainers = store.activeBeliefs(characterId, { kinds: ['trained_with'], limit: 50 }).length;
    perception.trainersUsed = trainers;
    if (build && trainers < MOST_TRAINERS) {
      const base = new Map([...session.world.skills].map(([id, s]) => [id, s.base]));
      const nearest = new Map<string, { vendor: KnownPlace; steps: number }>();
      for (const vendor of perception.knownVendors.filter((v) => !r.untaught.has(v.key)))
        for (const type of vendor.types ?? []) {
          const steps = travel(vendor.position);
          if (steps !== null && steps < (nearest.get(type)?.steps ?? Number.POSITIVE_INFINITY))
            nearest.set(type, { vendor, steps });
        }
      perception.lessonPlaces = [...nearest]
        .map(([type, { vendor, steps }]) => ({ vendor, steps, lessons: lessonsFrom([type], base, build) }))
        .filter((p) => p.lessons.length > 0)
        .sort((a, b) => b.lessons.reduce((n, l) => n + l.gold, 0) - a.lessons.reduce((n, l) => n + l.gold, 0));
    }
    // Spares in the bank box for places now empty on the body: what a bank trip would put back on.
    const self = session.world.serial;
    if (worldMap && self !== null) {
      const carried = new Set(perception.backpackItems.map((i) => i.serial));
      perception.sparesForEmptyPlaces = sparesToTake(
        bankedSpares(store.activeBeliefs(characterId, { kinds: ['item_behavior'], limit: 500 }), carried).map((b) => ({
          ...b.entity,
          name: b.name
        })),
        new Set(session.world.childrenOf(self).map((e) => e.layer ?? -1)),
        (graphic) => {
          const tile = worldMap.itemTile(graphic);
          return tile.flags & TileFlag.Wearable && tile.layer ? tile.layer : null;
        },
        () => true
      ).map((e) => e.name ?? 'piece');
    }
    return perception;
  };

  return { emitEntity, flushStreams, requestMissingNames, onChange, unsubscribe, emoteAction, currentPerception };
}

export type Live = ReturnType<typeof live>;
