import crypto from 'node:crypto';
import { config } from '../config/env.js';
import { query } from '../db/pool.js';
import type { OrchestratorEngine } from '../workflows/orchestratorEngine.js';
import { type AgentQuotaStatus, getAgentQuotaSummary } from './agentQuotaService.js';
import { councilService } from './councilService.js';
import { eventBus, type LiveEvent, logger } from './logger.js';
import { processRegistry } from './processRegistry.js';
import {
  addCouncilNote,
  listCouncilNotes,
  recordTelegramAudit,
} from './telegramAuditService.js';

interface TelegramInlineButton {
  text: string;
  callback_data: string;
}

interface SentMessageRef {
  chatId: string;
  messageId: number;
  baseText: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    text?: string;
    from?: { id: number; username?: string; first_name?: string; last_name?: string };
  };
  callback_query?: {
    id: string;
    data?: string;
    from?: { id: number; username?: string; first_name?: string; last_name?: string };
    message?: {
      message_id: number;
      chat: { id: number };
      text?: string;
    };
  };
}

export type ProjectTelegramRole = 'readonly' | 'write' | 'project_admin';
export type EffectiveProjectRole = 'system_admin' | ProjectTelegramRole | null;

export interface TelegramUserRow {
  chat_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  status: 'pending' | 'approved' | 'rejected';
  role: 'readonly' | 'write';
  is_admin: number;
  active_project_id: string | null;
  notifications_enabled: number;
  mute_all: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectTelegramMember {
  chat_id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  is_admin: number;
  project_role: 'none' | ProjectTelegramRole | 'system_admin';
}

export interface TelegramDashboardState {
  enabled: boolean;
  running: boolean;
  hasToken: boolean;
  maskedToken: string;
  botUsername: string | null;
  pairCode: string;
  inviteLink: string | null;
  notificationsEnabled: boolean;
  lastError: string | null;
  users: TelegramUserRow[];
}

type PendingInputMode =
  | { kind: 'refine_topic'; projectId: string }
  | { kind: 'council_note'; councilId: string; projectId: string }
  | { kind: 'council_rerefine'; councilId: string; projectId: string }
  | { kind: 'reject_approval'; approvalId: string; projectId: string }
  | { kind: 'reject_request'; requestId: string; projectId: string }
  | { kind: 'reply_approval'; approvalId: string; projectId: string }
  | { kind: 'approval_draft'; approvalId: string; projectId: string }
  | { kind: 'edit_draft'; approvalId: string; projectId: string }
  | { kind: 'clarify_draft'; approvalId: string; projectId: string };

const SETTING_ENABLED = 'telegram_enabled';
const SETTING_BOT_TOKEN = 'telegram_bot_token';
const SETTING_BOT_USERNAME = 'telegram_bot_username';
const SETTING_PAIR_CODE = 'telegram_pair_code';
const SETTING_NOTIFY_ENABLED = 'telegram_notifications_enabled';
const SETTING_LAST_UPDATE_ID = 'telegram_last_update_id';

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

function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 10) return '••••••';
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}

