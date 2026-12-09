import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import type { WorldObservationSnapshot } from './observe';

export interface AccountRecord {
  id: number;
  shardKey: string;
  username: string;
  password: string;
  status: 'active' | 'rejected' | 'disabled';
  createdAt: string;
  lastLoginAt: string | null;
  lastError: string | null;
}

export interface ExperienceRecord {
  id: number;
  accountId: number | null;
  shardKey: string;
  phase: string;
  intent: string;
  provider: string;
  model: string;
  state: unknown;
  decision: unknown;
  outcome: string;
  createdAt: string;
}

export interface CharacterRecord {
  id: number;
  accountId: number;
  shardKey: string;
  slot: number;
  name: string;
  serial: number | null;
  city: string | null;
  templateId: string | null;
  subTemplateId: string | null;
  createdAt: string;
  lastEnteredAt: string | null;
}

export interface UpsertCharacter {
  accountId: number;
  shardKey: string;
  slot: number;
  name: string;
  serial?: number | null;
  city?: string | null;
  templateId?: string | null;
  subTemplateId?: string | null;
}

export type ObservationCategory =
  | 'self'
  | 'status'
  | 'skill'
  | 'worn'
  | 'backpack'
  | 'mobile'
  | 'item'
  | 'other_entity'
  | 'journal'
  | 'gump';

export type BeliefKind =
  | 'mobile_seen'
  | 'ground_item_seen'
  | 'threat_seen'
  | 'guarded_zone'
  | 'young_status'
  | 'blocked_step'
  | 'npc_location'
  | 'item_behavior'
  | 'action_lesson'
  | 'explored_cell'
  | 'hunting_ground_empty'
  | 'hunting_ground_history'
  | 'bank_balance'
  | 'creature_avoid'
  | 'town_trip'
  | 'hunting_income'
  | 'item_history'
  | 'loot_choice'
  | 'own_corpse'
  | 'deaths'
  | 'insurance_declined'
  | 'trained_with';

export interface BeliefRecord {
  id: number;
  characterId: number;
  shardKey: string;
  kind: BeliefKind;
  key: string;
  value: unknown;
  confidence: number;
  evidenceCount: number;
  updatedAt: string;
  expiresAt: string | null;
}

export interface UpsertBelief {
  characterId: number;
  shardKey: string;
  kind: BeliefKind;
  key: string;
  value: unknown;
  confidence?: number;
  ttlMs?: number | null;
  nowMs?: number;
}

export interface ObservationRecord {
  id: number;
  sessionId: number;
  accountId: number;
  characterId: number | null;
  characterSerial: number | null;
  shardKey: string;
  category: ObservationCategory;
  entitySerial: number | null;
  entitySerialHex: string | null;
  name: string | null;
  x: number | null;
  y: number | null;
  z: number | null;
  map: number | null;
  data: unknown;
  createdAt: string;
}

export interface NewExperience {
  accountId?: number | null;
  shardKey: string;
  phase: string;
  intent: string;
  provider: string;
  model: string;
  state: unknown;
  decision: unknown;
  outcome: string;
}

interface AccountRow {
  id: number;
  shard_key: string;
  username: string;
  password: string;
  status: 'active' | 'rejected' | 'disabled';
  created_at: string;
  last_login_at: string | null;
  last_error: string | null;
}

interface ExperienceRow {
  id: number;
  account_id: number | null;
  shard_key: string;
  phase: string;
  intent: string;
  provider: string;
  model: string;
  state_json: string;
  decision_json: string;
  outcome: string;
  created_at: string;
}

interface CharacterRow {
  id: number;
  account_id: number;
  shard_key: string;
  slot: number;
  name: string;
  serial: number | null;
  city: string | null;
  template_id: string | null;
  sub_template_id: string | null;
  created_at: string;
  last_entered_at: string | null;
}

interface ObservationRow {
  id: number;
  session_id: number;
  account_id: number;
  character_id: number | null;
  character_serial: number | null;
  shard_key: string;
  category: ObservationCategory;
  entity_serial: number | null;
  entity_serial_hex: string | null;
  name: string | null;
  x: number | null;
  y: number | null;
  z: number | null;
  map: number | null;
  data_json: string;
  created_at: string;
}

interface BeliefRow {
  id: number;
  character_id: number;
  shard_key: string;
  kind: BeliefKind;
  key: string;
  value_json: string;
  confidence: number;
  evidence_count: number;
  updated_at: string;
  expires_at: string | null;
}

