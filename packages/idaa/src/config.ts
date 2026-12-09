import { resolve } from 'node:path';

import { type ConnectionConfig, validateConnection } from '@gemwright/network';

import type { ProviderKind, ProviderSelection } from './ai/registry';

export interface IdaaConfig {
  shard: ConnectionConfig;
  ai: ProviderSelection;
  dbPath: string;
  logRaw: boolean;
}

const VALID_PROVIDERS = new Set<ProviderKind>(['cloudflare', 'typesafe', 'ollama', 'openai', 'openrouter']);

function parseProvider(value: string | undefined): ProviderKind {
  const normalized = (value ?? 'cloudflare').trim().toLowerCase() as ProviderKind;
  if (!VALID_PROVIDERS.has(normalized)) {
    throw new Error(
      `Unsupported IDAA_PROVIDER "${value}". Expected one of: cloudflare, typesafe, ollama, openai, openrouter`
    );
  }
  return normalized;
}

function parseIntEnv(name: string, value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed)) throw new Error(`${name} must be an integer, got "${value}"`);
  return parsed;
}

function shardIdFromHost(host: string): string {
  const cleaned = host
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'local-shard';
}

function parseShardEndpoint(rawHost: string | undefined, rawPort: string | undefined): { host: string; port: number } {
  const input = (rawHost ?? '127.0.0.1').trim();
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input);
  let host = input;
  let embeddedPort: string | undefined;

  if (hasScheme) {
    const parsed = new URL(input);
    host = parsed.hostname;
    if (parsed.port) embeddedPort = parsed.port;
  } else {
    const colon = input.lastIndexOf(':');
    if (colon > 0 && /^\d+$/.test(input.slice(colon + 1))) {
      host = input.slice(0, colon);
      embeddedPort = input.slice(colon + 1);
    }
  }

  const port = parseIntEnv('SHARD_PORT', rawPort?.trim() || embeddedPort, 2593);
  return { host, port };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): IdaaConfig {
  const { host, port } = parseShardEndpoint(env.SHARD_HOST, env.SHARD_PORT);
  const clientVersion = (env.SHARD_CLIENT_VERSION ?? '7.0.45.1').trim();
  const timeoutMs = parseIntEnv('SHARD_TIMEOUT_MS', env.SHARD_TIMEOUT_MS, 15000);

  const shard = validateConnection({
    schemaVersion: 1,
    shardId: shardIdFromHost(host),
    emulator: 'servuo',
    profile: `classic-${clientVersion}`,
    host,
    port,
    serverIndex: 0,
    timeoutMs
  });

  const provider = parseProvider(env.IDAA_PROVIDER);
  const openaiApiKey = provider === 'openrouter' ? (env.OPENROUTER_API_KEY ?? env.OPENAI_API_KEY) : env.OPENAI_API_KEY;

  const ai: ProviderSelection = {
    provider,
    model: env.IDAA_MODEL?.trim() || undefined,
    cloudflareAccountId: env.CLOUDFLARE_ACCOUNT_ID?.trim(),
    cloudflareApiToken: env.CLOUDFLARE_API_TOKEN?.trim(),
    typesafeApiKey: env.TYPESAFE_API_KEY?.trim(),
    typesafeBaseUrl: env.TYPESAFE_BASE_URL?.trim() || undefined,
    ollamaBaseUrl: env.OLLAMA_HOST?.trim() || undefined,
    openaiApiKey: openaiApiKey?.trim(),
    openaiBaseUrl: env.OPENAI_BASE_URL?.trim() || undefined
  };

  const defaultDbPath = resolve(import.meta.dir, '../data/idaa.sqlite');
  const dbPath = env.IDAA_DB_PATH?.trim() || defaultDbPath;
  const logRaw = env.IDAA_LOG_RAW === '1' || env.IDAA_LOG_RAW?.toLowerCase() === 'true';

  return { shard, ai, dbPath, logRaw };
}
