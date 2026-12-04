import type { Database } from 'bun:sqlite';

import type { PlayerSession } from '@gemwright/network/session';

import { mindOf } from './mind-sizes';

// Running activity for population reports: every five minutes, the steps each session walked since
// the last look, one position, gold and bank sample per resident, and how the process itself is doing,
// in a single transaction. Nothing here talks to the shard.

// Event-loop lag since the last save (run-population.ts measures it), for the population metrics.
export const loopLag = { max: 0, stalls: 0 };

// What the recorder needs of a session, taken where the session lives (a worker thread, possibly).
export interface ActivityReading {
  session: string;
  steps: number;
  ready: boolean;
  map: number | null;
  position: { x: number; y: number } | null;
  gold: number | null;
  bank: number | null;
}
const keys = new WeakMap<PlayerSession, string>();
export function activityReading(session: PlayerSession): ActivityReading {
  const key = keys.get(session) ?? crypto.randomUUID();
  keys.set(session, key);
  const moves = session.movementCounts;
  const position = session.world.position;
  return {
    session: key,
    steps: moves.walking + moves.running,
    ready: session.phase === 'ready',
    map: session.world.map,
    position: position ? { x: position.x, y: position.y } : null,
    gold: session.world.status?.gold ?? null,
    bank: mindOf(session)?.bankGold ?? null
  };
}

const retentionMs = 30 * 24 * 3600_000;

export const activitySchema = `CREATE TABLE activity (
    resident_id TEXT PRIMARY KEY, totals_json TEXT NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE activity_samples (
    resident_id TEXT NOT NULL, at INTEGER NOT NULL, map INTEGER, x INTEGER, y INTEGER,
    phase TEXT, gold INTEGER, bank INTEGER
  );
  CREATE INDEX activity_samples_at ON activity_samples (at);`;

export class ActivityRecorder {
  // What each resident's session had counted at the last save, so only growth is added.
  private readonly saved = new Map<string, { session: string; steps: number }>();
  private readonly pending = new Map<string, number>();

  constructor(private readonly db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS population_metrics (
      at INTEGER NOT NULL, online INTEGER NOT NULL, rss_mb INTEGER NOT NULL, lag_max_ms INTEGER NOT NULL, stalls INTEGER NOT NULL
    )`);
  }

  // Takes a session's unsaved growth; called on every save and when a session is replaced or ends.
  collect(residentId: string, reading: ActivityReading) {
    const before = this.saved.get(residentId);
    const grown = reading.steps - (before?.session === reading.session ? before.steps : 0);
    if (grown > 0) this.pending.set(residentId, (this.pending.get(residentId) ?? 0) + grown);
    this.saved.set(residentId, { session: reading.session, steps: reading.steps });
  }

  // `lag`: the worst event-loop lag of every thread running residents since the last save.
  save(readings: ReadonlyMap<string, ActivityReading>, lag = loopLag, at = Date.now()) {
    for (const [id, reading] of readings) this.collect(id, reading);
    const read = this.db.query<{ totals_json: string }, [string]>(
      'SELECT totals_json FROM activity WHERE resident_id = ?'
    );
    const write = this.db.query(
      `INSERT INTO activity (resident_id, totals_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (resident_id) DO UPDATE SET totals_json = excluded.totals_json, updated_at = excluded.updated_at`
    );
    const sample = this.db.query(
      'INSERT INTO activity_samples (resident_id, at, map, x, y, phase, gold, bank) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    this.db.transaction(() => {
      for (const [id, steps] of this.pending) {
        const totals = JSON.parse(read.get(id)?.totals_json ?? '{}') as Record<string, number>;
        totals.steps = (totals.steps ?? 0) + steps;
        write.run(id, JSON.stringify(totals), at);
      }
      for (const [id, reading] of readings) {
        if (!reading.ready || !reading.position) continue;
        sample.run(id, at, reading.map, reading.position.x, reading.position.y, null, reading.gold, reading.bank);
      }
      // How the process itself is doing, once a save: residents online, memory, worst event-loop lag.
      const online = [...readings.values()].filter((reading) => reading.ready).length;
      this.db
        .query('INSERT INTO population_metrics (at, online, rss_mb, lag_max_ms, stalls) VALUES (?, ?, ?, ?, ?)')
        .run(at, online, Math.round(process.memoryUsage().rss / 1_048_576), Math.round(lag.max), lag.stalls);
      this.db.query('DELETE FROM activity_samples WHERE at < ?').run(at - retentionMs);
      this.db.query('DELETE FROM population_metrics WHERE at < ?').run(at - retentionMs);
    })();
    this.pending.clear();
    loopLag.max = 0;
    loopLag.stalls = 0;
  }
}
