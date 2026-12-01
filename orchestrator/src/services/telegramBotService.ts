import { config } from '../config/env.js';
import { query } from '../db/pool.js';
import type { OrchestratorEngine } from '../workflows/orchestratorEngine.js';
import { type AgentQuotaStatus, getAgentQuotaSummary } from './agentQuotaService.js';
import { councilService } from './councilService.js';
import { eventBus, type LiveEvent, logger } from './logger.js';
import { processRegistry } from './processRegistry.js';

interface TelegramInlineButton {
  text: string;
  callback_data: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    text?: string;
    from?: { id: number; username?: string; first_name?: string };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: {
      message_id: number;
      chat: { id: number };
      text?: string;
    };
  };
}

type PendingInputMode =
  | { kind: 'refine_topic'; projectId: string }
  | { kind: 'council_followup'; councilId: string };

const SETTING_NOTIFY_ENABLED = 'telegram_notifications_enabled';
const SETTING_LAST_UPDATE_ID = 'telegram_last_update_id';
const SETTING_ACTIVE_PROJECT = 'telegram_active_project_id';

const IN_FLIGHT_STATUSES = new Set([
  'IMPLEMENTING',
  'VERIFYING',
  'WAITING_FOR_REVIEW',
  'REVIEWING',
  'FIXING',
  'UPDATING_DOCUMENTATION',
  'COMMITTING',
  'PUSHING',
]);

function formatDurationMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${sec}s`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function progressBar(done: number, total: number, width = 10): string {
  if (total <= 0) return '░'.repeat(width);
  const filled = Math.max(0, Math.min(width, Math.round((done / total) * width)));
  return '▓'.repeat(filled) + '░'.repeat(width - filled);
}

function splitTelegramText(text: string, maxLen = 3900): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let idx = remaining.lastIndexOf('\n', maxLen);
    if (idx < maxLen * 0.5) idx = maxLen;
    chunks.push(remaining.slice(0, idx));
    remaining = remaining.slice(idx).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

async function getAppSetting(key: string): Promise<string | null> {
  try {
    const res = await query<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1`, [
      key,
    ]);
    return res.rows[0]?.value ?? null;
  } catch {
    return null;
  }
}

