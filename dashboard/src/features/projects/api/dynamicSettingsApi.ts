import { apiFetch } from '../../../api/client';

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

export interface DynamicSettingsResponse {
  schema: DynamicSettingField[];
  values: Record<string, DynamicSettingValueView>;
  sshTargets: SshTargetSummary[];
}

export function getDynamicProjectSettings(projectId: string) {
  return apiFetch<DynamicSettingsResponse>(`/projects/${projectId}/dynamic-settings`);
}

export function discoverDynamicProjectSettings(projectId: string) {
  return apiFetch<DynamicSettingsResponse>(`/projects/${projectId}/dynamic-settings/discover`, {
    method: 'POST',
  });
}

export function saveDynamicProjectSettings(projectId: string, values: Record<string, string>) {
  return apiFetch<DynamicSettingsResponse>(`/projects/${projectId}/dynamic-settings`, {
    method: 'PATCH',
    body: JSON.stringify({ values }),
  });
}

export function generateProjectSshKey(projectId: string, fieldKey: string) {
  return apiFetch<{
    fieldKey: string;
    publicKey: string;
    authorizedKeysCommand: string;
    settings: DynamicSettingsResponse;
  }>(`/projects/${projectId}/dynamic-settings/generate-ssh-key`, {
    method: 'POST',
    body: JSON.stringify({ fieldKey }),
  });
}

export function testProjectSshTarget(projectId: string, targetName: string) {
  return apiFetch<{
    ok: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    durationMs: number;
    error?: string;
  }>(`/projects/${projectId}/dynamic-settings/test-ssh`, {
    method: 'POST',
    body: JSON.stringify({ targetName }),
  });
}
