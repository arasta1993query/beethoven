import { query } from '../db/pool.js';
import { ClaudeCliAdapter } from '../adapters/claudeAdapter.js';
import { buildLanguageDirective } from './prompts.js';
import { getSystemSettings } from './systemSettingsService.js';
import { decryptSecret, encryptSecret, generateSshKeypair } from './vaultService.js';

export type DynamicFieldType =
  | 'text'
  | 'url'
  | 'number'
  | 'boolean'
  | 'select'
  | 'secret'
  | 'ssh_key';

export interface DynamicSettingField {
  key: string;
  group: string;
  label: string;
  description?: string;
  type: DynamicFieldType;
  options?: string[];
  scope?: 'staging' | 'production' | 'shared';
  agentVisibility: 'hidden_broker_only' | 'readable_config';
  sshTarget?: string;
  sshRole?: 'host' | 'user' | 'port' | 'key';
  required?: boolean;
}

export interface DynamicSettingValueView {
  isSecret: boolean;
  configured: boolean;
  value?: string;
  publicKey?: string | null;
  updatedAt?: string | null;
}

export interface SshTargetSummary {
  name: string;
  scope: 'staging' | 'production' | 'shared';
  hostConfigured: boolean;
  userConfigured: boolean;
  keyConfigured: boolean;
  ready: boolean;
  hostFieldKey?: string;
  userFieldKey?: string;
  portFieldKey?: string;
  keyFieldKey?: string;
}

const claudeAdapter = new ClaudeCliAdapter();

const SETTINGS_DISCOVERY_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['fields'],
  properties: {
    fields: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'group', 'label', 'type', 'agentVisibility'],
        properties: {
          key: { type: 'string', pattern: '^[a-z0-9_]+$' },
          group: { type: 'string' },
          label: { type: 'string' },
          description: { type: 'string' },
          type: {
            type: 'string',
            enum: ['text', 'url', 'number', 'boolean', 'select', 'secret', 'ssh_key'],
          },
          options: { type: 'array', items: { type: 'string' } },
          scope: { type: 'string', enum: ['staging', 'production', 'shared'] },
          agentVisibility: {
            type: 'string',
            enum: ['hidden_broker_only', 'readable_config'],
          },
          sshTarget: { type: 'string' },
          sshRole: { type: 'string', enum: ['host', 'user', 'port', 'key'] },
          required: { type: 'boolean' },
        },
      },
    },
  },
};

function isSecretType(type: DynamicFieldType): boolean {
  return type === 'secret' || type === 'ssh_key';
}

export async function getProjectSettingsSchema(projectId: string): Promise<DynamicSettingField[]> {
  const res = await query<{ schema_json: DynamicSettingField[] }>(
    `SELECT schema_json FROM project_settings_schemas WHERE project_id = $1`,
    [projectId],
  );
  const raw = res.rows[0]?.schema_json;
  return Array.isArray(raw) ? raw : [];
}

export async function saveProjectSettingsSchema(
  projectId: string,
  fields: DynamicSettingField[],
): Promise<DynamicSettingField[]> {
  const sanitized = fields
    .filter((f) => f && typeof f.key === 'string' && /^[a-z0-9_]+$/.test(f.key))
    .map((f) => ({
      ...f,
      agentVisibility: isSecretType(f.type) ? 'hidden_broker_only' : f.agentVisibility,
    })) as DynamicSettingField[];

  await query(
    `INSERT INTO project_settings_schemas (project_id, schema_json, discovered_at, updated_at)
     VALUES ($1, $2::jsonb, NOW(), NOW())
     ON CONFLICT (project_id) DO UPDATE SET
       schema_json = excluded.schema_json,
       updated_at = NOW()`,
    [projectId, JSON.stringify(sanitized)],
  );
  return sanitized;
}

