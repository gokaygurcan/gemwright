import type { MessagePort } from 'node:worker_threads';

import type { ActivityReading } from './activity';
import type { CharacterTemplate } from './config';
import type { HistoryEvent } from './history';
import type { PopulationOptions, ResidentOutcome } from './run-population';
import type { Resident, SkillReading } from './store';
import type { TelemetryEvent } from './telemetry-schema';
import type { TerrainBuffers } from './terrain';

// How a worker thread prepares the land and logging the service prepared for itself (serve.ts).
export interface WorkerSetup {
  data: string;
  cities?: string[];
  debug: boolean;
  shardFile: string;
  stdout: boolean;
  profile: boolean;
}

// What a worker is handed of each resident it runs: the store's rows, read on the runtime's thread.
export interface ResidentSnapshot {
  resident: Resident;
  index: number;
  templates: [string, CharacterTemplate | null][];
  credentials: { username: string; password: string } | null;
  skills: { recordedAt: number; skills: Record<string, SkillReading> } | null;
  record: boolean;
}

export interface WorkerData {
  label: string;
  setup: WorkerSetup;
  options: Omit<PopulationOptions, 'threads'>;
  terrain?: TerrainBuffers;
  historyIds: BigInt64Array;
  historyPort: MessagePort;
  expiry: Float64Array;
  residents: ResidentSnapshot[];
}

export type Lag = { max: number; stalls: number };

export type ToWorker =
  | { type: 'stop' }
  | { type: 'admitted'; id: number }
  | { type: 'admit-failed'; id: number; error: string }
  | { type: 'flushed'; id: number; error?: string }
  | { type: 'route'; event: HistoryEvent; scope: string }
  | { type: 'readings'; id: number };

export type FromWorker =
  | { type: 'event'; event: TelemetryEvent }
  | { type: 'bind'; args: [string, number, Resident['binding']] }
  | { type: 'storeCredentials'; args: [string, { username: string; password: string }] }
  | { type: 'saveSkillSnapshot'; args: [string, Record<string, SkillReading>, number] }
  | { type: 'flush'; id: number }
  | { type: 'admit'; id: number }
  | { type: 'release'; id: number }
  | { type: 'route'; event: HistoryEvent; scope: string }
  | { type: 'readings'; id: number; readings: [string, ActivityReading][]; lag: Lag }
  | { type: 'collect'; residentId: string; reading: ActivityReading }
  | { type: 'done'; outcomes: ResidentOutcome[]; lag: Lag };

export const templateKey = (id: string, version: number) => `${id}@${version}`;
