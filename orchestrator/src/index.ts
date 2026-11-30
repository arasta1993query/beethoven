import { createApp } from './app.js';
import { config } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { pool } from './db/pool.js';
import { logger } from './services/logger.js';
import { OrchestratorEngine } from './workflows/orchestratorEngine.js';

async function main() {
  const applied = await runMigrations();
  if (applied.length > 0) {
    logger.info({ applied }, 'Applied database migrations');
  }

  const engine = new OrchestratorEngine();
  const { server } = createApp(engine);

  await engine.start();

  server.listen(config.port, config.host, () => {
    logger.info(
      { host: config.host, port: config.port },
      'Beethoven Orchestrator API & Agent Runner listening',
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down Beethoven Orchestrator');
    engine.stop();
    server.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});
