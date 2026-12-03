import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createApiRouter, verifyAuthToken } from './routes/api.js';
import { eventBus, logger, type LiveEvent } from './services/logger.js';
import type { OrchestratorEngine } from './workflows/orchestratorEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(engine: OrchestratorEngine) {
  const app = express();

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors());
  app.use(express.json({ limit: '25mb' }));

  app.use('/api', createApiRouter(engine));

  // Serve locally built Dashboard SPA directly (no separate Nginx container needed)
  const dashboardDist = path.resolve(__dirname, '../../dashboard/dist');
  if (fs.existsSync(dashboardDist)) {
    app.use(express.static(dashboardDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(dashboardDist, 'index.html'));
    });
  }

  // Global error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, 'Unhandled API error');
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const token = url.searchParams.get('token') || undefined;
    if (!verifyAuthToken(token)) {
      ws.close(4001, 'Unauthorized');
      return;
    }

    const onEvent = (evt: LiveEvent) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(evt));
      }
    };

    // Replay recent live events so refreshing the browser preserves Live Activity history
    for (const past of eventBus.getRecentEvents()) {
      onEvent(past);
    }

    eventBus.on('event', onEvent);
    ws.on('close', () => {
      eventBus.off('event', onEvent);
    });
  });

  return { app, server, wss };
}