export async function discoverProjectSettingsSchema(
  projectId: string,
): Promise<DynamicSettingField[]> {
  const projRes = await query<{
    name: string;
    repo_path: string;
    claude_docs_model: string | null;
  }>(`SELECT name, repo_path, claude_docs_model FROM projects WHERE id = $1`, [projectId]);
  const project = projRes.rows[0];
  if (!project) throw new Error('Project not found');

  const sysSettings = await getSystemSettings();
  const langRule = buildLanguageDirective(sysSettings.responseLanguage);

  const prompt = [
    `Inspect the repository for project "${project.name}" (docs, roadmap, deployment scripts, docker-compose, mobile/web/backend configs) and design a clean, practical Dynamic Project Settings schema.`,
    langRule,
    '',
    'RULES:',
    '- Include ONLY settings/secrets this project genuinely needs for deployment, infrastructure, external services, or release (e.g. Staging/Production SSH servers, Domains, Payment Gateway keys, Store release credentials, S3/CDN, Push/SMS APIs).',
    '- For every SSH server the project needs (e.g. "staging" or "production"), include 4 grouped fields with matching `sshTarget` (e.g. "staging") and `sshRole`:',
    '  1. `<target>_ssh_host` (type: "text", sshRole: "host", agentVisibility: "hidden_broker_only")',
    '  2. `<target>_ssh_user` (type: "text", sshRole: "user", agentVisibility: "hidden_broker_only")',
    '  3. `<target>_ssh_port` (type: "number", sshRole: "port", agentVisibility: "hidden_broker_only")',
    '  4. `<target>_ssh_key` (type: "ssh_key", sshRole: "key", agentVisibility: "hidden_broker_only")',
    '- Any `secret` or `ssh_key` field MUST have `agentVisibility: "hidden_broker_only"`.',
    '- Non-sensitive config (like public domain, store package ID, region) can use `agentVisibility: "readable_config"`.',
    '- Keep the schema concise and well-grouped (typically 8–24 fields total).',
    '- Write `group`, `label`, and `description` in the user communication language, while keeping `key` and `sshTarget` in lowercase `snake_case` English.',
  ]
    .filter(Boolean)
    .join('\n');

  const result = await claudeAdapter.run({
    workingDir: project.repo_path,
    prompt,
    model: project.claude_docs_model || 'sonnet',
    effort: 'medium',
    readOnly: true,
    jsonSchema: SETTINGS_DISCOVERY_JSON_SCHEMA,
    timeoutMs: 240_000,
  });

  if (result.status !== 'succeeded') {
    throw new Error(result.errorMessage || `Settings discovery failed (${result.status})`);
  }

  const parsed = (result.structuredOutput || {}) as { fields?: DynamicSettingField[] };
  const fields = Array.isArray(parsed.fields) ? parsed.fields : [];
  if (fields.length === 0) {
    throw new Error('Claude did not return any project setting fields');
  }

  return saveProjectSettingsSchema(projectId, fields);
}

export async function getProjectDynamicSettings(projectId: string): Promise<{
  schema: DynamicSettingField[];
  values: Record<string, DynamicSettingValueView>;
  sshTargets: SshTargetSummary[];
}> {
  const schema = await getProjectSettingsSchema(projectId);
  const rowsRes = await query<{
    field_key: string;
    is_secret: number;
    plain_value: string | null;
    encrypted_value: string | null;
    public_key: string | null;
    updated_at: string;
  }>(`SELECT * FROM project_settings_values WHERE project_id = $1`, [projectId]);

  const rowMap = new Map(rowsRes.rows.map((r) => [r.field_key, r]));
  const values: Record<string, DynamicSettingValueView> = {};

  for (const field of schema) {
    const row = rowMap.get(field.key);
    const secret = isSecretType(field.type) || row?.is_secret === 1;
    if (secret) {
      values[field.key] = {
        isSecret: true,
        configured: Boolean(row?.encrypted_value),
        publicKey: row?.public_key ?? null,
        updatedAt: row?.updated_at ?? null,
      };
    } else {
      values[field.key] = {
        isSecret: false,
        configured: Boolean(row?.plain_value && row.plain_value.trim()),
        value: row?.plain_value ?? '',
        updatedAt: row?.updated_at ?? null,
      };
    }
  }

  // Group SSH targets for Test Connection & Broker capability summary
  const targetMap = new Map<string, SshTargetSummary>();
  for (const field of schema) {
    if (!field.sshTarget || !field.sshRole) continue;
    const existing = targetMap.get(field.sshTarget) || {
      name: field.sshTarget,
      scope: field.scope || 'staging',
      hostConfigured: false,
      userConfigured: false,
      keyConfigured: false,
      ready: false,
    };
    const v = values[field.key];
    if (field.sshRole === 'host') {
      existing.hostFieldKey = field.key;
      existing.hostConfigured = Boolean(v?.configured);
    } else if (field.sshRole === 'user') {
      existing.userFieldKey = field.key;
      existing.userConfigured = Boolean(v?.configured);
    } else if (field.sshRole === 'port') {
      existing.portFieldKey = field.key;
    } else if (field.sshRole === 'key') {
      existing.keyFieldKey = field.key;
      existing.keyConfigured = Boolean(v?.configured);
    }
    existing.ready = existing.hostConfigured && existing.userConfigured && existing.keyConfigured;
    targetMap.set(field.sshTarget, existing);
  }

  return {
    schema,
    values,
    sshTargets: Array.from(targetMap.values()),
  };
}

export async function saveProjectDynamicSettings(
  projectId: string,
  updates: Record<string, string>,
): Promise<void> {
  const schema = await getProjectSettingsSchema(projectId);
  const schemaMap = new Map(schema.map((f) => [f.key, f]));

  for (const [key, rawVal] of Object.entries(updates)) {
    const field = schemaMap.get(key);
    if (!field) continue;
    const val = typeof rawVal === 'string' ? rawVal : String(rawVal ?? '');

    if (isSecretType(field.type)) {
      // Empty string means "leave existing secret unchanged"
      if (!val.trim()) continue;
      const encrypted = encryptSecret(val);
      await query(
        `INSERT INTO project_settings_values (project_id, field_key, is_secret, plain_value, encrypted_value, updated_at)
         VALUES ($1, $2, 1, NULL, $3, NOW())
         ON CONFLICT (project_id, field_key) DO UPDATE SET
           is_secret = 1,
           plain_value = NULL,
           encrypted_value = excluded.encrypted_value,
           updated_at = NOW()`,
        [projectId, key, encrypted],
      );
    } else {
      await query(
        `INSERT INTO project_settings_values (project_id, field_key, is_secret, plain_value, encrypted_value, updated_at)
         VALUES ($1, $2, 0, $3, NULL, NOW())
         ON CONFLICT (project_id, field_key) DO UPDATE SET
           is_secret = 0,
           plain_value = excluded.plain_value,
           encrypted_value = NULL,
           updated_at = NOW()`,
        [projectId, key, val.trim()],
      );
    }
  }
}

