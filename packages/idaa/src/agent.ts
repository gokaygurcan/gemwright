import {
  type CharacterRoster,
  type ConnectionConfig,
  LoginRejected,
  PlayerSession,
  type ServerEntry
} from '@gemwright/network';

import { choice, type DecisionProvider, type JsonValue } from './ai/types';
import { decideCharacterEntry } from './character';
import type { IdaaLogger } from './logger';
import { runWorldLoop } from './loop';
import { formatSerial, type WorldObservationSnapshot } from './observe';
import type { AccountRecord, CharacterRecord, ExperienceRecord, IdaaStore } from './store';
import { WorldMap } from './world-map';

export interface LoginAgentOptions {
  shard: ConnectionConfig;
  provider: DecisionProvider;
  store: IdaaStore;
  logger: IdaaLogger;
  maxAttempts?: number;
  observeMs?: number;
  signal?: AbortSignal;
  worldMap?: WorldMap | null;
  createSession?: (config: ConnectionConfig) => PlayerSession;
}

export type LoginAgentOutcome =
  | {
      status: 'entered_world';
      account: AccountRecord;
      server: ServerEntry;
      roster: CharacterRoster;
      character: CharacterRecord;
      observationId: number;
      snapshot: WorldObservationSnapshot;
      disconnectedReason?: string | null;
    }
  | {
      status: 'aborted';
      account: AccountRecord;
      reason: string;
    }
  | {
      status: 'rejected';
      account: AccountRecord;
      reason: string;
    };

export interface ReconnectAgentOptions extends LoginAgentOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  resetBackoffAfterMs?: number;
  maxReconnects?: number;
}

function summarizeExperiences(experiences: ExperienceRecord[]): JsonValue[] {
  return experiences.map((exp) => ({
    phase: exp.phase,
    intent: exp.intent,
    outcome: exp.outcome,
    at: exp.createdAt
  }));
}

