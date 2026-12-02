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
    | 'project.updated'
    | 'verification.command'
    | 'verification.summary'
    | 'provider.install.output';
  projectId?: string;
  taskId?: string;
  executionId?: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

class OrchestratorEventBus extends EventEmitter {
  private readonly history: LiveEvent[] = [];
  private readonly maxHistory = 400;

  emitEvent(event: Omit<LiveEvent, 'timestamp'>): void {
    const full: LiveEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    };
    this.history.push(full);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    this.emit('event', full);
  }

  getRecentEvents(): LiveEvent[] {
    return [...this.history];
  }
}

export const eventBus = new OrchestratorEventBus();
eventBus.setMaxListeners(100);
