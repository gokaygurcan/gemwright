import { Database } from 'bun:sqlite';
import { existsSync, renameSync, rmSync, statfsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { History } from './history';

// Before the residents start (start.sh): the aged records forgotten in one go, then the history
// file rewritten without the room they left, when that room is worth a rewrite. The rewrite is
// swapped in only once it checks out; anything short of that leaves the history as it was.
export function compact(
  path: string,
  { now = Date.now(), forgetMs = 240_000, worth = 0.25, margin = 2 * 1024 ** 3, log = console.log } = {}
) {
  const out = `${path}.compact`;
  // A rewrite cut short (start.sh gives it a few minutes) is left half-written: never kept.
  rmSync(out, { force: true });
  if (!existsSync(path)) return 'none';
  const history = new History(path);
  const start = performance.now();
  history.forget(now, forgetMs, 200_000);
  log(`Forgot aged history records in ${Math.round((performance.now() - start) / 1000)} s.`);
  history.close();

  const db = new Database(path);
  db.query('PRAGMA wal_checkpoint(TRUNCATE)').get();
  const { pages, free, size } = db
    .query<{ pages: number; free: number; size: number }, []>(
      'SELECT page_count AS pages, freelist_count AS free, page_size AS size FROM pragma_page_count, pragma_freelist_count, pragma_page_size'
    )
    .get() ?? { pages: 0, free: 0, size: 0 };
  const live = (pages - free) * size;
  if (!pages || free / pages < worth) {
    db.close();
    log(`History has ${Math.round((100 * free) / Math.max(1, pages))}% free room; no compaction needed.`);
    return 'skipped';
  }
  const disk = statfsSync(dirname(path));
  if (live + margin > disk.bavail * disk.bsize) {
    db.close();
    log(`Not enough disk to compact the history (${gib(live)} GiB to write); starting with it as it is.`);
    return 'no-room';
  }
  const events = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM events').get()?.n;
  log(`Compacting the history: ${gib(pages * size)} GiB to ${gib(live)} GiB...`);
  db.run(`VACUUM INTO '${out.replaceAll("'", "''")}'`);
  db.close();
  const fresh = new Database(out, { readonly: true });
  const check = Object.values(fresh.query('PRAGMA quick_check').get() ?? {})[0];
  const copied = fresh.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM events').get()?.n;
  fresh.close();
  if (check !== 'ok' || copied !== events) {
    rmSync(out, { force: true });
    log(`The compacted history failed its checks (${check}, ${copied} of ${events} events); kept the original.`);
    return 'failed';
  }
  for (const extra of ['-wal', '-shm']) rmSync(path + extra, { force: true });
  renameSync(out, path);
  log(`History compacted to ${gib(live)} GiB.`);
  return 'compacted';
}

const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

if (import.meta.main) compact(join(process.env.AI_DATA ?? '/app/data', 'history.sqlite'));