export async function runLoginAgent(options: LoginAgentOptions): Promise<LoginAgentOutcome> {
  const { shard, provider, store, logger, observeMs, signal } = options;
  const maxAttempts = options.maxAttempts ?? 2;
  const createSession = options.createSession ?? ((config) => new PlayerSession(config));
  const shardKey = `${shard.host}:${shard.port}`;

  let { account, created } = store.getOrCreateAccount(shardKey);
  logger.agent(
    created
      ? `Generated new account "${account.username}" for ${shardKey}`
      : `Loaded stored account "${account.username}" for ${shardKey}`
  );

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const session = createSession(shard);
    session.tap = (direction, packet) => logger.shardPacket(direction, packet);

    try {
      logger.agent(`Attempt ${attempt}/${maxAttempts}: logging into ${shardKey} as "${account.username}"`);
      const servers = await session.login({ username: account.username, password: account.password });
      logger.shardIn(
        `Observed ${servers.length} server(s)`,
        servers.map((s) => `[${s.index}] ${s.name}`)
      );

      if (servers.length === 0) {
        session.close();
        store.markLoginFailed(account.id, 'Shard offered an empty server list');
        return { status: 'aborted', account, reason: 'Shard offered an empty server list' };
      }

      let chosen: ServerEntry;
      let decisionProvider = provider.name;
      let decisionModel = provider.defaultModel;
      let decisionState: JsonValue = {
        intent: 'log into the game shard and reach the character selection screen',
        shard: shardKey,
        account: account.username,
        servers: servers.map((s) => ({ index: s.index, name: s.name }))
      };
      let decisionAnswers: unknown = { server: `server_${servers[0]?.index ?? 0}` };

      if (servers.length === 1) {
        const onlyServer = servers[0];
        if (!onlyServer) throw new Error('Unable to resolve offered server');
        chosen = onlyServer;
        logger.agent(`Single server offered: [${chosen.index}] "${chosen.name}"; selecting it.`);
      } else {
        const serverCriteria: Record<string, string> = {};
        const byKey = new Map<string, ServerEntry>();
        for (const server of servers) {
          const key = `server_${server.index}`;
          serverCriteria[key] = `${server.name} (index ${server.index})`;
          byKey.set(key, server);
        }

        const prior = summarizeExperiences(store.recentExperiences(shardKey, 5));
        decisionState = {
          intent: 'select a game server to reach the character selection screen',
          shard: shardKey,
          account: account.username,
          servers: servers.map((s) => ({ index: s.index, name: s.name })),
          recentExperiences: prior
        };

        const multiDecision = await provider.decide({
          state: decisionState,
          questions: {
            server: choice('Which offered game server should the agent select?', serverCriteria)
          }
        });
        const resolved = byKey.get(multiDecision.answers.server.choice) ?? servers[0];
        if (!resolved) throw new Error('Unable to resolve chosen server');
        chosen = resolved;
        decisionProvider = multiDecision.provider;
        decisionModel = multiDecision.model;
        decisionAnswers = multiDecision.answers;
        logger.agent(`Selecting server [${chosen.index}] "${chosen.name}"`);
      }

      const roster = await session.selectServer(chosen.index, {
        username: account.username,
        password: account.password
      });

      store.markLoginSucceeded(account.id);
      store.recordExperience({
        accountId: account.id,
        shardKey,
        phase: 'character_list',
        intent: 'login',
        provider: decisionProvider,
        model: decisionModel,
        state: decisionState,
        decision: decisionAnswers,
        outcome: `reached_character_list:${roster.characters.filter(Boolean).length}_chars:${roster.cities.length}_cities`
      });

      const filledCharacters = roster.characters.map((name, slot) =>
        name ? `slot ${slot}: ${name}` : `slot ${slot}: <empty>`
      );
      const cityList = roster.cities.map((c) => `[${c.index}] ${c.name} (${c.building})`);
      logger.shardIn('Reached character selection screen', [
        `characters: ${filledCharacters.join(', ') || 'none'}`,
        `cities: ${cityList.join(', ') || 'none'}`
      ]);

      const entry = await decideCharacterEntry({
        provider,
        roster,
        shardKey,
        accountUsername: account.username,
        recentExperiences: summarizeExperiences(store.recentExperiences(shardKey, 5))
      });

      if (entry.action === 'create') {
        const templateLabel = entry.subTemplateId ? `${entry.templateId}/${entry.subTemplateId}` : entry.templateId;
        logger.agent(
          `Creating character "${entry.characterName}" in slot ${entry.request.slot} (${templateLabel}, ${entry.cityName})`
        );
      } else {
        logger.agent(`Continuing existing character "${entry.characterName}" in slot ${entry.request.slot}`);
      }

      await session.enterWorld(entry.request);

      const serial = session.world.serial;
      const serialHex = serial !== null ? formatSerial(serial) : 'unknown';
      const pos = session.world.position;
      logger.agent(
        `Entered world as "${entry.characterName}" (serial ${serialHex}${serial !== null ? ` / ${serial}` : ''})`,
        [
          pos
            ? `position: (${pos.x}, ${pos.y}, ${pos.z}) dir=${pos.direction} map=${session.world.map ?? '?'}`
            : 'position: unknown',
          observeMs !== undefined
            ? `observing world for ${observeMs}ms...`
            : 'observing world (press Ctrl+C to disconnect)...'
        ]
      );

      const character = store.upsertCharacter({
        accountId: account.id,
        shardKey,
        slot: entry.request.slot,
        name: entry.characterName,
        serial,
        city: entry.cityName ?? null,
        templateId: entry.templateId ?? null,
        subTemplateId: entry.subTemplateId ?? null
      });

      const trade = [character.templateId, character.subTemplateId].filter(Boolean).join('/') || null;
      const snapshot = await runWorldLoop({
        session,
        provider,
        store,
        logger,
        accountId: account.id,
        characterId: character.id,
        characterName: entry.characterName,
        trade,
        shardKey,
        observeMs,
        signal,
        worldMap: options.worldMap
      });

      const observation = store.recordObservationSnapshot({
        accountId: account.id,
        characterId: character.id,
        characterSerial: snapshot.self.serial,
        shardKey,
        snapshot
      });

      store.recordExperience({
        accountId: account.id,
        shardKey,
        phase: 'world_entry',
        intent: entry.action === 'create' ? 'create_character' : 'play_character',
        provider: entry.provider,
        model: entry.model,
        state: entry.state,
        decision: entry.decision,
        outcome: `entered_world:${serialHex}:rows=${observation.rowCount}:mobiles=${snapshot.nearbyMobiles.length}:items=${snapshot.nearbyItems.length}:journal=${snapshot.journal.length}`
      });

      const disconnectedReason = session.failureReason;
      logger.agent(
        `Observation session #${observation.sessionId} saved (${observation.rowCount} rows in ${snapshot.observedMs}ms); closing session.`
      );
      session.close();

      return {
        status: 'entered_world',
        account,
        server: chosen,
        roster,
        character,
        observationId: observation.sessionId,
        snapshot,
        disconnectedReason
      };
    } catch (error) {
      session.close();
      if (!(error instanceof LoginRejected)) {
        const message = error instanceof Error ? error.message : String(error);
        store.markLoginFailed(account.id, message);
        throw error;
      }

      logger.shardIn(`Login rejected: ${error.message}`);
      store.markLoginFailed(account.id, error.message);

      // Reason 1 (account already in use) and 4 (communication problem) are transient —
      // never replace the account; let the caller retry login after a short backoff.
      if (error.reason === 1 || error.reason === 4) {
        return { status: 'aborted', account, reason: error.message };
      }

      const prior = summarizeExperiences(store.recentExperiences(shardKey, 5));
      const rejectionState: JsonValue = {
        intent: 'recover from a rejected shard login',
        shard: shardKey,
        account: account.username,
        attempt,
        maxAttempts,
        rejectionReason: error.reason,
        rejectionLabel: error.label,
        recentExperiences: prior
      };

      const recovery = await provider.decide({
        state: rejectionState,
        questions: {
          action: choice('How should the agent respond to this login rejection?', {
            create_new_account: 'Generate a fresh account in SQLite and retry login',
            stop: 'Stop attempting to log in for now'
          })
        }
      });

      const action = recovery.answers.action.choice;
      store.recordExperience({
        accountId: account.id,
        shardKey,
        phase: 'login_rejected',
        intent: 'recover_login',
        provider: recovery.provider,
        model: recovery.model,
        state: rejectionState,
        decision: recovery.answers,
        outcome: action
      });

      if (action === 'create_new_account' && attempt < maxAttempts) {
        account = store.createReplacementAccount(shardKey, account.id, error.message);
        logger.agent(`Created replacement account "${account.username}" and retrying login.`);
        continue;
      }

      logger.agent(`Stopping after login rejection (${action}).`);
      return { status: 'rejected', account, reason: error.message };
    }
  }

  return { status: 'rejected', account, reason: 'Exhausted login attempts' };
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs `runLoginAgent` and automatically re-logs in with capped exponential backoff
 * whenever the shard disconnects, times out, or returns a transient login error,
 * stopping cleanly when `signal` is aborted or login is permanently rejected.
 */
