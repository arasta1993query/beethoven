import { query } from '../db/pool.js';

export interface SystemSettings {
  responseLanguage: string;
}

const KEY_RESPONSE_LANGUAGE = 'global_response_language';

let cachedSettings: SystemSettings | null = null;

export async function getSystemSettings(): Promise<SystemSettings> {
  if (cachedSettings) return cachedSettings;
  try {
    const res = await query<{ value: string }>(
      `SELECT value FROM app_settings WHERE key = $1`,
      [KEY_RESPONSE_LANGUAGE],
    );
    cachedSettings = {
      responseLanguage: res.rows[0]?.value?.trim() || 'auto',
    };
  } catch {
    cachedSettings = { responseLanguage: 'auto' };
  }
  return cachedSettings;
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
  };

  await query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = NOW()`,
    [KEY_RESPONSE_LANGUAGE, next.responseLanguage],
  );
  cachedSettings = next;
  return next;
}
