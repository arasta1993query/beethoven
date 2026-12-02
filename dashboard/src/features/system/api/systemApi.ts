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

export type AgentProviderId = string;

export interface SystemSettings {
  responseLanguage: string;
  autoResumeOnQuotaReset: boolean;
  defaultArchitectProvider: AgentProviderId;
  defaultImplementerProvider: AgentProviderId;
  defaultReviewerProvider: AgentProviderId;
  defaultDocsProvider: AgentProviderId;
}

export interface ProviderHealthEntry {
  id: AgentProviderId;
  displayName: string;
  binary: string;
  loginCommand: string;
  installCommand: string | null;
  installNote: string;
  apiKeyHint: string;
  docsUrl: string;
  isCustom?: boolean;
  commandTemplate?: string;
  promptMode?: 'stdin' | 'arg';
  capabilities: {
    supportsSessionResume: boolean;
    supportsNativeJsonSchema: boolean;
    supportsReadOnly: boolean;
    supportsEffort: boolean;
  };
  status: {
    available: boolean;
    authenticated: boolean;
    method: string;
    version: string;
    details?: string;
  };
}

export interface ProjectCostSummary {
  projectId: string;
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  totalTokens: number;
  executionCount: number;
  budgetLimitUsd: number | null;
  budgetCheckpointUsd: number | null;
  budgetLastCheckpointUsd: number;
  remainingBudgetUsd: number | null;
  byMilestone: Array<{
    milestone: string;
    costUsd: number;
    totalTokens: number;
    executions: number;
    taskCount: number;
  }>;
  byTask: Array<{
    taskId: string;
    taskKey: string;
    title: string;
    milestone: string;
    status: string;
    costUsd: number;
    totalTokens: number;
    executions: number;
  }>;
  byProvider: Array<{
    provider: string;
    costUsd: number;
    totalTokens: number;
    executions: number;
  }>;
}

export function getAvailableModels() {
  return apiFetch<ModelOptions>('/system/models').catch(() => DEFAULT_MODEL_OPTIONS);
}

export function getProvidersHealth() {
  return apiFetch<{ providers: ProviderHealthEntry[] }>('/system/providers');
}

export function installProviderCli(providerId: AgentProviderId) {
  return apiFetch<{
    ok: boolean;
    exitCode: number | null;
    output: string;
    durationMs: number;
    installCommand: string | null;
    providers: ProviderHealthEntry[];
  }>(`/system/providers/${providerId}/install`, { method: 'POST' });
}

export function openProviderLoginTerminal(providerId: AgentProviderId) {
  return apiFetch<{
    opened: boolean;
    terminal?: string;
    headless?: boolean;
    loginCommand: string;
    message: string;
  }>(`/system/providers/${providerId}/login-terminal`, { method: 'POST' });
}

export function saveCustomProvider(payload: {
  displayName: string;
  binary: string;
  commandTemplate: string;
  promptMode?: 'stdin' | 'arg';
  versionCommand?: string;
  loginCommand?: string;
  installCommand?: string;
}) {
  return apiFetch<{ customProvider: any; providers: ProviderHealthEntry[] }>(
    '/system/providers/custom',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function deleteCustomProvider(providerId: string) {
  return apiFetch<{ providers: ProviderHealthEntry[] }>(
    `/system/providers/custom/${encodeURIComponent(providerId)}`,
    { method: 'DELETE' },
  );
}

export function getProjectCosts(projectId: string) {
  return apiFetch<ProjectCostSummary>(`/projects/${projectId}/costs`);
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
