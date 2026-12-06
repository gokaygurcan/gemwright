import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { choiceDoc } from '../src/choice';
import type { Lived } from '../src/lived';

// What it wanted, the corridor it kept to, the way it took and the detour it was on beside each
// choice (v3.md): the latest of each it wrote down before that choice, none after.
test('a choice shows the motivation, corridor, way and excursion it was under', () => {
  const root = mkdtempSync(join(tmpdir(), 'choice-'));
  try {
    const file = join(root, 'history.sqlite');
    const db = new Database(file);
    db.exec(
      'CREATE TABLE events (id INTEGER PRIMARY KEY, resident TEXT, at INTEGER, kind TEXT, x INTEGER, y INTEGER, via TEXT, data TEXT)'
    );
    const add = (kind: string, data: object, at = 1000) =>
      Number(
        db
          .query('INSERT INTO events (resident, at, kind, data) VALUES (?, ?, ?, ?)')
          .run('r1', at, kind, JSON.stringify(data)).lastInsertRowid
      );
    add('motivation', { motivation: { want: 'stronger', skill: 'Mining' } });
    add('corridor', { id: 'mine 10,10', band: 12 });
    add('way', { to: { x: 10, y: 10 }, by: 'gate' });
    add('excursion', { key: 'loot', links: 1 });
    const id = add('considered', { doing: 'mine', id: 'mine 10,10', ms: 5 }, 2000);
    add('motivation', { motivation: { want: 'richer' } }, 3000);
    db.close();
    const lived = { file, residents: new Map() } as unknown as Lived;
    const text = JSON.stringify(choiceDoc(lived, undefined, id)?.blocks[0]);
    expect(text).toContain('Motivation');
    expect(text).toContain('stronger');
    expect(text).not.toContain('richer');
    expect(text).toContain('mine 10,10');
    expect(text).toContain('\\"by\\":\\"gate\\"');
    expect(text).toContain('loot');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