export async function runAgentWithReconnect(options: ReconnectAgentOptions): Promise<LoginAgentOutcome> {
  const {
    signal,
    logger,
    initialDelayMs = 3000,
    maxDelayMs = 30_000,
    resetBackoffAfterMs = 30_000,
    maxReconnects
  } = options;
  const worldMap = options.worldMap === undefined ? WorldMap.load() : options.worldMap;
  const sessionOptions: LoginAgentOptions = { ...options, worldMap };

  let backoffStep = 0;
  let reconnects = 0;
  let lastOutcome: LoginAgentOutcome | null = null;

  while (!signal?.aborted) {
    const startedAt = Date.now();
    let reason: string;

    try {
      const outcome = await runLoginAgent(sessionOptions);
      lastOutcome = outcome;

      if (signal?.aborted) return outcome;
      if (outcome.status === 'rejected') return outcome;
      if (options.observeMs !== undefined && outcome.status === 'entered_world' && !outcome.disconnectedReason) {
        return outcome;
      }

      reason =
        outcome.status === 'entered_world' ? (outcome.disconnectedReason ?? 'shard connection closed') : outcome.reason;
    } catch (error) {
      if (signal?.aborted) {
        if (lastOutcome) return lastOutcome;
        throw error;
      }
      reason = error instanceof Error ? error.message : String(error);
      logger.error(`Shard login/session error: ${reason}`);
    }

    if (Date.now() - startedAt >= resetBackoffAfterMs) {
      backoffStep = 0;
    }
    if (maxReconnects !== undefined && reconnects >= maxReconnects) {
      if (lastOutcome) return lastOutcome;
      throw new Error(`Exceeded maxReconnects (${maxReconnects}): ${reason}`);
    }

    const delayMs = Math.min(maxDelayMs, initialDelayMs * 2 ** backoffStep);
    backoffStep++;
    reconnects++;
    const delayLabel = delayMs >= 1000 ? `${(delayMs / 1000).toFixed(delayMs % 1000 === 0 ? 0 : 1)}s` : `${delayMs}ms`;
    logger.agent(`Session ended (${reason}); re-logging in ${delayLabel} (reconnect #${reconnects})...`);
    await waitAbortable(delayMs, signal);
  }

  if (lastOutcome) return lastOutcome;
  const shardKey = `${options.shard.host}:${options.shard.port}`;
  const { account } = options.store.getOrCreateAccount(shardKey);
  return { status: 'aborted', account, reason: 'Aborted before connecting' };
}