export async function generateProjectSshKey(
  projectId: string,
  fieldKey: string,
): Promise<{
  fieldKey: string;
  publicKey: string;
  authorizedKeysCommand: string;
}> {
  const projRes = await query<{ name: string }>(`SELECT name FROM projects WHERE id = $1`, [
    projectId,
  ]);
  const projName = projRes.rows[0]?.name || 'project';
  const comment = `beethoven-${projName.toLowerCase()}-${fieldKey}`;
  const { privateKey, publicKey } = await generateSshKeypair(comment);
  const encrypted = encryptSecret(privateKey);

  await query(
    `INSERT INTO project_settings_values (project_id, field_key, is_secret, plain_value, encrypted_value, public_key, updated_at)
     VALUES ($1, $2, 1, NULL, $3, $4, NOW())
     ON CONFLICT (project_id, field_key) DO UPDATE SET
       is_secret = 1,
       plain_value = NULL,
       encrypted_value = excluded.encrypted_value,
       public_key = excluded.public_key,
       updated_at = NOW()`,
    [projectId, fieldKey, encrypted, publicKey],
  );

  const authorizedKeysCommand = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
  return { fieldKey, publicKey, authorizedKeysCommand };
}

export async function getDecryptedSecretsForRedaction(projectId: string): Promise<string[]> {
  const res = await query<{ encrypted_value: string | null }>(
    `SELECT encrypted_value FROM project_settings_values
     WHERE project_id = $1 AND is_secret = 1 AND encrypted_value IS NOT NULL`,
    [projectId],
  );
  const secrets: string[] = [];
  for (const row of res.rows) {
    if (!row.encrypted_value) continue;
    try {
      secrets.push(decryptSecret(row.encrypted_value));
    } catch {
      // ignore corrupted entry
    }
  }
  return secrets;
}

export async function resolveSshTargetConfig(
  projectId: string,
  targetName: string,
): Promise<{
  targetName: string;
  scope: 'staging' | 'production' | 'shared';
  host: string;
  user: string;
  port: number;
  privateKey: string;
}> {
  const schema = await getProjectSettingsSchema(projectId);
  const fields = schema.filter((f) => f.sshTarget === targetName && f.sshRole);
  if (fields.length === 0) {
    throw new Error(`SSH target "${targetName}" is not defined in project settings`);
  }

  const rowsRes = await query<{
    field_key: string;
    is_secret: number;
    plain_value: string | null;
    encrypted_value: string | null;
  }>(`SELECT field_key, is_secret, plain_value, encrypted_value FROM project_settings_values WHERE project_id = $1`, [
    projectId,
  ]);
  const rowMap = new Map(rowsRes.rows.map((r) => [r.field_key, r]));

  const readField = (role: 'host' | 'user' | 'port' | 'key'): string => {
    const f = fields.find((x) => x.sshRole === role);
    if (!f) return '';
    const row = rowMap.get(f.key);
    if (!row) return '';
    if (row.is_secret === 1 && row.encrypted_value) {
      return decryptSecret(row.encrypted_value);
    }
    return (row.plain_value || '').trim();
  };

  const host = readField('host');
  const user = readField('user');
  const portRaw = readField('port');
  const privateKey = readField('key');
  const scope = fields[0]?.scope || 'staging';

  if (!host || !user || !privateKey) {
    throw new Error(
      `SSH target "${targetName}" is incomplete (missing ${[!host && 'host', !user && 'user', !privateKey && 'ssh_key'].filter(Boolean).join(', ')})`,
    );
  }

  const port = Number(portRaw) > 0 && Number(portRaw) <= 65535 ? Number(portRaw) : 22;
  return { targetName, scope, host, user, port, privateKey };
}

export async function getAgentCapabilitiesContext(projectId: string): Promise<{
  readableConfig: Record<string, string>;
  readySshTargets: Array<{ name: string; scope: string }>;
}> {
  const { schema, values, sshTargets } = await getProjectDynamicSettings(projectId);
  const readableConfig: Record<string, string> = {};
  for (const f of schema) {
    if (f.agentVisibility === 'readable_config' && !isSecretType(f.type)) {
      const v = values[f.key];
      if (v?.configured && v.value) {
        readableConfig[f.key] = v.value;
      }
    }
  }
  const readySshTargets = sshTargets
    .filter((t) => t.ready)
    .map((t) => ({ name: t.name, scope: t.scope }));

  return { readableConfig, readySshTargets };
}