function mapAccount(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    shardKey: row.shard_key,
    username: row.username,
    password: row.password,
    status: row.status,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    lastError: row.last_error
  };
}

function mapExperience(row: ExperienceRow): ExperienceRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    shardKey: row.shard_key,
    phase: row.phase,
    intent: row.intent,
    provider: row.provider,
    model: row.model,
    state: JSON.parse(row.state_json),
    decision: JSON.parse(row.decision_json),
    outcome: row.outcome,
    createdAt: row.created_at
  };
}

function mapCharacter(row: CharacterRow): CharacterRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    shardKey: row.shard_key,
    slot: row.slot,
    name: row.name,
    serial: row.serial,
    city: row.city,
    templateId: row.template_id,
    subTemplateId: row.sub_template_id,
    createdAt: row.created_at,
    lastEnteredAt: row.last_entered_at
  };
}

function mapObservation(row: ObservationRow): ObservationRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    accountId: row.account_id,
    characterId: row.character_id,
    characterSerial: row.character_serial,
    shardKey: row.shard_key,
    category: row.category,
    entitySerial: row.entity_serial,
    entitySerialHex: row.entity_serial_hex,
    name: row.name,
    x: row.x,
    y: row.y,
    z: row.z,
    map: row.map,
    data: JSON.parse(row.data_json),
    createdAt: row.created_at
  };
}

function mapBelief(row: BeliefRow): BeliefRecord {
  return {
    id: row.id,
    characterId: row.character_id,
    shardKey: row.shard_key,
    kind: row.kind,
    key: row.key,
    value: JSON.parse(row.value_json),
    confidence: row.confidence,
    evidenceCount: row.evidence_count,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at
  };
}

function generateCredentials(): { username: string; password: string } {
  const suffix = randomBytes(4).toString('hex');
  const password = randomBytes(10).toString('hex');
  return {
    username: `idaa_${suffix}`,
    password
  };
}

