import { Database } from 'bun:sqlite';
import { deserialize, serialize } from 'node:v8';
import { MessageChannel, type MessagePort, Worker } from 'node:worker_threads';

import { createTables, forgetAged, writeHistory } from './history-store';
import { workerEntry } from './paths';

export interface HistoryEvent {
  resident: string;
  at: number;
  kind: string;
  data: object;
  // Where the resident stood when it happened: every event carries its place.
  where?: { x: number; y: number; z: number; map: number | null };
  // How the live mind met it (simulate.ts replays exactly that): perceived (its places and mind
  // observed it), noticed (its mind observed it), or only told (written down, never observed).
  via?: 'perceived' | 'noticed' | 'told';
}

// Where a waking began: the checkpoint it restored (none when it re-lived from the start), the
// history it re-lived through, and who it was then. A decision is re-lived from it (simulate.ts).
export interface Wake {
  id: number;
  resident: string;
  at: number;
  through: number;
  after: number;
  trade: string[];
  supporting: string[];
  state?: object;
}

// An event as written: its id, resident, time, kind, place, data (JSON) and how it was met.
export type EventRow = [
  number,
  string,
  number,
  string,
  number | null,
  number | null,
  number | null,
  number | null,
  string,
  string | null
];
// What a history hands its writer thread (history-writer.ts), answered in order by its sequence number.
type Write =
  | { type: 'events'; rows: EventRow[] }
  | { type: 'checkpoint'; resident: string; compatibility: string; through: number; state: Uint8Array }
  | { type: 'wake'; wake: Omit<Wake, 'id' | 'state'> & { state?: Uint8Array } };
export type Writing = Write & { seq: number };

// A resident's life, append-only: everything perceived, predicted, decided and done. Beliefs are
// derived from it; nothing is updated, and records age out: loop, deliberation and perception ones sooner
// (FORGOTTEN, history-store.ts), all but who it is after three days (AGED).
export class History {
  private readonly db: Database;
  private pending: [number, HistoryEvent][] = [];
  // Handed to the writer and not yet written: still read back from here meanwhile.
  private unwritten: { seq: number; rows: EventRow[] }[] = [];
  private keeping = new Map<string, { seq: number; compatibility: string; through: number; state: Uint8Array }>();
  private sent = 0;
  private done = 0;
  private waiters: (() => void)[] = [];
  private readonly timer?: ReturnType<typeof setInterval>;
  // The id the last event recorded has, or will have once written: events are numbered as recorded.
  private last = 0;
  // Shared with the other threads writing this history (population-threads.ts), so ids stay unique.
  private ids?: BigInt64Array;

  constructor(
    readonly path: string,
    readonly readonly = false,
    shared?: { ids?: BigInt64Array; forgets: boolean },
    // The thread that alone writes this history: every write here is handed to it, so a write held
    // up by the database's lock holds up only that thread, never the residents.
    private readonly writer?: MessagePort,
    private readonly owned?: Pick<Writer, 'postMessage' | 'terminate'>
  ) {
    this.db = new Database(path, readonly ? { readonly: true, strict: true } : { create: true, strict: true });
    if (readonly) return;
    createTables(this.db);
    this.last = this.db.query<{ id: number | null }, []>('SELECT MAX(id) AS id FROM events').get()?.id ?? 0;
    this.ids = shared?.ids;
    if (writer) {
      writer.on('message', ({ seq, error }: { seq: number; error?: string }) => {
        if (error) throw new Error(`History writer failed: ${error}`);
        this.done = seq;
        this.unwritten = this.unwritten.filter((w) => w.seq > seq);
        for (const [resident, kept] of this.keeping) if (kept.seq <= seq) this.keeping.delete(resident);
        if (this.done !== this.sent) return;
        writer.unref();
        for (const resolve of this.waiters.splice(0)) resolve();
      });
      writer.unref();
    }
    this.timer = setInterval(() => {
      this.flush();
      if (!writer && shared?.forgets !== false) this.forget();
    }, 1000);
    this.timer.unref();
  }

