import { runAgentWithReconnect } from './agent';
import { createDecisionProvider, observeDecisionProvider } from './ai/registry';
import { loadConfig } from './config';
import { IdaaLogger } from './logger';
import { IdaaStore } from './store';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = new IdaaLogger({ raw: config.logRaw });

  logger.agent('Starting @gemwright/idaa', [
    `shard: ${config.shard.host}:${config.shard.port} (${config.shard.profile})`,
    `ai: ${config.ai.provider}${config.ai.model ? `/${config.ai.model}` : ''}`,
    `db: ${config.dbPath}`,
    `raw logging: ${config.logRaw ? 'on' : 'off'}`
  ]);

  const baseProvider = createDecisionProvider(config.ai);
  const provider = observeDecisionProvider(baseProvider, {
    onRequest: (name, model, request) => logger.aiRequest(name, model, request),
    onResponse: (result) => logger.aiResponse(result),
    onError: (name, model, error) => logger.error(`AI call failed (${name}/${model}): ${error.message}`)
  });

  const controller = new AbortController();
  const handleSignal = (sig: NodeJS.Signals) => {
    if (controller.signal.aborted) return;
    logger.agent(`Received ${sig}; saving observations and disconnecting...`);
    controller.abort();
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  const store = new IdaaStore(config.dbPath);
  try {
    const outcome = await runAgentWithReconnect({
      shard: config.shard,
      provider,
      store,
      logger,
      signal: controller.signal
    });
    logger.agent(`Finished with status: ${outcome.status}`);
    if (outcome.status !== 'entered_world') process.exitCode = 1;
  } finally {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    store.close();
  }
}

main().catch((error) => {
  const logger = new IdaaLogger();
  logger.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
