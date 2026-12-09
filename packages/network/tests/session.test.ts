import { expect, test } from 'bun:test';

import { LoginRejected } from '@gemwright/network/errors';
import { PlayerSession } from '@gemwright/network/session';
import { WorldView } from '@gemwright/network/world';

import { mockShard } from './mock-shard';

const credentials = { username: 'test-player', password: 'test-password' };

test('real sockets negotiate both connections, observe actions and reconnect the same character', async () => {
  const shard = await mockShard();
  let session = new PlayerSession(shard.config);
  const positions: number[] = [];
  const observationErrors: unknown[] = [];
  session.world.observations.subscribe(
    (change) => {
      if (change.opcode === 0x22 && session.world.position) {
        positions.push(session.world.position.x);
        expect(session.world.entities.get(session.world.serial ?? -1)?.position?.x).toBe(session.world.position.x);
      }
    },
    (error) => observationErrors.push(error)
  );
  try {
    await session.connect(credentials, { slot: 0 });
    expect(session.world.serial).toBe(123);
    expect(await session.walk(2)).toBe(true);
    expect(session.world.position?.x).toBe(100);
    expect(await session.walk(2)).toBe(true);
    expect(session.world.position?.x).toBe(101);
    expect(positions).toEqual([100, 101]);
    expect(observationErrors).toEqual([]);
    session.say('Hello');
    await session.waitFor(() => session.world.journal.some((line) => line.text === 'Hello'), 'speech');
    session.use(0x40000001);
    await session.waitFor(() => session.world.entities.has(0x40000002), 'backpack');
    session.use(0x40000002);
    await session.waitFor(() => session.world.target !== null, 'target');
    session.target(null);
    expect(session.world.target).toBeNull();
    await session.waitFor(() => session.world.journal.some((line) => line.cliloc === 500487), 'feedback');
    session.close();
    session = new PlayerSession(shard.config);
    await session.connect(credentials, { slot: 0 });
    expect(session.world.serial).toBe(123);
    expect(session.world.target).toBeNull();
    expect(shard.created()).toBe(0);
    expect(shard.errors).toEqual([]);
  } finally {
    session.close();
    await shard.close();
  }
});

test('creation uses an offered city and is never implicit for an empty slot', async () => {
  const shard = await mockShard({ empty: true });
  let session = new PlayerSession(shard.config);
  try {
    await expect(session.connect(credentials, { slot: 0 })).rejects.toThrow('explicitly');
    expect(shard.created()).toBe(0);
    session = new PlayerSession(shard.config);
    await session.connect(credentials, {
      slot: 0,
      create: {
        name: 'Miner A',
        city: 'Britain',
        skills: [
          { id: 45, value: 50 },
          { id: 7, value: 50 }
        ]
      }
    });
    expect(shard.created()).toBe(1);
    expect(session.phase).toBe('ready');
    expect(shard.errors).toEqual([]);
  } finally {
    session.close();
    await shard.close();
  }
});

test('server movement rejection restores authoritative coordinates and ownership loss blocks actions', async () => {
  const shard = await mockShard({ rejectWalk: true });
  let owned = true;
  const session = new PlayerSession(shard.config, () => {
    if (!owned) throw new Error('Ownership lost');
  });
  try {
    await session.connect(credentials, { slot: 0 });
    expect(await session.walk(0)).toBe(false);
    expect(session.world.position).toEqual({ x: 101, y: 201, z: 0, direction: 4 });
    owned = false;
    expect(() => session.say('No')).toThrow('Ownership');
    expect(shard.moves()).toBe(1);
  } finally {
    session.close();
    await shard.close();
  }
});

test('disconnect during movement fails without replaying an uncertain action', async () => {
  const shard = await mockShard({ dropWalk: true });
  const session = new PlayerSession(shard.config);
  try {
    await session.connect(credentials, { slot: 0 });
    await expect(session.walk(0)).rejects.toThrow('closed');
    expect(session.phase).toBe('failed');
    expect(shard.moves()).toBe(1);
    await expect(session.walk(0)).rejects.toThrow('not ready');
  } finally {
    session.close();
    await shard.close();
  }
});

test('a full self update resets the movement sequence like ServUO', async () => {
  const shard = await mockShard({ selfUpdateAfterMove: true });
  const session = new PlayerSession(shard.config);
  try {
    await session.connect(credentials, { slot: 0 });
    expect(await session.walk(2)).toBe(true);
    await session.waitFor(() => session.world.position?.x === 150, 'self update');
    expect(await session.walk(2)).toBe(true);
    expect(await session.walk(2)).toBe(true);
    expect(session.world.position).toEqual({ x: 152, y: 250, z: 0, direction: 2 });
    expect(shard.rejected()).toBe(0);
    expect(shard.errors).toEqual([]);
  } finally {
    session.close();
    await shard.close();
  }
});

