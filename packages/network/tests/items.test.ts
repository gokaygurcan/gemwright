import { expect, test } from 'bun:test';

import { validateConnection } from '../src/connection';
import { CommandRejected } from '../src/errors';
import { dropAtFeet, equipItem, moveItem } from '../src/items';
import { PlayerSession } from '../src/session';

function fixture() {
  const session = new PlayerSession(
    validateConnection({
      schemaVersion: 1,
      shardId: 'test',
      emulator: 'servuo',
      profile: 'classic-7.0.45.1',
      host: '127.0.0.1',
      port: 2593,
      serverIndex: 0,
      timeoutMs: 1000
    })
  );
  session.phase = 'ready';
  const { world } = session;
  world.serial = 1;
  world.ready = true;
  world.position = { x: 100, y: 100, z: 0, direction: 0 };
  world.entities.set(10, { serial: 10, kind: 'item', graphic: 0xe75, parent: 1, layer: 21 });
  world.entities.set(20, { serial: 20, kind: 'item', graphic: 0xe76, parent: 1 });
  world.entities.set(42, { serial: 42, kind: 'item', graphic: 0xf43, parent: 10, amount: 1 });
  const send = (packet: Buffer) => {
    if (packet[0] === 7) {
      const removed = Buffer.alloc(5);
      removed[0] = 0x1d;
      removed.writeUInt32BE(42, 1);
      world.apply(removed);
    } else {
      // ServUO Item.Bounce restores the item without requiring a lift-rejection packet.
      const bounced = Buffer.alloc(21);
      bounced[0] = 0x25;
      bounced.writeUInt32BE(42, 1);
      bounced.writeUInt16BE(0xf43, 5);
      bounced.writeUInt16BE(1, 8);
      bounced.writeUInt32BE(10, 15);
      world.apply(bounced);
    }
  };
  return { session, send };
}
for (const operation of ['drop', 'equip', 'transfer'] as const)
  test(`an observed ${operation} bounce is a refusal that keeps the session connected`, async () => {
    const { session, send } = fixture();
    try {
      const promise =
        operation === 'drop'
          ? dropAtFeet(session, send, 42)
          : operation === 'equip'
            ? equipItem(session, send, 42, 1)
            : moveItem(session, send, 42, 20);
      await expect(promise).rejects.toBeInstanceOf(CommandRejected);
      expect(session.phase).toBe('ready');
      expect(session.reconnectable).toBe(false);
      expect(session.world.entities.get(42)?.parent).toBe(10);
    } finally {
      session.close();
    }
  });
test('a drop the shard accepts without a ground observation resolves by re-observation and keeps the session', async () => {
  const { session } = fixture();
  const wait = session.waitFor.bind(session);
  session.waitFor = (predicate, label, _timeout, options) => wait(predicate, label, 10, options);
  try {
    await dropAtFeet(
      session,
      (packet) => {
        if (packet[0] === 7) session.world.entities.delete(42);
      },
      42
    );
    expect(session.world.entities.has(42)).toBe(false);
    expect(session.phase).toBe('ready');
    expect(session.reconnectable).toBe(false);
  } finally {
    session.close();
  }
});
test('a lift refused only for the action delay is lifted again once the server allows it', async () => {
  const { session, send } = fixture();
  let lifts = 0;
  try {
    await moveItem(
      session,
      (packet) => {
        if (packet[0] === 7 && ++lifts === 1) {
          // ServUO Mobile.Lift inside the action delay: SendActionMessage, then a lift rejection.
          session.world.journal.push({ serial: 0, cliloc: 500119, at: new Date().toISOString() } as never);
          session.world.apply(Buffer.from([0x27, 5]));
          return;
        }
        if (packet[0] === 7) return send(packet);
        session.world.entities.set(42, { serial: 42, kind: 'item', graphic: 0xf43, parent: 20, amount: 1 });
      },
      42,
      20
    );
    expect(lifts).toBe(2);
    expect(session.world.entities.get(42)?.parent).toBe(20);
  } finally {
    session.close();
  }
});
test('a ground drop goes to a tile no mobile stands on, as ServUO PlayerMobile.OnDroppedItemToWorld requires', async () => {
  const { session, send } = fixture();
  const { world } = session;
  world.entities.set(7, { serial: 7, kind: 'mobile', graphic: 0x190, position: { x: 101, y: 100, z: 0 } } as never);
  const dropped: { x: number; y: number }[] = [];
  try {
    await dropAtFeet(
      session,
      (packet) => {
        if (packet[0] !== 0x08) return send(packet);
        const at = { x: packet.readUInt16BE(5), y: packet.readUInt16BE(7) };
        dropped.push(at);
        const occupied = [world.position, ...[...world.entities.values()].map((e) => e.position)].some(
          (p) => p?.x === at.x && p.y === at.y
        );
        if (occupied) return send(packet);
        world.entities.set(42, { serial: 42, kind: 'item', graphic: 0xf43, position: { ...at, z: 0 } } as never);
      },
      42
    );
    expect(world.entities.get(42)?.parent).toBeUndefined();
    expect(dropped.at(-1)).not.toEqual({ x: 100, y: 100 });
    expect(dropped).not.toContainEqual({ x: 101, y: 100 });
  } finally {
    session.close();
  }
});
test('part of a stack refused on one tile comes back merged under a new serial, and goes to the next tile', async () => {
  const { session } = fixture();
  const { world } = session;
  world.entities.set(42, { serial: 42, kind: 'item', graphic: 0x19b9, parent: 10, amount: 33 });
  const lifts: [number, number][] = [];
  const drops: number[] = [];
  try {
    await dropAtFeet(
      session,
      (packet) => {
        if (packet[0] === 7) {
          // ServUO lifts the part and leaves the rest as a new item in the pack.
          const serial = packet.readUInt32BE(1);
          lifts.push([serial, packet.readUInt16BE(5)]);
          world.entities.delete(serial);
          world.entities.set(serial + 1, { serial: serial + 1, kind: 'item', graphic: 0x19b9, parent: 10, amount: 30 });
          return;
        }
        if (packet[0] !== 0x08) return;
        const serial = packet.readUInt32BE(1);
        drops.push(serial);
        if (drops.length === 1) {
          // Refused: what was lifted merges back into the rest.
          // ServUO sends no rejection: the rest grows back by what was lifted.
          const rest = world.entities.get(serial + 1);
          if (rest) rest.amount = 33;
          return;
        }
        world.entities.set(serial, {
          serial,
          kind: 'item',
          graphic: 0x19b9,
          position: { x: 100, y: 101, z: 0 }
        } as never);
      },
      42,
      undefined,
      3
    );
    expect(lifts).toEqual([
      [42, 3],
      [43, 3]
    ]);
    expect(drops).toEqual([42, 43]);
  } finally {
    session.close();
  }
});
test('a refused lift says why the shard refused it', async () => {
  const { session } = fixture();
  try {
    const moving = moveItem(
      session,
      (packet) => {
        if (packet[0] === 7) session.world.apply(Buffer.from([0x27, 1]));
      },
      42,
      20
    );
    await expect(moving).rejects.toThrow('Server rejected item lift (out of range)');
  } finally {
    session.close();
  }
});
