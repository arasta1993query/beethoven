import { EventEmitter } from 'node:events';
import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: ['req.headers.authorization', '*.apiKey', '*.token', '*.password'],
    censor: '[REDACTED]',
  },
});

export interface LiveEvent {
  type:
    | 'task.state'
    | 'agent.output'
    | 'agent.started'
    | 'agent.finished'
    | 'notification'
    | 'approval.created'
    | 'approval.resolved'
    | 'project.updated';
  projectId?: string;
  taskId?: string;
  executionId?: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

class OrchestratorEventBus extends EventEmitter {
  emitEvent(event: Omit<LiveEvent, 'timestamp'>): void {
    const full: LiveEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    };
    this.emit('event', full);
  }
}

export const eventBus = new OrchestratorEventBus();
eventBus.setMaxListeners(100);
