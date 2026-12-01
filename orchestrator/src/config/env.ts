import dotenv from 'dotenv';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env if present
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

function parseIntEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolEnv(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  return raw.toLowerCase() === 'true' || raw === '1';
}

export interface AppConfig {
  port: number;
  host: string;
  sqlitePath: string;
  apiToken: string;
  dashboardAdminUser: string;
  dashboardAdminPassword: string;
  claudeCliPath: string;
  codexCliPath: string;
  defaultClaudeModel: string;
  defaultCodexModel: string;
  useAnthropicApiKey: boolean;
  anthropicApiKey: string;
  useOpenAiApiKey: boolean;
  openAiApiKey: string;
  allowedRepoRoots: string[];
  worktreeBaseDir: string;
  logDir: string;
  agentTimeoutMs: number;
  verificationTimeoutMs: number;
  workerLeaseTtlMs: number;
  schedulerPollIntervalMs: number;
  defaultMaxConcurrentWorkers: number;
  maxConcurrentClaudeExecutions: number;
  defaultMaxReviewAttempts: number;
  worktreeRetentionHours: number;
  logRetentionDays: number;
  n8nEnabled: boolean;
  n8nWebhookBaseUrl: string;
  telegramEnabled: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  telegramAllowedChatIds: string[];
  telegramProxyUrl: string;
  telegramNotificationsDefault: boolean;
  nodeEnv: string;
}

export function loadConfig(): AppConfig {
  const allowedRootsRaw =
    process.env.ALLOWED_REPO_ROOTS || `${os.homedir()}:/tmp/beethoven-tests`;

  return {
    port: parseIntEnv('ORCHESTRATOR_PORT', 4710),
    host: process.env.ORCHESTRATOR_HOST || '127.0.0.1',
    sqlitePath: path.resolve(
      process.env.SQLITE_DB_PATH || path.resolve(__dirname, '../../../data/beethoven.db'),
    ),
    apiToken: process.env.ORCHESTRATOR_API_TOKEN || 'dev_token',
    dashboardAdminUser: process.env.DASHBOARD_ADMIN_USER || 'admin',
    dashboardAdminPassword: process.env.DASHBOARD_ADMIN_PASSWORD || 'admin',
    claudeCliPath: process.env.CLAUDE_CLI_PATH || 'claude',
    codexCliPath: process.env.CODEX_CLI_PATH || 'codex',
    defaultClaudeModel: process.env.DEFAULT_CLAUDE_MODEL || '',
    defaultCodexModel: process.env.DEFAULT_CODEX_MODEL || '',
    useAnthropicApiKey: parseBoolEnv('USE_ANTHROPIC_API_KEY', false),
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
    useOpenAiApiKey: parseBoolEnv('USE_OPENAI_API_KEY', false),
    openAiApiKey: process.env.OPENAI_API_KEY || '',
    allowedRepoRoots: allowedRootsRaw
      .split(':')
      .map((s) => path.resolve(s.trim()))
      .filter(Boolean),
    worktreeBaseDir: path.resolve(
      process.env.WORKTREE_BASE_DIR || path.resolve(__dirname, '../../../data/worktrees'),
    ),
    logDir: path.resolve(process.env.LOG_DIR || path.resolve(__dirname, '../../../logs')),
    agentTimeoutMs: parseIntEnv('AGENT_TIMEOUT_MS', 900_000),
    verificationTimeoutMs: parseIntEnv('VERIFICATION_TIMEOUT_MS', 300_000),
    workerLeaseTtlMs: parseIntEnv('WORKER_LEASE_TTL_MS', 120_000),
    schedulerPollIntervalMs: parseIntEnv('SCHEDULER_POLL_INTERVAL_MS', 3_000),
    defaultMaxConcurrentWorkers: parseIntEnv('DEFAULT_MAX_CONCURRENT_WORKERS', 2),
    maxConcurrentClaudeExecutions: parseIntEnv('MAX_CONCURRENT_CLAUDE_EXECUTIONS', 1),
    defaultMaxReviewAttempts: parseIntEnv('DEFAULT_MAX_REVIEW_ATTEMPTS', 5),
    worktreeRetentionHours: parseIntEnv('WORKTREE_RETENTION_HOURS', 24),
    logRetentionDays: parseIntEnv('LOG_RETENTION_DAYS', 14),
    n8nEnabled: parseBoolEnv('N8N_ENABLED', false),
    n8nWebhookBaseUrl: process.env.N8N_WEBHOOK_BASE_URL || 'http://127.0.0.1:5678',
    telegramEnabled: parseBoolEnv('TELEGRAM_ENABLED', false),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
    telegramAllowedChatIds: (
      process.env.TELEGRAM_ALLOWED_CHAT_IDS ||
      process.env.TELEGRAM_CHAT_ID ||
      ''
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    telegramProxyUrl: process.env.TELEGRAM_PROXY_URL || '',
    telegramNotificationsDefault: parseBoolEnv('TELEGRAM_NOTIFICATIONS_DEFAULT', false),
    nodeEnv: process.env.NODE_ENV || 'production',
  };
}

export const config = loadConfig();