export class IdaaStore {
  private readonly db: Database;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.run('PRAGMA journal_mode = WAL;');
    this.db.run('PRAGMA busy_timeout = 5000;');
    this.db.run('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shard_key TEXT NOT NULL,
        username TEXT NOT NULL,
        password TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        last_login_at TEXT,
        last_error TEXT,
        UNIQUE(shard_key, username)
      );
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS experiences (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER REFERENCES accounts(id),
        shard_key TEXT NOT NULL,
        phase TEXT NOT NULL,
        intent TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        state_json TEXT NOT NULL,
        decision_json TEXT NOT NULL,
        outcome TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS characters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL REFERENCES accounts(id),
        shard_key TEXT NOT NULL,
        slot INTEGER NOT NULL,
        name TEXT NOT NULL,
        serial INTEGER,
        city TEXT,
        template_id TEXT,
        sub_template_id TEXT,
        created_at TEXT NOT NULL,
        last_entered_at TEXT,
        UNIQUE(account_id, slot)
      );
    `);

    const characterCols = this.db.query<{ name: string }, []>(`PRAGMA table_info(characters)`).all();
    if (!characterCols.some((c) => c.name === 'sub_template_id')) {
      this.db.run(`ALTER TABLE characters ADD COLUMN sub_template_id TEXT;`);
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS observation_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL REFERENCES accounts(id),
        character_id INTEGER REFERENCES characters(id),
        character_serial INTEGER,
        shard_key TEXT NOT NULL,
        observed_ms INTEGER NOT NULL,
        packets_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `);

    const sessionCols = this.db.query<{ name: string }, []>(`PRAGMA table_info(observation_sessions)`).all();
    if (!sessionCols.some((c) => c.name === 'packets_json')) {
      this.db.run(`ALTER TABLE observation_sessions ADD COLUMN packets_json TEXT NOT NULL DEFAULT '{}';`);
    }

    const obsCols = this.db.query<{ name: string }, []>(`PRAGMA table_info(observations)`).all();
    if (obsCols.length > 0 && !obsCols.some((c) => c.name === 'session_id')) {
      this.db.run(`DROP TABLE observations;`);
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL REFERENCES observation_sessions(id),
        account_id INTEGER NOT NULL REFERENCES accounts(id),
        character_id INTEGER REFERENCES characters(id),
        character_serial INTEGER,
        shard_key TEXT NOT NULL,
        category TEXT NOT NULL,
        entity_serial INTEGER,
        entity_serial_hex TEXT,
        name TEXT,
        x INTEGER,
        y INTEGER,
        z INTEGER,
        map INTEGER,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS beliefs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        character_id INTEGER NOT NULL REFERENCES characters(id),
        shard_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.7,
        evidence_count INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        expires_at TEXT,
        UNIQUE(character_id, kind, key)
      );
    `);
  }

  getActiveAccount(shardKey: string): AccountRecord | null {
    const row = this.db
      .query<AccountRow, [string]>(
        `SELECT * FROM accounts WHERE shard_key = ? AND status = 'active' ORDER BY id DESC LIMIT 1`
      )
      .get(shardKey);
    return row ? mapAccount(row) : null;
  }

  getOrCreateAccount(shardKey: string): { account: AccountRecord; created: boolean } {
    const existing = this.getActiveAccount(shardKey);
    if (existing) return { account: existing, created: false };
    return { account: this.insertAccount(shardKey), created: true };
  }

  createReplacementAccount(shardKey: string, previousAccountId: number, reason: string): AccountRecord {
    this.db
      .query(`UPDATE accounts SET status = 'rejected', last_error = ? WHERE id = ?`)
      .run(reason, previousAccountId);
    return this.insertAccount(shardKey);
  }

  private insertAccount(shardKey: string): AccountRecord {
    const now = new Date().toISOString();
    const { username, password } = generateCredentials();
    const result = this.db
      .query(
        `INSERT INTO accounts (shard_key, username, password, status, created_at)
         VALUES (?, ?, ?, 'active', ?)`
      )
      .run(shardKey, username, password, now);
    const id = Number(result.lastInsertRowid);
    const row = this.db.query<AccountRow, [number]>(`SELECT * FROM accounts WHERE id = ?`).get(id);
    if (!row) throw new Error('Failed to load newly created account record');
    return mapAccount(row);
  }

  markLoginSucceeded(accountId: number): void {
    this.db
      .query(`UPDATE accounts SET last_login_at = ?, last_error = NULL WHERE id = ?`)
      .run(new Date().toISOString(), accountId);
  }

  markLoginFailed(accountId: number, reason: string): void {
    this.db.query(`UPDATE accounts SET last_error = ? WHERE id = ?`).run(reason, accountId);
  }

  listAccounts(shardKey: string): AccountRecord[] {
    const rows = this.db
      .query<AccountRow, [string]>(`SELECT * FROM accounts WHERE shard_key = ? ORDER BY id ASC`)
      .all(shardKey);
    return rows.map(mapAccount);
  }

  recordExperience(entry: NewExperience): ExperienceRecord {
    const now = new Date().toISOString();
    const result = this.db
      .query(
        `INSERT INTO experiences (account_id, shard_key, phase, intent, provider, model, state_json, decision_json, outcome, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.accountId ?? null,
        entry.shardKey,
        entry.phase,
        entry.intent,
        entry.provider,
        entry.model,
        JSON.stringify(entry.state),
        JSON.stringify(entry.decision),
        entry.outcome,
        now
      );
    const id = Number(result.lastInsertRowid);
    const row = this.db.query<ExperienceRow, [number]>(`SELECT * FROM experiences WHERE id = ?`).get(id);
    if (!row) throw new Error('Failed to load recorded experience');
    return mapExperience(row);
  }

  recentExperiences(shardKey: string, limit = 5): ExperienceRecord[] {
    const rows = this.db
      .query<ExperienceRow, [string, number]>(`SELECT * FROM experiences WHERE shard_key = ? ORDER BY id DESC LIMIT ?`)
      .all(shardKey, limit);
    return rows.map(mapExperience);
  }

  upsertCharacter(input: UpsertCharacter): CharacterRecord {
    const now = new Date().toISOString();
    this.db
      .query(
        `INSERT INTO characters (account_id, shard_key, slot, name, serial, city, template_id, sub_template_id, created_at, last_entered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, slot) DO UPDATE SET
           name = excluded.name,
           serial = COALESCE(excluded.serial, characters.serial),
           city = COALESCE(excluded.city, characters.city),
           template_id = COALESCE(excluded.template_id, characters.template_id),
           sub_template_id = COALESCE(excluded.sub_template_id, characters.sub_template_id),
           last_entered_at = excluded.last_entered_at`
      )
      .run(
        input.accountId,
        input.shardKey,
        input.slot,
        input.name,
        input.serial ?? null,
        input.city ?? null,
        input.templateId ?? null,
        input.subTemplateId ?? null,
        now,
        now
      );

    const row = this.db
      .query<CharacterRow, [number, number]>(`SELECT * FROM characters WHERE account_id = ? AND slot = ?`)
      .get(input.accountId, input.slot);
    if (!row) throw new Error('Failed to load upserted character record');
    return mapCharacter(row);
  }

  listCharacters(accountId: number): CharacterRecord[] {
    const rows = this.db
      .query<CharacterRow, [number]>(`SELECT * FROM characters WHERE account_id = ? ORDER BY slot ASC`)
      .all(accountId);
    return rows.map(mapCharacter);
  }

  recordObservationSnapshot(input: {
    accountId: number;
    characterId?: number | null;
    characterSerial?: number | null;
    shardKey: string;
    snapshot: WorldObservationSnapshot;
  }): { sessionId: number; rowCount: number } {
    const now = input.snapshot.capturedAt;
    const { snapshot } = input;
    const selfMap = snapshot.self.map;

    const insertSession = this.db.query(
      `INSERT INTO observation_sessions (account_id, character_id, character_serial, shard_key, observed_ms, packets_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insertRow = this.db.query(
      `INSERT INTO observations (session_id, account_id, character_id, character_serial, shard_key, category, entity_serial, entity_serial_hex, name, x, y, z, map, data_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const run = this.db.transaction(() => {
      const sessionRes = insertSession.run(
        input.accountId,
        input.characterId ?? null,
        input.characterSerial ?? null,
        input.shardKey,
        snapshot.observedMs,
        JSON.stringify(snapshot.packetsReceived),
        now
      );
      const sessionId = Number(sessionRes.lastInsertRowid);
      let rowCount = 0;

      const add = (
        category: ObservationCategory,
        fields: {
          entitySerial?: number | null;
          entitySerialHex?: string | null;
          name?: string | null;
          x?: number | null;
          y?: number | null;
          z?: number | null;
          map?: number | null;
          data: unknown;
        }
      ) => {
        insertRow.run(
          sessionId,
          input.accountId,
          input.characterId ?? null,
          input.characterSerial ?? null,
          input.shardKey,
          category,
          fields.entitySerial ?? null,
          fields.entitySerialHex ?? null,
          fields.name ?? null,
          fields.x ?? null,
          fields.y ?? null,
          fields.z ?? null,
          fields.map ?? selfMap,
          JSON.stringify(fields.data),
          now
        );
        rowCount++;
      };

      add('self', {
        entitySerial: snapshot.self.serial,
        entitySerialHex: snapshot.self.serialHex,
        name: snapshot.self.name,
        x: snapshot.self.position?.x ?? null,
        y: snapshot.self.position?.y ?? null,
        z: snapshot.self.position?.z ?? null,
        map: snapshot.self.map,
        data: {
          serial: snapshot.self.serial,
          serialHex: snapshot.self.serialHex,
          name: snapshot.self.name,
          map: snapshot.self.map,
          position: snapshot.self.position,
          warMode: snapshot.self.warMode,
          poisonLevel: snapshot.self.poisonLevel,
          combatant: snapshot.self.combatant
        }
      });

      if (snapshot.self.status) {
        add('status', {
          entitySerial: snapshot.self.serial,
          entitySerialHex: snapshot.self.serialHex,
          name: snapshot.self.name,
          data: snapshot.self.status
        });
      }

      for (const skill of snapshot.self.skills) {
        add('skill', {
          name: `skill_${skill.id}`,
          data: skill
        });
      }

      for (const worn of snapshot.worn) {
        add('worn', {
          entitySerial: worn.serial,
          entitySerialHex: worn.serialHex,
          name: worn.name ?? null,
          data: worn
        });
      }

      for (const item of snapshot.backpack.items) {
        add('backpack', {
          entitySerial: item.serial,
          entitySerialHex: item.serialHex,
          name: item.name ?? null,
          data: item
        });
      }

      for (const mobile of snapshot.nearbyMobiles) {
        add('mobile', {
          entitySerial: mobile.serial,
          entitySerialHex: mobile.serialHex,
          name: mobile.name ?? null,
          x: mobile.position?.x ?? null,
          y: mobile.position?.y ?? null,
          z: mobile.position?.z ?? null,
          map: mobile.facet ?? selfMap,
          data: mobile
        });
      }

      for (const item of snapshot.nearbyItems) {
        add('item', {
          entitySerial: item.serial,
          entitySerialHex: item.serialHex,
          name: item.name ?? null,
          x: item.position?.x ?? null,
          y: item.position?.y ?? null,
          z: item.position?.z ?? null,
          map: item.facet ?? selfMap,
          data: item
        });
      }

      for (const entity of snapshot.otherEntities) {
        add('other_entity', {
          entitySerial: entity.serial,
          entitySerialHex: entity.serialHex,
          name: entity.name ?? null,
          x: entity.position?.x ?? null,
          y: entity.position?.y ?? null,
          z: entity.position?.z ?? null,
          map: entity.facet ?? selfMap,
          data: entity
        });
      }

      for (const entry of snapshot.journal) {
        add('journal', {
          entitySerial: entry.serial,
          name: entry.name || null,
          data: entry
        });
      }

      for (const gump of snapshot.gumps) {
        add('gump', {
          entitySerial: gump.serial,
          entitySerialHex: gump.serialHex,
          name: gump.key,
          data: gump
        });
      }

      return { sessionId, rowCount };
    });

    return run();
  }

  listObservations(sessionId: number): ObservationRecord[] {
    const rows = this.db
      .query<ObservationRow, [number]>(`SELECT * FROM observations WHERE session_id = ? ORDER BY id ASC`)
      .all(sessionId);
    return rows.map(mapObservation);
  }

  upsertBelief(input: UpsertBelief): BeliefRecord {
    const nowMs = input.nowMs ?? Date.now();
    const updatedAt = new Date(nowMs).toISOString();
    const expiresAt = input.ttlMs != null ? new Date(nowMs + input.ttlMs).toISOString() : null;
    const confidence = Math.max(0, Math.min(1, input.confidence ?? 0.7));

    this.db
      .query(
        `INSERT INTO beliefs (character_id, shard_key, kind, key, value_json, confidence, evidence_count, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(character_id, kind, key) DO UPDATE SET
           value_json = excluded.value_json,
           confidence = MIN(1.0, (beliefs.confidence * beliefs.evidence_count + excluded.confidence) / (beliefs.evidence_count + 1)),
           evidence_count = beliefs.evidence_count + 1,
           updated_at = excluded.updated_at,
           expires_at = excluded.expires_at`
      )
      .run(
        input.characterId,
        input.shardKey,
        input.kind,
        input.key,
        JSON.stringify(input.value),
        confidence,
        updatedAt,
        expiresAt
      );

    const row = this.db
      .query<BeliefRow, [number, string, string]>(
        `SELECT * FROM beliefs WHERE character_id = ? AND kind = ? AND key = ?`
      )
      .get(input.characterId, input.kind, input.key);
    if (!row) throw new Error('Failed to load upserted belief');
    return mapBelief(row);
  }

  activeBeliefs(
    characterId: number,
    options: { kinds?: BeliefKind[]; nowMs?: number; limit?: number } = {}
  ): BeliefRecord[] {
    const nowIso = new Date(options.nowMs ?? Date.now()).toISOString();
    const limit = options.limit ?? 64;
    if (options.kinds && options.kinds.length > 0) {
      const placeholders = options.kinds.map(() => '?').join(', ');
      const rows = this.db
        .query<BeliefRow, (string | number)[]>(
          `SELECT * FROM beliefs
           WHERE character_id = ? AND kind IN (${placeholders}) AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(characterId, ...options.kinds, nowIso, limit);
      return rows.map(mapBelief);
    }
    const rows = this.db
      .query<BeliefRow, [number, string, number]>(
        `SELECT * FROM beliefs
         WHERE character_id = ? AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY updated_at DESC LIMIT ?`
      )
      .all(characterId, nowIso, limit);
    return rows.map(mapBelief);
  }

  pruneExpiredBeliefs(characterId: number, nowMs = Date.now()): number {
    const nowIso = new Date(nowMs).toISOString();
    const res = this.db
      .query(`DELETE FROM beliefs WHERE character_id = ? AND expires_at IS NOT NULL AND expires_at <= ?`)
      .run(characterId, nowIso);
    return res.changes;
  }

  close(): void {
    this.db.close();
  }
}