function userDisplayName(u: {
  first_name?: string | null;
  last_name?: string | null;
  username?: string | null;
  chat_id: string;
}): string {
  const full = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  if (full && u.username) return `${full} (@${u.username})`;
  if (full) return full;
  if (u.username) return `@${u.username}`;
  return `Chat ${u.chat_id}`;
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

function canWriteProject(role: EffectiveProjectRole): boolean {
  return role === 'system_admin' || role === 'project_admin' || role === 'write';
}

function isProjectExecutive(role: EffectiveProjectRole): boolean {
  return role === 'system_admin' || role === 'project_admin';
}

function roleLabelFa(role: EffectiveProjectRole): string {
  switch (role) {
    case 'system_admin':
      return 'ادمین اصلی سیستم (دسترسی کامل)';
    case 'project_admin':
      return 'ادمین پروژه (اجرایی + تایید انسانی)';
    case 'write':
      return 'دسترسی Write (درخواست + نوت‌گذاری)';
    case 'readonly':
      return 'فقط خواندنی (Read-Only)';
    default:
      return 'بدون دسترسی';
  }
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
  private enabled = false;
  private botToken = '';
  private botUsername: string | null = null;
  private pairCode = '';
  private lastError: string | null = null;
  private pollAbort: AbortController | null = null;
  private lastUpdateId = 0;
  private eventListener: ((evt: LiveEvent) => void) | null = null;
  private readonly pendingInputByChat = new Map<string, PendingInputMode>();
  private readonly pendingCouncilTargets = new Map<
    string,
    { projectId: string; requesterChatId?: string }
  >();
  private readonly approvalMessageRefs = new Map<string, SentMessageRef[]>();

  isConfigured(): boolean {
    return Boolean(this.enabled && this.botToken);
  }

  private async ensurePairCode(): Promise<string> {
    const stored = await getAppSetting(SETTING_PAIR_CODE);
    if (stored && stored.length >= 12) {
      this.pairCode = stored;
      return stored;
    }
    const fresh = crypto.randomBytes(12).toString('hex');
    await setAppSetting(SETTING_PAIR_CODE, fresh);
    this.pairCode = fresh;
    return fresh;
  }

  private async loadRuntimeConfig(): Promise<void> {
    const [storedEnabled, storedToken, storedUsername] = await Promise.all([
      getAppSetting(SETTING_ENABLED),
      getAppSetting(SETTING_BOT_TOKEN),
      getAppSetting(SETTING_BOT_USERNAME),
    ]);

    this.enabled = storedEnabled !== null ? storedEnabled === 'true' : config.telegramEnabled;
    this.botToken = (storedToken ?? config.telegramBotToken ?? '').trim();
    this.botUsername = storedUsername || null;
    await this.ensurePairCode();

    for (const envChatId of config.telegramAllowedChatIds) {
      await query(
        `INSERT INTO telegram_users (chat_id, status, role, is_admin)
         VALUES ($1, 'pending', 'readonly', 0)
         ON CONFLICT (chat_id) DO NOTHING`,
        [envChatId],
      ).catch(() => {});
    }
  }

  async start(engine: OrchestratorEngine): Promise<void> {
    this.engine = engine;
    await this.loadRuntimeConfig();

    const storedOffset = await getAppSetting(SETTING_LAST_UPDATE_ID);
    if (storedOffset) {
      const parsed = Number.parseInt(storedOffset, 10);
      if (Number.isFinite(parsed) && parsed > 0) this.lastUpdateId = parsed;
    }

    if (!this.eventListener) {
      this.eventListener = (evt: LiveEvent) => {
        void this.onLiveEvent(evt).catch((err) => {
          logger.warn({ err, eventType: evt.type }, 'Telegram live event handler failed');
        });
      };
      eventBus.on('event', this.eventListener);
    }

    await this.syncPollingState();
  }

  private async syncPollingState(): Promise<void> {
    if (!this.isConfigured()) {
      if (this.running) {
        this.running = false;
        this.pollAbort?.abort();
        this.pollAbort = null;
        logger.info('Telegram Long-Polling Bot stopped');
      }
      return;
    }

    if (!this.botUsername) {
      try {
        const me = await this.apiCall<{ username?: string }>('getMe');
        if (me?.username) {
          this.botUsername = me.username;
          await setAppSetting(SETTING_BOT_USERNAME, me.username);
        }
        this.lastError = null;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        logger.warn({ err }, 'Telegram getMe failed');
      }
    }

    if (this.running) return;
    this.running = true;

    this.registerCommands().catch((err) => {
      logger.warn({ err }, 'Failed to register Telegram bot commands');
    });

    logger.info(
      { botUsername: this.botUsername },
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

  // --- Global Dashboard Settings & Member Management ---

  async getDashboardState(): Promise<TelegramDashboardState> {
    await this.loadRuntimeConfig();
    const [notificationsEnabled, usersRes] = await Promise.all([
      isTelegramNotificationsEnabled(),
      query<TelegramUserRow>(
        `SELECT * FROM telegram_users
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                  is_admin DESC,
                  updated_at DESC`,
      ),
    ]);

    const inviteLink =
      this.botUsername && this.pairCode
        ? `https://t.me/${this.botUsername}?start=pair_${this.pairCode}`
        : null;

    return {
      enabled: this.enabled,
      running: this.running,
      hasToken: Boolean(this.botToken),
      maskedToken: maskToken(this.botToken),
      botUsername: this.botUsername,
      pairCode: this.pairCode,
      inviteLink,
      notificationsEnabled,
      lastError: this.lastError,
      users: usersRes.rows,
    };
  }

  async saveSettings(input: {
    enabled?: boolean;
    botToken?: string;
    notificationsEnabled?: boolean;
  }): Promise<TelegramDashboardState> {
    let tokenChanged = false;
    if (typeof input.botToken === 'string') {
      const cleaned = input.botToken.trim();
      await setAppSetting(SETTING_BOT_TOKEN, cleaned);
      this.botToken = cleaned;
      this.botUsername = null;
      await setAppSetting(SETTING_BOT_USERNAME, '');
      tokenChanged = true;
    }

    if (typeof input.enabled === 'boolean') {
      await setAppSetting(SETTING_ENABLED, input.enabled ? 'true' : 'false');
      this.enabled = input.enabled;
    }

    if (typeof input.notificationsEnabled === 'boolean') {
      await setTelegramNotificationsEnabled(input.notificationsEnabled);
    }

    if (this.botToken && (tokenChanged || !this.botUsername)) {
      try {
        const me = await this.apiCall<{ username?: string }>('getMe');
        if (me?.username) {
          this.botUsername = me.username;
          await setAppSetting(SETTING_BOT_USERNAME, me.username);
        }
        this.lastError = null;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid Telegram Bot Token or network error: ${this.lastError}`);
      }
    }

    if (tokenChanged && this.running) {
      this.running = false;
      this.pollAbort?.abort();
      this.pollAbort = null;
    }

    await this.syncPollingState();
    return this.getDashboardState();
  }

  async regenerateInviteLink(): Promise<TelegramDashboardState> {
    const fresh = crypto.randomBytes(12).toString('hex');
    await setAppSetting(SETTING_PAIR_CODE, fresh);
    this.pairCode = fresh;
    return this.getDashboardState();
  }

  async updateUser(
    chatId: string,
    input: {
      status?: 'pending' | 'approved' | 'rejected';
      role?: 'readonly' | 'write';
      isAdmin?: boolean;
    },
  ): Promise<TelegramUserRow> {
    const existingRes = await query<TelegramUserRow>(
      `SELECT * FROM telegram_users WHERE chat_id = $1`,
      [chatId],
    );
    const existing = existingRes.rows[0];
    if (!existing) throw new Error('Telegram user not found');

    let nextStatus = input.status ?? existing.status;
    let nextRole = input.role ?? existing.role;
    let nextIsAdmin = input.isAdmin !== undefined ? (input.isAdmin ? 1 : 0) : existing.is_admin;

    if (input.isAdmin === true) {
      await query(
        `UPDATE telegram_users SET is_admin = 0, mute_all = 0, updated_at = NOW() WHERE chat_id != $1`,
        [chatId],
      );
      nextIsAdmin = 1;
      nextStatus = 'approved';
      nextRole = 'write';
    }

    if (nextStatus !== 'approved') {
      nextIsAdmin = 0;
    }

    await query(
      `UPDATE telegram_users
       SET status = $1, role = $2, is_admin = $3, updated_at = NOW()
       WHERE chat_id = $4`,
      [nextStatus, nextRole, nextIsAdmin, chatId],
    );

    const updatedRes = await query<TelegramUserRow>(
      `SELECT * FROM telegram_users WHERE chat_id = $1`,
      [chatId],
    );
    const updated = updatedRes.rows[0];

    if (this.isConfigured()) {
      if (existing.status !== 'approved' && updated.status === 'approved') {
        const msg = updated.is_admin
          ? '✅ عضویت شما در Beethoven تایید شد!\nنقش: ★ ادمین اصلی سیستم (دسترسی کامل به همه پروژه‌ها)\n\nبرای شروع /menu را بزنید.'
          : '✅ عضویت شما در Beethoven تایید شد!\nادمین می‌تواند از تنظیمات هر پروژه دسترسی شما (Read-Only / Write / Project Admin) را تعیین کند.\nاعلان‌های عمومی شما به‌صورت پیش‌فرض خاموش است و هر زمان از منو می‌توانید روشن کنید.\n\nبرای شروع /menu را بزنید.';
        await this.sendMessage(chatId, msg).catch(() => {});
      } else if (updated.status === 'approved' && existing.is_admin !== updated.is_admin) {
        await this.sendMessage(
          chatId,
          updated.is_admin
            ? '★ حساب شما به‌عنوان ادمین اصلی سیستم Beethoven انتخاب شد (دسترسی کامل به همه پروژه‌ها).'
            : '🔄 نقش ادمین اصلی از حساب شما برداشته شد. دسترسی شما اکنون بر اساس تنظیمات هر پروژه است.',
        ).catch(() => {});
      }
    }

    return updated;
  }

  async deleteUser(chatId: string): Promise<void> {
    this.pendingInputByChat.delete(chatId);
    await query(`DELETE FROM telegram_users WHERE chat_id = $1`, [chatId]);
  }

  // --- Per-Project Permission Management ---

  async getProjectPermissions(projectId: string): Promise<ProjectTelegramMember[]> {
    const res = await query<{
      chat_id: string;
      username: string | null;
      first_name: string | null;
      last_name: string | null;
      is_admin: number;
      perm_role: ProjectTelegramRole | null;
    }>(
      `SELECT u.chat_id, u.username, u.first_name, u.last_name, u.is_admin, p.role AS perm_role
       FROM telegram_users u
       LEFT JOIN telegram_project_permissions p
         ON p.chat_id = u.chat_id AND p.project_id = $1
       WHERE u.status = 'approved'
       ORDER BY u.is_admin DESC, u.created_at ASC`,
      [projectId],
    );

    return res.rows.map((r) => ({
      chat_id: r.chat_id,
      username: r.username,
      first_name: r.first_name,
      last_name: r.last_name,
      is_admin: r.is_admin,
      project_role: r.is_admin === 1 ? 'system_admin' : r.perm_role || 'none',
    }));
  }

  async setProjectPermission(
    projectId: string,
    chatId: string,
    role: 'none' | ProjectTelegramRole,
  ): Promise<ProjectTelegramMember[]> {
    const user = await this.getUser(chatId);
    if (!user || user.status !== 'approved') {
      throw new Error('Approved Telegram user not found');
    }
    if (user.is_admin === 1) {
      throw new Error('Primary System Admin automatically has full access to all projects');
    }

    if (role === 'none') {
      await query(
        `DELETE FROM telegram_project_permissions WHERE project_id = $1 AND chat_id = $2`,
        [projectId, chatId],
      );
      if (user.active_project_id === projectId) {
        await query(`UPDATE telegram_users SET active_project_id = NULL WHERE chat_id = $1`, [
          chatId,
        ]);
      }
    } else {
      await query(
        `INSERT INTO telegram_project_permissions (project_id, chat_id, role, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (project_id, chat_id) DO UPDATE SET role = excluded.role, updated_at = NOW()`,
        [projectId, chatId, role],
      );
    }

    if (this.isConfigured()) {
      const pRes = await query<{ name: string }>(`SELECT name FROM projects WHERE id = $1`, [
        projectId,
      ]);
      const projectName = pRes.rows[0]?.name || projectId;
      const label = role === 'none' ? 'لغو دسترسی (No Access)' : roleLabelFa(role);
      await this.sendMessage(
        chatId,
        `📁 دسترسی شما به پروژه «${projectName}» به‌روزرسانی شد:\n${label}`,
      ).catch(() => {});
    }

    return this.getProjectPermissions(projectId);
  }

  // --- Approval Delegation, Reclaim & Clarification (shared by Dashboard & Telegram) ---

  async assignApprovalToMember(params: {
    approvalId: string;
    targetChatId: string;
    assignedByName: string;
    assignedByChatId?: string;
    assignedByRole?: string;
  }): Promise<void> {
    const aprRes = await query<any>(
      `SELECT a.*, p.name AS project_name, t.task_key, t.title AS task_title
       FROM human_approvals a
       JOIN projects p ON p.id = a.project_id
       LEFT JOIN tasks t ON t.id = a.task_id
       WHERE a.id = $1 AND a.status = 'pending'`,
      [params.approvalId],
    );
    const a = aprRes.rows[0];
    if (!a) throw new Error('Pending approval not found');

    const targetUser = await this.getUser(params.targetChatId);
    if (!targetUser || targetUser.status !== 'approved') {
      throw new Error('Selected Telegram member is not approved');
    }
    const targetRole = await this.getUserProjectRole(targetUser, a.project_id);
    if (!targetRole) {
      throw new Error('Selected Telegram member does not have access to this project');
    }

    const targetName = userDisplayName(targetUser);
    await query(
      `UPDATE human_approvals
       SET assigned_to_chat_id = $1,
           assigned_to_name = $2,
           assigned_by_name = $3,
           draft_response = NULL,
           draft_by_chat_id = NULL,
           draft_by_name = NULL,
           draft_submitted_at = NULL
       WHERE id = $4`,
      [params.targetChatId, targetName, params.assignedByName, params.approvalId],
    );

    if (a.task_id) {
      await query(
        `INSERT INTO task_qa_threads (task_id, project_id, assigned_chat_id, assigned_name, assigned_by_name, topic_summary, active, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 1, NOW())
         ON CONFLICT (task_id) DO UPDATE
           SET assigned_chat_id = excluded.assigned_chat_id,
               assigned_name = excluded.assigned_name,
               assigned_by_name = excluded.assigned_by_name,
               topic_summary = excluded.topic_summary,
               active = 1,
               updated_at = NOW()`,
        [
          a.task_id,
          a.project_id,
          params.targetChatId,
          targetName,
          params.assignedByName,
          String(a.title || '').slice(0, 200),
        ],
      );
    }

    await recordTelegramAudit({
      projectId: a.project_id,
      actorChatId: params.assignedByChatId || 'dashboard',
      actorName: params.assignedByName,
      actorRole: params.assignedByRole || 'dashboard_admin',
      actionType: 'approval_assigned',
      targetId: params.approvalId,
      decision: 'executed',
      content: `Assigned to ${targetName} (${targetRole})`,
      metadata: { targetChatId: params.targetChatId, targetName, targetRole },
    });

    if (this.isConfigured()) {
      await this.sendDelegatedQuestionToTeammate(a, params.targetChatId, false);
    }
  }

  async reclaimApproval(params: {
    approvalId: string;
    actorName: string;
    actorChatId?: string;
    actorRole?: string;
  }): Promise<void> {
    const aprRes = await query<any>(
      `SELECT id, project_id, task_id, title, assigned_to_chat_id, assigned_to_name
       FROM human_approvals WHERE id = $1 AND status = 'pending'`,
      [params.approvalId],
    );
    const a = aprRes.rows[0];
    if (!a) throw new Error('Pending approval not found');

    await query(
      `UPDATE human_approvals
       SET assigned_to_chat_id = NULL,
           assigned_to_name = NULL,
           assigned_by_name = NULL,
           draft_response = NULL,
           draft_by_chat_id = NULL,
           draft_by_name = NULL,
           draft_submitted_at = NULL
       WHERE id = $1`,
      [params.approvalId],
    );

    if (a.task_id) {
      await query(
        `UPDATE task_qa_threads SET active = 0, updated_at = NOW() WHERE task_id = $1`,
        [a.task_id],
      );
    }

    await recordTelegramAudit({
      projectId: a.project_id,
      actorChatId: params.actorChatId || 'dashboard',
      actorName: params.actorName,
      actorRole: params.actorRole || 'dashboard_admin',
      actionType: 'approval_reclaimed',
      targetId: params.approvalId,
      decision: 'executed',
      content: `Reclaimed from ${a.assigned_to_name || 'unassigned'}`,
    });

    if (this.isConfigured() && a.assigned_to_chat_id) {
      await this.sendMessage(
        a.assigned_to_chat_id,
        `🔓 سوال «${a.title}» توسط ادمین (${params.actorName}) پس گرفته شد و دیگر نیازی به پاسخ شما نیست.`,
      ).catch(() => {});
    }
  }

  async requestDraftClarification(params: {
    approvalId: string;
    clarificationText: string;
    actorName: string;
    actorChatId?: string;
    actorRole?: string;
  }): Promise<void> {
    const aprRes = await query<any>(
      `SELECT a.*, p.name AS project_name
       FROM human_approvals a
       JOIN projects p ON p.id = a.project_id
       WHERE a.id = $1 AND a.status = 'pending'`,
      [params.approvalId],
    );
    const a = aprRes.rows[0];
    if (!a) throw new Error('Pending approval not found');
    const targetChatId = a.draft_by_chat_id || a.assigned_to_chat_id;
    if (!targetChatId) throw new Error('No assigned teammate for this approval');

    await query(
      `UPDATE human_approvals SET draft_response = NULL, draft_submitted_at = NULL WHERE id = $1`,
      [params.approvalId],
    );

    await recordTelegramAudit({
      projectId: a.project_id,
      actorChatId: params.actorChatId || 'dashboard',
      actorName: params.actorName,
      actorRole: params.actorRole || 'dashboard_admin',
      actionType: 'approval_clarify',
      targetId: params.approvalId,
      decision: 'note',
      content: params.clarificationText,
    });

    if (this.isConfigured()) {
      await this.sendMessage(
        targetChatId,
        [
          `↩️ درخواست شفاف‌سازی از طرف ادمین (${params.actorName})`,
          `📁 پروژه: ${a.project_name}`,
          `📝 موضوع: ${a.title}`,
          '',
          `💬 پیام ادمین:\n${params.clarificationText}`,
        ].join('\n'),
        [[{ text: '✍️ ارسال پاسخ اصلاح‌شده', callback_data: `apr:draft:${a.id}` }]],
      ).catch(() => {});
    }
  }

  private async sendDelegatedQuestionToTeammate(
    a: any,
    targetChatId: string,
    isStickyFollowUp: boolean,
  ): Promise<void> {
    const lines = [
      isStickyFollowUp
        ? `🔗 سوال تکمیلی ایجنت (پیرو پاسخ قبلی شما)`
        : `👤 سوال ایجنت به شما اساین شد (توسط ${a.assigned_by_name || 'ادمین'})`,
      `📁 پروژه: ${a.project_name}`,
      ...(a.task_key ? [`📌 تسک: ${a.task_key} — ${a.task_title || ''}`] : []),
      `📝 عنوان: ${a.title}`,
      '',
      String(a.description || '').slice(0, 1800),
      '',
      'ℹ️ پاسخ شما ابتدا برای تایید به ادمین پروژه ارسال می‌شود و پس از تایید، به ایجنت تحویل داده می‌شود.',
    ];
    await this.sendMessage(targetChatId, lines.join('\n'), [
      [{ text: '✍️ نوشتن پاسخ برای بررسی ادمین', callback_data: `apr:draft:${a.id}` }],
    ]).catch((err) => {
      logger.warn({ err, targetChatId }, 'Failed to send delegated question to teammate');
    });
  }

  private async sendDraftReviewToAdmins(approvalId: string): Promise<void> {
    const res = await query<any>(
      `SELECT a.*, p.name AS project_name, t.task_key, t.title AS task_title
       FROM human_approvals a
       JOIN projects p ON p.id = a.project_id
       LEFT JOIN tasks t ON t.id = a.task_id
       WHERE a.id = $1 AND a.status = 'pending'`,
      [approvalId],
    );
    const a = res.rows[0];
    if (!a || !a.draft_response) return;

    const lines = [
      a.routed_directly === 1
        ? `🔗 پیش‌نویس پاسخ هم‌تیمی (پیرو سوال قبلی — مستقیم برای ${a.draft_by_name || a.assigned_to_name} ارسال شده بود تا شما اسپم نشوید)`
        : `📩 پیش‌نویس پاسخ هم‌تیمی آماده تایید است`,
      `📁 پروژه: ${a.project_name}`,
      ...(a.task_key ? [`📌 تسک: ${a.task_key} — ${a.task_title || ''}`] : []),
      `📝 سوال: ${a.title}`,
      `👤 پاسخ‌دهنده: ${a.draft_by_name || a.assigned_to_name || 'هم‌تیمی'}`,
      '━━━━━━━━━━━━━━━━━━━━',
      String(a.draft_response).slice(0, 2000),
    ];

    const buttons: TelegramInlineButton[][] = [
      [
        { text: '✅ تایید و ارسال به ایجنت', callback_data: `apr:ok_draft:${a.id}` },
        { text: '✏️ ویرایش و ارسال', callback_data: `apr:edit_draft:${a.id}` },
      ],
      [
        { text: '↩️ برگشت برای شفاف‌سازی', callback_data: `apr:clarify:${a.id}` },
        { text: '❌ رد کردن', callback_data: `apr:no:${a.id}` },
      ],
    ];

    const recipients = await this.getProjectExecutiveRecipients(a.project_id);
    const refs: SentMessageRef[] = [];
    for (const u of recipients) {
      const msgId = await this.sendMessage(u.chat_id, lines.join('\n'), buttons).catch(() => null);
      if (msgId) refs.push({ chatId: u.chat_id, messageId: msgId, baseText: lines.join('\n') });
    }
    if (refs.length > 0) {
      const existing = this.approvalMessageRefs.get(approvalId) || [];
      this.approvalMessageRefs.set(approvalId, [...existing, ...refs]);
    }
  }

  // --- Access Helpers ---

  private async getUser(chatId: string): Promise<TelegramUserRow | null> {
    const res = await query<TelegramUserRow>(
      `SELECT * FROM telegram_users WHERE chat_id = $1`,
      [chatId],
    );
    return res.rows[0] ?? null;
  }

  private async getUserProjectRole(
    user: TelegramUserRow,
    projectId: string,
  ): Promise<EffectiveProjectRole> {
    if (user.status !== 'approved') return null;
    if (user.is_admin === 1) return 'system_admin';
    const res = await query<{ role: ProjectTelegramRole }>(
      `SELECT role FROM telegram_project_permissions WHERE project_id = $1 AND chat_id = $2`,
      [projectId, user.chat_id],
    );
    return res.rows[0]?.role ?? null;
  }

  private async getAccessibleProjects(
    user: TelegramUserRow,
  ): Promise<
    Array<{
      id: string;
      name: string;
      status: string;
      dev_branch: string;
      current_milestone: string | null;
      access: EffectiveProjectRole;
    }>
  > {
    if (user.status !== 'approved') return [];
    if (user.is_admin === 1) {
      const res = await query<any>(
        `SELECT id, name, status, dev_branch, current_milestone
         FROM projects
         ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, updated_at DESC`,
      );
      return res.rows.map((p) => ({ ...p, access: 'system_admin' as const }));
    }

    const res = await query<any>(
      `SELECT p.id, p.name, p.status, p.dev_branch, p.current_milestone, perm.role AS access
       FROM projects p
       JOIN telegram_project_permissions perm ON perm.project_id = p.id
       WHERE perm.chat_id = $1
       ORDER BY CASE WHEN p.status = 'ACTIVE' THEN 0 ELSE 1 END, p.updated_at DESC`,
      [user.chat_id],
    );
    return res.rows;
  }

  private async getActiveProjectForUser(
    user: TelegramUserRow,
  ): Promise<{ project: any; access: EffectiveProjectRole } | null> {
    const accessible = await this.getAccessibleProjects(user);
    if (accessible.length === 0) return null;

    const chosen =
      (user.active_project_id && accessible.find((p) => p.id === user.active_project_id)) ||
      accessible[0];
    return { project: chosen, access: chosen.access };
  }

  /**
   * Returns executives (Project Admins + System Admin) who should receive
   * Human Approvals and Write-User Approval Requests for a project.
   * - Project Admins ALWAYS receive them (cannot mute approvals).
   * - Primary System Admin receives them UNLESS they enabled `mute_all = 1`.
   */
  private async getProjectExecutiveRecipients(projectId: string): Promise<TelegramUserRow[]> {
    const res = await query<TelegramUserRow>(
      `SELECT DISTINCT u.*
       FROM telegram_users u
       LEFT JOIN telegram_project_permissions p
         ON p.chat_id = u.chat_id AND p.project_id = $1
       WHERE u.status = 'approved'
         AND (
           (u.is_admin = 1 AND COALESCE(u.mute_all, 0) = 0)
           OR p.role = 'project_admin'
         )`,
      [projectId],
    );
    return res.rows;
  }

  // --- Telegram Bot API helpers ---

  private async apiCall<T = any>(
    method: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T | null> {
    if (!this.botToken) return null;
    const url = `https://api.telegram.org/bot${this.botToken}/${method}`;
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
        { command: 'my_tasks', description: 'کارهای انسانی (Human Action Tasks) منتظر' },
        { command: 'approvals', description: 'تاییدهای انسانی منتظر' },
        { command: 'pause', description: 'توقف پروژه (یا ارسال درخواست توقف)' },
        { command: 'resume', description: 'ادامه پروژه (یا ارسال درخواست ادامه)' },
        { command: 'refine', description: 'ریفاین خودکار / درخواست ریفاین' },
        { command: 'notify', description: 'روشن/خاموش کردن اعلان‌های شخصی' },
      ],
    });
  }

  async sendMessage(
    chatId: string | number,
    text: string,
    buttons?: TelegramInlineButton[][],
  ): Promise<number | null> {
    const chunks = splitTelegramText(text);
    let lastMsgId: number | null = null;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const sent = await this.apiCall<{ message_id: number }>('sendMessage', {
        chat_id: String(chatId),
        text: chunks[i],
        disable_web_page_preview: true,
        ...(isLast && buttons && buttons.length > 0
          ? { reply_markup: { inline_keyboard: buttons } }
          : {}),
      });
      if (sent?.message_id) lastMsgId = sent.message_id;
    }
    return lastMsgId;
  }

  /**
   * Sends general project notifications ONLY to approved users who:
   * - have access to `projectId` (or are System Admin)
   * - have their personal `notifications_enabled = 1`
   * - do NOT have `mute_all = 1`
   */
  async broadcastProjectNotification(
    projectId: string | null | undefined,
    text: string,
    buttons?: TelegramInlineButton[][],
  ): Promise<void> {
    if (!this.isConfigured()) return;
    const res = projectId
      ? await query<{ chat_id: string }>(
          `SELECT DISTINCT u.chat_id
           FROM telegram_users u
           LEFT JOIN telegram_project_permissions p
             ON p.chat_id = u.chat_id AND p.project_id = $1
           WHERE u.status = 'approved'
             AND COALESCE(u.notifications_enabled, 0) = 1
             AND COALESCE(u.mute_all, 0) = 0
             AND (u.is_admin = 1 OR p.chat_id IS NOT NULL)`,
          [projectId],
        )
      : await query<{ chat_id: string }>(
          `SELECT chat_id FROM telegram_users
           WHERE status = 'approved'
             AND COALESCE(notifications_enabled, 0) = 1
             AND COALESCE(mute_all, 0) = 0`,
        );

    for (const row of res.rows) {
      await this.sendMessage(row.chat_id, text, buttons).catch((err) => {
        logger.warn({ err, chatId: row.chat_id }, 'Failed to send Telegram notification');
      });
    }
  }

  private async lockAllSentCards(refs: SentMessageRef[], statusFooter: string): Promise<void> {
    for (const ref of refs) {
      await this.apiCall('editMessageText', {
        chat_id: ref.chatId,
        message_id: ref.messageId,
        text: `${ref.baseText}\n\n${statusFooter}`.slice(0, 4000),
      }).catch(() => {});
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
        this.lastError = null;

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
          this.lastError = msg;
          logger.debug({ err: msg, backoffMs }, 'Telegram poll retry');
        }
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(30_000, backoffMs * 2);
      }
    }
  }

  private async onLiveEvent(evt: LiveEvent): Promise<void> {
    if (!this.isConfigured()) return;

    if (evt.type === 'approval.created') {
      const approvalId = String(evt.payload?.id || '');
      if (!approvalId) return;
      await this.sendApprovalCard(approvalId);
      return;
    }

    if (evt.type === 'project.updated' && evt.payload?.councilId) {
      const councilId = String(evt.payload.councilId);
      const status = String(evt.payload.councilStatus || '');
      const target = this.pendingCouncilTargets.get(councilId);
      if (!target) return;

      if (status === 'awaiting_user') {
        this.pendingCouncilTargets.delete(councilId);
        await this.deliverCouncilReport(councilId, target.projectId, target.requesterChatId);
      } else if (status === 'failed') {
        this.pendingCouncilTargets.delete(councilId);
        const detail = await councilService.getSessionDetail(councilId);
        const errText = `❌ ریفاین خودکار (شورا) با خطا مواجه شد:\n${detail?.session.last_error || 'خطای نامشخص'}`;
        if (target.requesterChatId) {
          await this.sendMessage(target.requesterChatId, errText).catch(() => {});
        }
        const execs = await this.getProjectExecutiveRecipients(target.projectId);
        for (const ex of execs) {
          if (ex.chat_id !== target.requesterChatId) {
            await this.sendMessage(ex.chat_id, errText).catch(() => {});
          }
        }
      }
    }
  }

  private async sendApprovalCard(
    approvalId: string,
    targetChatId?: string,
    canApprove = true,
  ): Promise<void> {
    const res = await query<any>(
      `SELECT a.*, p.name AS project_name, t.task_key, t.title AS task_title
       FROM human_approvals a
       JOIN projects p ON p.id = a.project_id
       LEFT JOIN tasks t ON t.id = a.task_id
       WHERE a.id = $1`,
      [approvalId],
    );
    const a = res.rows[0];
    if (!a || a.status !== 'pending') return;

    const isHumanAction = Boolean(a.payload?.isHumanActionTask);
    const text = [
      isHumanAction
        ? `📋 کار انسانی مورد نیاز (Human Action Task)`
        : `🛑 تایید انسانی لازم است (Human Approval)`,
      `📁 پروژه: ${a.project_name}`,
      ...(a.task_key ? [`📌 تسک: ${a.task_key} — ${a.task_title || ''}`] : []),
      ...(isHumanAction ? [`👤 مجری: انسان (Human)`] : [`🔖 نوع: ${a.gate_type}`]),
      `📝 عنوان: ${a.title}`,
      '',
      String(a.description || '').slice(0, 1800),
    ].join('\n');

    const buttons: TelegramInlineButton[][] = [
      [
        {
          text: isHumanAction ? '✅ انجام شد (تکمیل تسک)' : '✅ تایید و ادامه کار',
          callback_data: `apr:ok:${a.id}`,
        },
        {
          text: isHumanAction ? '✍️ ثبت نتیجه و تکمیل' : '✍️ پاسخ متنی به ایجنت',
          callback_data: `apr:reply:${a.id}`,
        },
      ],
      [
        { text: '👤 اساین به هم‌تیمی', callback_data: `apr:assign:${a.id}` },
        { text: '❌ رد کردن (با دلیل)', callback_data: `apr:no:${a.id}` },
      ],
    ];

    // If auto-routed directly to a sticky teammate on the same thread, send ONLY to that teammate (zero admin spam!)
    if (!targetChatId && a.routed_directly === 1 && a.assigned_to_chat_id) {
      await this.sendDelegatedQuestionToTeammate(a, a.assigned_to_chat_id, true);
      return;
    }

    if (targetChatId) {
      const msgId = await this.sendMessage(targetChatId, text, canApprove ? buttons : undefined);
      if (canApprove && msgId) {
        const list = this.approvalMessageRefs.get(approvalId) || [];
        list.push({ chatId: targetChatId, messageId: msgId, baseText: text });
        this.approvalMessageRefs.set(approvalId, list);
      }
      return;
    }

    const recipients = await this.getProjectExecutiveRecipients(a.project_id);
    const refs: SentMessageRef[] = [];
    for (const u of recipients) {
      const msgId = await this.sendMessage(u.chat_id, text, buttons).catch(() => null);
      if (msgId) refs.push({ chatId: u.chat_id, messageId: msgId, baseText: text });
    }
    if (refs.length > 0) {
      this.approvalMessageRefs.set(approvalId, refs);
    }
  }

  private async deliverCouncilReport(
    councilId: string,
    projectId: string,
    requesterChatId?: string,
  ): Promise<void> {
    const detail = await councilService.getSessionDetail(councilId);
    if (!detail) return;
    const { session } = detail;
    const notes = await listCouncilNotes(councilId);

    const notesSection =
      notes.length > 0
        ? [
            '',
            '━━━━━━━━━━━━━━━━━━━━',
            `📌 نوت‌های ثبت‌شده (${notes.length}):`,
            ...notes.map((n) => `• ${n.author_name} (${n.author_role}): ${n.note_text}`),
          ].join('\n')
        : '';

    const body = [
      `🏛 گزارش ریفاین خودکار (صورتجلسه) آماده شد!`,
      `📌 موضوع: ${session.title}`,
      `🔄 راند: ${session.current_round}`,
      `━━━━━━━━━━━━━━━━━━━━`,
      '',
      session.minutes_markdown || '(گزارشی تولید نشد)',
      notesSection,
    ].join('\n');

    const execButtons: TelegramInlineButton[][] = [
      [
        { text: '📄 تایید و تولید داکیومنت‌ها', callback_data: `cnc:docs:${councilId}` },
        { text: '🗺 سینک با Roadmap', callback_data: `cnc:roadmap:${councilId}` },
      ],
      [
        { text: '🔄 ادامه / ری-ریفاین (با نوت‌ها)', callback_data: `cnc:reref:${councilId}` },
        { text: '📝 افزودن نوت', callback_data: `cnc:note:${councilId}` },
      ],
      [
        { text: `📌 مشاهده نوت‌ها (${notes.length})`, callback_data: `cnc:notes:${councilId}` },
        { text: '🏠 منوی اصلی', callback_data: 'menu:home' },
      ],
    ];

    const writeButtons: TelegramInlineButton[][] = [
      [
        { text: '📝 افزودن نوت روی صورتجلسه', callback_data: `cnc:note:${councilId}` },
        { text: `📌 مشاهده نوت‌ها (${notes.length})`, callback_data: `cnc:notes:${councilId}` },
      ],
      [{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }],
    ];

    const sentChats = new Set<string>();
    const execs = await this.getProjectExecutiveRecipients(projectId);
    for (const ex of execs) {
      sentChats.add(ex.chat_id);
      await this.sendMessage(ex.chat_id, body, execButtons).catch(() => {});
    }

    if (requesterChatId && !sentChats.has(requesterChatId)) {
      await this.sendMessage(
        requesterChatId,
        `${body}\n\nℹ️ شما می‌توانید روی این صورتجلسه نوت بگذارید؛ تصمیم نهایی (تولید داکیومنت / ادامه ریفاین) توسط ادمین پروژه انجام می‌شود.`,
        writeButtons,
      ).catch(() => {});
    }
  }

  private async handlePairingRequest(
    chatId: string,
    from: NonNullable<TelegramUpdate['message']>['from'],
    payload: string,
  ): Promise<void> {
    const expected = `pair_${this.pairCode}`;
    if (payload !== expected) {
      await this.sendMessage(
        chatId,
        '❌ لینک دعوت نامعتبر یا منقضی شده است. لینک جدید را از داشبورد Beethoven بگیرید.',
      );
      return;
    }

    const existing = await this.getUser(chatId);
    if (existing) {
      if (existing.status === 'approved') {
        await this.sendMessage(chatId, '✅ حساب شما از قبل تایید شده است. /menu را بزنید.');
        return;
      }
      await query(
        `UPDATE telegram_users
         SET status = 'pending', username = $1, first_name = $2, last_name = $3, updated_at = NOW()
         WHERE chat_id = $4`,
        [from?.username ?? null, from?.first_name ?? null, from?.last_name ?? null, chatId],
      );
    } else {
      await query(
        `INSERT INTO telegram_users
           (chat_id, username, first_name, last_name, status, role, is_admin, notifications_enabled, mute_all)
         VALUES ($1, $2, $3, $4, 'pending', 'readonly', 0, 0, 0)`,
        [chatId, from?.username ?? null, from?.first_name ?? null, from?.last_name ?? null],
      );
    }

    await this.sendMessage(
      chatId,
      [
        '⏳ درخواست عضویت شما در Beethoven ثبت شد!',
        '',
        'ادمین باید در صفحه Telegram Bot داشبورد عضویت شما را تایید کند و سپس از تنظیمات هر پروژه سطح دسترسی شما (Read-Only / Write / Project Admin) را تعیین کند.',
      ].join('\n'),
    );
  }

  private async handleUpdate(upd: TelegramUpdate): Promise<void> {
    if (upd.callback_query) {
      await this.handleCallback(upd.callback_query);
      return;
    }

    const msg = upd.message;
    if (!msg?.text) return;
    const chatId = String(msg.chat.id);
    const text = msg.text.trim();

    const [rawCmd, ...rest] = text.split(/\s+/);
    const cmd = rawCmd.split('@')[0].toLowerCase();
    const arg = rest.join(' ').trim();

    if (cmd === '/start' && arg.startsWith('pair_')) {
      await this.handlePairingRequest(chatId, msg.from, arg);
      return;
    }

    const user = await this.getUser(chatId);
    if (!user) {
      await this.sendMessage(
        chatId,
        '🔒 دسترسی ثبت نشده است. لطفاً از طریق لینک دعوت داخل داشبورد Beethoven وارد شوید.',
      );
      return;
    }
    if (user.status === 'pending') {
      await this.sendMessage(
        chatId,
        '⏳ درخواست عضویت شما هنوز در انتظار تایید ادمین در داشبورد Beethoven است.',
      );
      return;
    }
    if (user.status === 'rejected') return;

    if (msg.from) {
      void query(
        `UPDATE telegram_users SET username = $1, first_name = $2, last_name = $3 WHERE chat_id = $4`,
        [msg.from.username ?? null, msg.from.first_name ?? null, msg.from.last_name ?? null, chatId],
      ).catch(() => {});
    }

    // Handle pending interactive text input
    if (!text.startsWith('/')) {
      const pending = this.pendingInputByChat.get(chatId);
      if (pending) {
        this.pendingInputByChat.delete(chatId);
        await this.handlePendingTextInput(chatId, user, pending, text);
        return;
      }
    }

    switch (cmd) {
      case '/start':
      case '/menu':
        await this.sendMainMenu(chatId, user);
        break;
      case '/status':
        await this.sendStatusReport(chatId, user);
        break;
      case '/approvals':
        await this.sendPendingApprovals(chatId, user);
        break;
      case '/my_tasks':
      case '/my-tasks':
        await this.sendHumanActionTasks(chatId, user);
        break;
      case '/pause':
        await this.handlePauseResumeAction(chatId, user, 'pause');
        break;
      case '/resume':
        await this.handlePauseResumeAction(chatId, user, 'resume');
        break;
      case '/notify':
        await this.handleTogglePersonalNotifications(chatId, user);
        break;
      case '/refine': {
        const active = await this.getActiveProjectForUser(user);
        if (!active) {
          await this.sendNoProjectAccess(chatId);
          return;
        }
        if (!canWriteProject(active.access)) {
          await this.sendWriteDenied(chatId);
          return;
        }
        if (arg) {
          await this.handleRefineSubmission(chatId, user, active.project.id, active.access, arg);
        } else {
          await this.promptForRefineTopic(chatId, active.project, active.access);
        }
        break;
      }
      default:
        await this.sendMainMenu(chatId, user);
        break;
    }
  }

  private async handlePendingTextInput(
    chatId: string,
    user: TelegramUserRow,
    pending: PendingInputMode,
    text: string,
  ): Promise<void> {
    const role = await this.getUserProjectRole(user, pending.projectId);

    if (pending.kind === 'refine_topic') {
      if (!canWriteProject(role)) {
        await this.sendWriteDenied(chatId);
        return;
      }
      await this.handleRefineSubmission(chatId, user, pending.projectId, role, text);
      return;
    }

    if (pending.kind === 'council_note') {
      if (!canWriteProject(role)) {
        await this.sendWriteDenied(chatId);
        return;
      }
      await addCouncilNote({
        councilId: pending.councilId,
        projectId: pending.projectId,
        authorChatId: chatId,
        authorName: userDisplayName(user),
        authorRole: role || 'write',
        noteText: text,
      });
      await this.sendMessage(
        chatId,
        '📝 نوت شما با موفقیت روی صورتجلسه و در Audit Log ثبت شد و به ادمین پروژه اطلاع داده شد.',
        [[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]],
      );
      // Notify project executives with the note
      const execs = await this.getProjectExecutiveRecipients(pending.projectId);
      for (const ex of execs) {
        if (ex.chat_id === chatId) continue;
        await this.sendMessage(
          ex.chat_id,
          `📝 نوت جدید روی صورتجلسه از ${userDisplayName(user)} (${role}):\n\n"${text}"`,
          [
            [
              { text: '🔄 ری-ریفاین با نوت‌ها', callback_data: `cnc:reref:${pending.councilId}` },
              { text: '📄 تولید داکیومنت', callback_data: `cnc:docs:${pending.councilId}` },
            ],
          ],
        ).catch(() => {});
      }
      return;
    }

    if (pending.kind === 'council_rerefine') {
      if (!isProjectExecutive(role)) {
        await this.sendMessage(
          chatId,
          '🔒 فقط ادمین پروژه یا ادمین سیستم می‌تواند راند بعدی ریفاین را اجرا کند.',
        );
        return;
      }
      await this.executeCouncilReRefine(chatId, user, pending.councilId, pending.projectId, role!, text);
      return;
    }

    if (pending.kind === 'reject_approval') {
      await this.finalizeHumanApproval(chatId, user, pending.approvalId, 'rejected', text);
      return;
    }

    if (pending.kind === 'reject_request') {
      await this.finalizeWriteRequest(chatId, user, pending.requestId, 'rejected', text);
      return;
    }

    if (pending.kind === 'reply_approval') {
      const resMsg = await this.finalizeHumanApproval(
        chatId,
        user,
        pending.approvalId,
        'approved',
        undefined,
        text,
      );
      await this.sendMessage(chatId, `${resMsg}\nپاسخ شما برای ایجنت ارسال شد و تسک ادامه پیدا کرد.`);
      return;
    }

    if (pending.kind === 'approval_draft') {
      const aprRes = await query<any>(
        `SELECT id, project_id, status, assigned_to_chat_id FROM human_approvals WHERE id = $1`,
        [pending.approvalId],
      );
      const a = aprRes.rows[0];
      if (!a || a.status !== 'pending' || a.assigned_to_chat_id !== chatId) {
        await this.sendMessage(chatId, 'این سوال دیگر فعال یا به شما اساین نیست.');
        return;
      }
      const authorName = userDisplayName(user);
      await query(
        `UPDATE human_approvals
         SET draft_response = $1, draft_by_chat_id = $2, draft_by_name = $3, draft_submitted_at = NOW()
         WHERE id = $4`,
        [text, chatId, authorName, pending.approvalId],
      );
      await recordTelegramAudit({
        projectId: a.project_id,
        actorChatId: chatId,
        actorName: authorName,
        actorRole: role || 'readonly',
        actionType: 'approval_draft',
        targetId: pending.approvalId,
        decision: 'note',
        content: text,
      });
      await this.sendMessage(
        chatId,
        '✅ پاسخ شما ثبت و برای بررسی ادمین پروژه ارسال شد. پس از تایید ادمین به ایجنت تحویل داده می‌شود.',
      );
      await this.sendDraftReviewToAdmins(pending.approvalId);
      return;
    }

    if (pending.kind === 'edit_draft') {
      const resMsg = await this.finalizeHumanApproval(
        chatId,
        user,
        pending.approvalId,
        'approved',
        'Edited teammate draft before sending to agent',
        text,
      );
      await this.sendMessage(chatId, `${resMsg}\nپاسخ ویرایش‌شده برای ایجنت ارسال شد!`);
      return;
    }

    if (pending.kind === 'clarify_draft') {
      if (!isProjectExecutive(role)) {
        await this.sendMessage(chatId, '🔒 فقط ادمین پروژه یا ادمین سیستم');
        return;
      }
      try {
        await this.requestDraftClarification({
          approvalId: pending.approvalId,
          clarificationText: text,
          actorName: userDisplayName(user),
          actorChatId: chatId,
          actorRole: role!,
        });
        await this.sendMessage(chatId, '↩️ درخواست شفاف‌سازی برای هم‌تیمی ارسال شد.');
      } catch (err) {
        await this.sendMessage(
          chatId,
          `❌ خطا: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private async sendNoProjectAccess(chatId: string): Promise<void> {
    await this.sendMessage(
      chatId,
      '📁 هنوز به هیچ پروژه‌ای دسترسی ندارید. ادمین باید از بخش Project Settings دسترسی شما به پروژه را فعال کند.',
    );
  }

  private async sendWriteDenied(chatId: string): Promise<void> {
    await this.sendMessage(
      chatId,
      '🔒 دسترسی شما روی این پروژه Read-Only است. برای انجام این عملیات نیاز به دسترسی Write یا Project Admin دارید.',
    );
  }

  // --- Write Request Creation & Resolution (First-Decision Lock + Audit) ---

  private async createWriteApprovalRequest(params: {
    projectId: string;
    requestType: 'refine_start' | 'pause_project' | 'resume_project';
    requester: TelegramUserRow;
    requesterRole: EffectiveProjectRole;
    payload?: Record<string, unknown>;
    summaryText: string;
  }): Promise<void> {
    const id = crypto.randomUUID();
    const requesterName = userDisplayName(params.requester);
    const pRes = await query<{ name: string }>(`SELECT name FROM projects WHERE id = $1`, [
      params.projectId,
    ]);
    const projectName = pRes.rows[0]?.name || params.projectId;

    await query(
      `INSERT INTO telegram_requests
         (id, project_id, request_type, requester_chat_id, requester_name, payload, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending')`,
      [
        id,
        params.projectId,
        params.requestType,
        params.requester.chat_id,
        requesterName,
        JSON.stringify(params.payload ?? {}),
      ],
    );

    const actionType =
      params.requestType === 'refine_start'
        ? 'refine_request'
        : params.requestType === 'pause_project'
          ? 'pause_request'
          : 'resume_request';

    await recordTelegramAudit({
      projectId: params.projectId,
      actorChatId: params.requester.chat_id,
      actorName: requesterName,
      actorRole: params.requesterRole || 'write',
      actionType,
      targetId: id,
      decision: 'requested',
      content: params.summaryText,
    });

    const titleMap = {
      refine_start: '🏛 درخواست شروع ریفاین خودکار (شورا)',
      pause_project: '⏸ درخواست توقف پروژه (Pause)',
      resume_project: '▶️ درخواست ادامه پروژه (Resume)',
    };

    const cardText = [
      titleMap[params.requestType],
      `📁 پروژه: ${projectName}`,
      `👤 درخواست‌دهنده: ${requesterName} (Write)`,
      ...(params.summaryText ? ['', `📝 جزئیات:\n${params.summaryText}`] : []),
    ].join('\n');

    const buttons: TelegramInlineButton[][] = [
      [
        { text: '✅ تایید و اجرا', callback_data: `req:ok:${id}` },
        { text: '❌ رد کردن (با دلیل)', callback_data: `req:no:${id}` },
      ],
    ];

    const execs = await this.getProjectExecutiveRecipients(params.projectId);
    const sentRefs: SentMessageRef[] = [];
    for (const ex of execs) {
      const msgId = await this.sendMessage(ex.chat_id, cardText, buttons).catch(() => null);
      if (msgId) sentRefs.push({ chatId: ex.chat_id, messageId: msgId, baseText: cardText });
    }

    if (sentRefs.length > 0) {
      await query(`UPDATE telegram_requests SET telegram_messages = $1 WHERE id = $2`, [
        JSON.stringify(sentRefs),
        id,
      ]);
    }

    await this.sendMessage(
      params.requester.chat_id,
      `⏳ درخواست شما برای ادمین پروژه «${projectName}» ارسال شد و در Audit Log ثبت گردید. به محض تایید یا رد، نتیجه به شما اطلاع داده می‌شود.`,
      [[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]],
    );
  }

  private async finalizeWriteRequest(
    actorChatId: string,
    actor: TelegramUserRow,
    requestId: string,
    decision: 'approved' | 'rejected',
    reason?: string,
  ): Promise<string> {
    const res = await query<any>(`SELECT * FROM telegram_requests WHERE id = $1`, [requestId]);
    const req = res.rows[0];
    if (!req) return 'درخواست پیدا نشد';

    const role = await this.getUserProjectRole(actor, req.project_id);
    if (!isProjectExecutive(role)) {
      return '🔒 فقط ادمین پروژه یا ادمین سیستم می‌تواند تصمیم بگیرد';
    }

    if (req.status !== 'pending') {
      return `این درخواست قبلاً توسط ${req.resolved_by_name || 'ادمین'} تصمیم‌گیری شده است.`;
    }

    const actorName = userDisplayName(actor);
    const upd = await query(
      `UPDATE telegram_requests
       SET status = $1, resolved_by_chat_id = $2, resolved_by_name = $3,
           resolved_by_role = $4, decision_reason = $5, resolved_at = NOW()
       WHERE id = $6 AND status = 'pending'`,
      [decision, actorChatId, actorName, role, reason || null, requestId],
    );
    if ((upd.rowCount ?? 0) === 0) {
      return 'این درخواست هم‌زمان توسط ادمین دیگری تصمیم‌گیری شد.';
    }

    const actionType =
      req.request_type === 'refine_start'
        ? 'refine_decision'
        : req.request_type === 'pause_project'
          ? 'pause_decision'
          : 'resume_decision';

    const payload =
      typeof req.payload === 'string'
        ? (() => {
            try {
              return JSON.parse(req.payload);
            } catch {
              return {};
            }
          })()
        : (req.payload ?? {});

    await recordTelegramAudit({
      projectId: req.project_id,
      actorChatId,
      actorName,
      actorRole: role!,
      actionType,
      targetId: requestId,
      decision,
      content: reason || payload.topic || '',
      metadata: { requesterName: req.requester_name, requestType: req.request_type },
    });

    // Lock all admins' cards (First-Decision Lock)
    let refs: SentMessageRef[] = [];
    try {
      refs = JSON.parse(req.telegram_messages || '[]');
    } catch {
      refs = [];
    }
    const footer =
      decision === 'approved'
        ? `✅ تایید شد توسط ${actorName} (${role})`
        : `❌ رد شد توسط ${actorName} (${role})${reason ? `\nدلیل: ${reason}` : ''}`;
    await this.lockAllSentCards(refs, footer);

    // Execute approved action or notify requester on rejection
    if (decision === 'rejected') {
      await this.sendMessage(
        req.requester_chat_id,
        `❌ درخواست شما توسط ${actorName} رد شد.${reason ? `\n📝 دلیل: ${reason}` : ''}`,
      ).catch(() => {});
      return '❌ رد شد';
    }

    if (req.request_type === 'pause_project' && this.engine) {
      await this.engine.pauseProject(req.project_id);
      await this.sendMessage(
        req.requester_chat_id,
        `✅ درخواست توقف پروژه توسط ${actorName} تایید و اجرا شد (PAUSED).`,
      ).catch(() => {});
    } else if (req.request_type === 'resume_project' && this.engine) {
      await this.engine.resumeProject(req.project_id);
      await this.sendMessage(
        req.requester_chat_id,
        `✅ درخواست ادامه پروژه توسط ${actorName} تایید و اجرا شد (ACTIVE).`,
      ).catch(() => {});
    } else if (req.request_type === 'refine_start') {
      const topic = String(payload.topic || 'Refinement');
      const session = await councilService.createAndStartSession({
        projectId: req.project_id,
        topic,
        selectedRoles: ['mastermind', 'product_manager', 'cto_architect', 'qa_security'],
      });
      await query(`UPDATE telegram_requests SET council_id = $1 WHERE id = $2`, [
        session.id,
        requestId,
      ]);
      this.pendingCouncilTargets.set(session.id, {
        projectId: req.project_id,
        requesterChatId: req.requester_chat_id,
      });
      await this.sendMessage(
        req.requester_chat_id,
        `✅ درخواست ریفاین شما توسط ${actorName} تایید شد!\n🏛 شورا روی موضوع «${session.title}» شروع به کار کرد و گزارش به محض آماده شدن ارسال می‌شود.`,
      ).catch(() => {});
    }

    return '✅ تایید و اجرا شد';
  }

  private async finalizeHumanApproval(
    actorChatId: string,
    actor: TelegramUserRow,
    approvalId: string,
    decision: 'approved' | 'rejected',
    reason?: string,
    humanResponse?: string,
  ): Promise<string> {
    if (!this.engine) return 'خطای داخلی';
    const aprRes = await query<{
      project_id: string;
      status: string;
      title: string;
      draft_response: string | null;
      draft_by_chat_id: string | null;
      assigned_to_chat_id: string | null;
    }>(
      `SELECT project_id, status, title, draft_response, draft_by_chat_id, assigned_to_chat_id
       FROM human_approvals WHERE id = $1`,
      [approvalId],
    );
    const apr = aprRes.rows[0];
    if (!apr) return 'درخواست تایید پیدا نشد';
    if (apr.status !== 'pending') return 'این مورد قبلاً تصمیم‌گیری شده است.';

    const role = await this.getUserProjectRole(actor, apr.project_id);
    if (!isProjectExecutive(role)) {
      return '🔒 فقط ادمین سیستم یا ادمین این پروژه می‌تواند تایید انسانی انجام دهد';
    }

    const actorName = userDisplayName(actor);
    const finalResponse = humanResponse?.trim() || undefined;
    const note = reason
      ? `Resolved via Telegram by ${actorName} (${role}): ${reason}`
      : `Resolved via Telegram by ${actorName} (${role})`;

    await this.engine.resolveApproval(approvalId, decision, note, finalResponse);
    await recordTelegramAudit({
      projectId: apr.project_id,
      actorChatId,
      actorName,
      actorRole: role!,
      actionType: 'human_approval',
      targetId: approvalId,
      decision,
      content: finalResponse || reason || apr.title,
    });

    const refs = this.approvalMessageRefs.get(approvalId) || [];
    this.approvalMessageRefs.delete(approvalId);
    const footer =
      decision === 'approved'
        ? `✅ تایید شد توسط ${actorName} (${role}) — کار ادامه پیدا کرد.${finalResponse ? `\n📝 پاسخ ارسالی: ${finalResponse.slice(0, 400)}` : ''}`
        : `❌ رد شد توسط ${actorName} (${role})${reason ? `\nدلیل: ${reason}` : ''}`;
    await this.lockAllSentCards(refs, footer);

    const teammateChat = apr.draft_by_chat_id || apr.assigned_to_chat_id;
    if (teammateChat && teammateChat !== actorChatId) {
      await this.sendMessage(
        teammateChat,
        decision === 'approved'
          ? `✅ پاسخ شما روی «${apr.title}» توسط ${actorName} تایید و برای ایجنت ارسال شد!`
          : `❌ درخواست «${apr.title}» توسط ${actorName} رد شد.${reason ? `\nدلیل: ${reason}` : ''}`,
      ).catch(() => {});
    }

    return decision === 'approved' ? '✅ تایید شد' : '❌ رد شد';
  }

  private async handleCallback(cb: NonNullable<TelegramUpdate['callback_query']>): Promise<void> {
    const chatId = cb.message?.chat.id ? String(cb.message.chat.id) : '';
    const answer = (text?: string) =>
      this.apiCall('answerCallbackQuery', {
        callback_query_id: cb.id,
        ...(text ? { text } : {}),
      }).catch(() => {});

    const user = chatId ? await this.getUser(chatId) : null;
    if (!user || user.status !== 'approved') {
      await answer('دسترسی تایید نشده است');
      return;
    }

    const data = cb.data || '';

    if (data === 'menu:home') {
      await answer();
      await this.sendMainMenu(chatId, user);
      return;
    }
    if (data === 'menu:status') {
      await answer('در حال دریافت وضعیت...');
      await this.sendStatusReport(chatId, user);
      return;
    }
    if (data === 'menu:approvals') {
      await answer();
      await this.sendPendingApprovals(chatId, user);
      return;
    }
    if (data === 'menu:my_tasks') {
      await answer();
      await this.sendHumanActionTasks(chatId, user);
      return;
    }
    if (data === 'menu:projects') {
      await answer();
      await this.sendProjectSelector(chatId, user);
      return;
    }
    if (data.startsWith('proj:')) {
      const projectId = data.slice(5);
      const role = await this.getUserProjectRole(user, projectId);
      if (!role) {
        await answer('به این پروژه دسترسی ندارید');
        return;
      }
      await query(`UPDATE telegram_users SET active_project_id = $1 WHERE chat_id = $2`, [
        projectId,
        chatId,
      ]);
      user.active_project_id = projectId;
      await answer('پروژه فعال تغییر کرد');
      await this.sendMainMenu(chatId, user);
      return;
    }
    if (data === 'menu:cancel_input') {
      this.pendingInputByChat.delete(chatId);
      await answer('لغو شد');
      await this.sendMainMenu(chatId, user);
      return;
    }
    if (data === 'menu:toggle_notify') {
      const next = user.notifications_enabled === 1 ? 0 : 1;
      await query(`UPDATE telegram_users SET notifications_enabled = $1 WHERE chat_id = $2`, [
        next,
        chatId,
      ]);
      user.notifications_enabled = next;
      await answer(next === 1 ? 'اعلان‌های شخصی روشن شد 🔔' : 'اعلان‌های شخصی خاموش شد 🔕');
      await this.sendMainMenu(chatId, user);
      return;
    }
    if (data === 'menu:toggle_mute_all') {
      if (user.is_admin !== 1) {
        await answer('🔒 فقط ادمین اصلی سیستم می‌تواند همه پروژه ها را کامل ساکت کند');
        return;
      }
      const next = user.mute_all === 1 ? 0 : 1;
      await query(`UPDATE telegram_users SET mute_all = $1 WHERE chat_id = $2`, [next, chatId]);
      user.mute_all = next;
      await answer(next === 1 ? '🔇 حالت سکوت کامل فعال شد' : '🔊 حالت سکوت کامل غیرفعال شد');
      await this.sendMainMenu(chatId, user);
      return;
    }
    if (data === 'menu:pause') {
      await answer();
      await this.handlePauseResumeAction(chatId, user, 'pause');
      return;
    }
    if (data === 'menu:resume') {
      await answer();
      await this.handlePauseResumeAction(chatId, user, 'resume');
      return;
    }
    if (data === 'menu:refine') {
      const active = await this.getActiveProjectForUser(user);
      if (!active || !canWriteProject(active.access)) {
        await answer('🔒 نیاز به دسترسی Write روی این پروژه دارید');
        return;
      }
      await answer();
      await this.promptForRefineTopic(chatId, active.project, active.access);
      return;
    }

    // Human Approval callbacks: apr:ok | apr:reply | apr:assign | apr:to | apr:reclaim | apr:draft | apr:ok_draft | apr:edit_draft | apr:clarify | apr:no | apr:no_now
    if (data.startsWith('apr:')) {
      const parts = data.split(':');
      const action = parts[1];
      const approvalId = parts[2];
      if (!approvalId) return;

      if (action === 'ok') {
        const resMsg = await this.finalizeHumanApproval(chatId, user, approvalId, 'approved');
        await answer(resMsg);
        return;
      }
      if (action === 'no_now') {
        this.pendingInputByChat.delete(chatId);
        const resMsg = await this.finalizeHumanApproval(chatId, user, approvalId, 'rejected');
        await answer(resMsg);
        return;
      }
      if (action === 'draft') {
        const aprRes = await query<{
          project_id: string;
          status: string;
          assigned_to_chat_id: string | null;
          title: string;
        }>(
          `SELECT project_id, status, assigned_to_chat_id, title FROM human_approvals WHERE id = $1`,
          [approvalId],
        );
        const apr = aprRes.rows[0];
        if (!apr || apr.status !== 'pending' || apr.assigned_to_chat_id !== chatId) {
          await answer('این سوال دیگر فعال یا به شما اساین نیست');
          return;
        }
        this.pendingInputByChat.set(chatId, {
          kind: 'approval_draft',
          approvalId,
          projectId: apr.project_id,
        });
        await answer();
        await this.sendMessage(
          chatId,
          `✍️ پاسخ خودت برای «${apr.title}» رو بنویس و بفرست (ابتدا برای تایید ادمین پروژه می‌ره):`,
          [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
        );
        return;
      }

      // All other approval actions require Project Admin or System Admin
      const aprRes = await query<{
        project_id: string;
        status: string;
        title: string;
        draft_response: string | null;
      }>(
        `SELECT project_id, status, title, draft_response FROM human_approvals WHERE id = $1`,
        [approvalId],
      );
      const apr = aprRes.rows[0];
      if (!apr || apr.status !== 'pending') {
        await answer('این مورد قبلاً تصمیم‌گیری شده است.');
        return;
      }
      const role = await this.getUserProjectRole(user, apr.project_id);
      if (!isProjectExecutive(role)) {
        await answer('🔒 فقط ادمین سیستم یا ادمین پروژه');
        return;
      }

      if (action === 'reply') {
        this.pendingInputByChat.set(chatId, {
          kind: 'reply_approval',
          approvalId,
          projectId: apr.project_id,
        });
        await answer();
        await this.sendMessage(
          chatId,
          `✍️ پاسخ یا راهنمایی متنی خودت برای «${apr.title}» رو بنویس و بفرست (مستقیم به پرامپت ایجنت اضافه می‌شه و کار ادامه پیدا می‌کنه):`,
          [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
        );
        return;
      }

      if (action === 'assign') {
        const members = await this.getProjectPermissions(apr.project_id);
        const eligible = members.filter((m) => m.project_role !== 'none');
        if (eligible.length === 0) {
          await answer('هیچ عضوی روی این پروژه ثبت نشده است');
          return;
        }
        await answer();
        const btns: TelegramInlineButton[][] = eligible.map((m) => [
          {
            text: `👤 ${userDisplayName(m)} (${m.project_role})`,
            callback_data: `apr:to:${approvalId}:${m.chat_id}`,
          },
        ]);
        btns.push([{ text: '❌ انصراف', callback_data: 'menu:home' }]);
        await this.sendMessage(
          chatId,
          `کدام هم‌تیمی به «${apr.title}» جواب بدهد؟ (حتی اعضای Read-Only هم می‌تونن پیش‌نویس جواب بفرستن و بعد شما تایید کنید):`,
          btns,
        );
        return;
      }

      if (action === 'to') {
        const targetChatId = parts[3];
        if (!targetChatId) return;
        try {
          await this.assignApprovalToMember({
            approvalId,
            targetChatId,
            assignedByName: userDisplayName(user),
            assignedByChatId: chatId,
            assignedByRole: role!,
          });
          await answer('✅ سوال به هم‌تیمی اساین شد');
          await this.sendMessage(
            chatId,
            `✅ سوال «${apr.title}» به هم‌تیمی ارسال شد. به محض پاسخ دادن، پیش‌نویسش برای تایید شما می‌آید.`,
            [[{ text: '🔓 پس‌گرفتن و پاسخ خودم', callback_data: `apr:reclaim:${approvalId}` }]],
          );
        } catch (err) {
          await answer(err instanceof Error ? err.message.slice(0, 180) : 'خطا');
        }
        return;
      }

      if (action === 'reclaim') {
        try {
          await this.reclaimApproval({
            approvalId,
            actorName: userDisplayName(user),
            actorChatId: chatId,
            actorRole: role!,
          });
          await answer('🔓 سوال پس گرفته شد');
          await this.sendApprovalCard(approvalId, chatId, true);
        } catch (err) {
          await answer(err instanceof Error ? err.message.slice(0, 180) : 'خطا');
        }
        return;
      }

      if (action === 'ok_draft') {
        if (!apr.draft_response) {
          await answer('پیش‌نویس پاسخی وجود ندارد');
          return;
        }
        const resMsg = await this.finalizeHumanApproval(
          chatId,
          user,
          approvalId,
          'approved',
          'Approved teammate draft',
          apr.draft_response,
        );
        await answer(resMsg);
        return;
      }

      if (action === 'edit_draft') {
        this.pendingInputByChat.set(chatId, {
          kind: 'edit_draft',
          approvalId,
          projectId: apr.project_id,
        });
        await answer();
        await this.sendMessage(
          chatId,
          `✏️ متن نهایی و اصلاح‌شده‌ای که می‌خوای به ایجنت ارسال بشه رو بنویس و بفرست:\n\n(پیش‌نویس فعلی:\n${apr.draft_response || '—'})`,
          [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
        );
        return;
      }

      if (action === 'clarify') {
        this.pendingInputByChat.set(chatId, {
          kind: 'clarify_draft',
          approvalId,
          projectId: apr.project_id,
        });
        await answer();
        await this.sendMessage(
          chatId,
          '↩️ سوال یا نکته شفاف‌سازی خودت رو بنویس تا دوباره برای هم‌تیمی ارسال بشه:',
          [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
        );
        return;
      }

      if (action === 'no') {
        this.pendingInputByChat.set(chatId, {
          kind: 'reject_approval',
          approvalId,
          projectId: apr.project_id,
        });
        await answer();
        await this.sendMessage(
          chatId,
          '📝 دلیل رد کردن را بنویس و بفرست (در Audit Log ثبت می‌شود)، یا دکمه زیر را بزن:',
          [
            [
              { text: '❌ رد بدون دلیل', callback_data: `apr:no_now:${approvalId}` },
              { text: 'انصراف', callback_data: 'menu:cancel_input' },
            ],
          ],
        );
        return;
      }
    }

    // Write Request callbacks: req:ok:<id> | req:no:<id> | req:no_now:<id>
    if (data.startsWith('req:')) {
      const [, action, requestId] = data.split(':');
      if (!requestId) return;

      if (action === 'ok') {
        const resMsg = await this.finalizeWriteRequest(chatId, user, requestId, 'approved');
        await answer(resMsg);
        return;
      }
      if (action === 'no_now') {
        this.pendingInputByChat.delete(chatId);
        const resMsg = await this.finalizeWriteRequest(chatId, user, requestId, 'rejected');
        await answer(resMsg);
        return;
      }
      if (action === 'no') {
        const reqRes = await query<{ project_id: string; status: string }>(
          `SELECT project_id, status FROM telegram_requests WHERE id = $1`,
          [requestId],
        );
        const req = reqRes.rows[0];
        if (!req || req.status !== 'pending') {
          await answer('این درخواست قبلاً تصمیم‌گیری شده است.');
          return;
        }
        const role = await this.getUserProjectRole(user, req.project_id);
        if (!isProjectExecutive(role)) {
          await answer('🔒 فقط ادمین پروژه یا ادمین سیستم');
          return;
        }
        this.pendingInputByChat.set(chatId, {
          kind: 'reject_request',
          requestId,
          projectId: req.project_id,
        });
        await answer();
        await this.sendMessage(
          chatId,
          '📝 دلیل رد کردن این درخواست را بنویس (به درخواست‌دهنده ارسال و در Audit Log ثبت می‌شود):',
          [
            [
              { text: '❌ رد بدون دلیل', callback_data: `req:no_now:${requestId}` },
              { text: 'انصراف', callback_data: 'menu:cancel_input' },
            ],
          ],
        );
        return;
      }
    }

    // Council callbacks: cnc:note | cnc:notes | cnc:docs | cnc:roadmap | cnc:reref | cnc:reref_now
    if (data.startsWith('cnc:')) {
      const [, action, councilId] = data.split(':');
      if (!councilId) return;
      const detail = await councilService.getSessionDetail(councilId);
      if (!detail) {
        await answer('جلسه شورا پیدا نشد');
        return;
      }
      const projectId = detail.session.project_id;
      const role = await this.getUserProjectRole(user, projectId);

      if (action === 'notes') {
        if (!role) {
          await answer('دسترسی ندارید');
          return;
        }
        await answer();
        const notes = await listCouncilNotes(councilId);
        const text =
          notes.length === 0
            ? '📌 هنوز نوتی روی این صورتجلسه ثبت نشده است.'
            : [
                `📌 نوت‌های ثبت‌شده روی «${detail.session.title}» (${notes.length}):`,
                '',
                ...notes.map(
                  (n, idx) =>
                    `${idx + 1}. ${n.author_name} (${n.author_role}):\n${n.note_text}`,
                ),
              ].join('\n');
        await this.sendMessage(chatId, text);
        return;
      }

      if (action === 'note') {
        if (!canWriteProject(role)) {
          await answer('🔒 فقط کاربران Write و ادمین‌ها می‌توانند نوت بگذارند');
          return;
        }
        await answer();
        this.pendingInputByChat.set(chatId, { kind: 'council_note', councilId, projectId });
        await this.sendMessage(
          chatId,
          '📝 نوت یا نظر خودت روی صورتجلسه را بنویس و بفرست (با نام شما ثبت و برای ادمین پروژه ارسال می‌شود):',
          [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
        );
        return;
      }

      // Executive-only council decisions (Docs, Roadmap, Re-Refine)
      if (!isProjectExecutive(role)) {
        await answer('🔒 تصمیمات اجرایی صورتجلسه فقط توسط ادمین پروژه یا ادمین سیستم انجام می‌شود');
        return;
      }

      if (action === 'docs') {
        await answer('در حال تولید داکیومنت...');
        await this.sendMessage(
          chatId,
          '📄 Mastermind در حال به‌روزرسانی داکیومنت‌ها از روی صورتجلسه و نوت‌ها است...',
        );
        try {
          const notes = await listCouncilNotes(councilId);
          const extra =
            notes.length > 0
              ? `Team notes to respect:\n${notes.map((n) => `- ${n.author_name}: ${n.note_text}`).join('\n')}`
              : undefined;
          await councilService.generateDocsFromMinutes(councilId, extra);
          await recordTelegramAudit({
            projectId,
            actorChatId: chatId,
            actorName: userDisplayName(user),
            actorRole: role!,
            actionType: 'council_docs',
            targetId: councilId,
            decision: 'executed',
            content: detail.session.title,
          });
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
          if (!this.engine) throw new Error('Engine unavailable');
          await this.engine.discoverRoadmap(projectId);
          await query(
            `UPDATE council_sessions SET status = 'planned', updated_at = NOW() WHERE id = $1`,
            [councilId],
          );
          await recordTelegramAudit({
            projectId,
            actorChatId: chatId,
            actorName: userDisplayName(user),
            actorRole: role!,
            actionType: 'council_roadmap',
            targetId: councilId,
            decision: 'executed',
            content: detail.session.title,
          });
          await this.sendMessage(chatId, '✅ Roadmap و مایلستون‌ها با موفقیت سینک شدند!');
        } catch (err) {
          await this.sendMessage(
            chatId,
            `❌ خطا در سینک Roadmap: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return;
      }

      if (action === 'reref') {
        await answer();
        this.pendingInputByChat.set(chatId, { kind: 'council_rerefine', councilId, projectId });
        const notes = await listCouncilNotes(councilId);
        await this.sendMessage(
          chatId,
          `🔄 فیدبک تکمیلی خودت رو برای راند بعدی ریفاین بنویس (${notes.length} نوت ثبت‌شده تیم هم خودکار ضمیمه می‌شه) یا دکمه زیر رو بزن:`,
          [
            [
              { text: '▶️ اجرا با همین نوت‌های ثبت‌شده', callback_data: `cnc:reref_now:${councilId}` },
              { text: '❌ لغو', callback_data: 'menu:cancel_input' },
            ],
          ],
        );
        return;
      }

      if (action === 'reref_now') {
        this.pendingInputByChat.delete(chatId);
        await answer('در حال شروع راند بعدی...');
        await this.executeCouncilReRefine(chatId, user, councilId, projectId, role!, '');
        return;
      }
    }

    await answer();
  }

  private async executeCouncilReRefine(
    chatId: string,
    actor: TelegramUserRow,
    councilId: string,
    projectId: string,
    role: string,
    adminFeedback: string,
  ): Promise<void> {
    try {
      const notes = await listCouncilNotes(councilId);
      const parts: string[] = [];
      if (notes.length > 0) {
        parts.push(
          `Team Notes:\n${notes.map((n) => `- ${n.author_name} (${n.author_role}): ${n.note_text}`).join('\n')}`,
        );
      }
      if (adminFeedback.trim()) {
        parts.push(`Admin Direction (${userDisplayName(actor)}):\n${adminFeedback.trim()}`);
      }
      const combined = parts.join('\n\n') || 'Please refine further and clarify open decisions.';

      const session = await councilService.addFeedbackAndRunRound({
        councilId,
        feedback: combined,
      });
      this.pendingCouncilTargets.set(session.id, { projectId });
      await recordTelegramAudit({
        projectId,
        actorChatId: chatId,
        actorName: userDisplayName(actor),
        actorRole: role,
        actionType: 'council_rerefine',
        targetId: councilId,
        decision: 'executed',
        content: combined.slice(0, 1500),
      });
      await this.sendMessage(
        chatId,
        `🔄 راند ${session.current_round} ریفاین شروع شد (با ${notes.length} نوت تیم). گزارش جدید به محض آماده شدن ارسال می‌شود.`,
      );
    } catch (err) {
      await this.sendMessage(
        chatId,
        `❌ خطا در شروع راند بعدی: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async sendMainMenu(chatId: string, user: TelegramUserRow): Promise<void> {
    const active = await this.getActiveProjectForUser(user);
    if (!active) {
      await this.sendNoProjectAccess(chatId);
      return;
    }
    const { project: proj, access } = active;
    const canWrite = canWriteProject(access);
    const isExec = isProjectExecutive(access);

    const pendingRes = await query<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM human_approvals WHERE status = 'pending' AND project_id = $1`,
      [proj.id],
    );
    const pendingCount = Number(pendingRes.rows[0]?.cnt || 0);
    const humanTaskRes = await query<{ cnt: number }>(
      `SELECT COUNT(*) as cnt
       FROM human_approvals a
       LEFT JOIN tasks t ON t.id = a.task_id
       WHERE a.status = 'pending'
         AND a.project_id = $1
         AND (t.executor = 'human' OR a.assigned_to_chat_id = $2)`,
      [proj.id, chatId],
    );
    const humanTaskCount = Number(humanTaskRes.rows[0]?.cnt || 0);
    const activeProcs = processRegistry.listActive().length;
    const notifyOn = user.notifications_enabled === 1;
    const mutedAll = user.is_admin === 1 && user.mute_all === 1;

    const text = [
      `🎼 Beethoven Control Panel`,
      `📁 پروژه انتخاب‌شده: ${proj.name} (${proj.status})`,
      `👤 نقش شما روی این پروژه: ${roleLabelFa(access)}`,
      `⚡ ایجنت‌های فعال الان: ${activeProcs}`,
      `📋 کارهای انسانی منتظر: ${humanTaskCount}`,
      `🛑 تاییدهای انسانی منتظر این پروژه: ${pendingCount}`,
      `🔔 اعلان‌های شخصی شما: ${mutedAll ? '🔇 سکوت کامل (Mute All)' : notifyOn ? 'روشن' : 'خاموش'}`,
    ].join('\n');

    const buttons: TelegramInlineButton[][] = [
      [
        { text: '📊 وضعیت و سهمیه (Status)', callback_data: 'menu:status' },
        {
          text: isExec ? `✅ تاییدها (${pendingCount})` : `👀 تاییدها (${pendingCount})`,
          callback_data: 'menu:approvals',
        },
      ],
      [
        {
          text: `📋 کارهای انسانی (${humanTaskCount})`,
          callback_data: 'menu:my_tasks',
        },
      ],
    ];

    if (isExec) {
      buttons.push([
        proj.status === 'ACTIVE'
          ? { text: '⏸ توقف پروژه (Pause)', callback_data: 'menu:pause' }
          : { text: '▶️ ادامه کار (Resume)', callback_data: 'menu:resume' },
        { text: '🏛 ریفاین خودکار (شورا)', callback_data: 'menu:refine' },
      ]);
    } else if (canWrite) {
      buttons.push([
        proj.status === 'ACTIVE'
          ? { text: '⏸ درخواست توقف پروژه', callback_data: 'menu:pause' }
          : { text: '▶️ درخواست ادامه پروژه', callback_data: 'menu:resume' },
        { text: '🏛 درخواست ریفاین (با تایید ادمین)', callback_data: 'menu:refine' },
      ]);
    }

    buttons.push([
      {
        text: notifyOn ? '🔕 خاموش کردن اعلان‌های من' : '🔔 روشن کردن اعلان‌های من',
        callback_data: 'menu:toggle_notify',
      },
      { text: '📁 تغییر پروژه', callback_data: 'menu:projects' },
    ]);

    if (user.is_admin === 1) {
      buttons.push([
        {
          text: mutedAll ? '🔊 خروج از سکوت کامل (Unmute All)' : '🔇 ساکت کردن همه پروژه‌ها (Mute All)',
          callback_data: 'menu:toggle_mute_all',
        },
      ]);
    }

    await this.sendMessage(chatId, text, buttons);
  }

  private async sendProjectSelector(chatId: string, user: TelegramUserRow): Promise<void> {
    const accessible = await this.getAccessibleProjects(user);
    if (accessible.length === 0) {
      await this.sendNoProjectAccess(chatId);
      return;
    }
    const buttons: TelegramInlineButton[][] = accessible.map((p) => [
      {
        text: `📁 ${p.name} (${p.status}) — ${p.access}`,
        callback_data: `proj:${p.id}`,
      },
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

  private async sendStatusReport(chatId: string, user: TelegramUserRow): Promise<void> {
    const active = await this.getActiveProjectForUser(user);
    if (!active) {
      await this.sendNoProjectAccess(chatId);
      return;
    }
    const { project: proj, access } = active;
    const isExec = isProjectExecutive(access);

    const [quota, pendingRes, msRes, tasksRes] = await Promise.all([
      getAgentQuotaSummary(),
      query<{ cnt: number }>(
        `SELECT COUNT(*) as cnt FROM human_approvals WHERE status = 'pending' AND project_id = $1`,
        [proj.id],
      ),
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
      `👤 نقش شما: ${roleLabelFa(access)}`,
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
      `🛑 تاییدهای انسانی منتظر این پروژه: ${pendingApprovals}`,
    ];

    const buttons: TelegramInlineButton[][] = isExec
      ? [
          [
            { text: '🔄 بروزرسانی', callback_data: 'menu:status' },
            proj.status === 'ACTIVE'
              ? { text: '⏸ توقف پروژه', callback_data: 'menu:pause' }
              : { text: '▶️ ادامه کار', callback_data: 'menu:resume' },
          ],
          [{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }],
        ]
      : [
          [
            { text: '🔄 بروزرسانی', callback_data: 'menu:status' },
            { text: '🏠 منوی اصلی', callback_data: 'menu:home' },
          ],
        ];

    await this.sendMessage(chatId, lines.join('\n'), buttons);
  }

  private async sendPendingApprovals(chatId: string, user: TelegramUserRow): Promise<void> {
    const active = await this.getActiveProjectForUser(user);
    if (!active) {
      await this.sendNoProjectAccess(chatId);
      return;
    }
    const { project: proj, access } = active;
    const canApprove = isProjectExecutive(access);

    const res = await query<{ id: string }>(
      `SELECT id FROM human_approvals WHERE status = 'pending' AND project_id = $1 ORDER BY created_at ASC LIMIT 10`,
      [proj.id],
    );
    if (res.rows.length === 0) {
      await this.sendMessage(
        chatId,
        `✅ هیچ تایید انسانی منتظری برای پروژه ${proj.name} وجود ندارد.`,
        [[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]],
      );
      return;
    }
    for (const row of res.rows) {
      await this.sendApprovalCard(row.id, chatId, canApprove);
    }
  }

  private async sendHumanActionTasks(chatId: string, user: TelegramUserRow): Promise<void> {
    const active = await this.getActiveProjectForUser(user);
    if (!active) {
      await this.sendNoProjectAccess(chatId);
      return;
    }
    const { project: proj, access } = active;
    const canApprove = isProjectExecutive(access);

    const res = await query<{ id: string; assigned_to_chat_id: string | null }>(
      `SELECT a.id, a.assigned_to_chat_id
       FROM human_approvals a
       LEFT JOIN tasks t ON t.id = a.task_id
       WHERE a.status = 'pending'
         AND a.project_id = $1
         AND (t.executor = 'human' OR a.assigned_to_chat_id = $2)
       ORDER BY a.created_at ASC
       LIMIT 10`,
      [proj.id, chatId],
    );
    if (res.rows.length === 0) {
      await this.sendMessage(
        chatId,
        `✅ هیچ کار انسانی (Human Action Task) منتظری برای پروژه ${proj.name} وجود ندارد.`,
        [[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]],
      );
      return;
    }
    for (const row of res.rows) {
      await this.sendApprovalCard(row.id, chatId, canApprove || row.assigned_to_chat_id === chatId);
    }
  }

  private async handlePauseResumeAction(
    chatId: string,
    user: TelegramUserRow,
    action: 'pause' | 'resume',
  ): Promise<void> {
    const active = await this.getActiveProjectForUser(user);
    if (!active || !this.engine) {
      await this.sendNoProjectAccess(chatId);
      return;
    }
    if (!canWriteProject(active.access)) {
      await this.sendWriteDenied(chatId);
      return;
    }

    const proj = active.project;

    // Write user CANNOT pause/resume directly — sends an approval request to Project Admin!
    if (!isProjectExecutive(active.access)) {
      await this.createWriteApprovalRequest({
        projectId: proj.id,
        requestType: action === 'pause' ? 'pause_project' : 'resume_project',
        requester: user,
        requesterRole: active.access,
        summaryText:
          action === 'pause'
            ? `درخواست توقف پروژه ${proj.name}`
            : `درخواست ادامه کار پروژه ${proj.name}`,
      });
      return;
    }

    const actorName = userDisplayName(user);
    if (action === 'pause') {
      await this.engine.pauseProject(proj.id);
      await recordTelegramAudit({
        projectId: proj.id,
        actorChatId: chatId,
        actorName,
        actorRole: active.access!,
        actionType: 'project_pause',
        targetId: proj.id,
        decision: 'executed',
        content: `Paused project ${proj.name}`,
      });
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
      await recordTelegramAudit({
        projectId: proj.id,
        actorChatId: chatId,
        actorName,
        actorRole: active.access!,
        actionType: 'project_resume',
        targetId: proj.id,
        decision: 'executed',
        content: `Resumed project ${proj.name}`,
      });
      await this.sendMessage(chatId, `▶️ پروژه ${proj.name} دوباره فعال (ACTIVE) شد!`, [
        [
          { text: '📊 وضعیت', callback_data: 'menu:status' },
          { text: '🏠 منوی اصلی', callback_data: 'menu:home' },
        ],
      ]);
    }
  }

  private async handleTogglePersonalNotifications(
    chatId: string,
    user: TelegramUserRow,
  ): Promise<void> {
    const next = user.notifications_enabled === 1 ? 0 : 1;
    await query(`UPDATE telegram_users SET notifications_enabled = $1 WHERE chat_id = $2`, [
      next,
      chatId,
    ]);
    await this.sendMessage(
      chatId,
      next === 1
        ? '🔔 اعلان‌های عمومی شخصی شما روشن شد.'
        : '🔕 اعلان‌های عمومی شخصی شما خاموش شد.',
      [[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]],
    );
  }

  private async promptForRefineTopic(
    chatId: string,
    proj: any,
    access: EffectiveProjectRole,
  ): Promise<void> {
    this.pendingInputByChat.set(chatId, { kind: 'refine_topic', projectId: proj.id });
    const isExec = isProjectExecutive(access);
    await this.sendMessage(
      chatId,
      [
        `🏛 ${isExec ? 'ریفاین خودکار (Multi-Agent Council)' : 'درخواست ریفاین خودکار (با تایید ادمین پروژه)'} — پروژه ${proj.name}`,
        '',
        'موضوع یا فیچری که می‌خوای ایجنت‌ها روش تحقیق و بحث کنن رو بنویس و بفرست.',
        isExec
          ? '(شورا بلافاصله به صورت Read-Only شروع می‌شه و گزارش صورتجلسه رو همینجا برات می‌فرستم.)'
          : '(ابتدا برای تایید به ادمین پروژه ارسال می‌شه و بعد از تایید، شورا شروع به تحقیق می‌کنه.)',
      ].join('\n'),
      [[{ text: '❌ لغو', callback_data: 'menu:cancel_input' }]],
    );
  }

  private async handleRefineSubmission(
    chatId: string,
    user: TelegramUserRow,
    projectId: string,
    access: EffectiveProjectRole,
    topic: string,
  ): Promise<void> {
    // Write user -> must be approved by Project Admin first!
    if (!isProjectExecutive(access)) {
      await this.createWriteApprovalRequest({
        projectId,
        requestType: 'refine_start',
        requester: user,
        requesterRole: access,
        payload: { topic },
        summaryText: topic,
      });
      return;
    }

    // Project Admin / System Admin -> starts directly & logs to audit!
    try {
      const session = await councilService.createAndStartSession({
        projectId,
        topic,
        selectedRoles: ['mastermind', 'product_manager', 'cto_architect', 'qa_security'],
      });
      this.pendingCouncilTargets.set(session.id, { projectId, requesterChatId: chatId });
      await recordTelegramAudit({
        projectId,
        actorChatId: chatId,
        actorName: userDisplayName(user),
        actorRole: access!,
        actionType: 'refine_start',
        targetId: session.id,
        decision: 'executed',
        content: topic,
      });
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
}

export const telegramBotService = new TelegramBotService();
