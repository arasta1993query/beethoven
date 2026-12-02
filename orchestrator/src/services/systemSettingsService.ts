import { query } from '../db/pool.js';
import { type AgentProviderId, normalizeProviderId } from '../adapters/providerRegistry.js';

export interface SystemSettings {
  responseLanguage: string;
  autoResumeOnQuotaReset: boolean;
  defaultArchitectProvider: AgentProviderId;
  defaultImplementerProvider: AgentProviderId;
  defaultReviewerProvider: AgentProviderId;
  defaultDocsProvider: AgentProviderId;
}

const KEYS = {
  responseLanguage: 'global_response_language',
  autoResumeOnQuotaReset: 'global_auto_resume_on_quota_reset',
  defaultArchitectProvider: 'global_default_architect_provider',
  defaultImplementerProvider: 'global_default_implementer_provider',
  defaultReviewerProvider: 'global_default_reviewer_provider',
  defaultDocsProvider: 'global_default_docs_provider',
} as const;

let cachedSettings: SystemSettings | null = null;

export async function getSystemSettings(): Promise<SystemSettings> {
  if (cachedSettings) return cachedSettings;
  try {
    const res = await query<{ key: string; value: string }>(
      `SELECT key, value FROM app_settings WHERE key IN ($1,$2,$3,$4,$5,$6)`,
      [
        KEYS.responseLanguage,
        KEYS.autoResumeOnQuotaReset,
        KEYS.defaultArchitectProvider,
        KEYS.defaultImplementerProvider,
        KEYS.defaultReviewerProvider,
        KEYS.defaultDocsProvider,
      ],
    );
    const map = new Map(res.rows.map((r) => [r.key, r.value]));
    cachedSettings = {
      responseLanguage: map.get(KEYS.responseLanguage)?.trim() || 'auto',
      autoResumeOnQuotaReset: map.get(KEYS.autoResumeOnQuotaReset) !== 'false',
      defaultArchitectProvider: normalizeProviderId(map.get(KEYS.defaultArchitectProvider), 'claude'),
      defaultImplementerProvider: normalizeProviderId(map.get(KEYS.defaultImplementerProvider), 'codex'),
      defaultReviewerProvider: normalizeProviderId(map.get(KEYS.defaultReviewerProvider), 'claude'),
      defaultDocsProvider: normalizeProviderId(map.get(KEYS.defaultDocsProvider), 'claude'),
    };
  } catch {
    cachedSettings = {
      responseLanguage: 'auto',
      autoResumeOnQuotaReset: true,
      defaultArchitectProvider: 'claude',
      defaultImplementerProvider: 'codex',
      defaultReviewerProvider: 'claude',
      defaultDocsProvider: 'claude',
    };
  }
  return cachedSettings;
}

async function upsertSetting(key: string, value: string): Promise<void> {
  await query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = NOW()`,
    [key, value],
  );
}

export async function updateSystemSettings(
  patch: Partial<SystemSettings>,
): Promise<SystemSettings> {
  const current = await getSystemSettings();
  const next: SystemSettings = {
    responseLanguage:
      typeof patch.responseLanguage === 'string' && patch.responseLanguage.trim()
        ? patch.responseLanguage.trim()
        : current.responseLanguage,
    autoResumeOnQuotaReset:
      typeof patch.autoResumeOnQuotaReset === 'boolean'
        ? patch.autoResumeOnQuotaReset
        : current.autoResumeOnQuotaReset,
    defaultArchitectProvider: patch.defaultArchitectProvider
      ? normalizeProviderId(patch.defaultArchitectProvider, current.defaultArchitectProvider)
      : current.defaultArchitectProvider,
    defaultImplementerProvider: patch.defaultImplementerProvider
      ? normalizeProviderId(patch.defaultImplementerProvider, current.defaultImplementerProvider)
      : current.defaultImplementerProvider,
    defaultReviewerProvider: patch.defaultReviewerProvider
      ? normalizeProviderId(patch.defaultReviewerProvider, current.defaultReviewerProvider)
      : current.defaultReviewerProvider,
    defaultDocsProvider: patch.defaultDocsProvider
      ? normalizeProviderId(patch.defaultDocsProvider, current.defaultDocsProvider)
      : current.defaultDocsProvider,
  };

  await Promise.all([
    upsertSetting(KEYS.responseLanguage, next.responseLanguage),
    upsertSetting(KEYS.autoResumeOnQuotaReset, next.autoResumeOnQuotaReset ? 'true' : 'false'),
    upsertSetting(KEYS.defaultArchitectProvider, next.defaultArchitectProvider),
    upsertSetting(KEYS.defaultImplementerProvider, next.defaultImplementerProvider),
    upsertSetting(KEYS.defaultReviewerProvider, next.defaultReviewerProvider),
    upsertSetting(KEYS.defaultDocsProvider, next.defaultDocsProvider),
  ]);

  cachedSettings = next;
  return next;
}
