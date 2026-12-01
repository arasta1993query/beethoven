import { config } from '../config/env.js';
import { query } from '../db/pool.js';
import { eventBus, logger } from '../services/logger.js';
import {
  isTelegramNotificationsEnabled,
  telegramBotService,
} from '../services/telegramBotService.js';

const APPROVAL_GATE_EVENT_TYPES = new Set([
  'plan_approval',
  'task_approval',
  'security_gate',
  'human_intervention',
  'merge_conflict',
]);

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

    // Optional Telegram delivery:
    // - Approval gates are delivered directly by TelegramBotService with interactive Approve/Reject buttons.
    // - General notifications are only sent when the user has toggled Telegram notifications ON.
    if (
      telegramBotService.isConfigured() &&
      !APPROVAL_GATE_EVENT_TYPES.has(input.eventType)
    ) {
      this.sendTelegramIfEnabled(
        notificationId,
        input.projectId ?? null,
        input.title,
        input.message,
        severity,
      ).catch((err) => {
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

  private async sendTelegramIfEnabled(
    notificationId: string | undefined,
    projectId: string | null,
    title: string,
    message: string,
    severity: NotificationSeverity,
  ): Promise<void> {
    const enabled = await isTelegramNotificationsEnabled();
    if (!enabled) return;

    const icon =
      severity === 'critical' || severity === 'error'
        ? '🚨'
        : severity === 'warning'
          ? '⚠️'
          : '🔔';
    const text = `${icon} [Beethoven | ${severity.toUpperCase()}]\n${title}\n\n${message}`;
    await telegramBotService.broadcastProjectNotification(projectId, text.slice(0, 3900));
    if (notificationId) {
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
