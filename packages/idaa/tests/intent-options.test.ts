import { describe, expect, test } from 'bun:test';

import type { DecisionProvider, DecisionRequest } from '../src/ai/types';
import { chooseIntent } from '../src/intent';
import type { LoopCheck } from '../src/loop-breaker';
import { makePerception } from './perception-fixture';

const calm: LoopCheck = {
  looping: false,
  reason: null,
  stagnantCycles: 0,
  recentIntents: [],
  recentDirections: [],
  excludedIntents: new Set(),
  excludedDirections: new Set()
};

async function optionsFor(perception: ReturnType<typeof makePerception>) {
  let asked: Record<string, string> = {};
  const provider: DecisionProvider = {
    name: 'test',
    defaultModel: 'test',
    decide: async (request: DecisionRequest) => {
      const q = request.questions.intent as unknown as { criteria: Record<string, string> };
      asked = q.criteria;
      return { provider: 'test', model: 'test', answers: { intent: { choice: Object.keys(asked)[0] } } } as never;
    }
  };
  await chooseIntent(provider, perception, new Set(), new Set(), calm);
  return asked;
}

describe('intent options', () => {
  test('an empty weapon hand with a weapon in the pack is said even while new items wait to be judged', async () => {
    const p = makePerception([]);
    p.openWearSlots = ['one handed: scimitar, viking sword'];
    p.backpackItems = [
      { serial: 2, serialHex: '0x00000002', name: 'sapphire', graphic: 0xf11, amount: 1, plan: null } as never
    ];
    const options = await optionsFor(p);
    expect(options.assess_pack).toContain('one handed: scimitar, viking sword');
  });

  // ServUO YoungDeathNotice: a young player's things are in its backpack when it lives again.
  test('a young character is not sent back to its remains: what it had is in its backpack', async () => {
    const p = makePerception([]);
    p.ownRemains = { x: 900, y: 1000, z: 0, minutesAgo: 3, form: 'body', steps: 378 };
    expect((await optionsFor(p)).recover_remains).toBeDefined();
    p.self.youngStatus = { isYoung: true, hoursRemaining: 20, endsWhen: '' };
    expect((await optionsFor(p)).recover_remains).toBeUndefined();
  });

  // Run 2026-12-09 03:04: seven bank trips for 61 to 440 gold with 30,000 banked; the option said
  // "whatever is carried is lost on death" to a young character, who loses nothing, and not what a trip costs.
  test('the bank trip says what a death would cost and what the trip costs in hunting', async () => {
    const p = makePerception([]);
    p.self.gold = 61;
    p.self.bankedGold = 30000;
    p.itemsToBank = [
      {
        serial: 5,
        serialHex: '0x00000005',
        name: 'gold coin',
        graphic: 0xeed,
        amount: 61,
        plan: 'deposit_at_bank'
      } as never
    ];
    p.nearestBank = { name: 'New Haven Bank', x: 0, y: 0, distance: 140 } as never;
    p.huntingIncome = { gold: 660, minutes: 10 };
    p.self.youngStatus = { isYoung: true, hoursRemaining: 20, endsWhen: '' };
    const young = (await optionsFor(p)).visit_banker ?? '';
    expect(young).not.toContain('lost on death');
    expect(young).toContain('young');
    expect(young).toContain('gold a minute');
    p.self.youngStatus = null;
    expect((await optionsFor(p)).visit_banker).toContain('lost on death');
  });
});
