import { expect, test } from 'bun:test';

import { CORE_BELIEF_KINDS } from '../src/resident';
import { addHunting, describeTrip, goldPerMinute, startTrip, tripStall, tripUnfinished, withStop } from '../src/trip';

const left = {
  unsoldItems: 11,
  unsoldGold: 140,
  nearestBuyerSteps: 200,
  toBank: 0,
  carriedGold: 0,
  bankSteps: 20,
  weight: 340,
  maxWeight: 352,
  huntingGoldPerMinute: 60
};

test('a trip with buyers in reach is unfinished; with nothing left or nothing reachable it is not', () => {
  expect(tripUnfinished(left)).toBe(true);
  expect(tripUnfinished({ ...left, unsoldItems: 0 })).toBe(false);
  expect(tripUnfinished({ ...left, nearestBuyerSteps: null })).toBe(false);
  expect(tripUnfinished({ ...left, unsoldItems: 0, carriedGold: 50 })).toBe(true);
});

test('the model reads what was done, what is left worth for the time, the pack, and what hunting earns', () => {
  const trip = withStop(startTrip('Vesper Graveyard', 0), {
    kind: 'banked',
    place: 'Vesper Bank',
    items: 1,
    gold: 0,
    at: 1
  });
  expect(describeTrip(trip, left, 120_000)).toEqual({
    minutesSoFar: 2,
    leftWork: 'Vesper Graveyard',
    done: ['banked 1 item(s) at Vesper Bank'],
    left: {
      unsold: '11 item(s) worth about 140 gold, about 1 minute(s) away: about 140 gold a minute',
      toBank: null,
      packAfter: 'pack 340/352 stones: nearly full, little room for loot'
    },
    huntingEarns: 'about 60 gold a minute'
  });
});

test('hunting income is measured after a few minutes and kept over the last two hours', () => {
  expect(goldPerMinute(addHunting(null, 100, 2))).toBeNull();
  expect(goldPerMinute(addHunting(null, 300, 5))).toBe(60);
  const kept = addHunting({ gold: 6000, minutes: 120 }, 600, 10);
  expect(kept.minutes).toBe(120);
  expect(kept.gold).toBeCloseTo((6600 * 120) / 130);
});

test('the trip and hunting income are among the beliefs read back each turn', () => {
  expect(CORE_BELIEF_KINDS).toEqual(expect.arrayContaining(['town_trip', 'hunting_income']));
});

// Run 2026-12-08: with hunting "not measured yet", the model chose to finish the trip for one sword
// worth 14 gold, 7 minutes away; what a kill at the ground it wants drops is a measure it has.
test('hunting not measured yet, the model still reads what a kill at the ground drops', () => {
  const said = describeTrip(startTrip(null, 0), {
    ...left,
    huntingGoldPerMinute: null,
    huntingGoldAKill: { ground: 'Vesper Graveyard', gold: 15 }
  }) as { huntingEarns: string };
  expect(said.huntingEarns).toBe('not measured yet; a kill at Vesper Graveyard drops about 15 gold');
});

// Run 2026-12-08: the trip check sent her back to selling and the loop breaker cancelled the sale,
// twice a second for 18 minutes; the leave question never heard the trip was going nowhere.
test('a trip that is going nowhere says so to the leave question', () => {
  expect(tripStall({ looping: false, reason: null, stagnantCycles: 0 }, undefined)).toBeNull();
  expect(
    tripStall(
      { looping: true, reason: 'spatial oscillation', stagnantCycles: 4 },
      'could not find a way to a blacksmith'
    )
  ).toBe(
    'for its last 4 decisions it has got nowhere (spatial oscillation); the last one: could not find a way to a blacksmith'
  );
});

// Run 2026-12-08: resurrected with a staff and a gorget on, her spares waiting in the bank, she was
// asked to leave town with "36 gold and 0 item(s)" left and went hunting half-dressed.
test('spares waiting in the bank for what is missing on the body keep the trip unfinished, and say so', () => {
  const bare = { ...left, unsoldItems: 0, toBank: 0, carriedGold: 0, regear: ['scimitar', 'bascinet'] };
  expect(tripUnfinished(bare)).toBe(true);
  const said = describeTrip(startTrip(null, 0), bare) as { left: { regear: string } };
  expect(said.left.regear).toBe('spare scimitar, bascinet to take out of the bank box for what is missing on its body');
});