async function setAppSetting(key: string, value: string): Promise<void> {
  await query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = NOW()`,
    [key, value],
  );
}

export async function isTelegramNotificationsEnabled(): Promise<boolean> {
  const stored = await getAppSetting(SETTING_NOTIFY_ENABLED);
  if (stored === null) return config.telegramNotificationsDefault;
  return stored === 'true';
}

export async function setTelegramNotificationsEnabled(enabled: boolean): Promise<void> {
  await setAppSetting(SETTING_NOTIFY_ENABLED, enabled ? 'true' : 'false');
}

export class TelegramBotService {
  private engine: OrchestratorEngine | null = null;
  private running = false;
  private pollAbort: AbortController | null = null;
  private lastUpdateId = 0;
  private eventListener: ((evt: LiveEvent) => void) | null = null;
  private readonly pendingInputByChat = new Map<string, PendingInputMode>();
  private readonly pendingCouncilReports = new Map<string, string>(); // councilId -> chatId

  isConfigured(): boolean {
    return Boolean(
      config.telegramEnabled &&
        config.telegramBotToken &&
        config.telegramAllowedChatIds.length > 0,
    );
  }

  private getAllowedChats(): string[] {
    return config.telegramAllowedChatIds;
  }

  private isAllowedChat(chatId: string | number): boolean {
    return this.getAllowedChats().includes(String(chatId));
  }

  async start(engine: OrchestratorEngine): Promise<void> {
    this.engine = engine;
    if (!this.isConfigured()) {
      logger.info('Telegram bot disabled (set TELEGRAM_ENABLED=true, TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_CHAT_IDS to enable)');
      return;
    }
    if (this.running) return;
    this.running = true;

    const storedOffset = await getAppSetting(SETTING_LAST_UPDATE_ID);
    if (storedOffset) {
      const parsed = Number.parseInt(storedOffset, 10);
      if (Number.isFinite(parsed) && parsed > 0) this.lastUpdateId = parsed;
    }

    this.registerCommands().catch((err) => {
      logger.warn({ err }, 'Failed to register Telegram bot commands');
    });

    this.eventListener = (evt: LiveEvent) => {
      void this.onLiveEvent(evt).catch((err) => {
        logger.warn({ err, eventType: evt.type }, 'Telegram live event handler failed');
      });
    };
    eventBus.on('event', this.eventListener);

    logger.info(
      { allowedChats: this.getAllowedChats().length },
      'Telegram Long-Polling Bot started (no static IP required)',
    );
    void this.pollLoop();
  }

  stop(): void {
    this.running = false;
    this.pollAbort?.abort();
    this.pollAbort = null;
    if (this.eventListener) {
      eventBus.off('event', this.eventListener);
      this.eventListener = null;
    }
  }

  private async apiCall<T = any>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T | null> {
    if (!config.telegramBotToken) return null;
    const url = `https://api.telegram.org/bot${config.telegramBotToken}/${method}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: signal ?? AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Telegram ${method} failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    }
    const data = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!data.ok) {
      throw new Error(`Telegram ${method} error: ${data.description || 'unknown'}`);
    }
    return data.result ?? null;
  }

  private async registerCommands(): Promise<void> {
    await this.apiCall('setMyCommands', {
      commands: [
        { command: 'menu', description: 'منوی اصلی کنترل Beethoven' },
        { command: 'status', description: 'وضعیت مایلستون، تسک‌ها و سهمیه ایجنت‌ها' },
        { command: 'approvals', description: 'تاییدهای انسانی منتظر' },
        { command: 'pause', description: 'متوقف کردن پروژه فعال' },
        { command: 'resume', description: 'ادامه دادن پروژه فعال' },
        { command: 'refine', description: 'شروع ریفاین و تحقیق خودکار (شورا)' },
        { command: 'notify', description: 'روشن/خاموش کردن اعلان‌های عمومی' },
      ],
    });
  }

  async sendMessage(
    chatId: string | number,
    text: string,
    buttons?: TelegramInlineButton[][],
  ): Promise<void> {
    const chunks = splitTelegramText(text);
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      await this.apiCall('sendMessage', {
        chat_id: String(chatId),
        text: chunks[i],
        disable_web_page_preview: true,
        ...(isLast && buttons && buttons.length > 0
          ? { reply_markup: { inline_keyboard: buttons } }
          : {}),
      });
    }
  }

  async broadcastToAllowedChats(
    text: string,
    buttons?: TelegramInlineButton[][],
  ): Promise<void> {
    if (!this.isConfigured()) return;
    for (const chatId of this.getAllowedChats()) {
      await this.sendMessage(chatId, text, buttons).catch((err) => {
        logger.warn({ err, chatId }, 'Failed to send Telegram broadcast message');
      });
    }
  }

  private async pollLoop(): Promise<void> {
    let backoffMs = 2_000;
    while (this.running) {
      try {
        this.pollAbort = new AbortController();
        const updates = await this.apiCall<TelegramUpdate[]>(
          'getUpdates',
          {
            offset: this.lastUpdateId > 0 ? this.lastUpdateId + 1 : undefined,
            timeout: 25,
            allowed_updates: ['message', 'callback_query'],
          },
          this.pollAbort.signal,
        );
        backoffMs = 2_000;

        if (updates && updates.length > 0) {
          for (const upd of updates) {
            if (upd.update_id > this.lastUpdateId) {
              this.lastUpdateId = upd.update_id;
              await setAppSetting(SETTING_LAST_UPDATE_ID, String(this.lastUpdateId)).catch(
                () => {},
              );
            }
            await this.handleUpdate(upd).catch((err) => {
              logger.warn({ err, updateId: upd.update_id }, 'Telegram update handler error');
            });
          }
        }
      } catch (err) {
        if (!this.running) break;
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('AbortError')) {
          logger.debug({ err: msg, backoffMs }, 'Telegram poll retry');
        }
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(30_000, backoffMs * 2);
      }
    }
  }

  private async onLiveEvent(evt: LiveEvent): Promise<void> {
    if (!this.isConfigured()) return;

    // 1. Human Approval Gates are ALWAYS delivered immediately with Approve/Reject buttons
    if (evt.type === 'approval.created') {
      const approvalId = String(evt.payload?.id || '');
      if (!approvalId) return;
      await this.sendApprovalCard(approvalId);
      return;
    }

    // 2. Auto-Refine (Council) completion reports for sessions started from Telegram
    if (evt.type === 'project.updated' && evt.payload?.councilId) {
      const councilId = String(evt.payload.councilId);
      const status = String(evt.payload.councilStatus || '');
      const chatId = this.pendingCouncilReports.get(councilId);
      if (!chatId) return;

      if (status === 'awaiting_user') {
        this.pendingCouncilReports.delete(councilId);
        await this.sendCouncilReport(chatId, councilId);
      } else if (status === 'failed') {
        this.pendingCouncilReports.delete(councilId);
        const detail = await councilService.getSessionDetail(councilId);
        await this.sendMessage(
          chatId,
          `❌ ریفاین خودکار (شورا) با خطا مواجه شد:\n${detail?.session.last_error || 'خطای نامشخص'}`,
        );
      }
    }
  }

  private async sendApprovalCard(approvalId: string, targetChatId?: string): Promise<void> {
    const res = await query<any>(
      `SELECT a.*, p.name AS project_name, t.task_key, t.title AS task_title
       FROM approval_gates a
       JOIN projects p ON p.id = a.project_id
       LEFT JOIN tasks t ON t.id = a.task_id
       WHERE a.id = $1`,
      [approvalId],
    );
    const a = res.rows[0];
    if (!a || a.status !== 'pending') return;

    const lines = [
      `🛑 تایید انسانی لازم است (Human Approval)`,
      `📁 پروژه: ${a.project_name}`,
      ...(a.task_key ? [`📌 تسک: ${a.task_key} — ${a.task_title || ''}`] : []),
      `🔖 نوع: ${a.gate_type}`,
      `📝 عنوان: ${a.title}`,
      '',
      String(a.description || '').slice(0, 1800),
    ];

    const buttons: TelegramInlineButton[][] = [
      [
        { text: '✅ تایید و ادامه کار', callback_data: `apr:ok:${a.id}` },
        { text: '❌ رد کردن', callback_data: `apr:no:${a.id}` },
      ],
    ];

    if (targetChatId) {
      await this.sendMessage(targetChatId, lines.join('\n'), buttons);
    } else {
      await this.broadcastToAllowedChats(lines.join('\n'), buttons);
    }
  }

  private async sendCouncilReport(chatId: string, councilId: string): Promise<void> {
    const detail = await councilService.getSessionDetail(councilId);
    if (!detail) return;
    const { session } = detail;

    const header = [
      `🏛 گزارش ریفاین خودکار آماده شد!`,
      `📌 موضوع: ${session.title}`,
      `🔄 راند: ${session.current_round}`,
      `━━━━━━━━━━━━━━━━━━━━`,
      '',
      session.minutes_markdown || '(گزارشی تولید نشد)',
    ].join('\n');

    const buttons: TelegramInlineButton[][] = [
      [
        { text: '📝 تولید/آپدیت داکیومنت‌ها', callback_data: `cnc:docs:${councilId}` },
        { text: '🗺 سینک با Roadmap', callback_data: `cnc:roadmap:${councilId}` },
      ],
      [
        { text: '💬 ارسال فیدبک (راند بعدی)', callback_data: `cnc:follow:${councilId}` },
        { text: '🏠 منوی اصلی', callback_data: 'menu:home' },
      ],
    ];

    await this.sendMessage(chatId, header, buttons);
  }

  private async getActiveProject(): Promise<any | null> {
    const storedId = await getAppSetting(SETTING_ACTIVE_PROJECT);
    if (storedId) {
      const res = await query<any>(`SELECT * FROM projects WHERE id = $1`, [storedId]);
      if (res.rows[0]) return res.rows[0];
    }
    const res = await query<any>(
      `SELECT * FROM projects ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
    );
    return res.rows[0] ?? null;
  }

  private async handleUpdate(upd: TelegramUpdate): Promise<void> {
    if (upd.callback_query) {
      await this.handleCallback(upd.callback_query);
      return;
    }

    const msg = upd.message;
    if (!msg?.text) return;
    const chatId = String(msg.chat.id);
    if (!this.isAllowedChat(chatId)) {
      logger.warn({ chatId }, 'Ignored Telegram message from unauthorized chat');
      return;
    }

    const text = msg.text.trim();

    // Check if user is replying to a pending interactive prompt (Auto-Refine topic or follow-up)
    if (!text.startsWith('/')) {
      const pending = this.pendingInputByChat.get(chatId);
      if (pending) {
        this.pendingInputByChat.delete(chatId);
        if (pending.kind === 'refine_topic') {
          await this.startAutoRefine(chatId, pending.projectId, text);
          return;
        }
        if (pending.kind === 'council_followup') {
          await this.startCouncilFollowup(chatId, pending.councilId, text);
          return;
        }
      }
    }

    const [rawCmd, ...rest] = text.split(/\s+/);
    const cmd = rawCmd.split('@')[0].toLowerCase();
    const arg = rest.join(' ').trim();

    switch (cmd) {
      case '/start':
      case '/menu':
        await this.sendMainMenu(chatId);
        break;
      case '/status':
        await this.sendStatusReport(chatId);
        break;
      case '/approvals':
        await this.sendPendingApprovals(chatId);
        break;
      case '/pause':
        await this.handlePauseResume(chatId, 'pause');
        break;
      case '/resume':
        await this.handlePauseResume(chatId, 'resume');
        break;
      case '/notify':
        await this.handleToggleNotifications(chatId);
        break;
      case '/refine':
        if (arg) {
          const proj = await this.getActiveProject();
          if (!proj) {
            await this.sendMessage(chatId, 'هیچ پروژه‌ای ثبت نشده است.');
          } else {
            await this.startAutoRefine(chatId, proj.id, arg);
          }
        } else {
          await this.promptForRefineTopic(chatId);
        }
        break;
      default:
        await this.sendMainMenu(chatId);
        break;
    }
  }

  private async handleCallback(cb: NonNullable<TelegramUpdate['callback_query']>): Promise<void> {
    const chatId = cb.message?.chat.id ? String(cb.message.chat.id) : '';
    if (!chatId || !this.isAllowedChat(chatId)) {
      await this.apiCall('answerCallbackQuery', {
        callback_query_id: cb.id,
        text: 'Unauthorized',
      }).catch(() => {});
      return;
    }

    const data = cb.data || '';
    const answer = (text?: string) =>
      this.apiCall('answerCallbackQuery', {
        callback_query_id: cb.id,
        ...(text ? { text } : {}),
      }).catch(() => {});

    if (data === 'menu:home') {
      await answer();
      await this.sendMainMenu(chatId);
      return;
    }
    if (data === 'menu:status') {
      await answer('در حال دریافت وضعیت...');
      await this.sendStatusReport(chatId);
      return;
    }
    if (data === 'menu:approvals') {
      await answer();
      await this.sendPendingApprovals(chatId);
      return;
    }
    if (data === 'menu:pause') {
      await answer('متوقف شد');
      await this.handlePauseResume(chatId, 'pause');
      return;
    }
    if (data === 'menu:resume') {
      await answer('ادامه یافت');
      await this.handlePauseResume(chatId, 'resume');
      return;
    }
    if (data === 'menu:toggle_notify') {
      const next = !(await isTelegramNotificationsEnabled());
      await setTelegramNotificationsEnabled(next);
      await answer(next ? 'اعلان‌ها روشن شد 🔔' : 'اعلان‌ها خاموش شد 🔕');
      await this.sendMainMenu(chatId);
      return;
    }
    if (data === 'menu:refine') {
      await answer();
      await this.promptForRefineTopic(chatId);
      return;
    }
    if (data === 'menu:cancel_input') {
      this.pendingInputByChat.delete(chatId);
      await answer('لغو شد');
      await this.sendMainMenu(chatId);
      return;
    }
    if (data === 'menu:projects') {
      await answer();
      await this.sendProjectSelector(chatId);
      return;
    }
    if (data.startsWith('proj:')) {
      const projectId = data.slice(5);
      await setAppSetting(SETTING_ACTIVE_PROJECT, projectId);
      await answer('پروژه تغییر کرد');
      await this.sendMainMenu(chatId);
      return;
    }

    // Approval actions: apr:ok:<id> | apr:no:<id>
    if (data.startsWith('apr:')) {
      const [, action, approvalId] = data.split(':');
      if (!this.engine || !approvalId) {
        await answer('خطای داخلی');
        return;
      }
      const decision = action === 'ok' ? 'approved' : 'rejected';
      try {
        await this.engine.resolveApproval(approvalId, decision, 'Resolved via Telegram');
        await answer(decision === 'approved' ? '✅ تایید شد' : '❌ رد شد');
        if (cb.message?.message_id) {
          const orig = cb.message.text || '';
          const statusLine =
            decision === 'approved'
              ? '\n\n✅ تایید شد (از طریق تلگرام) — کار ادامه پیدا کرد.'
              : '\n\n❌ رد شد (از طریق تلگرام).';
          await this.apiCall('editMessageText', {
            chat_id: chatId,
            message_id: cb.message.message_id,
            text: `${orig}${statusLine}`.slice(0, 4000),
          }).catch(() => {});
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await answer(msg.slice(0, 180));
      }
      return;
    }

    // Council report actions: cnc:docs:<id> | cnc:roadmap:<id> | cnc:follow:<id>
    if (data.startsWith('cnc:')) {
      const [, action, councilId] = data.split(':');
      if (!councilId) return;

      if (action === 'docs') {
        await answer('در حال تولید داکیومنت...');
        await this.sendMessage(chatId, '📝 Mastermind در حال به‌روزرسانی داکیومنت‌ها از روی صورت‌جلسه است...');
        try {
          await councilService.generateDocsFromMinutes(councilId);
          await this.sendMessage(
            chatId,
            '✅ داکیومنت‌ها (docs/ و roadmap.md) با موفقیت به‌روزرسانی شدند!',
            [[{ text: '🗺 سینک با Roadmap', callback_data: `cnc:roadmap:${councilId}` }]],
          );
        } catch (err) {
          await this.sendMessage(
            chatId,
            `❌ خطا در تولید داکیومنت: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return;
      }

      if (action === 'roadmap') {
        await answer('در حال سینک Roadmap...');
        try {
          const detail = await councilService.getSessionDetail(councilId);
          if (!detail || !this.engine) throw new Error('جلسه شورا پیدا نشد');
          await this.engine.discoverRoadmap(detail.session.project_id);
          await query(
            `UPDATE council_sessions SET status = 'planned', updated_at = NOW() WHERE id = $1`,
            [councilId],
          );
          await this.sendMessage(chatId, '✅ Roadmap و مایلستون‌ها با موفقیت سینک شدند!');
        } catch (err) {
          await this.sendMessage(
            chatId,
            `❌ خطا در سینک Roadmap: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return;
      }

      if (action === 'follow') {
        await answer();
        this.pendingInputByChat.set(chatId, { kind: 'council_followup', councilId });
        await this.sendMessage(
          chatId,
          '💬 فیدبک یا سوالات تکمیلی خودت رو بنویس و بفرست تا شورا راند بعدی رو اجرا کنه و گزارش جدید بفرسته:',
          [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
        );
        return;
      }
    }

    await answer();
  }

  private async sendMainMenu(chatId: string): Promise<void> {
    const [proj, notifyEnabled, pendingRes] = await Promise.all([
      this.getActiveProject(),
      isTelegramNotificationsEnabled(),
      query<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM approval_gates WHERE status = 'pending'`),
    ]);
    const pendingCount = Number(pendingRes.rows[0]?.cnt || 0);
    const activeProcs = processRegistry.listActive().length;

    const text = [
      `🎼 Beethoven Control Panel`,
      `📁 پروژه فعال: ${proj ? `${proj.name} (${proj.status})` : 'ندارد'}`,
      `⚡ ایجنت‌های فعال الان: ${activeProcs}`,
      `🛑 تاییدهای انسانی منتظر: ${pendingCount}`,
      `🔔 اعلان‌های عمومی: ${notifyEnabled ? 'روشن' : 'خاموش (فقط تایید انسانی ارسال می‌شود)'}`,
    ].join('\n');

    const buttons: TelegramInlineButton[][] = [
      [
        { text: '📊 وضعیت و سهمیه (Status)', callback_data: 'menu:status' },
        { text: `✅ تاییدها (${pendingCount})`, callback_data: 'menu:approvals' },
      ],
      [
        proj?.status === 'ACTIVE'
          ? { text: '⏸ توقف پروژه (Pause)', callback_data: 'menu:pause' }
          : { text: '▶️ ادامه کار (Resume)', callback_data: 'menu:resume' },
        { text: '🏛 ریفاین خودکار (شورا)', callback_data: 'menu:refine' },
      ],
      [
        {
          text: notifyEnabled ? '🔕 خاموش کردن اعلان‌ها' : '🔔 روشن کردن اعلان‌ها',
          callback_data: 'menu:toggle_notify',
        },
        { text: '📁 تغییر پروژه', callback_data: 'menu:projects' },
      ],
    ];

    await this.sendMessage(chatId, text, buttons);
  }

  private async sendProjectSelector(chatId: string): Promise<void> {
    const res = await query<any>(`SELECT id, name, status FROM projects ORDER BY updated_at DESC`);
    if (res.rows.length === 0) {
      await this.sendMessage(chatId, 'هیچ پروژه‌ای ثبت نشده است.');
      return;
    }
    const buttons: TelegramInlineButton[][] = res.rows.map((p) => [
      { text: `📁 ${p.name} (${p.status})`, callback_data: `proj:${p.id}` },
    ]);
    buttons.push([{ text: '🏠 بازگشت به منو', callback_data: 'menu:home' }]);
    await this.sendMessage(chatId, 'پروژه مورد نظر را انتخاب کن:', buttons);
  }

  private formatQuotaLine(label: string, q: AgentQuotaStatus): string {
    const nowMs = Date.now();
    const parts: string[] = [];

    if (q.cooldownUntilMs && q.cooldownUntilMs > nowMs) {
      parts.push(`⏳ کول‌داون (${formatDurationMs(q.cooldownUntilMs - nowMs)} مانده)`);
    } else if (q.fiveHour) {
      const resetNote = q.fiveHour.resetsAtMs
        ? ` | ریست: ${formatDurationMs(q.fiveHour.resetsAtMs - nowMs)}`
        : '';
      parts.push(`5h باقیمانده: ${q.fiveHour.remainingPercent}%${resetNote}`);
    } else {
      parts.push(`آماده ✅`);
    }

    if (q.sevenDay) {
      parts.push(`7d باقیمانده: ${q.sevenDay.remainingPercent}%`);
    }

    if (q.recent5hRuns > 0) {
      parts.push(`${q.recent5hRuns} اجرا / ${formatTokens(q.recent5hTokens)} توکن در ۵ ساعت اخیر`);
    }

    return `• ${label}: ${parts.join(' · ')}`;
  }

  private async sendStatusReport(chatId: string): Promise<void> {
    const [proj, quota, pendingRes] = await Promise.all([
      this.getActiveProject(),
      getAgentQuotaSummary(),
      query<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM approval_gates WHERE status = 'pending'`),
    ]);

    if (!proj) {
      await this.sendMessage(chatId, 'هیچ پروژه‌ای ثبت نشده است.');
      return;
    }

    const [msRes, tasksRes] = await Promise.all([
      query<any>(
        `SELECT milestone_key, title, status FROM project_milestones
         WHERE project_id = $1 ORDER BY order_index ASC, created_at ASC`,
        [proj.id],
      ),
      query<any>(
        `SELECT task_key, title, status, milestone, awaiting_claude_cooldown
         FROM tasks WHERE project_id = $1 ORDER BY order_index ASC, created_at ASC`,
        [proj.id],
      ),
    ]);

    const milestones = msRes.rows;
    const tasks = tasksRes.rows;
    const completedMs = milestones.filter((m) => m.status === 'completed');
    const remainingMs = milestones.filter((m) => m.status !== 'completed');
    const currentMs =
      milestones.find((m) => m.milestone_key === proj.current_milestone) ||
      milestones.find((m) => m.status === 'in_progress') ||
      remainingMs[0];

    const currentMsKey = currentMs?.milestone_key || proj.current_milestone || '';
    const msTasks = currentMsKey
      ? tasks.filter((t) => (t.milestone || '') === currentMsKey)
      : tasks;
    const msDone = msTasks.filter((t) => t.status === 'COMPLETED').length;
    const msInFlight = msTasks.filter((t) => IN_FLIGHT_STATUSES.has(t.status));
    const msRemaining = Math.max(0, msTasks.length - msDone);
    const msPct = msTasks.length > 0 ? Math.round((msDone / msTasks.length) * 100) : 0;

    const totalDone = tasks.filter((t) => t.status === 'COMPLETED').length;
    const activeProcs = processRegistry.listActive().length;
    const pendingApprovals = Number(pendingRes.rows[0]?.cnt || 0);

    const lines = [
      `📊 گزارش وضعیت — ${proj.name}`,
      `وضعیت: ${proj.status} | برنچ: ${proj.dev_branch} | ایجنت فعال: ${activeProcs}`,
      '',
      `🎯 مایلستون فعلی: ${currentMs ? `${currentMs.milestone_key} (${currentMs.title})` : currentMsKey || 'ندارد'}`,
      `پیشرفت مایلستون: [${progressBar(msDone, msTasks.length)}] ${msPct}%`,
      `• انجام‌شده: ${msDone}/${msTasks.length} تسک | باقی‌مانده: ${msRemaining} تسک`,
      ...(msInFlight.length > 0
        ? [
            `• در حال اجرا: ${msInFlight
              .map((t) => `${t.task_key} (${t.awaiting_claude_cooldown ? 'WAITING REVIEW' : t.status})`)
              .join(', ')}`,
          ]
        : []),
      '',
      `🗺 کل Roadmap:`,
      `• مایلستون‌های انجام‌شده: ${completedMs.length}/${milestones.length}`,
      `• مایلستون‌های باقی‌مانده: ${remainingMs.length}${
        remainingMs.length > 0
          ? ` (${remainingMs
              .slice(0, 5)
              .map((m) => m.milestone_key)
              .join(', ')}${remainingMs.length > 5 ? '...' : ''})`
          : ''
      }`,
      `• کل تسک‌های انجام‌شده پروژه: ${totalDone}/${tasks.length}`,
      '',
      `⚡ سهمیه ایجنت‌ها:`,
      this.formatQuotaLine('Claude', quota.claude),
      this.formatQuotaLine('Codex', quota.codex),
      '',
      `🛑 تاییدهای انسانی منتظر: ${pendingApprovals}`,
    ];

    const buttons: TelegramInlineButton[][] = [
      [
        { text: '🔄 بروزرسانی', callback_data: 'menu:status' },
        proj.status === 'ACTIVE'
          ? { text: '⏸ توقف پروژه', callback_data: 'menu:pause' }
          : { text: '▶️ ادامه کار', callback_data: 'menu:resume' },
      ],
      [{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }],
    ];

    await this.sendMessage(chatId, lines.join('\n'), buttons);
  }

  private async sendPendingApprovals(chatId: string): Promise<void> {
    const res = await query<{ id: string }>(
      `SELECT id FROM approval_gates WHERE status = 'pending' ORDER BY created_at ASC LIMIT 10`,
    );
    if (res.rows.length === 0) {
      await this.sendMessage(chatId, '✅ هیچ تایید انسانی منتظری وجود ندارد.', [
        [{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }],
      ]);
      return;
    }
    for (const row of res.rows) {
      await this.sendApprovalCard(row.id, chatId);
    }
  }

  private async handlePauseResume(chatId: string, action: 'pause' | 'resume'): Promise<void> {
    const proj = await this.getActiveProject();
    if (!proj || !this.engine) {
      await this.sendMessage(chatId, 'پروژه فعالی پیدا نشد.');
      return;
    }
    if (action === 'pause') {
      await this.engine.pauseProject(proj.id);
      await this.sendMessage(
        chatId,
        `⏸ پروژه ${proj.name} متوقف (PAUSED) شد. تسک جدیدی شروع نمی‌شود.`,
        [
          [
            { text: '▶️ ادامه کار (Resume)', callback_data: 'menu:resume' },
            { text: '🏠 منوی اصلی', callback_data: 'menu:home' },
          ],
        ],
      );
    } else {
      await this.engine.resumeProject(proj.id);
      await this.sendMessage(chatId, `▶️ پروژه ${proj.name} دوباره فعال (ACTIVE) شد!`, [
        [
          { text: '📊 وضعیت', callback_data: 'menu:status' },
          { text: '🏠 منوی اصلی', callback_data: 'menu:home' },
        ],
      ]);
    }
  }

  private async handleToggleNotifications(chatId: string): Promise<void> {
    const next = !(await isTelegramNotificationsEnabled());
    await setTelegramNotificationsEnabled(next);
    await this.sendMessage(
      chatId,
      next
        ? '🔔 اعلان‌های عمومی تلگرام روشن شد.'
        : '🔕 اعلان‌های عمومی تلگرام خاموش شد (تاییدهای انسانی همچنان ارسال می‌شوند).',
      [[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]],
    );
  }

  private async promptForRefineTopic(chatId: string): Promise<void> {
    const proj = await this.getActiveProject();
    if (!proj) {
      await this.sendMessage(chatId, 'هیچ پروژه‌ای ثبت نشده است.');
      return;
    }
    this.pendingInputByChat.set(chatId, { kind: 'refine_topic', projectId: proj.id });
    await this.sendMessage(
      chatId,
      [
        `🏛 حالت ریفاین خودکار (Multi-Agent Council) برای پروژه ${proj.name}`,
        '',
        'درخواست، فیچر جدید یا موضوعی که می‌خوای ایجنت‌ها (Mastermind, Product, CTO/Architect, QA/Security) روش تحقیق و بحث کنن رو بنویس و بفرست.',
        '(این حالت کاملاً Read-Only هست و هیچ کدی تغییر نمی‌ده؛ آخرش گزارش کامل رو همینجا برات می‌فرستم.)',
      ].join('\n'),
      [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
    );
  }

  private async startAutoRefine(chatId: string, projectId: string, topic: string): Promise<void> {
    try {
      const session = await councilService.createAndStartSession({
        projectId,
        topic,
        selectedRoles: ['mastermind', 'product_manager', 'cto_architect', 'qa_security'],
      });
      this.pendingCouncilReports.set(session.id, chatId);
      await this.sendMessage(
        chatId,
        [
          `🏛 ریفاین خودکار شروع شد!`,
          `📌 موضوع: ${session.title}`,
          `🤖 اعضای شورا در حال بررسی کدبیس، تحقیق موازی و جمع‌بندی هستند...`,
          `به محض آماده شدن گزارش، همینجا برات ارسال می‌کنم.`,
        ].join('\n'),
        [[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]],
      );
    } catch (err) {
      await this.sendMessage(
        chatId,
        `❌ خطا در شروع ریفاین خودکار: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async startCouncilFollowup(
    chatId: string,
    councilId: string,
    feedback: string,
  ): Promise<void> {
    try {
      const session = await councilService.addFeedbackAndRunRound({
        councilId,
        feedback,
      });
      this.pendingCouncilReports.set(session.id, chatId);
      await this.sendMessage(
        chatId,
        `💬 فیدبک ثبت شد! شورا راند ${session.current_round} رو شروع کرد و گزارش جدید رو همینجا برات می‌فرستم.`,
      );
    } catch (err) {
      await this.sendMessage(
        chatId,
        `❌ خطا در ارسال فیدبک: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

export const telegramBotService = new TelegramBotService();
