import { apiFetch } from '../../../api/client';

export interface ModelOption {
  id: string;
  label: string;
}

export interface ModelOptions {
  claude: ModelOption[];
  codex: ModelOption[];
}

export const DEFAULT_MODEL_OPTIONS: ModelOptions = {
  claude: [{ id: '', label: 'CLI Default (Recommended)' }],
  codex: [{ id: '', label: 'CLI Default (Recommended)' }],
};

export function getAgentsHealth() {
  return apiFetch<any>('/system/agents');
}

export function discoverLocalRepos() {
  return apiFetch<{ repos: any[] }>('/system/discover-repos').catch(() => ({ repos: [] }));
}

export interface SystemSettings {
  responseLanguage: string;
}

export function getAvailableModels() {
  return apiFetch<ModelOptions>('/system/models').catch(() => DEFAULT_MODEL_OPTIONS);
}

export function getSystemSettings() {
  return apiFetch<SystemSettings>('/system/settings');
}

export function updateSystemSettings(payload: Partial<SystemSettings>) {
  return apiFetch<SystemSettings>('/system/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}
