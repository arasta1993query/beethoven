import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { config } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { pool } from './db/pool.js';
import { logger } from './services/logger.js';
import { processRegistry } from './services/processRegistry.js';
import { telegramBotService } from './services/telegramBotService.js';
import { OrchestratorEngine } from './workflows/orchestratorEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PID_FILE = path.resolve(__dirname, '../../data/orchestrator.pid');

async function acquirePidLock(): Promise<void> {
  await fs.mkdir(path.dirname(PID_FILE), { recursive: true });
  try {
    const existing = (await fs.readFile(PID_FILE, 'utf8')).trim();
    const existingPid = Number.parseInt(existing, 10);
    if (Number.isFinite(existingPid) && existingPid !== process.pid) {
      try {
        process.kill(existingPid, 0);
        throw new Error(
          `Another Beethoven orchestrator instance is already running (PID ${existingPid}). Run ./scripts/stop.sh first.`,
        );
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') {
          throw err;
        }
        // Stale PID file from previous crash/reboot
      }
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }
  await fs.writeFile(PID_FILE, String(process.pid), 'utf8');
}

async function releasePidLock(): Promise<void> {
  await fs.unlink(PID_FILE).catch(() => {});
}

async function main() {
  await acquirePidLock();

  const applied = await runMigrations();
  if (applied.length > 0) {
    logger.info({ applied }, 'Applied database migrations');
  }

  const engine = new OrchestratorEngine();
  const { server } = createApp(engine);

  await engine.start();
  await telegramBotService.start(engine);

  server.listen(config.port, config.host, () => {
    logger.info(
      { host: config.host, port: config.port, url: `http://${config.host}:${config.port}` },
      'Beethoven Local Orchestrator & Dashboard listening',
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Gracefully shutting down Beethoven Orchestrator');
    telegramBotService.stop();
    engine.stop();
    // Terminate ONLY child processes spawned by this orchestrator (never unrelated CLI sessions)
    for (const active of processRegistry.listActive()) {
      processRegistry.cancelByExecution(active.executionId);
    }
    server.close();
    await pool.end();
    await releasePidLock();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch(async (err) => {
  logger.error({ err }, 'Fatal startup error');
  await releasePidLock();
  process.exit(1);
});
