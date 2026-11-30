import { config } from '../config/env.js';
import { query } from '../db/pool.js';
import { eventBus, logger } from '../services/logger.js';

export type NotificationSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface NotificationInput {
  projectId?: string | null;
  taskId?: string | null;
  eventType: string;
  severity?: NotificationSeverity;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
}

export class NotificationService {
  async notify(input: NotificationInput): Promise<void> {
    const severity = input.severity ?? 'info';
    const res = await query<{ id: string; created_at: string }>(
      `INSERT INTO notifications (project_id, task_id, event_type, severity, title, message, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id, created_at`,
      [
        input.projectId ?? null,
        input.taskId ?? null,
        input.eventType,
        severity,
        input.title,
        input.message,
        JSON.stringify(input.metadata ?? {}),
      ],
    );
    const notificationId = res.rows[0]?.id;

    eventBus.emitEvent({
      type: 'notification',
      projectId: input.projectId ?? undefined,
      taskId: input.taskId ?? undefined,
      payload: {
        id: notificationId,
        eventType: input.eventType,
        severity,
        title: input.title,
        message: input.message,
        metadata: input.metadata ?? {},
      },
    });

    // Optional Telegram delivery (strictly disabled until explicitly configured)
    if (config.telegramEnabled && config.telegramBotToken && config.telegramChatId) {
      this.sendTelegram(notificationId, input.title, input.message, severity).catch((err) => {
        logger.warn({ err }, 'Telegram notification delivery failed');
      });
    }

    // Optional n8n webhook relay
    if (config.n8nEnabled && config.n8nWebhookBaseUrl) {
      this.dispatchN8nWebhook(input).catch((err) => {
        logger.debug({ err }, 'n8n webhook dispatch skipped/failed');
      });
    }
  }

  private async sendTelegram(
    notificationId: string | undefined,
    title: string,
    message: string,
    severity: NotificationSeverity,
  ): Promise<void> {
    const text = `[Beethoven | ${severity.toUpperCase()}]\n${title}\n\n${message}`;
    const url = `https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.telegramChatId,
        text: text.slice(0, 4000),
      }),
    });
    if (res.ok && notificationId) {
      await query('UPDATE notifications SET telegram_sent_at = NOW() WHERE id = $1', [
        notificationId,
      ]);
    }
  }

  private async dispatchN8nWebhook(input: NotificationInput): Promise<void> {
    const url = `${config.n8nWebhookBaseUrl.replace(/\/$/, '')}/webhook/beethoven-events`;
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...input,
        timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(5_000),
    });
  }
}

export const notificationService = new NotificationService();
