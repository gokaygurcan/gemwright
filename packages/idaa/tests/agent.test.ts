import { describe, expect, test } from 'bun:test';

import { mockShard } from '../../network/tests/mock-shard';
import { runAgentWithReconnect, runLoginAgent } from '../src/agent';
import type { DecisionAnswers, DecisionProvider, DecisionQuestions, DecisionRequest, DecisionResult } from '../src/ai';
import { IdaaLogger } from '../src/logger';
import { IdaaStore } from '../src/store';

function stubProvider(handler: (request: DecisionRequest) => Record<string, unknown>): DecisionProvider {
  return {
    name: 'stub',
    defaultModel: 'stub-model',
    async decide<Q extends DecisionQuestions>(request: DecisionRequest<Q>): Promise<DecisionResult<Q>> {
      for (const [name, question] of Object.entries(request.questions)) {
        if (question.type === 'choice' && Object.keys(question.criteria).length < 2) {
          throw new Error(`Invalid choice question "${name}": requires at least 2 options`);
        }
      }
      return {
        provider: 'stub',
        model: 'stub-model',
        answers: handler(request) as DecisionAnswers<Q>,
        latencyMs: 1
      };
    }
  };
}

describe('login and world entry agent', () => {
  test('continues an existing character, logs its serial, and records a world observation in SQLite', async () => {
    const shard = await mockShard();
    const store = new IdaaStore(':memory:');
    const logs: string[] = [];
    const logger = new IdaaLogger({ color: false, write: (line) => logs.push(line) });

    const provider = stubProvider((request) => {
      if ('mode' in request.questions) {
        return {
          mode: {
            type: 'choice',
            choice: 'play_existing',
            confidence: 0.96,
            probabilities: { play_existing: 0.96, create_new: 0.04 }
          }
        };
      }
      return {
        proceed: { type: 'noul', noul: 0.95 }
      };
    });

    try {
      const outcome = await runLoginAgent({
        shard: shard.config,
        provider,
        store,
        logger,
        observeMs: 30
      });

      expect(outcome.status).toBe('entered_world');
      if (outcome.status === 'entered_world') {
        expect(outcome.server.name).toBe('Mock shard');
        expect(outcome.character.name).toBe('Miner A');
        expect(outcome.character.serial).toBe(123);
        expect(outcome.snapshot.self.serial).toBe(123);
        expect(outcome.snapshot.self.serialHex).toBe('0x0000007B');
        expect(outcome.snapshot.self.position).toEqual({ x: 100, y: 200, z: 0, direction: 0 });
        expect(outcome.snapshot.backpack.serial).toBe(0x40000001);
      }

      const shardKey = `${shard.config.host}:${shard.config.port}`;
      const accounts = store.listAccounts(shardKey);
      expect(accounts.length).toBe(1);
      expect(accounts[0]?.lastLoginAt).not.toBeNull();

      const characters = store.listCharacters(accounts[0]?.id ?? -1);
      expect(characters.length).toBe(1);
      expect(characters[0]?.serial).toBe(123);

      if (outcome.status === 'entered_world') {
        const obsRows = store.listObservations(outcome.observationId);
        expect(obsRows.length).toBeGreaterThan(1);
        expect(obsRows.some((r) => r.category === 'self' && r.entitySerial === 123)).toBe(true);
        expect(obsRows.some((r) => r.category === 'worn' && r.entitySerial === 0x40000001)).toBe(true);
      }

      expect(shard.created()).toBe(0);
      expect(logs.some((l) => l.includes('0x0000007B'))).toBe(true);
      expect(shard.errors).toEqual([]);
    } finally {
      store.close();
      await shard.close();
    }
  });

  test('creates a new character from allowed templates and cities when the roster is empty', async () => {
    const shard = await mockShard({ empty: true });
    const store = new IdaaStore(':memory:');
    const logger = new IdaaLogger({ color: false, write: () => {} });

    const offeredNames: string[] = [];
    const provider = stubProvider((request) => {
      if ('subTemplate' in request.questions) {
        return {
          subTemplate: {
            type: 'choice',
            choice: 'swordsman',
            confidence: 0.92,
            probabilities: { swordsman: 0.92, fencer: 0.04, macer: 0.02, archer: 0.02 }
          }
        };
      }
      if ('name' in request.questions) {
        const nameQuestion = request.questions.name;
        offeredNames.push(...(nameQuestion?.type === 'choice' ? Object.keys(nameQuestion.criteria) : []));
        const firstName = offeredNames[0] ?? 'Alden Vale';
        return {
          name: { type: 'choice', choice: firstName, confidence: 0.8, probabilities: { [firstName]: 0.8 } }
        };
      }
      if ('template' in request.questions) {
        return {
          template: {
            type: 'choice',
            choice: 'warrior',
            confidence: 0.9,
            probabilities: { warrior: 0.9 }
          },
          appearance: {
            type: 'choice',
            choice: 'elf_female',
            confidence: 0.85,
            probabilities: { elf_female: 0.85 }
          }
        };
      }
      return {
        proceed: { type: 'noul', noul: 0.95 }
      };
    });

    try {
      const outcome = await runLoginAgent({
        shard: shard.config,
        provider,
        store,
        logger,
        observeMs: 30
      });

      expect(outcome.status).toBe('entered_world');
      if (outcome.status === 'entered_world') {
        expect(outcome.character.name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
        expect(outcome.character.name.length).toBeLessThanOrEqual(16);
        // An elf woman is offered women's names only.
        const female = ['Bryn', 'Cora', 'Elena', 'Iris', 'Lyra', 'Maren', 'Nora', 'Sera', 'Vesper', 'Wren'];
        expect(offeredNames.every((n) => female.includes(n.split(' ')[0] ?? ''))).toBe(true);
        expect(outcome.character.templateId).toBe('warrior');
        expect(outcome.character.subTemplateId).toBe('swordsman');
        expect(outcome.character.city).toBe('Britain');
        expect(outcome.character.serial).toBe(123);
      }
      expect(shard.created()).toBe(1);
      expect(shard.errors).toEqual([]);
    } finally {
      store.close();
      await shard.close();
    }
  });

  test('handles login rejection by asking AI and creating a replacement account in SQLite', async () => {
    let rejectionsLeft = 1;
    const shard = await mockShard({
      rejectLoginReason: () => {
        if (rejectionsLeft > 0) {
          rejectionsLeft--;
          return 3;
        }
        return null;
      }
    });
    const store = new IdaaStore(':memory:');
    const logger = new IdaaLogger({ color: false, write: () => {} });

    const provider = stubProvider((request) => {
      if ('action' in request.questions) {
        return {
          action: {
            type: 'choice',
            choice: 'create_new_account',
            confidence: 0.9,
            probabilities: { create_new_account: 0.9, stop: 0.1 }
          }
        };
      }
      if ('mode' in request.questions) {
        return {
          mode: {
            type: 'choice',
            choice: 'play_existing',
            confidence: 0.95,
            probabilities: { play_existing: 0.95, create_new: 0.05 }
          }
        };
      }
      return {
        proceed: { type: 'noul', noul: 0.9 }
      };
    });

    try {
      const outcome = await runLoginAgent({
        shard: shard.config,
        provider,
        store,
        logger,
        observeMs: 30
      });

      expect(outcome.status).toBe('entered_world');
      const shardKey = `${shard.config.host}:${shard.config.port}`;
      const accounts = store.listAccounts(shardKey);
      expect(accounts.length).toBe(2);
      expect(accounts[0]?.status).toBe('rejected');
      expect(accounts[1]?.status).toBe('active');
      expect(accounts[1]?.lastLoginAt).not.toBeNull();
    } finally {
      store.close();
      await shard.close();
    }
  });

  test('runAgentWithReconnect automatically re-logs in after a disconnect and stops cleanly on abort', async () => {
    const shard = await mockShard();
    const store = new IdaaStore(':memory:');
    const logs: string[] = [];
    const logger = new IdaaLogger({ color: false, write: (line) => logs.push(line) });
    const controller = new AbortController();
    let sessionsCreated = 0;

    const provider = stubProvider((request) => {
      if ('mode' in request.questions) {
        return {
          mode: {
            type: 'choice',
            choice: 'play_existing',
            confidence: 0.96,
            probabilities: { play_existing: 0.96, create_new: 0.04 }
          }
        };
      }
      return {
        intent: {
          type: 'choice',
          choice: 'hunt_monster',
          confidence: 0.9,
          probabilities: { hunt_monster: 0.9 }
        }
      };
    });

    try {
      const { PlayerSession } = await import('@gemwright/network');
      const outcome = await runAgentWithReconnect({
        shard: shard.config,
        provider,
        store,
        logger,
        signal: controller.signal,
        worldMap: null,
        initialDelayMs: 25,
        maxDelayMs: 50,
        createSession: (config) => {
          sessionsCreated++;
          const session = new PlayerSession(config);
          if (sessionsCreated === 1) {
            // Simulate an unexpected shard drop shortly after entering world on session 1.
            setTimeout(() => session.close(), 120);
          } else if (sessionsCreated === 2) {
            // Once re-logged in on session 2, abort cleanly like Ctrl+C.
            setTimeout(() => controller.abort(), 120);
          }
          return session;
        }
      });

      expect(outcome.status).toBe('entered_world');
      expect(sessionsCreated).toBe(2);
      expect(logs.some((l) => l.includes('re-logging in'))).toBe(true);
      const shardKey = `${shard.config.host}:${shard.config.port}`;
      expect(store.listAccounts(shardKey).length).toBe(1);
    } finally {
      store.close();
      await shard.close();
    }
  });
});