// Runeb, Nov 6: a cursor left up by a flow that gave up blocked every door, tool and skill for an
// hour ("Finish the current targeting first"), and the miner retried every sixteen seconds.
test('a cursor left up for more than ten seconds is cancelled before the next use', () => {
  const sent: Buffer[] = [];
  const world = new WorldView();
  const session = { world, send: (packet: Buffer) => sent.push(packet) };
  const release = PlayerSession.prototype.releaseStaleCursor;
  world.target = { id: 7, ground: false, flags: 0, at: 1_000 };
  expect(release.call(session, 5_000)).toBe(false);
  expect(world.target).not.toBeNull();
  expect(sent).toHaveLength(0);
  expect(release.call(session, 12_000)).toBe(true);
  expect(world.target).toBeNull();
  expect(sent[0]?.[0]).toBe(0x6c);
});

test('a step asked for while another is in flight waits for its answer, as a client queues them', async () => {
  const shard = await mockShard();
  const session = new PlayerSession(shard.config);
  try {
    await session.connect(credentials, { slot: 0 });
    const both = await Promise.all([session.walk(2), session.walk(2)]);
    expect(both).toEqual([true, true]);
    expect(session.world.position?.x).toBe(101);
  } finally {
    session.close();
    await shard.close();
  }
});

test('a line said right after another reaches a shard that throttles speech, as a banker hears "bank"', async () => {
  const shard = await mockShard();
  const session = new PlayerSession(shard.config);
  try {
    await session.connect(credentials, { slot: 0 });
    session.emote('banking at 3484,2570');
    session.say('bank');
    await session.waitFor(() => shard.speech().accepted + shard.speech().dropped >= 2, 'speech', 2000);
    expect(shard.speech()).toEqual({ accepted: 2, dropped: 0 });
  } finally {
    session.close();
    await shard.close();
  }
});

// Residents' steps went out as fast as the shard answered, a tenth of them under 150 ms apart, then
// waited on the shard's fastwalk hold: a few quick steps, a pause, a few more. A client steps at its
// pace, as ServUO paces a mobile: a running step every 200 ms on foot, walking 400.
test('steps go out at the pace of the movement, never faster', async () => {
  const shard = await mockShard();
  const session = new PlayerSession(shard.config);
  try {
    await session.connect(credentials, { slot: 0 });
    const sent: number[] = [];
    for (let i = 0; i < 4; i++) {
      await session.walk(2, undefined, true);
      sent.push(performance.now());
    }
    for (let i = 1; i < sent.length; i++) expect((sent[i] ?? 0) - (sent[i - 1] ?? 0)).toBeGreaterThanOrEqual(195);
    const walked: number[] = [];
    for (let i = 0; i < 3; i++) {
      await session.walk(2);
      walked.push(performance.now());
    }
    for (let i = 1; i < walked.length; i++) expect((walked[i] ?? 0) - (walked[i - 1] ?? 0)).toBeGreaterThanOrEqual(395);
  } finally {
    session.close();
    await shard.close();
  }
});

test('staged login, server selection and world entry can run step by step and report login rejections', async () => {
  const rejectedShard = await mockShard({ rejectLoginReason: 3 });
  const rejectedSession = new PlayerSession(rejectedShard.config);
  try {
    let caught: unknown;
    try {
      await rejectedSession.login(credentials);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LoginRejected);
    expect((caught as LoginRejected).reason).toBe(3);
  } finally {
    rejectedSession.close();
    await rejectedShard.close();
  }

  const shard = await mockShard();
  const session = new PlayerSession(shard.config);
  try {
    const servers = await session.login(credentials);
    expect(session.phase).toBe('servers');
    expect(servers).toEqual([{ index: 0, name: 'Mock shard' }]);

    const roster = await session.selectServer(0, credentials);
    expect(session.phase).toBe('characters');
    expect(roster.characters[0]).toBe('Miner A');
    expect(roster.cities[0]?.name).toBe('Britain');

    await session.enterWorld({ slot: 0 });
    expect(session.phase).toBe('ready');
    expect(session.world.serial).toBe(123);
  } finally {
    session.close();
    await shard.close();
  }
});

// Run 2026-12-09: properties asked of a mobile it ran past; ServUO does not answer for what left view.
test('asking the properties of what leaves view ends when it is gone', async () => {
  const shard = await mockShard();
  const session = new PlayerSession(shard.config);
  try {
    await session.connect(credentials, { slot: 0 });
    const here = session.world.position ?? { x: 0, y: 0, z: 0, direction: 0 };
    session.world.put({ serial: 0x777, kind: 'mobile', graphic: 0xdc, position: { ...here, y: here.y + 1 } });
    const started = Date.now();
    const asked = session.inspectProperties(0x777);
    setTimeout(() => session.world.remove(0x777), 50);
    await asked;
    expect(Date.now() - started).toBeLessThan(1000);
  } finally {
    session.close();
    await shard.close();
  }
});
