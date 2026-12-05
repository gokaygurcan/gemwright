import type { Database } from 'bun:sqlite';

import type { EventRow, Writing } from './history';

// The history's tables, made once by whichever opens it first.
export function createTables(db: Database) {
  db.exec(`PRAGMA journal_mode = WAL;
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
  const columns = db.query<{ name: string }, []>('PRAGMA table_info(events)').all();
  if (!columns.some((c) => c.name === 'via')) db.exec('ALTER TABLE events ADD COLUMN via TEXT');
}

// What a history's writer is handed, written: events, a checkpoint, a waking.
export function writeHistory(db: Database, writing: Writing) {
  if (writing.type === 'events') {
    const insert = db.query<never, EventRow>(
      'INSERT INTO events (id, resident, at, kind, x, y, z, map, data, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    db.transaction(() => {
      for (const row of writing.rows) insert.run(...row);
    })();
  } else if (writing.type === 'checkpoint')
    db.query('INSERT OR REPLACE INTO checkpoints (resident, compatibility, through, state) VALUES (?, ?, ?, ?)').run(
      writing.resident,
      writing.compatibility,
      writing.through,
      writing.state
    );
  else {
    const { wake } = writing;
    db.query(
      'INSERT INTO wakes (resident, at, through, after, trade, supporting, state) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      wake.resident,
      wake.at,
      wake.through,
      wake.after,
      JSON.stringify(wake.trade),
      JSON.stringify(wake.supporting),
      wake.state ?? null
    );
    // A mind's state at a waking is megabytes: only its latest few are kept to re-live from.
    db.query(
      'UPDATE wakes SET state = NULL WHERE resident = ? AND state IS NOT NULL AND id NOT IN (SELECT id FROM wakes WHERE resident = ? ORDER BY id DESC LIMIT ?)'
    ).run(wake.resident, wake.resident, KEPT_WAKES);
  }
}

// A slice of what ages out, within `budgetMs`: true once nothing is left, or the slice ran short of
// its budget. A record a waking re-lives stays until its resident's checkpoint has taken it in.
export function forgetAged(db: Database, now: number, budgetMs: number, batch: number) {
  const start = performance.now();
  const step = db.query<never, [string, number, number, number]>(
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
  const aged = db.query<never, [string, number, number, number]>(
    `DELETE FROM events WHERE id IN (SELECT id FROM events INDEXED BY events_resident_at WHERE resident = ? AND at < ?
    AND kind NOT IN ('born', 'trade') AND id <= ? LIMIT ?)`
  );
  const checkpoints = db.query<{ resident: string; through: number }, []>('SELECT resident, through FROM checkpoints');
  for (const { resident, through } of checkpoints.all())
    while (performance.now() - start < budgetMs) {
      const { changes } = aged.run(resident, now - AGED, through, batch);
      deleted += changes;
      if (changes < batch) break;
    }
  return !deleted || performance.now() - start < budgetMs;
}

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