  private send(writing: Write) {
    const seq = ++this.sent;
    this.writer?.postMessage({ ...writing, seq });
    return seq;
  }

  // Resolves once the writer has written everything handed to it so far.
  synced() {
    this.flush();
    if (this.done === this.sent) return Promise.resolve();
    // Kept alive while waiting: a thread with nothing else to do would otherwise end first.
    this.writer?.ref();
    return new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  // A new way in to this history's writer, for another thread to record through (joinHistory).
  port() {
    if (!this.owned) throw new Error('Only the history that started the writer can connect to it');
    const { port1, port2 } = new MessageChannel();
    this.owned.postMessage(port2, [port2]);
    return port1;
  }

  // Its id: what it will be written under.
  record(event: HistoryEvent) {
    const id = this.ids ? Number(Atomics.add(this.ids, 0, 1n)) + 1 : ++this.last;
    this.pending.push([id, event]);
    return id;
  }

  // The id of the newest event recorded so far, by any thread, written or not.
  mark() {
    return this.ids ? Number(Atomics.load(this.ids, 0)) : this.last;
  }

  // Lets other threads record into this history: the counter they number their events from.
  share() {
    if (!this.ids) {
      this.ids = new BigInt64Array(new SharedArrayBuffer(8));
      this.ids[0] = BigInt(this.last);
    }
    return this.ids;
  }

  flush() {
    if (!this.pending.length) return;
    const rows = this.pending.map(
      ([id, e]): EventRow => [
        id,
        e.resident,
        e.at,
        e.kind,
        e.where?.x ?? null,
        e.where?.y ?? null,
        e.where?.z ?? null,
        e.where?.map ?? null,
        JSON.stringify(e.data),
        e.via ?? null
      ]
    );
    this.pending = [];
    if (this.writer) this.unwritten.push({ seq: this.send({ type: 'events', rows }), rows });
    else this.write({ seq: 0, type: 'events', rows });
  }

  // What the writer thread was handed, written (history-writer.ts).
  write(writing: Writing) {
    writeHistory(this.db, writing);
  }

  // A resident's events handed to the writer and not yet written, for reads to find meanwhile.
  private notWritten(keep: (row: EventRow) => boolean) {
    return new Map(this.unwritten.flatMap((w) => w.rows.filter(keep)).map((row) => [row[0], row]));
  }

  private resting = 0;

  // A slice of the aged records each second, so a long backlog clears without holding up the residents.
  forget(now = Date.now(), budgetMs = 20, batch = 500) {
    if (now < this.resting) return;
    if (forgetAged(this.db, now, budgetMs, batch)) this.resting = now + 60_000;
  }

  saveCheckpoint(resident: string, compatibility: string, through: number, state: object) {
    this.flush();
    const writing = { type: 'checkpoint' as const, resident, compatibility, through, state: serialize(state) };
    if (!this.writer) return this.write({ seq: 0, ...writing });
    this.keeping.set(resident, { ...writing, seq: this.send(writing) });
  }

  // `stored`: the state as written, for a waking to keep without writing it out again.
  checkpoint<T>(
    resident: string,
    compatibility: string
  ): { through: number; state: T; stored: Uint8Array } | undefined {
    const kept = this.keeping.get(resident);
    if (kept)
      return kept.compatibility === compatibility
        ? { through: kept.through, state: deserialize(kept.state) as T, stored: kept.state }
        : undefined;
    const row = this.db
      .query<{ through: number; state: Uint8Array }, [string, string]>(
        'SELECT through, state FROM checkpoints WHERE resident = ? AND compatibility = ?'
      )
      .get(resident, compatibility);
    return row ? { through: row.through, state: deserialize(row.state) as T, stored: row.state } : undefined;
  }

  saveWake(wake: Omit<Wake, 'id' | 'state'> & { state?: Uint8Array }) {
    if (this.writer) this.send({ type: 'wake', wake });
    else this.write({ seq: 0, type: 'wake', wake });
  }

  // The waking a resident's event `id` belongs to: its latest before it.
  wakeBefore(resident: string, id: number, wake?: number): Wake | undefined {
    const row = this.db
      .query<
        {
          id: number;
          at: number;
          through: number;
          after: number;
          trade: string;
          supporting: string;
          state: Uint8Array | null;
        },
        [string, number, number | null, number | null]
      >('SELECT * FROM wakes WHERE resident = ? AND through < ? AND (? IS NULL OR id = ?) ORDER BY id DESC LIMIT 1')
      .get(resident, id, wake ?? null, wake ?? null);
    return row
      ? {
          ...row,
          resident,
          trade: JSON.parse(row.trade) as string[],
          supporting: JSON.parse(row.supporting) as string[],
          state: row.state ? (deserialize(row.state) as object) : undefined
        }
      : undefined;
  }

  // Every waking of a resident, oldest first.
  wakes(resident: string): Wake[] {
    return this.db
      .query<{ id: number }, [string]>('SELECT id FROM wakes WHERE resident = ? ORDER BY id')
      .all(resident)
      .flatMap((row) => this.wakeBefore(resident, Number.MAX_SAFE_INTEGER, row.id) ?? []);
  }

  // One event by its id.
  event(id: number): (HistoryEvent & { id: number }) | undefined {
    this.flush();
    const row = this.db
      .query<Row & { id: number; resident: string }, [number]>('SELECT * FROM events WHERE id = ?')
      .get(id);
    return row ? { id: row.id, ...fromRow(row.resident, row) } : undefined;
  }

  // A resident's events after `after` up to `through`, as they were met (simulate.ts).
  *between(resident: string, after: number, through: number): Generator<HistoryEvent & { id: number }> {
    const rows = this.db
      .query<Row & { id: number }, [string, number, number]>(
        'SELECT * FROM events WHERE +resident = ? AND id > ? AND id <= ? ORDER BY id'
      )
      .iterate(resident, after, through);
    for (const row of rows) yield { id: row.id, ...fromRow(resident, row) };
  }

  // A resident's past events of one kind, oldest first: what its beliefs are rebuilt from; up to
  // `through` when given.
  read(resident: string, kind: string, through = Number.MAX_SAFE_INTEGER, after = 0): object[] {
    this.flush();
    const unwritten = this.notWritten((r) => r[1] === resident && r[3] === kind && r[0] <= through && r[0] > after);
    const rows = this.db
      .query<{ id: number; data: string }, [string, string, number, number]>(
        `SELECT id, data FROM events WHERE ${after ? '+resident = ? AND +kind' : 'resident = ? AND kind'} = ? AND id <= ? AND id > ? ORDER BY id`
      )
      .all(resident, kind, through, after);
    for (const row of rows) unwritten.delete(row.id);
    return [...rows, ...[...unwritten.values()].map(([id, , , , , , , , data]) => ({ id, data }))]
      .sort((a, b) => a.id - b.id)
      .map((row) => JSON.parse(row.data) as object);
  }

  recent(kind: string, since: number, through = Number.MAX_SAFE_INTEGER): HistoryEvent[] {
    this.flush();
    const unwritten = this.notWritten((r) => r[3] === kind && r[2] >= since && r[0] <= through);
    const rows = this.db
      .query<{ id: number; resident: string; at: number; data: string }, [string, number, number]>(
        'SELECT id, resident, at, data FROM events WHERE kind = ? AND at >= ? AND id <= ? ORDER BY id DESC LIMIT 20000'
      )
      .all(kind, since, through);
    for (const row of rows) unwritten.delete(row.id);
    return [
      ...rows,
      ...[...unwritten.values()].map(([id, resident, at, , , , , , data]) => ({ id, resident, at, data }))
    ]
      .sort((a, b) => a.id - b.id)
      .slice(-20000)
      .map(({ resident, at, data }) => ({ resident, at, kind, data: JSON.parse(data) as object }));
  }

  // The newest event so far: a replay up to it does not meet what this session records after.
  latest() {
    this.flush();
    return this.readonly ? this.newest() : this.mark();
  }

  private newest() {
    return this.db.query<{ id: number | null }, []>('SELECT MAX(id) AS id FROM events').get()?.id ?? 0;
  }

  // A resident's past events up to `through`, oldest first, except the kinds named: what it lived.
  *lived(resident: string, through: number, except: readonly string[], after = 0): Generator<HistoryEvent> {
    this.flush();
    const unwritten = this.notWritten(
      (r) => r[1] === resident && r[0] <= through && r[0] > after && !except.includes(r[3])
    );
    // Its own reader: the writer keeps committing while the replay walks the past.
    const reader = new Database(this.path, { readonly: true });
    const rows = reader
      .query<
        {
          id: number;
          at: number;
          kind: string;
          x: number | null;
          y: number | null;
          z: number | null;
          map: number | null;
          data: string;
        },
        (string | number)[]
      >(
        // From a checkpoint, the few events after it are found by their ids alone (`+resident` keeps the
        // resident's index, which would walk its whole past, out of it); from nothing, by resident.
        `SELECT id, at, kind, x, y, z, map, data FROM events WHERE ${after ? '+resident' : 'resident'} = ? AND id <= ? AND id > ?
        AND kind NOT IN (${except.map(() => '?').join(', ')}) ORDER BY id`
      )
      .iterate(resident, through, after, ...except);
    try {
      for (const r of rows) {
        unwritten.delete(r.id);
        yield fromRow(resident, { ...r, via: null });
      }
    } finally {
      reader.close();
    }
    // What it lived just now, handed to the writer after everything it wrote before.
    for (const [, , at, kind, x, y, z, map, data] of [...unwritten.values()].sort((a, b) => a[0] - b[0]))
      yield fromRow(resident, { at, kind, x, y, z, map, data, via: null });
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.flush();
    if (!this.writer) this.db.close();
  }

  // Closed once the writer has written all it was handed; the writer this history started stops.
  async closed() {
    this.close();
    await this.synced();
    this.db.close();
    this.writer?.close();
    await this.owned?.terminate();
    for (const [path, history] of open) if (history === this) open.delete(path);
  }
}

type Row = {
  at: number;
  kind: string;
  x: number | null;
  y: number | null;
  z: number | null;
  map: number | null;
  data: string;
  via: string | null;
};
const fromRow = (resident: string, r: Row): HistoryEvent => ({
  resident,
  at: r.at,
  kind: r.kind,
  data: JSON.parse(r.data) as object,
  ...(r.x === null || r.y === null || r.z === null ? {} : { where: { x: r.x, y: r.y, z: r.z, map: r.map } }),
  ...(r.via ? { via: r.via as HistoryEvent['via'] } : {})
});

// The writer thread, started once its history has made the tables.
class Writer {
  private worker?: Worker;
  private readonly early: MessagePort[] = [];
  constructor(private readonly path: string) {}
  start(port: MessagePort) {
    this.worker = new Worker(workerEntry('history-writer'), { workerData: { path: this.path } });
    this.worker.unref();
    for (const p of [port, ...this.early.splice(0)]) this.worker.postMessage(p, [p]);
  }
  postMessage(port: MessagePort, transfer: MessagePort[]) {
    if (this.worker) this.worker.postMessage(port, transfer);
    else this.early.push(port);
  }
  async terminate() {
    await this.worker?.terminate();
  }
}

const open = new Map<string, History>();
// A thread recording into a history another thread numbers and forgets (population-worker.ts).
export const joinHistory = (path: string, ids: BigInt64Array, writer: MessagePort) => {
  const history = new History(path, false, { ids, forgets: false }, writer);
  open.set(path, history);
  return history;
};
// A history whose writes its own thread makes (history-writer.ts), forgetting what ages out.
export const historyAt = (path: string) => {
  let history = open.get(path);
  if (!history) {
    const { port1, port2 } = new MessageChannel();
    // Its tables made here first, so the writer finds them.
    const owned = new Writer(path);
    history = new History(path, false, undefined, port1, owned);
    owned.start(port2);
    open.set(path, history);
  }
  return history;
};
