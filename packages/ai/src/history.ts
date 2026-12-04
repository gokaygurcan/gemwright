import { Database } from 'bun:sqlite';
import { deserialize, serialize } from 'node:v8';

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

// A resident's life, append-only: everything perceived, predicted, decided and done. Beliefs are
// derived from it; nothing is updated, and records age out: loop, deliberation and perception ones sooner
// (FORGOTTEN), all but who it is after three days (AGED).
export class History {
  private readonly db: Database;
  private pending: [number, HistoryEvent][] = [];
  private readonly timer?: ReturnType<typeof setInterval>;
  // The id the last event recorded has, or will have once written: events are numbered as recorded.
  private last = 0;
  // Shared with the other threads writing this history (population-threads.ts), so ids stay unique.
  private ids?: BigInt64Array;

  constructor(
    readonly path: string,
    readonly readonly = false,
    shared?: { ids: BigInt64Array; forgets: boolean }
  ) {
    this.db = new Database(path, readonly ? { readonly: true, strict: true } : { create: true, strict: true });
    if (readonly) return;
    this.db.exec(`PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 10000;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        resident TEXT NOT NULL,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        x INTEGER, y INTEGER, z INTEGER, map INTEGER,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        resident TEXT PRIMARY KEY, compatibility TEXT NOT NULL, through INTEGER NOT NULL, state BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_resident_at ON events (resident, at);
      CREATE INDEX IF NOT EXISTS events_resident_kind ON events (resident, kind, at);
      CREATE INDEX IF NOT EXISTS events_kind_at ON events (kind, at);
      CREATE TABLE IF NOT EXISTS wakes (
        id INTEGER PRIMARY KEY, resident TEXT NOT NULL, at INTEGER NOT NULL, through INTEGER NOT NULL,
        after INTEGER NOT NULL, trade TEXT NOT NULL, supporting TEXT NOT NULL, state BLOB
      );`);
    const columns = this.db.query<{ name: string }, []>('PRAGMA table_info(events)').all();
    if (!columns.some((c) => c.name === 'via')) this.db.exec('ALTER TABLE events ADD COLUMN via TEXT');
    this.last = this.db.query<{ id: number | null }, []>('SELECT MAX(id) AS id FROM events').get()?.id ?? 0;
    this.ids = shared?.ids;
    this.timer = setInterval(() => {
      this.flush();
      if (shared?.forgets !== false) this.forget();
    }, 1000);
    this.timer.unref();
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
    const batch = this.pending;
    this.pending = [];
    const insert = this.db.query(
      'INSERT INTO events (id, resident, at, kind, x, y, z, map, data, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    this.db.transaction(() => {
      for (const [id, e] of batch)
        insert.run(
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
        );
    })();
  }

  private resting = 0;

  // A slice of the aged records each second, so a long backlog clears without holding up the residents.
  // A record a waking re-lives stays until its resident's checkpoint has taken it in.
  forget(now = Date.now(), budgetMs = 20, batch = 500) {
    if (now < this.resting) return;
    const start = performance.now();
    const step = this.db.query<never, [string, number, number, number]>(
      `DELETE FROM events WHERE id IN (SELECT id FROM events INDEXED BY events_kind_at WHERE kind = ? AND at < ?
      AND (? = 0 OR id <= (SELECT through FROM checkpoints WHERE checkpoints.resident = events.resident)) LIMIT ?)`
    );
    let deleted = 0;
    for (const [kind, age, relived] of FORGOTTEN)
      while (performance.now() - start < budgetMs) {
        const { changes } = step.run(kind, now - age, relived ? 1 : 0, batch);
        deleted += changes;
        if (changes < batch) break;
      }
    const aged = this.db.query<never, [string, number, number, number]>(
      `DELETE FROM events WHERE id IN (SELECT id FROM events INDEXED BY events_resident_at WHERE resident = ? AND at < ?
      AND kind NOT IN ('born', 'trade') AND id <= ? LIMIT ?)`
    );
    const checkpoints = this.db.query<{ resident: string; through: number }, []>(
      'SELECT resident, through FROM checkpoints'
    );
    for (const { resident, through } of checkpoints.all())
      while (performance.now() - start < budgetMs) {
        const { changes } = aged.run(resident, now - AGED, through, batch);
        deleted += changes;
        if (changes < batch) break;
      }
    if (!deleted || performance.now() - start < budgetMs) this.resting = now + 60_000;
  }

  saveCheckpoint(resident: string, compatibility: string, through: number, state: object) {
    this.flush();
    this.db
      .query('INSERT OR REPLACE INTO checkpoints (resident, compatibility, through, state) VALUES (?, ?, ?, ?)')
      .run(resident, compatibility, through, serialize(state));
  }

  // `stored`: the state as written, for a waking to keep without writing it out again.
  checkpoint<T>(
    resident: string,
    compatibility: string
  ): { through: number; state: T; stored: Uint8Array } | undefined {
    const row = this.db
      .query<{ through: number; state: Uint8Array }, [string, string]>(
        'SELECT through, state FROM checkpoints WHERE resident = ? AND compatibility = ?'
      )
      .get(resident, compatibility);
    return row ? { through: row.through, state: deserialize(row.state) as T, stored: row.state } : undefined;
  }

  saveWake(wake: Omit<Wake, 'id' | 'state'> & { state?: Uint8Array }) {
    this.db
      .query('INSERT INTO wakes (resident, at, through, after, trade, supporting, state) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        wake.resident,
        wake.at,
        wake.through,
        wake.after,
        JSON.stringify(wake.trade),
        JSON.stringify(wake.supporting),
        wake.state ?? null
      );
    // A mind's state at a waking is megabytes: only its latest few are kept to re-live from.
    this.db
      .query(
        'UPDATE wakes SET state = NULL WHERE resident = ? AND state IS NOT NULL AND id NOT IN (SELECT id FROM wakes WHERE resident = ? ORDER BY id DESC LIMIT ?)'
      )
      .run(wake.resident, wake.resident, KEPT_WAKES);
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
    return this.db
      .query<{ data: string }, [string, string, number, number]>(
        `SELECT data FROM events WHERE ${after ? '+resident = ? AND +kind' : 'resident = ? AND kind'} = ? AND id <= ? AND id > ? ORDER BY id`
      )
      .all(resident, kind, through, after)
      .map((row) => JSON.parse(row.data) as object);
  }

  recent(kind: string, since: number, through = Number.MAX_SAFE_INTEGER): HistoryEvent[] {
    this.flush();
    return this.db
      .query<{ resident: string; at: number; data: string }, [string, number, number]>(
        'SELECT resident, at, data FROM events WHERE kind = ? AND at >= ? AND id <= ? ORDER BY id DESC LIMIT 20000'
      )
      .all(kind, since, through)
      .reverse()
      .map((row) => ({ ...row, kind, data: JSON.parse(row.data) as object }));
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
    // Its own reader: the writer keeps committing while the replay walks the past.
    const reader = new Database(this.path, { readonly: true });
    const rows = reader
      .query<
        {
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
        `SELECT at, kind, x, y, z, map, data FROM events WHERE ${after ? '+resident' : 'resident'} = ? AND id <= ? AND id > ?
        AND kind NOT IN (${except.map(() => '?').join(', ')}) ORDER BY id`
      )
      .iterate(resident, through, after, ...except);
    try {
      for (const r of rows)
        yield {
          resident,
          at: r.at,
          kind: r.kind,
          data: JSON.parse(r.data) as object,
          ...(r.x === null || r.y === null || r.z === null ? {} : { where: { x: r.x, y: r.y, z: r.z, map: r.map } })
        };
    } finally {
      reader.close();
    }
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.flush();
    this.db.close();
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

// The records that age out, after how long, and whether a waking re-lives them: why it changed course
// or broke a loop after a day, what it considered and expected (never re-lived) after three.
const FORGOTTEN: [string, number, boolean][] = [
  ...['course-changed', 'loop-broken', 'loop-blocked'].map((kind): [string, number, boolean] => [
    kind,
    86_400_000,
    true
  ]),
  // What it saw, saw leave and saw change is stale within minutes.
  ['gone', 15 * 60_000, true],
  ['changed', 15 * 60_000, true],
  ['seen', 30 * 60_000, true],
  // What it did, moved, heard, was and watched move, recorded about a thousand times a second, after an hour.
  ...['acted', 'movement', 'left', 'heard', 'self', 'animated'].map((kind): [string, number, boolean] => [
    kind,
    60 * 60_000,
    true
  ]),
  ...['considered', 'reconsidered', 'predicted', 'outcome'].map((kind): [string, number, boolean] => [
    kind,
    3 * 86_400_000,
    false
  ])
];

// Everything else, once its checkpoint has taken it in, after three days; but who it is (born, trade).
const AGED = 3 * 86_400_000;

// The wakings of each resident whose state is kept: decisions since the oldest of them can be simulated.
const KEPT_WAKES = 3;

const open = new Map<string, History>();
// A thread recording into a history another thread numbers and forgets (population-worker.ts).
export const joinHistory = (path: string, ids: BigInt64Array) => {
  const history = new History(path, false, { ids, forgets: false });
  open.set(path, history);
  return history;
};
export const historyAt = (path: string) => {
  const history = open.get(path) ?? new History(path);
  open.set(path, history);
  return history;
};
